import "dotenv/config";
import { FieldPath, getFirestore } from "firebase-admin/firestore";
import { getFirebaseAdminApp } from "../src/firebaseAdmin.js";
import { createDataPlanCategoryMetadataAccumulator } from "../src/dataPlanCategoryModel.js";

const PAGE_SIZE = 400;
const WRITE_BATCH_SIZE = 400;
const APPLY = process.argv.includes("--apply");
const MIGRATION_VERSION = 1;
const STATE_PATH = "catalogueMigrationState/dataPlanCategories";

async function* readPages(db, collectionName) {
  let cursor = null;
  while (true) {
    let query = db.collection(collectionName).orderBy(FieldPath.documentId()).limit(PAGE_SIZE);
    if (cursor) query = query.startAfter(cursor);
    const snapshot = await query.get();
    if (!snapshot.docs.length) return;
    yield snapshot.docs;
    if (snapshot.docs.length < PAGE_SIZE) return;
    cursor = snapshot.docs[snapshot.docs.length - 1];
  }
}

async function acquireMigrationLock(db) {
  const stateRef = db.doc(STATE_PATH);
  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(stateRef);
    const state = snapshot.exists ? snapshot.data() : {};
    if (state.status === "running") {
      throw new Error("A data-plan category migration is already marked as running. Review the migration state before retrying.");
    }
    transaction.set(stateRef, {
      status: "running",
      version: MIGRATION_VERSION,
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }, { merge: true });
  });
  return stateRef;
}

async function setMigrationState(stateRef, state) {
  await stateRef.set({ ...state, updatedAt: new Date().toISOString() }, { merge: true });
}

async function main() {
  const db = getFirestore(getFirebaseAdminApp());
  const stateRef = APPLY ? await acquireMigrationLock(db) : null;
  try {
    const networks = new Map();
    for await (const page of readPages(db, "airtimeNetworks")) {
      for (const document of page) networks.set(document.id, document.data());
    }

    const accumulator = createDataPlanCategoryMetadataAccumulator();
    let planCount = 0;
    let missingNetworkReferenceCount = 0;
    const missingNetworkReferences = [];
    for await (const page of readPages(db, "dataPlans")) {
      for (const document of page) {
        const data = document.data();
        planCount += 1;
        accumulator.add({ id: document.id, data });
        const networkId = String(data.networkId || "").trim();
        if (!networks.has(networkId)) {
          missingNetworkReferenceCount += 1;
          if (missingNetworkReferences.length < 100) missingNetworkReferences.push(document.id);
        }
      }
    }

    const preview = accumulator.finish();
    const report = {
      mode: APPLY ? "APPLY" : "DRY RUN",
      migrationVersion: MIGRATION_VERSION,
      planCount,
      networkCount: networks.size,
      categoryCount: preview.categories.length,
      invalidPlanCount: preview.invalidPlanCount,
      invalidPlans: preview.invalidPlans,
      missingNetworkReferences,
      missingNetworkReferenceCount,
      conflictingCategories: preview.categories
        .filter((category) => category.conflictingLabels || category.conflictingSortOrder),
      ready: preview.ready && missingNetworkReferenceCount === 0,
    };
    console.log(JSON.stringify(report, null, 2));

    if (!report.ready) {
      if (stateRef) await setMigrationState(stateRef, {
        status: "blocked",
        version: MIGRATION_VERSION,
        blockedAt: new Date().toISOString(),
        reason: "Source plans contain unresolved network/category metadata or invalid customer-visible fields.",
        invalidPlanCount: preview.invalidPlanCount,
        missingNetworkReferenceCount,
        conflictingCategoryCount: report.conflictingCategories.length,
      });
      process.exitCode = 2;
      return;
    }

    if (!APPLY) {
      console.log("Dry run only. No Firestore documents were changed. Review the report, back up Firestore, then rerun with --apply when authorized.");
      return;
    }

    // Reconcile the metadata collection, not just upsert current categories.
    // Otherwise categories removed from the source plans can remain visible
    // with stale activePlanCount values after a successful migration.
    const desiredCategoryIds = new Set(preview.categories.map((category) => category.id));
    let batch = db.batch();
    let pending = 0;

    async function queueWrite(write) {
      write(batch);
      pending += 1;
      if (pending >= WRITE_BATCH_SIZE) {
        await batch.commit();
        batch = db.batch();
        pending = 0;
      }
    }

    for await (const page of readPages(db, "dataPlanCategories")) {
      for (const document of page) {
        if (!desiredCategoryIds.has(document.id)) {
          await queueWrite((currentBatch) => currentBatch.delete(document.ref));
        }
      }
    }

    for (const category of preview.categories) {
      const ref = db.collection("dataPlanCategories").doc(category.id);
      const timestamp = new Date().toISOString();
      await queueWrite((currentBatch) => currentBatch.set(ref, {
        networkId: category.networkId,
        categoryKey: category.categoryKey,
        label: category.label,
        sortOrder: category.sortOrder,
        planCount: category.planCount,
        activePlanCount: category.activePlanCount,
        disabledPlanCount: category.disabledPlanCount,
        migrationVersion: MIGRATION_VERSION,
        updatedAt: timestamp,
      }, { merge: true }));
    }
    if (pending) await batch.commit();

    await setMigrationState(stateRef, {
      status: "ready",
      version: MIGRATION_VERSION,
      planCount,
      categoryCount: preview.categories.length,
      completedAt: new Date().toISOString(),
      reason: null,
    });
    console.log("Category metadata migration completed. Backend data-plan mutations are now enabled.");
  } catch (error) {
    if (stateRef) {
      await setMigrationState(stateRef, {
        status: "blocked",
        version: MIGRATION_VERSION,
        blockedAt: new Date().toISOString(),
        reason: "Migration did not complete. Rerun the dry-run and inspect Firestore before retrying.",
      }).catch(() => {});
    }
    throw error;
  }
}

main().catch((error) => {
  console.error("Data-plan category migration failed:", error?.message || error);
  process.exitCode = 1;
});

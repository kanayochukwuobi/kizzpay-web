import "dotenv/config";
import { FieldPath, getFirestore } from "firebase-admin/firestore";
import { getFirebaseAdminApp } from "../src/firebaseAdmin.js";
import { normalizeDataPlanCategoryKey } from "../src/dataPlanCategoryModel.js";
import {
  createDataPlanPaginationAuditAccumulator,
  normalizeDataPlanCategoryLabel,
  resolveDataPlanNetworkFields,
} from "../src/normalizeCatalogueModel.js";

const PAGE_SIZE = 400;
const WRITE_BATCH_SIZE = 450;
const APPLY = process.argv.includes("--apply");
const ORDER_FIELDS = [
  ["serviceCatalog", "sortOrder"],
  ["airtimeNetworks", "sortOrder"],
  ["dataPlans", "sortOrder"],
  ["serviceProducts", "sortOrder"],
  ["games", "sortOrder"],
  ["gamePacks", "sortOrder"],
  ["promotions", "order"],
];

async function* readPages(db, collectionName) {
  let cursor = null;
  while (true) {
    let query = db.collection(collectionName).orderBy(FieldPath.documentId()).limit(PAGE_SIZE);
    if (cursor) query = query.startAfter(cursor);
    const page = await query.get();
    if (!page.docs.length) return;
    yield page.docs;
    if (page.docs.length < PAGE_SIZE) return;
    cursor = page.docs[page.docs.length - 1];
  }
}

async function buildNetworkLookups(db) {
  const byId = new Map();
  const byCode = new Map();
  const ambiguousCodes = new Set();
  for await (const page of readPages(db, "airtimeNetworks")) {
    for (const doc of page) {
      const data = doc.data();
      const network = { id: doc.id, name: String(data.name || ""), code: String(data.code || "").trim().toUpperCase() };
      byId.set(doc.id, network);
      if (network.code) {
        if (byCode.has(network.code)) {
          byCode.delete(network.code);
          ambiguousCodes.add(network.code);
        } else if (!ambiguousCodes.has(network.code)) {
          byCode.set(network.code, network);
        }
      }
    }
  }
  return { byId, byCode, ambiguousCodes: [...ambiguousCodes].sort() };
}

async function normalizeCollection(db, collectionName, orderField, lookups) {
  let maximumOrder = 0;
  let documents = 0;
  for await (const page of readPages(db, collectionName)) {
    for (const doc of page) {
      documents += 1;
      const value = doc.data()[orderField];
      const numericValue = Number(value);
      if (Number.isFinite(numericValue) && numericValue >= 0) maximumOrder = Math.max(maximumOrder, numericValue);
    }
  }

  let nextOrder = maximumOrder;
  let missingOrder = 0;
  let normalizedNetworkFields = 0;
  let unresolvedNetworkPlans = 0;
  const unresolvedPlanIds = [];
  let updatedDocuments = 0;
  let pendingWrites = 0;
  let batch = db.batch();

  async function flush() {
    if (!pendingWrites) return;
    if (APPLY) await batch.commit();
    batch = db.batch();
    pendingWrites = 0;
  }

  for await (const page of readPages(db, collectionName)) {
    for (const document of page) {
      const data = document.data();
      const patch = {};
      const currentOrder = data[orderField];
      const numericOrder = Number(currentOrder);
      if (!Number.isFinite(numericOrder) || numericOrder < 0) {
        nextOrder += 1;
        patch[orderField] = nextOrder;
        missingOrder += 1;
      } else if (typeof currentOrder !== "number") {
        // Preserve the API's existing numeric-string interpretation so
        // Firestore ordering matches the former in-memory sort.
        patch[orderField] = numericOrder;
      }

      if (collectionName === "promotions"
        && !["dashboard", "more_services", "airtime", "games", "gift_cards", "foreign_numbers", "cable_tv", "electricity", "both"].includes(data.placement)) {
        // The legacy customer API treated a missing placement as dashboard.
        // Persist that default so the indexed placement query retains the same behaviour.
        patch.placement = "dashboard";
      }

      if (collectionName === "dataPlans") {
        // The page query filters on the canonical category key. Normalize the
        // source field itself, not only the metadata document ID.
        const normalizedCategory = normalizeDataPlanCategoryKey(data.category);
        if (normalizedCategory && normalizedCategory !== data.category) {
          patch.category = normalizedCategory;
        }
        if (!String(data.dataAmount || "").trim() && String(data.volume || "").trim()) {
          patch.dataAmount = String(data.volume).trim();
        }
        // Firestore orderBy excludes documents missing ordered fields. Persist
        // the same defaults the public API already applies before pagination.
        if (typeof data.featured !== "boolean") patch.featured = data.featured === true;
        if (typeof data.categoryLabel !== "string" || !data.categoryLabel.trim()) {
          const derivedLabel = normalizeDataPlanCategoryLabel(data.category);
          if (derivedLabel) patch.categoryLabel = derivedLabel;
        }
        const numericPrice = Number(data.price || 0);
        patch.price = Number.isFinite(numericPrice) && numericPrice > 0 ? numericPrice : 0;
        const numericCategoryOrder = Number(data.categoryOrder ?? 0);
        patch.categoryOrder = Number.isFinite(numericCategoryOrder) && numericCategoryOrder >= 0
          ? numericCategoryOrder
          : 0;
        const networkResolution = resolveDataPlanNetworkFields(data, lookups);
        Object.assign(patch, networkResolution.patch);
        if (Object.keys(networkResolution.patch).length) normalizedNetworkFields += 1;
        if (networkResolution.unresolved) {
          unresolvedNetworkPlans += 1;
          if (unresolvedPlanIds.length < 100) unresolvedPlanIds.push(document.id);
        }
      }

      if (Object.keys(patch).length) {
        updatedDocuments += 1;
        pendingWrites += 1;
        if (APPLY) batch.update(document.ref, patch);
        if (pendingWrites >= WRITE_BATCH_SIZE) await flush();
      }
    }
  }
  await flush();
  return { collection: collectionName, documents, missingOrder, normalizedNetworkFields, unresolvedNetworkPlans, unresolvedPlanIds, updatedDocuments };
}

async function main() {
  const db = getFirestore(getFirebaseAdminApp());
  const lookups = await buildNetworkLookups(db);
  const paginationAuditAccumulator = createDataPlanPaginationAuditAccumulator({
    networks: [...lookups.byId.values()],
    lookups,
  });
  for await (const page of readPages(db, "dataPlans")) {
    for (const document of page) {
      paginationAuditAccumulator.addPlan({ id: document.id, data: document.data() });
    }
  }
  const paginationAudit = paginationAuditAccumulator.finish();
  const summary = [];
  for (const [collectionName, orderField] of ORDER_FIELDS) {
    summary.push(await normalizeCollection(db, collectionName, orderField, lookups));
  }
  const documentsToUpdate = summary.reduce((total, item) => total + item.updatedDocuments, 0);
  console.log(JSON.stringify({
    mode: APPLY ? "APPLY" : "DRY RUN",
    pageSize: PAGE_SIZE,
    duplicateNetworkCodes: lookups.ambiguousCodes,
    dataPlanPaginationAudit: paginationAudit,
    summary,
    documentsToUpdate,
  }, null, 2));
  if (!APPLY) {
    console.log("No data was changed. Review unresolved network plans and take a Firestore backup before rerunning with --apply.");
  } else {
    console.log("Catalogue normalization completed.");
  }
}

main().catch((error) => {
  console.error("Catalogue normalization failed:", error?.message || error);
  process.exitCode = 1;
});

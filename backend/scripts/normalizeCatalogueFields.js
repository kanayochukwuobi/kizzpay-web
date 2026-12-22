import "dotenv/config";
import { FieldPath, getFirestore } from "firebase-admin/firestore";
import { getFirebaseAdminApp } from "../src/firebaseAdmin.js";

const PAGE_SIZE = 400;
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

async function readAll(db, collectionName) {
  const records = [];
  let query = db.collection(collectionName)
    .orderBy(FieldPath.documentId())
    .limit(PAGE_SIZE);
  while (true) {
    const page = await query.get();
    records.push(...page.docs);
    if (page.docs.length < PAGE_SIZE) break;
    query = db.collection(collectionName)
      .orderBy(FieldPath.documentId())
      .startAfter(page.docs[page.docs.length - 1].id)
      .limit(PAGE_SIZE);
  }
  return records;
}

function buildNetworkLookups(networks) {
  const byId = new Map();
  const byCode = new Map();
  for (const doc of networks) {
    const data = doc.data();
    const network = { id: doc.id, name: String(data.name || ""), code: String(data.code || "").trim().toUpperCase() };
    byId.set(doc.id, network);
    if (network.code && !byCode.has(network.code)) byCode.set(network.code, network);
  }
  return { byId, byCode };
}

async function main() {
  const db = getFirestore(getFirebaseAdminApp());
  const networks = await readAll(db, "airtimeNetworks");
  const lookups = buildNetworkLookups(networks);
  const plans = await readAll(db, "dataPlans");
  const updates = [];
  const summary = [];

  for (const [collectionName, orderField] of ORDER_FIELDS) {
    const documents = collectionName === "dataPlans"
      ? plans
      : await readAll(db, collectionName);
    let nextOrder = documents.reduce((max, doc) => {
      const value = doc.data()[orderField];
      return Number.isFinite(value) && value >= 0 ? Math.max(max, value) : max;
    }, 0);
    let missingOrder = 0;
    let normalizedNetworkFields = 0;
    let unresolvedNetworkPlans = 0;

    for (const document of documents) {
      const data = document.data();
      const patch = {};
      const currentOrder = data[orderField];
      if (!Number.isFinite(currentOrder) || currentOrder < 0) {
        nextOrder += 1;
        patch[orderField] = nextOrder;
        missingOrder += 1;
      }

      if (collectionName === "dataPlans") {
        const existingId = typeof data.networkId === "string" ? data.networkId.trim() : "";
        const existingCode = String(data.networkCode || data.code || "").trim().toUpperCase();
        const matched = (existingId && lookups.byId.get(existingId))
          || (existingCode && lookups.byCode.get(existingCode));
        if (matched) {
          if (!existingId) patch.networkId = matched.id;
          if (!data.networkCode && matched.code) patch.networkCode = matched.code;
          if (!data.networkName && matched.name) patch.networkName = matched.name;
          if (Object.keys(patch).some((key) => ["networkId", "networkCode", "networkName"].includes(key))) {
            normalizedNetworkFields += 1;
          }
        } else if (!existingId || !data.networkCode || !data.networkName) {
          unresolvedNetworkPlans += 1;
        }
      }

      if (Object.keys(patch).length) updates.push({ ref: document.ref, patch });
    }
    summary.push({ collection: collectionName, documents: documents.length, missingOrder, normalizedNetworkFields, unresolvedNetworkPlans });
  }

  console.log(JSON.stringify({
    mode: APPLY ? "APPLY" : "DRY RUN",
    pageSize: PAGE_SIZE,
    summary,
    documentsToUpdate: updates.length,
  }, null, 2));

  if (!APPLY) {
    console.log("No data was changed. Review this report, then rerun with --apply to write the missing fields.");
    return;
  }

  for (let index = 0; index < updates.length; index += 450) {
    const batch = db.batch();
    for (const update of updates.slice(index, index + 450)) {
      batch.update(update.ref, { ...update.patch, catalogueNormalizedAt: new Date().toISOString() });
    }
    await batch.commit();
  }
  console.log(`Catalogue normalization completed: ${updates.length} documents updated.`);
}

main().catch((error) => {
  console.error("Catalogue normalization failed:", error?.message || error);
  process.exitCode = 1;
});

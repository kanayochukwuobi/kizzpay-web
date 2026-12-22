import "dotenv/config";
import { FieldPath, getFirestore } from "firebase-admin/firestore";
import { getFirebaseAdminApp } from "../src/firebaseAdmin.js";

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
  return { byId, byCode };
}

async function normalizeCollection(db, collectionName, orderField, lookups) {
  let maximumOrder = 0;
  let documents = 0;
  for await (const page of readPages(db, collectionName)) {
    for (const doc of page) {
      documents += 1;
      const value = doc.data()[orderField];
      if (Number.isFinite(value) && value >= 0) maximumOrder = Math.max(maximumOrder, value);
    }
  }

  let nextOrder = maximumOrder;
  let missingOrder = 0;
  let normalizedNetworkFields = 0;
  let unresolvedNetworkPlans = 0;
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
      if (!Number.isFinite(currentOrder) || currentOrder < 0) {
        nextOrder += 1;
        patch[orderField] = nextOrder;
        missingOrder += 1;
      }

      if (collectionName === "dataPlans") {
        const existingId = typeof data.networkId === "string" ? data.networkId.trim() : "";
        const existingCode = String(data.networkCode || data.code || "").trim().toUpperCase();
        const matched = existingId
          ? lookups.byId.get(existingId)
          : (existingCode && lookups.byCode.get(existingCode));
        if (matched) {
          if (!existingId) patch.networkId = matched.id;
          if (!data.networkCode && matched.code) patch.networkCode = matched.code;
          if (!data.networkName && matched.name) patch.networkName = matched.name;
          if (["networkId", "networkCode", "networkName"].some((key) => key in patch)) {
            normalizedNetworkFields += 1;
          }
        } else if (!existingId || !data.networkCode || !data.networkName) {
          unresolvedNetworkPlans += 1;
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
  return { collection: collectionName, documents, missingOrder, normalizedNetworkFields, unresolvedNetworkPlans, updatedDocuments };
}

async function main() {
  const db = getFirestore(getFirebaseAdminApp());
  const lookups = await buildNetworkLookups(db);
  const summary = [];
  for (const [collectionName, orderField] of ORDER_FIELDS) {
    summary.push(await normalizeCollection(db, collectionName, orderField, lookups));
  }
  const documentsToUpdate = summary.reduce((total, item) => total + item.updatedDocuments, 0);
  console.log(JSON.stringify({
    mode: APPLY ? "APPLY" : "DRY RUN",
    pageSize: PAGE_SIZE,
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

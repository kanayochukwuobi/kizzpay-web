import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const configPath = resolve(process.cwd(), "firestore.indexes.json");
const config = JSON.parse(readFileSync(configPath, "utf8"));
const overrides = config.fieldOverrides;

if (!Array.isArray(overrides)) {
  throw new Error("firestore.indexes.json must define a fieldOverrides array.");
}

const outboxPolicies = overrides.filter((item) =>
  item?.collectionGroup === "adminAuditOutbox" && item?.fieldPath === "expiresAt"
);
if (outboxPolicies.length !== 1) {
  throw new Error("Exactly one adminAuditOutbox.expiresAt field override is required.");
}

const [outboxPolicy] = outboxPolicies;
if (outboxPolicy.ttl !== true) {
  throw new Error("adminAuditOutbox.expiresAt must have TTL enabled in the deployable index configuration.");
}
if (!Array.isArray(outboxPolicy.indexes) || outboxPolicy.indexes.length !== 0) {
  throw new Error("adminAuditOutbox.expiresAt must remain exempt from single-field indexing.");
}

const securityEventExpiry = overrides.find((item) =>
  item?.collectionGroup === "securityEvents" && item?.fieldPath === "expiresAt"
);
if (securityEventExpiry?.ttl === true) {
  throw new Error("This change must not enable TTL for securityEvents.");
}

const duplicateOverrides = new Set();
for (const item of overrides) {
  const key = String(item?.collectionGroup || "") + "/" + String(item?.fieldPath || "");
  if (duplicateOverrides.has(key)) {
    throw new Error("Duplicate Firestore field override: " + key);
  }
  duplicateOverrides.add(key);
}

const reversalCaseIndexes = config.indexes.filter((item) =>
  item?.collectionGroup === "withdrawalReversalCases"
  && item?.queryScope === "COLLECTION"
  && JSON.stringify(item.fields) === JSON.stringify([
    { fieldPath: "status", order: "ASCENDING" },
    { fieldPath: "createdAt", order: "DESCENDING" },
    { fieldPath: "__name__", order: "DESCENDING" },
  ])
);
if (reversalCaseIndexes.length !== 1) {
  throw new Error("Exactly one bounded status/createdAt index is required for the withdrawal reversal review queue.");
}

const refundHistoryIndexes = config.indexes.filter((item) =>
  item?.collectionGroup === "walletPaymentRefunds"
  && item?.queryScope === "COLLECTION"
  && JSON.stringify(item.fields) === JSON.stringify([
    { fieldPath: "paymentId", order: "ASCENDING" },
    { fieldPath: "providerUpdatedAt", order: "DESCENDING" },
    { fieldPath: "__name__", order: "DESCENDING" },
  ])
);
if (refundHistoryIndexes.length !== 1) {
  throw new Error("Exactly one bounded paymentId/providerUpdatedAt index is required for the read-only refund history page.");
}

const refundAccessExpiryPolicies = overrides.filter((item) =>
  item?.collectionGroup === "refundHistoryAccessEvents" && item?.fieldPath === "expiresAt"
);
if (refundAccessExpiryPolicies.length !== 1
  || refundAccessExpiryPolicies[0].ttl !== true
  || !Array.isArray(refundAccessExpiryPolicies[0].indexes)
  || refundAccessExpiryPolicies[0].indexes.length !== 0) {
  throw new Error("Exactly one 90-day refundHistoryAccessEvents.expiresAt TTL field override is required with single-field indexes disabled.");
}

const refundAccessIndexes = config.indexes.filter((item) =>
  item?.collectionGroup === "refundHistoryAccessEvents"
  && item?.queryScope === "COLLECTION"
  && JSON.stringify(item.fields) === JSON.stringify([
    { fieldPath: "occurredAt", order: "DESCENDING" },
    { fieldPath: "__name__", order: "DESCENDING" },
  ])
);
if (refundAccessIndexes.length !== 1) {
  throw new Error("Exactly one occurredAt/document-ID index is required for the refund-history access audit.");
}

const adminReadExpiry = overrides.filter((item) => item?.collectionGroup === "adminReadAccessEvents" && item?.fieldPath === "expiresAt");
if (adminReadExpiry.length !== 1 || adminReadExpiry[0].ttl !== true || !Array.isArray(adminReadExpiry[0].indexes) || adminReadExpiry[0].indexes.length !== 0) {
  throw new Error("Exactly one adminReadAccessEvents.expiresAt TTL field override is required with single-field indexes disabled.");
}
const adminReadIndexes = config.indexes.filter((item) => item?.collectionGroup === "adminReadAccessEvents"
  && item?.queryScope === "COLLECTION"
  && JSON.stringify(item.fields) === JSON.stringify([
    { fieldPath: "occurredAt", order: "DESCENDING" }, { fieldPath: "__name__", order: "DESCENDING" },
  ]));
if (adminReadIndexes.length !== 1) throw new Error("Exactly one occurredAt/document-ID index is required for the administrator read access audit.");
process.stdout.write("Firestore retention and administrator read access audit configuration is valid.\\n");

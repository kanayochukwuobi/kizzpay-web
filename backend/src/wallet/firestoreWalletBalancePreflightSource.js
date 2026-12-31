import { FieldPath, Timestamp } from "firebase-admin/firestore";
import { collectWalletBalancePreflightSnapshot } from "./walletBalancePreflightCollector.js";
import { validateWalletPreflightReadTime } from "./walletPreflightReadTime.js";
import { containsLegacyWalletField } from "./legacyWalletFieldDetector.js";

// Financial documents are projected to only the fields consumed by the analyzer.
// User documents still require a full Firestore read for the recursive detector,
// but only its boolean verdict is retained in the reconciliation snapshot.
export const WALLET_PREFLIGHT_FIELD_PROJECTIONS = Object.freeze({
  walletLedger: Object.freeze(["ownerUid", "idempotencyKey", "transaction", "fingerprint", "postedAt"]),
  walletAccounts: Object.freeze(["ownerUid", "walletType", "currency", "balanceMinor", "reservedMinor"]),
  walletPayments: Object.freeze([
    "ownerUid", "reference", "amountMinor", "currency", "createdAt", "status",
    "ledgerId", "idempotencyRequestId", "refundStatus", "refundAmountMinor",
    "refundReference", "refundCurrency", "refundDomain", "refundUpdatedAt",
    "refundProcessedAt", "refundSettlementRequired",
  ]),
  walletFundingRequests: Object.freeze([
    "ownerUid", "reference", "amountMinor", "currency", "createdAt", "status",
  ]),
  withdrawalRequests: Object.freeze([
    "ownerUid", "reference", "currency", "amountMinor", "feeMinor",
    "transferAmountMinor", "createdAt", "status", "ledgerId",
  ]),
  walletBalanceMigrations: Object.freeze([
    "ownerUid", "status", "version", "ledgerRecords", "completedAt",
    "updatedAt", "startedAt",
  ]),
});

function projectDocumentData(data, selectedFields) {
  if (!selectedFields || !data || typeof data !== "object" || Array.isArray(data)) return data;
  return Object.fromEntries(selectedFields
    .filter((field) => Object.hasOwn(data, field))
    .map((field) => [field, data[field]]));
}

function normalizeDocument(document, collection, selectedFields) {
  const data = document.data();
  if (collection === "users") {
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw fail("PREFLIGHT_DOCUMENT_INVALID", "A user profile document could not be inspected safely.");
    }
    return {
      id: document.id,
      data: {},
      legacyWalletFieldDetected: containsLegacyWalletField(data),
    };
  }
  return {
    id: document.id,
    data: projectDocumentData(data, selectedFields),
  };
}

function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function timestampToRfc3339(value) {
  const seconds = Number(value?.seconds);
  const nanoseconds = Number(value?.nanoseconds);
  if (!Number.isSafeInteger(seconds) || !Number.isInteger(nanoseconds)
    || nanoseconds < 0 || nanoseconds >= 1_000_000_000) {
    throw fail("PREFLIGHT_READ_TIME_UNAVAILABLE", "Firestore did not return a valid snapshot timestamp.");
  }
  const date = new Date(seconds * 1000);
  if (!Number.isFinite(date.getTime())) {
    throw fail("PREFLIGHT_READ_TIME_UNAVAILABLE", "Firestore returned an out-of-range snapshot timestamp.");
  }
  return date.toISOString().slice(0, 19) + "." + String(nanoseconds).padStart(9, "0") + "Z";
}

/**
 * Runs the paged snapshot collector inside one Firestore Admin read-only
 * transaction at a caller-selected readTime. The transaction is never given
 * write operations by this adapter.
 *
 * This is intentionally separate from backend/scripts/backfillWalletBalances.js.
 * It does not import, invoke, or share code with the balance-writing backfill.
 */
export async function collectFirestoreWalletBalancePreflightSnapshot({
  db,
  readTime,
  snapshotMode = "recent",
  pitrEnabled = false,
  earliestVersionTime,
  validationNowMs = Date.now(),
  pageSize,
  maxDocuments,
  maxSerializedBytes,
  maxPagesPerCollection,
  maxTotalPages,
  maxDurationMs,
  clock = () => new Date().toISOString(),
} = {}) {
  if (!db || typeof db.collection !== "function" || typeof db.runTransaction !== "function") {
    throw fail("PREFLIGHT_CONFIGURATION_INVALID", "A Firestore Admin database is required.");
  }

  const validatedTime = validateWalletPreflightReadTime({
    readTime,
    mode: snapshotMode,
    pitrEnabled,
    earliestVersionTime,
    nowMs: validationNowMs,
  });
  const readTimestamp = new Timestamp(validatedTime.seconds, validatedTime.nanoseconds);
  const canonicalReadTime = validatedTime.canonicalReadTime;

  return db.runTransaction(async (transaction) => {
    const readPage = async ({ collection, pageSize: requestedPageSize, cursor }) => {
      const collectionRef = db.collection(collection);
      const selectedFields = WALLET_PREFLIGHT_FIELD_PROJECTIONS[collection];
      let query = collectionRef.orderBy(FieldPath.documentId(), "asc");
      if (selectedFields) query = query.select(...selectedFields);
      query = query.limit(requestedPageSize + 1);
      if (cursor !== null) {
        query = query.startAfter(cursor);
      }

      const snapshot = await transaction.get(query);
      const hasMore = snapshot.docs.length > requestedPageSize;
      const pageDocs = hasMore
        ? snapshot.docs.slice(0, requestedPageSize)
        : snapshot.docs;
      return {
        documents: pageDocs.map((document) =>
          normalizeDocument(document, collection, selectedFields)),
        hasMore,
        nextCursor: hasMore && pageDocs.length
          ? pageDocs[pageDocs.length - 1].id : null,
        readTime: timestampToRfc3339(snapshot.readTime),
      };
    };

    return collectWalletBalancePreflightSnapshot({
      readPage,
      readTime: canonicalReadTime,
      pageSize,
      maxDocuments,
      maxSerializedBytes,
      maxPagesPerCollection,
      maxTotalPages,
      maxDurationMs,
      now: clock,
    });
  }, {
    readOnly: true,
    readTime: readTimestamp,
  });
}

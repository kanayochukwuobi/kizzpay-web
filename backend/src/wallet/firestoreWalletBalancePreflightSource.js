import { FieldPath, Timestamp } from "firebase-admin/firestore";
import { collectWalletBalancePreflightSnapshot } from "./walletBalancePreflightCollector.js";

function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function parseReadTime(value) {
  if (typeof value !== "string") {
    throw fail("PREFLIGHT_READ_TIME_REQUIRED", "A Firestore RFC 3339 read time is required.");
  }
  const match = value.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/);
  if (!match) {
    throw fail("PREFLIGHT_READ_TIME_INVALID", "The Firestore read time must be an RFC 3339 timestamp.");
  }
  const milliseconds = Date.parse(match[1] + match[3]);
  if (!Number.isFinite(milliseconds)) {
    throw fail("PREFLIGHT_READ_TIME_INVALID", "The Firestore read time is invalid.");
  }
  const seconds = Math.floor(milliseconds / 1000);
  const nanoseconds = Number((match[2] || "").padEnd(9, "0"));
  if (nanoseconds % 1_000 !== 0) {
    throw fail("PREFLIGHT_READ_TIME_INVALID", "The Firestore read time must have microsecond or coarser precision.");
  }
  return new Timestamp(seconds, nanoseconds);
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
  pageSize,
  maxDocuments,
  maxSerializedBytes,
  maxPagesPerCollection,
  maxTotalPages,
  now,
} = {}) {
  if (!db || typeof db.collection !== "function" || typeof db.runTransaction !== "function") {
    throw fail("PREFLIGHT_CONFIGURATION_INVALID", "A Firestore Admin database is required.");
  }

  const readTimestamp = parseReadTime(readTime);
  const canonicalReadTime = timestampToRfc3339(readTimestamp);

  return db.runTransaction(async (transaction) => {
    const readPage = async ({ collection, pageSize: requestedPageSize, cursor }) => {
      const collectionRef = db.collection(collection);
      let query = collectionRef
        .orderBy(FieldPath.documentId(), "asc")
        .limit(requestedPageSize + 1);
      if (cursor !== null) {
        query = query.startAfter(collectionRef.doc(cursor));
      }

      const snapshot = await transaction.get(query);
      const hasMore = snapshot.docs.length > requestedPageSize;
      const pageDocs = hasMore
        ? snapshot.docs.slice(0, requestedPageSize)
        : snapshot.docs;
      return {
        documents: pageDocs.map((document) => ({
          id: document.id,
          data: document.data(),
        })),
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
      now,
    });
  }, {
    readOnly: true,
    readTime: readTimestamp,
  });
}

import { performance } from "node:perf_hooks";

const COLLECTIONS = Object.freeze([
  "users",
  "walletLedger",
  "walletAccounts",
  "walletPayments",
  "walletFundingRequests",
  "withdrawalRequests",
  "walletBalanceMigrations",
]);

const DEFAULT_PAGE_SIZE = 200;
const MAX_PAGE_SIZE = 200;
const DEFAULT_MAX_DOCUMENTS = 25_000;
const DEFAULT_MAX_SERIALIZED_BYTES = 6 * 1024 * 1024;
const DEFAULT_MAX_PAGES_PER_COLLECTION = 250;
const DEFAULT_MAX_TOTAL_PAGES = 300;
const DEFAULT_MAX_DURATION_MS = 210_000;
const MAX_DOCUMENTS = 50_000;
const MAX_SERIALIZED_BYTES = 8 * 1024 * 1024;
const MAX_PAGES_PER_COLLECTION = 250;
const MAX_TOTAL_PAGES = 300;
const MAX_DURATION_MS = 240_000;

function fail(code, collection, message) {
  const error = new Error(message);
  error.code = code;
  if (collection) error.collection = collection;
  return error;
}

function validatePositiveInteger(value, field, maximum) {
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) {
    throw fail("PREFLIGHT_CONFIGURATION_INVALID", null, field + " is outside its supported bounds.");
  }
}

function serializedSize(document, collection) {
  let serialized;
  try {
    serialized = JSON.stringify({
      id: document.id,
      data: document.data,
      ...(document.legacyWalletFieldDetected === undefined
        ? {} : { legacyWalletFieldDetected: document.legacyWalletFieldDetected }),
    });
  } catch {
    throw fail("PREFLIGHT_DOCUMENT_NOT_SERIALIZABLE", collection, "A document could not be safely measured.");
  }
  if (typeof serialized !== "string") {
    throw fail("PREFLIGHT_DOCUMENT_NOT_SERIALIZABLE", collection, "A document could not be safely measured.");
  }
  return Buffer.byteLength(serialized, "utf8");
}

/**
 * Collects a bounded in-memory snapshot from an injected read-only page adapter.
 *
 * The adapter contract is deliberately narrow:
 *   readPage({ collection, pageSize, cursor, readTime })
 *     -> { documents: [{ id, data }], hasMore, nextCursor, readTime }
 *
 * The adapter MUST read every page at the exact supplied Firestore readTime,
 * order by document name ascending, and use a stable document-name cursor.
 * This module never creates a Firestore client and has no write API.
 *
 * Any page error, missing page, cursor loop, read-time mismatch, duplicate
 * document ID, or configured bound breach rejects the entire collection pass.
 * A partial snapshot is never returned as complete.
 */
export async function collectWalletBalancePreflightSnapshot({
  readPage,
  readTime,
  pageSize = DEFAULT_PAGE_SIZE,
  maxDocuments = DEFAULT_MAX_DOCUMENTS,
  maxSerializedBytes = DEFAULT_MAX_SERIALIZED_BYTES,
  maxPagesPerCollection = DEFAULT_MAX_PAGES_PER_COLLECTION,
  maxTotalPages = DEFAULT_MAX_TOTAL_PAGES,
  maxDurationMs = DEFAULT_MAX_DURATION_MS,
  now = () => new Date().toISOString(),
  monotonicNow = () => performance.now(),
} = {}) {
  if (typeof readPage !== "function") {
    throw fail("PREFLIGHT_CONFIGURATION_INVALID", null, "A read-only page adapter is required.");
  }
  if (typeof readTime !== "string" || !readTime.trim() || !Number.isFinite(Date.parse(readTime))) {
    throw fail("PREFLIGHT_READ_TIME_REQUIRED", null, "A fixed Firestore read time is required.");
  }
  validatePositiveInteger(pageSize, "pageSize", MAX_PAGE_SIZE);
  validatePositiveInteger(maxDocuments, "maxDocuments", MAX_DOCUMENTS);
  validatePositiveInteger(maxSerializedBytes, "maxSerializedBytes", MAX_SERIALIZED_BYTES);
  validatePositiveInteger(maxPagesPerCollection, "maxPagesPerCollection", MAX_PAGES_PER_COLLECTION);
  validatePositiveInteger(maxTotalPages, "maxTotalPages", MAX_TOTAL_PAGES);
  validatePositiveInteger(maxDurationMs, "maxDurationMs", MAX_DURATION_MS);
  if (typeof now !== "function" || typeof monotonicNow !== "function") {
    throw fail("PREFLIGHT_CONFIGURATION_INVALID", null, "Valid wall-clock and monotonic clock functions are required.");
  }

  const startedAt = now();
  const startedAtMs = typeof startedAt === "string" ? Date.parse(startedAt) : NaN;
  const startedAtMonotonic = monotonicNow();
  if (!Number.isFinite(startedAtMs) || !Number.isFinite(startedAtMonotonic)) {
    throw fail("PREFLIGHT_CONFIGURATION_INVALID", null, "The collector clocks did not return valid timestamps.");
  }
  const assertWithinDuration = () => {
    const elapsedMs = monotonicNow() - startedAtMonotonic;
    if (!Number.isFinite(elapsedMs) || elapsedMs < 0) {
      throw fail("PREFLIGHT_CONFIGURATION_INVALID", null, "The monotonic collector clock returned an invalid duration.");
    }
    if (elapsedMs > maxDurationMs) {
      throw fail("PREFLIGHT_TIME_LIMIT_EXCEEDED", null, "The snapshot exceeded its configured collection time limit.");
    }
  };
  const collections = {};
  let totalDocuments = 0;
  let totalSerializedBytes = 0;
  let totalPages = 0;

  for (const collection of COLLECTIONS) {
    const documents = [];
    const documentIds = new Set();
    const cursors = new Set();
    let cursor = null;
    let lastDocumentId = null;
    let pageCount = 0;

    while (true) {
      assertWithinDuration();
      pageCount += 1;
      totalPages += 1;
      if (totalPages > maxTotalPages) {
        throw fail("PREFLIGHT_TOTAL_PAGE_LIMIT_EXCEEDED", collection, "The snapshot exceeded its configured total page limit.");
      }
      if (pageCount > maxPagesPerCollection) {
        throw fail("PREFLIGHT_PAGE_LIMIT_EXCEEDED", collection, "The collection exceeded its configured page limit.");
      }

      let page;
      try {
        page = await readPage({ collection, pageSize, cursor, readTime });
      } catch (error) {
        if (error?.code === "PREFLIGHT_TIME_LIMIT_EXCEEDED") throw error;
        throw fail("PREFLIGHT_READ_FAILED", collection, "A collection page could not be read at the requested snapshot time.");
      }
      assertWithinDuration();

      if (!page || !Array.isArray(page.documents) || typeof page.hasMore !== "boolean"
        || page.readTime !== readTime
        || (page.hasMore && (typeof page.nextCursor !== "string" || !page.nextCursor))
        || (!page.hasMore && page.nextCursor != null)) {
        throw fail("PREFLIGHT_PAGE_INVALID", collection, "The page response did not prove a complete consistent read.");
      }
      if (page.documents.length > pageSize || page.documents.length === 0 && (page.hasMore || cursor !== null)) {
        throw fail("PREFLIGHT_PAGE_INVALID", collection, "The page size or continuation state is inconsistent.");
      }

      for (const document of page.documents) {
        if (!document || typeof document.id !== "string" || !document.id
          || !document.data || typeof document.data !== "object" || Array.isArray(document.data)
          || (Object.hasOwn(document, "legacyWalletFieldDetected")
            && typeof document.legacyWalletFieldDetected !== "boolean")) {
          throw fail("PREFLIGHT_DOCUMENT_INVALID", collection, "A document in the collection page is malformed.");
        }
        if (documentIds.has(document.id)) {
          throw fail("PREFLIGHT_DUPLICATE_DOCUMENT", collection, "A document appeared more than once during pagination.");
        }
        if (lastDocumentId !== null
          && Buffer.compare(Buffer.from(document.id, "utf8"), Buffer.from(lastDocumentId, "utf8")) <= 0) {
          throw fail("PREFLIGHT_DOCUMENT_ORDER_INVALID", collection, "Documents were not returned in strict document-name order.");
        }
        documentIds.add(document.id);
        lastDocumentId = document.id;

        const bytes = serializedSize(document, collection);
        totalDocuments += 1;
        totalSerializedBytes += bytes;
        if (totalDocuments > maxDocuments) {
          throw fail("PREFLIGHT_DOCUMENT_LIMIT_EXCEEDED", collection, "The snapshot exceeded its configured document limit.");
        }
        if (totalSerializedBytes > maxSerializedBytes) {
          throw fail("PREFLIGHT_MEMORY_BUDGET_EXCEEDED", collection, "The snapshot exceeded its configured serialized-size budget.");
        }
        documents.push(document);
      }

      if (!page.hasMore) break;
      if (page.nextCursor !== lastDocumentId) {
        throw fail("PREFLIGHT_PAGE_INVALID", collection, "The continuation cursor must identify the final document in the page.");
      }
      if (cursors.has(page.nextCursor) || page.nextCursor === cursor) {
        throw fail("PREFLIGHT_CURSOR_LOOP", collection, "Pagination returned a repeated continuation cursor.");
      }
      cursors.add(page.nextCursor);
      cursor = page.nextCursor;
    }

    collections[collection] = Object.freeze({
      complete: true,
      documents: Object.freeze(documents),
      documentCount: documents.length,
      pageCount,
    });
  }

  const completedAt = now();
  const completedAtMs = typeof completedAt === "string" ? Date.parse(completedAt) : NaN;
  if (!Number.isFinite(completedAtMs)) {
    throw fail("PREFLIGHT_CONFIGURATION_INVALID", null, "The collector clock did not return a valid timestamp.");
  }
  assertWithinDuration();

  return Object.freeze({
    complete: true,
    readOnly: true,
    snapshotTime: readTime,
    startedAt,
    completedAt,
    totals: Object.freeze({
      collections: COLLECTIONS.length,
      documents: totalDocuments,
      serializedBytes: totalSerializedBytes,
      pages: totalPages,
    }),
    collections: Object.freeze(collections),
  });
}

export const WALLET_PREFLIGHT_COLLECTIONS = COLLECTIONS;

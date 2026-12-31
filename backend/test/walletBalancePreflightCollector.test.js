import assert from "node:assert/strict";
import test from "node:test";
import {
  collectWalletBalancePreflightSnapshot,
  WALLET_PREFLIGHT_COLLECTIONS,
} from "../src/wallet/walletBalancePreflightCollector.js";

const READ_TIME = "2026-12-29T10:00:00.000Z";

function sourceRows(overrides = {}) {
  return Object.fromEntries(WALLET_PREFLIGHT_COLLECTIONS.map((name) => [
    name,
    overrides[name] || [{ id: name + "-one", data: { ownerUid: "owner-a" } }],
  ]));
}

function pagedAdapter(rowsByCollection, calls = []) {
  return async ({ collection, pageSize, cursor, readTime }) => {
    calls.push({ collection, pageSize, cursor, readTime });
    const rows = rowsByCollection[collection];
    const cursorIndex = cursor === null ? -1 : rows.findIndex((document) => document.id === cursor);
    if (cursor !== null && cursorIndex < 0) throw new Error("Unknown page cursor.");
    const offset = cursorIndex + 1;
    const documents = rows.slice(offset, offset + pageSize);
    const hasMore = offset + documents.length < rows.length;
    return {
      documents,
      hasMore,
      nextCursor: hasMore ? documents[documents.length - 1].id : null,
      readTime,
    };
  };
}

test("collects every required collection across bounded pages at one fixed read time", async () => {
  const rows = sourceRows({
    walletLedger: [
      { id: "ledger-one", data: { ownerUid: "owner-a", value: 1 } },
      { id: "ledger-three", data: { ownerUid: "owner-a", value: 3 } },
      { id: "ledger-two", data: { ownerUid: "owner-a", value: 2 } },
    ],
  });
  const calls = [];
  const snapshot = await collectWalletBalancePreflightSnapshot({
    readPage: pagedAdapter(rows, calls),
    readTime: READ_TIME,
    pageSize: 2,
    now: () => READ_TIME,
  });

  assert.equal(snapshot.complete, true);
  assert.equal(snapshot.readOnly, true);
  assert.equal(snapshot.snapshotTime, READ_TIME);
  assert.equal(snapshot.totals.collections, 7);
  assert.equal(snapshot.totals.documents, 9);
  assert.equal(snapshot.collections.walletLedger.pageCount, 2);
  assert.equal(snapshot.collections.walletLedger.documents.length, 3);
  assert.equal(calls.every((call) => call.readTime === READ_TIME), true);
  assert.equal(new Set(calls.map((call) => call.collection)).size, 7);
});

test("does not accept a page that was read at a different snapshot time", async () => {
  const rows = sourceRows();
  await assert.rejects(
    () => collectWalletBalancePreflightSnapshot({
      readPage: async (args) => ({
        documents: rows[args.collection],
        hasMore: false,
        nextCursor: null,
        readTime: "2026-12-29T10:00:01.000Z",
      }),
      readTime: READ_TIME,
    }),
    (error) => error.code === "PREFLIGHT_PAGE_INVALID" && error.collection === "users",
  );
});

test("fails closed when a collection page cannot be read", async () => {
  await assert.rejects(
    () => collectWalletBalancePreflightSnapshot({
      readPage: async () => { throw new Error("Firestore unavailable"); },
      readTime: READ_TIME,
    }),
    (error) => error.code === "PREFLIGHT_READ_FAILED" && error.collection === "users",
  );
});

test("requires the continuation cursor to identify the final document in each page", async () => {
  await assert.rejects(
    () => collectWalletBalancePreflightSnapshot({
      readPage: async ({ readTime }) => ({
        documents: [{ id: "page-one", data: { ownerUid: "owner-a" } }],
        hasMore: true,
        nextCursor: "not-the-final-document",
        readTime,
      }),
      readTime: READ_TIME,
      pageSize: 1,
    }),
    (error) => error.code === "PREFLIGHT_PAGE_INVALID" && error.collection === "users",
  );
});

test("rejects duplicate document IDs returned across pages", async () => {
  let pageNumber = 0;
  await assert.rejects(
    () => collectWalletBalancePreflightSnapshot({
      readPage: async ({ readTime }) => {
        pageNumber += 1;
        return {
          documents: [{ id: "duplicate-id", data: { ownerUid: "owner-a" } }],
          hasMore: pageNumber === 1,
          nextCursor: pageNumber === 1 ? "duplicate-id" : null,
          readTime,
        };
      },
      readTime: READ_TIME,
      pageSize: 1,
    }),
    (error) => error.code === "PREFLIGHT_DUPLICATE_DOCUMENT",
  );
});

test("rejects a continuation that yields an empty page", async () => {
  let pageNumber = 0;
  await assert.rejects(
    () => collectWalletBalancePreflightSnapshot({
      readPage: async ({ readTime }) => {
        pageNumber += 1;
        return {
          documents: pageNumber === 1 ? [{ id: "first", data: { ownerUid: "owner-a" } }] : [],
          hasMore: pageNumber === 1,
          nextCursor: pageNumber === 1 ? "next" : null,
          readTime,
        };
      },
      readTime: READ_TIME,
      pageSize: 1,
    }),
    (error) => error.code === "PREFLIGHT_PAGE_INVALID",
  );
});

test("rejects a page larger than the configured page size", async () => {
  const rows = sourceRows({
    users: [
      { id: "owner-a", data: { uid: "owner-a" } },
      { id: "owner-b", data: { uid: "owner-b" } },
    ],
  });
  await assert.rejects(
    () => collectWalletBalancePreflightSnapshot({
      readPage: async ({ readTime }) => ({
        documents: rows.users,
        hasMore: false,
        nextCursor: null,
        readTime,
      }),
      readTime: READ_TIME,
      pageSize: 1,
    }),
    (error) => error.code === "PREFLIGHT_PAGE_INVALID",
  );
});

test("rejects the whole snapshot when the document-count budget is exceeded", async () => {
  const rows = sourceRows();
  await assert.rejects(
    () => collectWalletBalancePreflightSnapshot({
      readPage: pagedAdapter(rows),
      readTime: READ_TIME,
      maxDocuments: 6,
    }),
    (error) => error.code === "PREFLIGHT_DOCUMENT_LIMIT_EXCEEDED",
  );
});

test("rejects the whole snapshot when serialized-size budget is exceeded", async () => {
  const rows = sourceRows({
    walletLedger: [{ id: "ledger-large", data: { ownerUid: "owner-a", text: "x".repeat(2048) } }],
  });
  await assert.rejects(
    () => collectWalletBalancePreflightSnapshot({
      readPage: pagedAdapter(rows),
      readTime: READ_TIME,
      maxSerializedBytes: 1024,
    }),
    (error) => error.code === "PREFLIGHT_MEMORY_BUDGET_EXCEEDED"
      && error.collection === "walletLedger",
  );
});

test("requires a valid fixed read time and explicit read-only adapter", async () => {
  await assert.rejects(
    () => collectWalletBalancePreflightSnapshot({ readTime: READ_TIME }),
    (error) => error.code === "PREFLIGHT_CONFIGURATION_INVALID",
  );
  await assert.rejects(
    () => collectWalletBalancePreflightSnapshot({ readPage: async () => ({}), readTime: "not-a-time" }),
    (error) => error.code === "PREFLIGHT_READ_TIME_REQUIRED",
  );
});

test("rejects a snapshot that exceeds the total page budget across collections", async () => {
  const rows = sourceRows(Object.fromEntries(WALLET_PREFLIGHT_COLLECTIONS.map((name) => [
    name,
    [
      { id: name + "-a", data: { ownerUid: "owner-a" } },
      { id: name + "-b", data: { ownerUid: "owner-a" } },
    ],
  ])));
  await assert.rejects(
    () => collectWalletBalancePreflightSnapshot({
      readPage: pagedAdapter(rows),
      readTime: READ_TIME,
      pageSize: 1,
      maxTotalPages: 7,
    }),
    (error) => error.code === "PREFLIGHT_TOTAL_PAGE_LIMIT_EXCEEDED",
  );
});

test("aborts when the snapshot exceeds its configured wall-clock budget", async () => {
  const rows = sourceRows();
  const baseTime = Date.parse(READ_TIME);
  let clockCalls = 0;
  let monotonicCalls = 0;
  let pageCalls = 0;
  await assert.rejects(
    () => collectWalletBalancePreflightSnapshot({
      readPage: async ({ collection, readTime }) => {
        pageCalls += 1;
        return {
          documents: rows[collection],
          hasMore: false,
          nextCursor: null,
          readTime,
        };
      },
      readTime: READ_TIME,
      maxDurationMs: 10,
      now: () => new Date(baseTime + clockCalls++ * 20).toISOString(),
      monotonicNow: () => monotonicCalls++ * 20,
    }),
    (error) => error.code === "PREFLIGHT_TIME_LIMIT_EXCEEDED",
  );
  assert.equal(pageCalls, 0);
});

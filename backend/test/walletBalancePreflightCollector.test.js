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
    const offset = cursor === null ? 0 : Number(cursor);
    const documents = rows.slice(offset, offset + pageSize);
    const nextOffset = offset + documents.length;
    const hasMore = nextOffset < rows.length;
    return {
      documents,
      hasMore,
      nextCursor: hasMore ? String(nextOffset) : null,
      readTime,
    };
  };
}

test("collects every required collection across bounded pages at one fixed read time", async () => {
  const rows = sourceRows({
    walletLedger: [
      { id: "ledger-one", data: { ownerUid: "owner-a", value: 1 } },
      { id: "ledger-two", data: { ownerUid: "owner-a", value: 2 } },
      { id: "ledger-three", data: { ownerUid: "owner-a", value: 3 } },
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

test("rejects repeated continuation cursors instead of looping", async () => {
  let pageNumber = 0;
  await assert.rejects(
    () => collectWalletBalancePreflightSnapshot({
      readPage: async ({ readTime }) => {
        pageNumber += 1;
        return {
          documents: [{ id: "page-" + pageNumber, data: { ownerUid: "owner-a" } }],
          hasMore: true,
          nextCursor: "repeated-cursor",
          readTime,
        };
      },
      readTime: READ_TIME,
      pageSize: 1,
    }),
    (error) => error.code === "PREFLIGHT_CURSOR_LOOP" && error.collection === "users",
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
          nextCursor: pageNumber === 1 ? "next" : null,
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

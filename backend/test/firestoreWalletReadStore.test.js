import test from "node:test";
import assert from "node:assert/strict";
import { createFirestoreWalletReadStore } from "../src/wallet/firestoreWalletReadStore.js";

function fakeDb(documents) {
  let queriedOwner;
  return {
    get queriedOwner() { return queriedOwner; },
    collection(name) {
      assert.equal(name, "walletLedger");
      return {
        doc(id) {
          const item = documents.find((document) => document.id === id);
          return {
            async get() {
              return {
                id,
                exists: Boolean(item),
                data: () => item?.data,
              };
            },
          };
        },
        where(field, operator, value) {
          assert.equal(field, "ownerUid");
          assert.equal(operator, "==");
          queriedOwner = value;
          let requestedLimit;
          const query = {
            orderBy(field, direction) {
              assert.equal(field, "postedAt");
              assert.equal(direction, "desc");
              return query;
            },
            limit(value) {
              requestedLimit = value;
              return query;
            },
            async get() {
              let selected = [...documents];
              if (requestedLimit !== undefined) {
                selected.sort((a, b) => Date.parse(b.data.postedAt) - Date.parse(a.data.postedAt));
                selected = selected.slice(0, requestedLimit);
              }
              return {
                docs: selected.map((item) => ({
                  id: item.id,
                  data: () => item.data,
                })),
              };
            },
          };
          return query;
        },
      };
    },
  };
}

test("reads ledger records using the authenticated owner UID", async () => {
  const db = fakeDb([
    { id: "one", data: { ownerUid: "customer-a", transaction: { entries: [] } } },
    { id: "two", data: { ownerUid: "customer-b", transaction: { entries: [] } } },
  ]);
  const store = createFirestoreWalletReadStore({ db });
  const records = await store.listOwnerTransactions("customer-a");
  assert.equal(db.queriedOwner, "customer-a");
  assert.deepEqual(records.map((record) => record.id), ["one"]);
});

test("rejects a missing owner UID before querying Firestore", async () => {
  const store = createFirestoreWalletReadStore({ db: fakeDb([]) });
  await assert.rejects(() => store.listOwnerTransactions(" "), /wallet owner/);
});

test("requires a Firestore database dependency", () => {
  assert.throws(() => createFirestoreWalletReadStore({ db: null }), /Firestore Admin/);
});


test("reads a single transaction directly and enforces its owner", async () => {
  const db = fakeDb([
    { id: "owned", data: { ownerUid: "customer-a", transaction: { entries: [] } } },
    { id: "private", data: { ownerUid: "customer-b", transaction: { entries: [] } } },
  ]);
  const store = createFirestoreWalletReadStore({ db });

  const owned = await store.getOwnerTransaction("customer-a", "owned");
  assert.equal(owned.id, "owned");
  assert.equal(await store.getOwnerTransaction("customer-a", "private"), null);
  assert.equal(await store.getOwnerTransaction("customer-a", "missing"), null);
});

test("rejects invalid transaction IDs before querying Firestore", async () => {
  const store = createFirestoreWalletReadStore({ db: fakeDb([]) });
  await assert.rejects(() => store.getOwnerTransaction("customer-a", "bad/id"), /ledger transaction ID/);
});


test("limits latest transaction reads at the Firestore query", async () => {
  const db = fakeDb([
    { id: "old", data: { ownerUid: "customer-a", postedAt: "2026-12-18T10:00:00.000Z", transaction: {} } },
    { id: "new", data: { ownerUid: "customer-a", postedAt: "2026-12-20T10:00:00.000Z", transaction: {} } },
    { id: "other", data: { ownerUid: "customer-b", postedAt: "2026-12-21T10:00:00.000Z", transaction: {} } },
  ]);
  const store = createFirestoreWalletReadStore({ db });
  const records = await store.listOwnerTransactions("customer-a", { limit: 1 });
  assert.deepEqual(records.map((record) => record.id), ["new"]);
});

test("rejects invalid bounded wallet history limits", async () => {
  const store = createFirestoreWalletReadStore({ db: fakeDb([]) });
  await assert.rejects(() => store.listOwnerTransactions("customer-a", { limit: 101 }), /between 1 and 100/);
});

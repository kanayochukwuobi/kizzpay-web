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
        where(field, operator, value) {
          assert.equal(field, "ownerUid");
          assert.equal(operator, "==");
          queriedOwner = value;
          return {
            async get() {
              return {
                docs: documents.map((item) => ({
                  id: item.id,
                  data: () => item.data,
                })),
              };
            },
          };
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

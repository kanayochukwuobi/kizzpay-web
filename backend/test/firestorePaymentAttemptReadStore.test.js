import test from "node:test";
import assert from "node:assert/strict";
import { createFirestorePaymentAttemptReadStore } from "../src/payments/firestorePaymentAttemptReadStore.js";

test("read-only payment attempt store queries only the authenticated owner's records", async () => {
  const calls = [];
  const expected = [{ reference: "kizzpay_0123456789abcdef0123456789abcdef", ownerUid: "customer-a" }];
  const db = {
    collection(name) {
      assert.equal(name, "walletPayments");
      return {
        where(field, operator, value) {
          calls.push(["where", field, operator, value]);
          return {
            orderBy(orderField, direction) {
              calls.push(["orderBy", orderField, direction]);
              return {
                limit(limit) {
                  calls.push(["limit", limit]);
                  return {
                    async get() {
                      return { docs: expected.map((record) => ({ data: () => record })) };
                    },
                  };
                },
              };
            },
          };
        },
      };
    },
  };

  const store = createFirestorePaymentAttemptReadStore({ db });
  assert.deepEqual(await store.listForOwner("customer-a", 5), expected);
  assert.deepEqual(calls, [
    ["where", "ownerUid", "==", "customer-a"],
    ["orderBy", "createdAt", "desc"],
    ["limit", 5],
  ]);
  assert.deepEqual(Object.keys(store), ["listForOwner"]);
});

test("read-only payment attempt store rejects invalid owner and limit values", async () => {
  const db = { collection: () => ({}) };
  const store = createFirestorePaymentAttemptReadStore({ db });
  await assert.rejects(() => store.listForOwner("", 5), TypeError);
  await assert.rejects(() => store.listForOwner("customer-a", 0), TypeError);
  await assert.rejects(() => store.listForOwner("customer-a", 101), TypeError);
});

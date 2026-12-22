import test from "node:test";
import assert from "node:assert/strict";
import { readFirestoreCollection } from "../src/firestoreCollectionReader.js";

function makeFirestore(records = []) {
  const calls = [];
  const query = {
    where(field, operator, value) {
      calls.push([field, operator, value]);
      return this;
    },
    async get() {
      return {
        docs: records.map(({ id, data }) => ({
          id,
          data: () => data,
        })),
      };
    },
  };
  return {
    calls,
    db: {
      collection(name) {
        calls.push(["collection", name]);
        return query;
      },
    },
  };
}

test("reads a collection and returns document IDs with document data", async () => {
  const { db, calls } = makeFirestore([
    { id: "mtn", data: { name: "MTN", status: "active" } },
    { id: "airtel", data: { name: "Airtel", status: "active" } },
  ]);
  const result = await readFirestoreCollection(db, "airtimeNetworks");
  assert.deepEqual(calls, [["collection", "airtimeNetworks"]]);
  assert.deepEqual(result, [
    { id: "mtn", data: { name: "MTN", status: "active" } },
    { id: "airtel", data: { name: "Airtel", status: "active" } },
  ]);
});

test("applies scoped equality filters before reading the collection", async () => {
  const { db, calls } = makeFirestore([
    { id: "gift-1", data: { service: "gift_cards", active: true } },
  ]);
  const result = await readFirestoreCollection(db, "serviceProducts", [
    ["service", "==", "gift_cards"],
  ]);
  assert.deepEqual(calls, [
    ["collection", "serviceProducts"],
    ["service", "==", "gift_cards"],
  ]);
  assert.equal(result.length, 1);
  assert.equal(result[0].id, "gift-1");
});

test("rejects malformed collection names and filters before querying", async () => {
  const { db, calls } = makeFirestore();
  await assert.rejects(
    readFirestoreCollection(db, "serviceProducts/secret"),
    /valid Firestore collection name/,
  );
  await assert.rejects(
    readFirestoreCollection(db, "serviceProducts", [["active", "=="]]),
    /Each Firestore filter/,
  );
  assert.deepEqual(calls, []);
});

test("propagates Firestore read failures to the route error handler", async () => {
  const db = {
    collection() {
      return { async get() { throw new Error("Firestore unavailable"); } };
    },
  };
  await assert.rejects(readFirestoreCollection(db, "games"), /Firestore unavailable/);
});

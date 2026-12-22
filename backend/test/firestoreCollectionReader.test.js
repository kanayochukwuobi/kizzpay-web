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


test("reads a bounded Firestore page and returns a cursor from the last included document", async () => {
  const calls = [];
  const records = [
    { id: "a", data: { sortOrder: 1 }, get: (field) => ({ sortOrder: 1 })[field] },
    { id: "b", data: { sortOrder: 2 }, get: (field) => ({ sortOrder: 2 })[field] },
    { id: "c", data: { sortOrder: 3 }, get: (field) => ({ sortOrder: 3 })[field] },
  ];
  const query = {
    where(...args) { calls.push(["where", ...args]); return this; },
    orderBy(...args) { calls.push(["orderBy", ...args.map((v) => typeof v === "string" ? v : "documentId")]); return this; },
    startAfter(...args) { calls.push(["startAfter", ...args]); return this; },
    limit(value) { calls.push(["limit", value]); return this; },
    async get() { return { docs: records.map((record) => ({ ...record, data: () => record.data })) }; },
  };
  const db = { collection(name) { calls.push(["collection", name]); return query; } };
  const { readFirestoreCollectionPage } = await import("../src/firestoreCollectionReader.js");
  const result = await readFirestoreCollectionPage(db, "dataPlans", {
    filters: [["networkId", "==", "n1"]],
    orderBy: [{ field: "sortOrder", direction: "asc" }, { field: "__name__", direction: "asc" }],
    limit: 2,
  });
  assert.deepEqual(result.documents.map((item) => item.id), ["a", "b"]);
  assert.equal(result.hasMore, true);
  assert.deepEqual(result.nextCursor, [2, "b"]);
  assert.deepEqual(calls.filter((call) => call[0] === "limit"), [["limit", 3]]);
});

test("rejects unsafe pagination parameters before querying Firestore", async () => {
  const { db, calls } = makeFirestore();
  const { readFirestoreCollectionPage } = await import("../src/firestoreCollectionReader.js");
  await assert.rejects(readFirestoreCollectionPage(db, "dataPlans", {
    orderBy: [{ field: "sortOrder" }], limit: 101,
  }), /page limit/);
  await assert.rejects(readFirestoreCollectionPage(db, "dataPlans", {
    orderBy: [{ field: "sortOrder" }, { field: "__name__" }], startAfter: [1],
  }), /cursor values/);
  assert.deepEqual(calls, []);
});


test("reads only a valid trusted Firestore document path", async () => {
  const calls = [];
  const db = {
    doc(path) {
      calls.push(path);
      return {
        async get() {
          return {
            exists: true,
            id: "dataPlanCategories",
            data: () => ({ status: "ready", version: 1 }),
          };
        },
      };
    },
  };
  const { readFirestoreDocument } = await import("../src/firestoreCollectionReader.js");
  assert.deepEqual(await readFirestoreDocument(db, "catalogueMigrationState/dataPlanCategories"), {
    id: "dataPlanCategories",
    data: { status: "ready", version: 1 },
  });
  await assert.rejects(readFirestoreDocument(db, "catalogueMigrationState/dataPlanCategories/extra"), /valid Firestore document path/);
  assert.deepEqual(calls, ["catalogueMigrationState/dataPlanCategories"]);
});

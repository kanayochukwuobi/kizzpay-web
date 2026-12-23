import test from "node:test";
import assert from "node:assert/strict";
import { createCachedCollectionReader, createCachedCollectionPageReader } from "../src/catalogueReadCache.js";

test("catalogue cache coalesces concurrent identical reads", async () => {
  let calls = 0;
  const reader = createCachedCollectionReader({
    async readCollection() {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 5));
      return [{ id: "service-a" }];
    },
  });

  const [first, second] = await Promise.all([
    reader("serviceCatalog", [["name", "==", "Airtime"]]),
    reader("serviceCatalog", [["name", "==", "Airtime"]]),
  ]);

  assert.equal(calls, 1);
  assert.deepEqual(first, [{ id: "service-a" }]);
  assert.deepEqual(second, first);
});

test("catalogue cache expires entries after its short TTL", async () => {
  let time = 1_000;
  let calls = 0;
  const reader = createCachedCollectionReader({
    async readCollection() { calls += 1; return [{ version: calls }]; },
    ttlMs: 100,
    now: () => time,
  });

  assert.deepEqual(await reader("promotions"), [{ version: 1 }]);
  time += 99;
  assert.deepEqual(await reader("promotions"), [{ version: 1 }]);
  time += 1;
  assert.deepEqual(await reader("promotions"), [{ version: 2 }]);
  assert.equal(calls, 2);
});

test("catalogue cache evicts old entries when capacity is reached", async () => {
  let calls = 0;
  const reader = createCachedCollectionReader({
    async readCollection(name) { calls += 1; return [{ name }]; },
    maxEntries: 1,
  });

  await reader("serviceCatalog");
  await reader("promotions");
  await reader("serviceCatalog");
  assert.equal(calls, 3);
});

test("catalogue cache does not retain failed reads", async () => {
  let calls = 0;
  const reader = createCachedCollectionReader({
    async readCollection() {
      calls += 1;
      if (calls === 1) throw new Error("temporary failure");
      return [{ id: "recovered" }];
    },
  });

  await assert.rejects(reader("games"), /temporary failure/);
  assert.deepEqual(await reader("games"), [{ id: "recovered" }]);
  assert.equal(calls, 2);
});

test("catalogue cache validates its configuration", () => {
  assert.throws(() => createCachedCollectionReader({ readCollection: null }), TypeError);
  assert.throws(() => createCachedCollectionReader({ readCollection() {}, ttlMs: 0 }), TypeError);
  assert.throws(() => createCachedCollectionReader({ readCollection() {}, maxEntries: 0 }), TypeError);
});


test("catalogue page cache coalesces identical bounded Firestore reads", async () => {
  let calls = 0;
  const reader = createCachedCollectionPageReader({
    async readCollectionPage(collection, options) {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 5));
      return { collection, options, documents: [], hasMore: false, nextCursor: null };
    },
  });
  const options = { filters: [["active", "==", true]], limit: 24, startAfter: [] };
  const [first, second] = await Promise.all([
    reader("promotions", options),
    reader("promotions", options),
  ]);
  assert.equal(calls, 1);
  assert.deepEqual(first, second);
});

test("catalogue page cache keeps distinct cursors and query scopes separate", async () => {
  let calls = 0;
  const reader = createCachedCollectionPageReader({
    async readCollectionPage(_collection, options) {
      calls += 1;
      return { marker: options.startAfter[0] || "first" };
    },
  });
  assert.deepEqual(await reader("dataPlans", { startAfter: [] }), { marker: "first" });
  assert.deepEqual(await reader("dataPlans", { startAfter: ["next"] }), { marker: "next" });
  assert.equal(calls, 2);
});

test("catalogue page cache does not retain failed page reads and validates limits", async () => {
  let calls = 0;
  const reader = createCachedCollectionPageReader({
    async readCollectionPage() {
      calls += 1;
      if (calls === 1) throw new Error("page read failed");
      return { documents: [] };
    },
  });
  await assert.rejects(reader("games", { limit: 10 }), /page read failed/);
  assert.deepEqual(await reader("games", { limit: 10 }), { documents: [] });
  assert.throws(() => createCachedCollectionPageReader({ readCollectionPage: null }), TypeError);
  assert.equal(calls, 2);
});

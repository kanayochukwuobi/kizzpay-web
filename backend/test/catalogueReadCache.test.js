import test from "node:test";
import assert from "node:assert/strict";
import { createCachedCollectionPageReader } from "../src/catalogueReadCache.js";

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

test("catalogue page cache expires entries after its short TTL", async () => {
  let time = 1_000;
  let calls = 0;
  const reader = createCachedCollectionPageReader({
    async readCollectionPage() { calls += 1; return { version: calls }; },
    ttlMs: 100,
    now: () => time,
  });
  assert.deepEqual(await reader("promotions", { startAfter: [] }), { version: 1 });
  time += 99;
  assert.deepEqual(await reader("promotions", { startAfter: [] }), { version: 1 });
  time += 1;
  assert.deepEqual(await reader("promotions", { startAfter: [] }), { version: 2 });
  assert.equal(calls, 2);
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

test("catalogue page cache evicts old entries when capacity is reached", async () => {
  let calls = 0;
  const reader = createCachedCollectionPageReader({
    async readCollectionPage(name) { calls += 1; return { name }; },
    maxEntries: 1,
  });
  await reader("serviceCatalog", { startAfter: [] });
  await reader("promotions", { startAfter: [] });
  await reader("serviceCatalog", { startAfter: [] });
  assert.equal(calls, 3);
});

test("catalogue page cache does not retain failed reads and validates its configuration", async () => {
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
  assert.throws(() => createCachedCollectionPageReader({ readCollectionPage() {}, ttlMs: 0 }), TypeError);
  assert.throws(() => createCachedCollectionPageReader({ readCollectionPage() {}, maxEntries: 0 }), TypeError);
  assert.equal(calls, 2);
});

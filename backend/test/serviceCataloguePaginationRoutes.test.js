import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { createServiceCataloguePaginationRouter } from "../src/serviceCataloguePaginationRoutes.js";

const SECRET = "test-only-service-catalogue-cursor-secret";
async function withApi({ readCollectionPage = async () => ({ documents: [], hasMore: false, nextCursor: null }), cursorSecret = SECRET, pageSize = 2 } = {}, run) {
  const app = express();
  app.use("/api", createServiceCataloguePaginationRouter({
    readCollectionPage, cursorSecret, customerPageSize: pageSize, adminPageSize: pageSize,
    requireFirebaseAuth: (_req, _res, next) => next(),
    requireAdmin: (_req, _res, next) => next(),
  }));
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  try { await run("http://127.0.0.1:" + address.port); }
  finally { await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
}

test("customer service catalogue is bounded, ordered and excludes disabled or malformed entries", async () => {
  let query;
  await withApi({ readCollectionPage: async (...args) => {
    query = args;
    return { documents: [
      { id: "active", data: { name: "Airtime", category: "Airtime & Data", status: "active", sortOrder: 1 } },
      { id: "disabled", data: { name: "Hidden", category: "More", status: "disabled", sortOrder: 2 } },
      { id: "bad", data: { name: "Bad category", category: "Unknown", status: "active", sortOrder: 3 } },
    ], hasMore: false, nextCursor: null };
  } }, async (base) => {
    const response = await fetch(base + "/api/services/page");
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(body.services.map((item) => item.id), ["active"]);
    assert.deepEqual(query, ["serviceCatalog", {
      filters: [["status", "in", ["active", "coming_soon"]]],
      orderBy: [
        { field: "category", direction: "asc" },
        { field: "sortOrder", direction: "asc" },
        { field: "name", direction: "asc" },
        { field: "__name__", direction: "asc" },
      ],
      limit: 2, startAfter: [],
    }]);
  });
});

test("service catalogue cursor is signed and cannot be reused outside its scope", async () => {
  await withApi({ readCollectionPage: async () => ({ documents: [], hasMore: true, nextCursor: ["Airtime & Data", 2, "Mobile Data", "service-1"] }) }, async (base) => {
    const first = await fetch(base + "/api/services/page");
    const token = (await first.json()).nextCursor;
    assert.equal(typeof token, "string");
    assert.equal((await fetch(base + "/api/services/page?cursor=" + encodeURIComponent(token))).status, 200);
    assert.equal((await fetch(base + "/api/services/page?cursor=invalid")).status, 400);
  });
});

test("admin service catalogue is bounded and includes disabled entries", async () => {
  let query;
  await withApi({ readCollectionPage: async (...args) => {
    query = args;
    return { documents: [{ id: "hidden", data: { name: "Hidden", category: "More", status: "disabled", sortOrder: 1 } },\n      { id: "malformed", data: { name: "Needs correction", category: "Legacy Group", status: "disabled", sortOrder: 2 } }], hasMore: false, nextCursor: null };
  } }, async (base) => {
    const response = await fetch(base + "/api/admin/services/page");
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.services[0].status, "disabled");\n    assert.equal(body.services[1].category, "Legacy Group");
    assert.deepEqual(query[1].filters, []);
    assert.deepEqual(query[1].orderBy, [
      { field: "sortOrder", direction: "asc" },
      { field: "name", direction: "asc" },
      { field: "__name__", direction: "asc" },
    ]);
    assert.equal(query[1].limit, 2);
  });
});

test("service catalogue pagination fails closed without a cursor secret", async () => {
  await withApi({ cursorSecret: "too-short" }, async (base) => {
    assert.equal((await fetch(base + "/api/services/page")).status, 503);
  });
});

import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { createAirtimeNetworkAdminPaginationRouter } from "../src/airtimeNetworkAdminPaginationRoutes.js";

const SECRET = "test-only-airtime-network-cursor-secret";
async function withApi({ readCollectionPage = async () => ({ documents: [], hasMore: false, nextCursor: null }), cursorSecret = SECRET, pageSize = 2, requireAdmin = (_req, _res, next) => next(), recordReadAccess = async () => {} } = {}, run) {
  const app = express();
  app.use("/api", createAirtimeNetworkAdminPaginationRouter({
    readCollectionPage, cursorSecret, pageSize, recordReadAccess,
    requireFirebaseAuth: (_req, _res, next) => next(), requireAdmin,
  }));
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  try { await run("http://127.0.0.1:" + address.port); }
  finally { await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
}

test("admin airtime network page is bounded and returns normalized records", async () => {
  let query;
  await withApi({ readCollectionPage: async (...args) => {
    query = args;
    return { documents: [
      { id: "mtn", data: { name: "MTN", code: "MTN", active: true, prefixes: ["0803"], sortOrder: 1 } },
      { id: "airtel", data: { name: "Airtel", code: "AIRTEL", status: "coming_soon", sortOrder: 2 } },
    ], hasMore: false, nextCursor: null };
  } }, async (base) => {
    const response = await fetch(base + "/api/admin/airtime-networks/page");
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(body.networks.map((item) => [item.id, item.status]), [["mtn", "active"], ["airtel", "coming_soon"]]);
    assert.deepEqual(query, ["airtimeNetworks", {
      filters: [],
      orderBy: [{ field: "__name__", direction: "asc" }],
      limit: 2, startAfter: [],
    }]);
  });
});

test("admin airtime network page sanitizes legacy fields and blocks reads when audit fails", async () => {
  await withApi({
    recordReadAccess: async (_req, action) => { assert.equal(action, "admin_airtime_networks_page"); },
    readCollectionPage: async () => ({
      documents: [{
        id: "legacy",
        data: {
          name: { nested: "not text" }, code: "???", logoUrl: "javascript:alert(1)",
          prefixes: ["0803", 803, "bad", "1234567", "0803", "0701"],
          status: "unknown", active: true, sortOrder: "not-a-number",
        },
      }], hasMore: false, nextCursor: null,
    }),
  }, async (base) => {
    const response = await fetch(base + "/api/admin/airtime-networks/page");
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(body.networks[0], {
      id: "legacy", name: "", code: "", logoUrl: "", prefixes: ["0803", "0701"],
      status: "active", active: true, sortOrder: 0,
    });
  });
  let sourceRead = false;
  await withApi({
    recordReadAccess: async () => { throw new Error("audit unavailable"); },
    readCollectionPage: async () => { sourceRead = true; return { documents: [], hasMore: false, nextCursor: null }; },
  }, async (base) => {
    assert.equal((await fetch(base + "/api/admin/airtime-networks/page")).status, 503);
    assert.equal(sourceRead, false);
  });
});

test("admin airtime network cursor is signed and rejects invalid tokens", async () => {
  await withApi({ readCollectionPage: async () => ({
    documents: [], hasMore: true, nextCursor: ["network-3"],
  }) }, async (base) => {
    const first = await fetch(base + "/api/admin/airtime-networks/page");
    const token = (await first.json()).nextCursor;
    assert.equal(typeof token, "string");
    assert.equal((await fetch(base + "/api/admin/airtime-networks/page?cursor=" + encodeURIComponent(token))).status, 200);
    assert.equal((await fetch(base + "/api/admin/airtime-networks/page?cursor=invalid")).status, 400);
  });
});

test("admin airtime network page is protected by administrator middleware", async () => {
  await withApi({ requireAdmin: (_req, res) => res.status(403).json({ error: "Forbidden" }) }, async (base) => {
    assert.equal((await fetch(base + "/api/admin/airtime-networks/page")).status, 403);
  });
});

test("admin airtime network page fails closed without a cursor secret", async () => {
  await withApi({ cursorSecret: "short" }, async (base) => {
    assert.equal((await fetch(base + "/api/admin/airtime-networks/page")).status, 503);
  });
});

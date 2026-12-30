import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { createAirtimeNetworkPaginationRouter } from "../src/airtimeNetworkPaginationRoutes.js";

const SECRET = "test-only-airtime-public-catalogue-cursor-secret";
async function withApi({ readCollectionPage = async () => ({ documents: [], hasMore: false, nextCursor: null }), servicePage = { documents: [{ id: "airtime", data: { name: "Airtime", status: "active" } }], hasMore: false, nextCursor: null }, cursorSecret = SECRET, pageSize = 2 } = {}, run) {
  const reads = [];
  const app = express();
  app.use("/api", createAirtimeNetworkPaginationRouter({
    cursorSecret, pageSize,
    readCollectionPage: async (collection, options) => {
      reads.push({ collection, options });
      if (collection === "serviceCatalog") return servicePage;
      return readCollectionPage(collection, options);
    },
  }));
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  try { await run("http://127.0.0.1:" + address.port, reads); }
  finally { await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
}

test("public airtime networks are listed only when the Airtime service is active", async () => {
  let childQuery;
  await withApi({
    readCollectionPage: async (...args) => {
      childQuery = args;
      return { documents: [{ id: "mtn", data: { name: "MTN", code: "MTN", status: "active", prefixes: ["0803"], sortOrder: 1 } }], hasMore: false, nextCursor: null };
    },
  }, async (base, reads) => {
    const response = await fetch(base + "/api/airtime-networks/page");
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).networks.map((item) => item.id), ["mtn"]);
    assert.deepEqual(childQuery, ["airtimeNetworks", { filters: [], orderBy: [{ field: "__name__", direction: "asc" }], limit: 2, startAfter: [] }]);
    assert.deepEqual(reads.map((item) => item.collection), ["serviceCatalog", "airtimeNetworks"]);
  });
});

test("public airtime networks are not returned when Airtime is inactive, absent or duplicated", async () => {
  for (const servicePage of [
    { documents: [{ id: "airtime", data: { name: "Airtime", status: "coming_soon" } }], hasMore: false },
    { documents: [], hasMore: false },
    { documents: [{ id: "a", data: { name: "Airtime", status: "active" } }, { id: "b", data: { name: "Airtime", status: "active" } }], hasMore: false },
  ]) {
    let childReads = 0;
    await withApi({
      servicePage,
      readCollectionPage: async () => { childReads += 1; return { documents: [], hasMore: false, nextCursor: null }; },
    }, async (base) => {
      const response = await fetch(base + "/api/airtime-networks/page");
      assert.ok([404, 503].includes(response.status));
      assert.equal(childReads, 0);
    });
  }
});

test("public airtime availability errors fail closed and malformed cursors are rejected before reads", async () => {
  await withApi({
    servicePage: null,
  }, async (base) => {
    const response = await fetch(base + "/api/airtime-networks/page");
    assert.equal(response.status, 503);
  });
  await withApi({}, async (base, reads) => {
    const response = await fetch(base + "/api/airtime-networks/page?cursor=invalid");
    assert.equal(response.status, 400);
    assert.equal(reads.length, 0);
  });
});

import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { createCatalogueRouter } from "../src/catalogueRoutes.js";
import { createAirtimeNetworkPaginationRouter } from "../src/airtimeNetworkPaginationRoutes.js";

const SECRET = "test-only-airtime-network-cursor-secret-32-bytes";

async function withApi({ readCollectionPage, servicePage = { documents: [{ id: "airtime-service", data: { name: "Airtime", status: "active" } }], hasMore: false, nextCursor: null }, projectId = "test-project", cursorSecret = SECRET } = {}, run) {
  const app = express();
  app.use("/api", createCatalogueRouter({ readCollectionPage, projectId }));
  app.use("/api", createAirtimeNetworkPaginationRouter({
    readCollectionPage: async (collection, options) => collection === "serviceCatalog"
      ? servicePage : readCollectionPage(collection, options),
    cursorSecret,
  }));
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  try { await run("http://127.0.0.1:" + address.port); }
  finally { await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
}

test("service status lookup uses a bounded document-ID query", async () => {
  let query;
  await withApi({
    readCollectionPage: async (...args) => {
      query = args;
      return { documents: [{ id: "airtime-service", data: { name: "Airtime", status: "active" } }], hasMore: false, nextCursor: null };
    },
  }, async (base) => {
    const response = await fetch(base + "/api/services/status?name=Airtime");
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { service: { id: "airtime-service", name: "Airtime", status: "active" } });
    assert.deepEqual(query, ["serviceCatalog", {
      filters: [["name", "==", "Airtime"]],
      orderBy: [{ field: "__name__", direction: "asc" }],
      limit: 2,
      startAfter: [],
    }]);
    assert.equal((await fetch(base + "/api/services/status?name=Unknown")).status, 400);
  });
});

test("service status lookup rejects duplicate catalogue names without an unbounded read", async () => {
  await withApi({
    readCollectionPage: async () => ({
      documents: [
        { id: "one", data: { name: "Mobile Data", status: "active" } },
        { id: "two", data: { name: "Mobile Data", status: "disabled" } },
      ],
      hasMore: false,
      nextCursor: null,
    }),
  }, async (base) => {
    assert.equal((await fetch(base + "/api/services/status?name=Mobile%20Data")).status, 409);
  });
});

test("legacy unpaginated catalogue endpoints return a migration response without reading Firestore", async () => {
  let reads = 0;
  await withApi({ readCollectionPage: async () => { reads += 1; return { documents: [], hasMore: false }; } }, async (base) => {
    for (const [path, replacement] of [
      ["/promotions", "/promotions/page"],
      ["/services", "/services/page"],
      ["/service-products", "/service-products/page"],
      ["/games", "/games/page"],
      ["/game-packs", "/game-packs/page"],
      ["/airtime-networks", "/airtime-networks/page"],
      ["/data-plans", "/data-plans/page"],
    ]) {
      const response = await fetch(base + "/api" + path);
      assert.equal(response.status, 410, path);
      assert.equal((await response.json()).replacement, replacement);
    }
  });
  assert.equal(reads, 0);
});

test("customer airtime network page is bounded and maps legacy status fields", async () => {
  let query;
  await withApi({
    readCollectionPage: async (...args) => {
      query = args;
      return {
        documents: [
          { id: "mtn", data: { name: "MTN", code: "MTN", active: true, prefixes: ["0803"], sortOrder: 1 } },
          { id: "airtel", data: { name: "Airtel", code: "AIRTEL", status: "coming_soon", prefixes: ["0802"], sortOrder: 2 } },
          { id: "disabled", data: { name: "Hidden", code: "H", status: "disabled", sortOrder: 3 } },
        ],
        hasMore: true,
        nextCursor: ["disabled"],
      };
    },
  }, async (base) => {
    const response = await fetch(base + "/api/airtime-networks/page");
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body.networks.map((item) => item.id), ["mtn", "airtel", "disabled"]);
    assert.equal(body.networks[0].active, true);
    assert.equal(body.networks[1].active, false);
    assert.deepEqual(body.networks[0].prefixes, ["0803"]);
    assert.equal(body.hasMore, true);
    assert.equal(typeof body.nextCursor, "string");
    assert.deepEqual(query, ["airtimeNetworks", {
      filters: [],
      orderBy: [{ field: "__name__", direction: "asc" }],
      limit: 100,
      startAfter: [],
    }]);
  });
});

test("airtime network cursor is signed and rejects tampering", async () => {
  await withApi({
    readCollectionPage: async () => ({ documents: [], hasMore: true, nextCursor: ["network-1"] }),
  }, async (base) => {
    const first = await fetch(base + "/api/airtime-networks/page");
    const cursor = (await first.json()).nextCursor;
    assert.equal((await fetch(base + "/api/airtime-networks/page?cursor=" + encodeURIComponent(cursor))).status, 200);
    assert.equal((await fetch(base + "/api/airtime-networks/page?cursor=invalid")).status, 400);
  });
});

test("catalogue routes fail closed when project or cursor configuration is missing", async () => {
  await withApi({
    projectId: "",
    cursorSecret: "weak",
    readCollectionPage: async () => { throw new Error("must not read"); },
  }, async (base) => {
    assert.equal((await fetch(base + "/api/services/status?name=Airtime")).status, 503);
    assert.equal((await fetch(base + "/api/airtime-networks/page")).status, 503);
  });
});

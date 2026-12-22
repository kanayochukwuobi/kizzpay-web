import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { createCatalogueRouter } from "../src/catalogueRoutes.js";

async function withApi({ readCollection, projectId = "test-project" }, run) {
  const app = express();
  app.use("/api", createCatalogueRouter({ readCollection, projectId }));
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

test("service status lookup reads only the requested named service", async () => {
  const calls = [];
  await withApi({ readCollection: async (...args) => {
    calls.push(args);
    return [{ id: "airtime-service", data: { name: "Airtime", status: "active" } }];
  } }, async (base) => {
    const response = await fetch(base + "/api/services/status?name=Airtime");
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { service: { id: "airtime-service", name: "Airtime", status: "active" } });
    assert.deepEqual(calls, [["serviceCatalog", [["name", "==", "Airtime"]]]]);
    assert.equal((await fetch(base + "/api/services/status?name=Unknown")).status, 400);
  });
});

test("service status lookup rejects duplicate catalogue names", async () => {
  await withApi({ readCollection: async () => [
    { id: "one", data: { name: "Mobile Data", status: "active" } },
    { id: "two", data: { name: "Mobile Data", status: "disabled" } },
  ] }, async (base) => {
    assert.equal((await fetch(base + "/api/services/status?name=Mobile%20Data")).status, 409);
  });
});

test("services endpoint filters hidden/invalid services and sorts the public catalogue", async () => {
  const calls = [];
  await withApi({ readCollection: async (...args) => {
    calls.push(args);
    return [
      { id: "b", data: { name: "Data", category: "Airtime & Data", status: "active", sortOrder: 2 } },
      { id: "a", data: { name: "Airtime", category: "Airtime & Data", status: "active", sortOrder: 1 } },
      { id: "hidden", data: { name: "Hidden", category: "More", status: "disabled" } },
      { id: "invalid", data: { name: "Bad", category: "Unknown", status: "active" } },
    ];
  } }, async (base) => {
    const response = await fetch(`${base}/api/services`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual((await response.json()).services.map((item) => item.id), ["a", "b"]);
    assert.deepEqual(calls, [["serviceCatalog"]]);
  });
});

test("promotions endpoint applies active query, placement rules and order", async () => {
  let query;
  await withApi({ readCollection: async (...args) => {
    query = args;
    return [
      { id: "late", data: { title: "Later", active: true, placement: "dashboard", order: 2 } },
      { id: "both", data: { title: "Shared", active: true, placement: "both", order: 1 } },
      { id: "other", data: { title: "Other", active: true, placement: "games", order: 0 } },
    ];
  } }, async (base) => {
    const response = await fetch(`${base}/api/promotions?placement=dashboard`);
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).promotions.map((item) => item.id), ["both", "late"]);
    assert.deepEqual(query, ["promotions", [["active", "==", true]]]);
  });
});

test("data plans require a network and merge current, networkCode and legacy code matches", async () => {
  const queries = [];
  await withApi({ readCollection: async (...args) => {
    queries.push(args);
    const field = args[1][0][0];
    if (field === "networkId") return [{ id: "current", data: { networkId: "n1", networkCode: "MTN", name: "1GB", dataAmount: "1GB", validity: "30 days", price: 500, category: "monthly", categoryLabel: "Monthly", status: "active" } }];
    if (field === "networkCode") return [
      { id: "current", data: { networkId: "n1", networkCode: "MTN", name: "1GB", dataAmount: "1GB", validity: "30 days", price: 500, category: "monthly", categoryLabel: "Monthly", status: "active" } },
      { id: "legacy", data: { networkCode: "MTN", name: "2GB", dataAmount: "2GB", validity: "30 days", price: 900, category: "monthly", categoryLabel: "Monthly", status: "active" } },
    ];
    return [{ id: "legacy-code", data: { code: "MTN", name: "3GB", dataAmount: "3GB", validity: "30 days", price: 1200, category: "monthly", categoryLabel: "Monthly", status: "active" } }];
  } }, async (base) => {
    const missing = await fetch(`${base}/api/data-plans`);
    assert.equal(missing.status, 400);
    const response = await fetch(`${base}/api/data-plans?networkId=n1&networkCode=mtn`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body.plans.map((item) => item.id), ["current", "legacy", "legacy-code"]);
    assert.equal("status" in body.plans[0], false);
    assert.deepEqual(queries, [
      ["dataPlans", [["networkId", "==", "n1"]]],
      ["dataPlans", [["networkCode", "==", "MTN"]]],
      ["dataPlans", [["code", "==", "MTN"]]],
    ]);
  });
});

test("service products require an allowed service and return only active public fields", async () => {
  const queries = [];
  await withApi({ readCollection: async (...args) => {
    queries.push(args);
    return [
      { id: "on", data: { service: "gift_cards", name: "Gift", active: true, price: 20, currency: "USD", metadata: "private" } },
      { id: "off", data: { service: "gift_cards", name: "Hidden", active: false, price: 10 } },
    ];
  } }, async (base) => {
    const invalid = await fetch(`${base}/api/service-products?service=unknown`);
    assert.equal(invalid.status, 400);
    const response = await fetch(`${base}/api/service-products?service=gift_cards`);
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.products.length, 1);
    assert.equal("metadata" in body.products[0], false);
    assert.deepEqual(queries, [["serviceProducts", [["service", "==", "gift_cards"]]]]);
  });
});

test("game packs require gameId and are scoped to that game", async () => {
  let query;
  await withApi({ readCollection: async (...args) => {
    query = args;
    return [
      { id: "valid", data: { gameId: "g1", name: "Pack", price: 10, active: true } },
      { id: "wrong", data: { gameId: "g2", name: "Other", price: 20, active: true } },
      { id: "inactive", data: { gameId: "g1", name: "Inactive", price: 5, active: false } },
    ];
  } }, async (base) => {
    assert.equal((await fetch(`${base}/api/game-packs`)).status, 400);
    const response = await fetch(`${base}/api/game-packs?gameId=g1`);
    assert.deepEqual((await response.json()).packs.map((item) => item.id), ["valid"]);
    assert.deepEqual(query, ["gamePacks", [["gameId", "==", "g1"]]]);
  });
});


test("games endpoint returns only active games and maps player instructions", async () => {
  let query;
  await withApi({ readCollection: async (...args) => {
    query = args;
    return [
      { id: "live", data: { name: "Game", active: true, playerIdLabel: "Player ID" } },
      { id: "hidden", data: { name: "Hidden", active: false } },
    ];
  } }, async (base) => {
    const response = await fetch(`${base}/api/games`);
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(body.games.map((item) => item.id), ["live"]);
    assert.equal(body.games[0].playerIdLabel, "Player ID");
    assert.deepEqual(query, ["games", [["active", "==", true]]]);
  });
});

test("airtime networks endpoint maps status and prefixes", async () => {
  let query;
  await withApi({ readCollection: async (...args) => {
    query = args;
    return [
      { id: "mtn", data: { name: "MTN", code: "MTN", active: true, prefixes: ["0803"] } },
      { id: "inactive", data: { name: "Inactive", code: "X", status: "disabled" } },
    ];
  } }, async (base) => {
    const response = await fetch(`${base}/api/airtime-networks`);
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.networks.length, 2);
    assert.equal(body.networks[0].active, true);
    assert.deepEqual(body.networks[0].prefixes, ["0803"]);
    assert.deepEqual(query, ["airtimeNetworks"]);
  });
});

test("catalogue endpoints fail closed when project configuration is missing", async () => {
  await withApi({ projectId: "", readCollection: async () => { throw new Error("must not read"); } }, async (base) => {
    for (const path of ["/services", "/promotions", "/games", "/airtime-networks", "/data-plans"]) {
      const response = await fetch(`${base}/api${path}${path === "/data-plans" ? "?networkCode=MTN" : ""}`);
      assert.equal(response.status, 503, path);
    }
  });
});

test("catalogue endpoint maps database failures to safe service errors", async () => {
  await withApi({ readCollection: async () => { throw new Error("private database detail"); } }, async (base) => {
    const response = await fetch(`${base}/api/services`);
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: "Service catalogue is temporarily unavailable." });
  });
});


test("data-plan category order is aggregated independently of featured plan ordering", async () => {
  const plans = [
    { id: "featured-monthly", data: { networkId: "n1", networkCode: "MTN", name: "Featured monthly", dataAmount: "1GB", validity: "30 days", price: 500, category: "monthly", categoryLabel: "Monthly", categoryOrder: 20, featured: true, status: "active" } },
    { id: "weekly", data: { networkId: "n1", networkCode: "MTN", name: "Weekly", dataAmount: "2GB", validity: "7 days", price: 700, category: "weekly", categoryLabel: "Weekly", categoryOrder: 10, status: "active" } },
    { id: "regular-monthly", data: { networkId: "n1", networkCode: "MTN", name: "Regular monthly", dataAmount: "3GB", validity: "30 days", price: 900, category: "monthly", categoryLabel: "Monthly", categoryOrder: 3, status: "active" } },
  ];
  await withApi({ readCollection: async () => plans }, async (base) => {
    const response = await fetch(`${base}/api/data-plans?networkId=n1&networkCode=MTN`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body.plans.map((item) => item.id), ["featured-monthly", "weekly", "regular-monthly"]);
    assert.deepEqual(body.categories, [
      { id: "monthly", label: "Monthly", sortOrder: 3 },
      { id: "weekly", label: "Weekly", sortOrder: 10 },
    ]);
  });
});


test("data plans use document ID as the final stable ordering tie-breaker", async () => {
  const plans = [
    { id: "plan-c", data: { networkId: "n1", networkCode: "MTN", name: "Plan C", dataAmount: "1GB", validity: "30 days", price: 500, category: "monthly", categoryLabel: "Monthly", categoryOrder: 1, featured: false, sortOrder: 1, status: "active" } },
    { id: "plan-a", data: { networkId: "n1", networkCode: "MTN", name: "Plan A", dataAmount: "1GB", validity: "30 days", price: 500, category: "monthly", categoryLabel: "Monthly", categoryOrder: 1, featured: false, sortOrder: 1, status: "active" } },
    { id: "plan-b", data: { networkId: "n1", networkCode: "MTN", name: "Plan B", dataAmount: "1GB", validity: "30 days", price: 500, category: "monthly", categoryLabel: "Monthly", categoryOrder: 1, featured: false, sortOrder: 1, status: "active" } },
  ];
  await withApi({ readCollection: async () => plans }, async (base) => {
    const response = await fetch(`${base}/api/data-plans?networkId=n1&networkCode=MTN`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body.plans.map((item) => item.id), ["plan-a", "plan-b", "plan-c"]);
  });
});

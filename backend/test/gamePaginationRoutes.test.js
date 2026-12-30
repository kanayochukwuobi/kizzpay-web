import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { createGamePaginationRouter } from "../src/gamePaginationRoutes.js";

const SECRET = "test-only-game-catalogue-cursor-secret-32-bytes";
async function withApi({ readCollectionPage = async () => ({ documents: [], hasMore: false, nextCursor: null }), readDocument = async (path) => path === "games/g1" ? { id: "g1", data: { active: true } } : null, servicePage = { documents: [{ id: "games-service", data: { name: "Games", status: "active" } }], hasMore: false, nextCursor: null }, cursorSecret = SECRET, pageSize = 2, recordReadAccess = async () => {} } = {}, run) {
  const app = express();
  app.use("/api", createGamePaginationRouter({
    readCollectionPage: async (collection, options) => {
      if (collection === "serviceCatalog") return servicePage;
      return readCollectionPage(collection, options);
    },
    readDocument, cursorSecret, recordReadAccess, gamePageSize: pageSize, packPageSize: pageSize, adminPageSize: pageSize,
    requireFirebaseAuth: (_req, _res, next) => next(),
    requireAdmin: (_req, _res, next) => next(),
  }));
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  try { await run("http://127.0.0.1:" + address.port); }
  finally { await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
}

test("public Games endpoints block unavailable and duplicate service records", async () => {
  for (const servicePage of [
    { documents: [{ id: "games", data: { name: "Games", status: "disabled" } }], hasMore: false },
    { documents: [], hasMore: false },
    { documents: [{ id: "one", data: { name: "Games", status: "active" } }, { id: "two", data: { name: "Games", status: "active" } }], hasMore: false },
  ]) {
    let childReads = 0;
    await withApi({
      servicePage,
      readCollectionPage: async () => { childReads += 1; return { documents: [], hasMore: false, nextCursor: null }; },
    }, async (base) => {
      const games = await fetch(base + "/api/games/page");
      const packs = await fetch(base + "/api/game-packs/page?gameId=g1");
      assert.ok([404, 503].includes(games.status));
      assert.ok([404, 503].includes(packs.status));
      assert.equal(childReads, 0);
    });
  }
});

test("customer games use a bounded active page and stable ordering", async () => {
  let query;
  await withApi({ readCollectionPage: async (...args) => {
    query = args;
    return { documents: [{ id: "g1", data: { name: "Game One", active: true, sortOrder: 2 } }], hasMore: true, nextCursor: [2, "Game One", "g1"] };
  } }, async (base) => {
    const response = await fetch(base + "/api/games/page");
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(body.games.map((game) => game.id), ["g1"]);
    assert.equal(body.hasMore, true);
    assert.deepEqual(query, ["games", {
      filters: [["active", "==", true]],
      orderBy: [
        { field: "sortOrder", direction: "asc" },
        { field: "name", direction: "asc" },
        { field: "__name__", direction: "asc" },
      ],
      limit: 2, startAfter: [],
    }]);
  });
});

test("customer game packs are bounded and cursor-bound to selected game", async () => {
  let query;
  await withApi({ readCollectionPage: async (...args) => {
    query = args;
    return { documents: [{ id: "pack1", data: { gameId: "g1", name: "Starter", active: true, price: 100, sortOrder: 1 } }], hasMore: true, nextCursor: [1, 100, "Starter", "pack1"] };
  } }, async (base) => {
    assert.equal((await fetch(base + "/api/game-packs/page")).status, 400);
    const first = await fetch(base + "/api/game-packs/page?gameId=g1");
    const body = await first.json();
    assert.equal(first.status, 200);
    assert.deepEqual(body.packs.map((pack) => pack.id), ["pack1"]);
    assert.equal(typeof body.nextCursor, "string");
    assert.deepEqual(query, ["gamePacks", {
      filters: [["gameId", "==", "g1"], ["active", "==", true]],
      orderBy: [
        { field: "sortOrder", direction: "asc" },
        { field: "price", direction: "asc" },
        { field: "name", direction: "asc" },
        { field: "__name__", direction: "asc" },
      ],
      limit: 2, startAfter: [],
    }]);
    const next = await fetch(base + "/api/game-packs/page?gameId=g1&cursor=" + encodeURIComponent(body.nextCursor));
    assert.equal(next.status, 200);
    const wrongGame = await fetch(base + "/api/game-packs/page?gameId=g2&cursor=" + encodeURIComponent(body.nextCursor));
    assert.equal(wrongGame.status, 400);
  });
});

test("customer game-pack listing fails closed when parent availability cannot be verified", async () => {
  let packReads = 0;
  await withApi({
    readDocument: async () => { throw new Error("catalogue read unavailable"); },
    readCollectionPage: async () => {
      packReads += 1;
      return { documents: [], hasMore: false, nextCursor: null };
    },
  }, async (base) => {
    const response = await fetch(base + "/api/game-packs/page?gameId=g1");
    assert.equal(response.status, 503);
    assert.equal(packReads, 0);
  });
});

test("admin game and pack endpoints return bounded inactive-inclusive pages", async () => {
  const calls = [];
  await withApi({ readCollectionPage: async (...args) => {
    calls.push(args);
    return { documents: [
      { id: "hidden", data: { name: "Hidden", active: false, sortOrder: 1, gameId: "g1", price: 50 } },
      { id: "legacy-broken", data: { active: false } },
    ], hasMore: true, nextCursor: ["legacy-broken"] };
  } }, async (base) => {
    const games = await fetch(base + "/api/admin/games/page");
    const packs = await fetch(base + "/api/admin/game-packs/page");
    assert.equal(games.status, 200);
    assert.equal(packs.status, 200);
    const gameBody = await games.json();
    const packBody = await packs.json();
    assert.equal(gameBody.games.length, 2);
    assert.equal(packBody.packs.length, 2);
    assert.equal(gameBody.games[1].id, "legacy-broken");
    assert.equal(packBody.packs[1].id, "legacy-broken");
    assert.equal(gameBody.hasMore, true);
    assert.equal(typeof gameBody.nextCursor, "string");
    assert.deepEqual(calls[0][1].orderBy, [{ field: "__name__", direction: "asc" }]);
    assert.deepEqual(calls[1][1].orderBy, [{ field: "__name__", direction: "asc" }]);
    assert.deepEqual(calls.map((call) => call[0]), ["games", "gamePacks"]);
    assert.equal(calls[0][1].limit, 2);
    assert.equal(calls[1][1].limit, 2);
    assert.deepEqual(calls[0][1].filters, []);
    assert.deepEqual(calls[1][1].filters, []);
  });
});

test("game and pack admin reads are audited before queries and fail closed", async () => {
  const order = [];
  await withApi({
    recordReadAccess: async (_req, action) => { order.push("audit:" + action); },
    readCollectionPage: async (collection) => {
      order.push("read:" + collection);
      return { documents: [], hasMore: false, nextCursor: null };
    },
  }, async (base) => {
    assert.equal((await fetch(base + "/api/admin/games/page")).status, 200);
    assert.equal((await fetch(base + "/api/admin/game-packs/page")).status, 200);
    assert.deepEqual(order, [
      "audit:admin_games_page", "read:games",
      "audit:admin_game_packs_page", "read:gamePacks",
    ]);
  });
  let sourceRead = false;
  await withApi({
    recordReadAccess: async () => { throw new Error("audit unavailable"); },
    readCollectionPage: async () => { sourceRead = true; return { documents: [], hasMore: false, nextCursor: null }; },
  }, async (base) => {
    assert.equal((await fetch(base + "/api/admin/games/page")).status, 503);
    assert.equal(sourceRead, false);
  });
});

test("game catalogue pagination fails closed without cursor secret and rejects malformed game scope", async () => {
  await withApi({ cursorSecret: "weak" }, async (base) => {
    assert.equal((await fetch(base + "/api/games/page")).status, 503);
  });
  await withApi({}, async (base) => {
    assert.equal((await fetch(base + "/api/game-packs/page?gameId=g1&cursor=bad")).status, 400);
  });
});

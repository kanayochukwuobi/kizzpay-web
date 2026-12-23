import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { createGameAdminRouter } from "../src/gameAdminRoutes.js";

async function withApi(run, { authorized = true } = {}) {
  const stores = { games: new Map(), gamePacks: new Map() };
  let sequence = 0;
  const db = { collection(name) {
    const store = stores[name];
    return {
      async add(data) { const id = name + "-" + (++sequence); store.set(id, { ...data }); return { id }; },
      doc(id) { return {
        async get() { return { exists: store.has(id), data: () => store.get(id) }; },
        async set(data, options) { store.set(id, options?.merge ? { ...(store.get(id) || {}), ...data } : { ...data }); },
        async delete() { store.delete(id); },
      }; },
    };
  } };
  const app = express(); app.use(express.json());
  app.use("/api/admin", createGameAdminRouter({
    getDb: () => db,
    requireFirebaseAuth: (_req, res, next) => authorized ? next() : res.status(401).json({ error: "Authentication required." }),
    requireAdmin: (_req, res, next) => next(),
  }));
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  try { await run("http://127.0.0.1:" + address.port, stores); }
  finally { await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
}

const game = { name: "Example Game", description: "Top up", imageUrl: "https://example.com/game.png", playerIdLabel: "Player ID", playerIdHint: "", instructions: "", active: true, sortOrder: 1 };
const pack = { gameId: "games-1", name: "Starter", description: "", price: 500, currency: "NGN", active: true, sortOrder: 1 };

test("game and pack mutations create, update and delete records", async () => {
  await withApi(async (base, stores) => {
    const createdGame = await fetch(base + "/api/admin/games", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(game) });
    assert.equal(createdGame.status, 201);
    const gameBody = await createdGame.json();
    const gameId = gameBody.id;
    pack.gameId = gameId;
    const createdPack = await fetch(base + "/api/admin/game-packs", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(pack) });
    assert.equal(createdPack.status, 201);
    const packId = (await createdPack.json()).id;

    const updated = await fetch(base + "/api/admin/games/" + gameId, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...game, name: "Updated Game" }) });
    assert.equal(updated.status, 200);
    assert.equal(stores.games.get(gameId).name, "Updated Game");

    assert.equal((await fetch(base + "/api/admin/game-packs/" + packId, { method: "DELETE" })).status, 200);
    assert.equal((await fetch(base + "/api/admin/games/" + gameId, { method: "DELETE" })).status, 200);
    assert.equal(stores.gamePacks.size, 0);
    assert.equal(stores.games.size, 0);
  });
});

test("game-pack creation requires an existing game and valid amounts", async () => {
  await withApi(async (base) => {
    const response = await fetch(base + "/api/admin/game-packs", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(pack) });
    assert.equal(response.status, 404);
    const invalid = await fetch(base + "/api/admin/games", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...game, imageUrl: "javascript:alert(1)" }) });
    assert.equal(invalid.status, 400);
  });
});

test("game catalogue mutations require authentication", async () => {
  await withApi(async (base) => {
    const response = await fetch(base + "/api/admin/games", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(game) });
    assert.equal(response.status, 401);
  }, { authorized: false });
});

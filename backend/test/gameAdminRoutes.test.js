import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { createGameAdminRouter } from "../src/gameAdminRoutes.js";
import { createAdminAuditRecorder } from "../src/adminAuditRecorder.js";

async function withApi(run, {
  authorized = true,
  actorUid = "admin-1",
  failAudit = false,
} = {}) {
  const stores = { games: new Map(), gamePacks: new Map(), adminAuditOutbox: new Map() };
  let sequence = 0;
  const ref = (collection, id) => ({ collection, id, path: collection + "/" + id });
  const db = {
    collection(name) {
      assert.ok(Object.hasOwn(stores, name) || name === "gamePacks");
      return {
        doc(id) {
          return ref(name, id || name + "-" + (++sequence));
        },
        where(field, operator, value) {
          return {
            limit(maximum) {
              return { kind: "query", collection: name, field, operator, value, maximum };
            },
          };
        },
      };
    },
    async runTransaction(callback) {
      const staged = [];
      const transaction = {
        async get(target) {
          if (target.kind === "query") {
            const items = [...stores[target.collection].entries()]
              .filter(([, data]) => data[target.field] === target.value)
              .slice(0, target.maximum)
              .map(([id]) => ({ id, ref: ref(target.collection, id) }));
            return { docs: items, empty: items.length === 0 };
          }
          const store = stores[target.collection];
          const data = store.get(target.id);
          return { exists: store.has(target.id), data: () => data ? { ...data } : undefined };
        },
        create(target, data) {
          if (target.collection === "adminAuditOutbox" && failAudit) {
            throw new Error("synthetic outbox failure");
          }
          staged.push({ type: "create", ref: target, data: { ...data } });
        },
        set(target, data, options) {
          staged.push({ type: "set", ref: target, data: { ...data }, merge: options?.merge === true });
        },
        delete(target) { staged.push({ type: "delete", ref: target }); },
      };
      const result = await callback(transaction);
      const next = Object.fromEntries(Object.entries(stores).map(([name, store]) => [name, new Map(store)]));
      for (const operation of staged) {
        const store = next[operation.ref.collection];
        if (operation.type === "create") {
          if (store.has(operation.ref.id)) {
            const error = new Error("already exists"); error.code = 6; throw error;
          }
          store.set(operation.ref.id, operation.data);
        } else if (operation.type === "delete") {
          store.delete(operation.ref.id);
        } else {
          store.set(operation.ref.id, operation.merge
            ? { ...(store.get(operation.ref.id) || {}), ...operation.data }
            : operation.data);
        }
      }
      for (const [name, nextStore] of Object.entries(next)) {
        stores[name].clear();
        for (const [id, data] of nextStore) stores[name].set(id, data);
      }
      return result;
    },
  };

  const legacy = [];
  const app = express();
  app.use(express.json());
  app.use("/api", (req, _res, next) => {
    if (authorized) req.firebaseUser = { uid: actorUid };
    next();
  });
  app.use("/api", createAdminAuditRecorder({
    writeEvent: async event => { legacy.push(event); },
    retryDelay: async () => {},
  }));
  app.use("/api/admin", createGameAdminRouter({
    getDb: () => db,
    requireFirebaseAuth: (_req, res, next) => authorized
      ? next() : res.status(401).json({ error: "Authentication required." }),
    requireAdmin: (_req, _res, next) => next(),
  }));

  const server = createServer(app);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    await run("http://127.0.0.1:" + server.address().port, { stores, legacy });
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

const game = {
  name: "Example Game",
  description: "Top up",
  imageUrl: "https://example.com/game.png",
  playerIdLabel: "Player ID",
  playerIdHint: "",
  instructions: "",
  active: true,
  sortOrder: 1,
};
const makePack = gameId => ({
  gameId,
  name: "Starter",
  description: "",
  price: 500,
  currency: "NGN",
  active: true,
  sortOrder: 1,
});
const headers = { "content-type": "application/json" };

test("game and pack create, update and delete operations commit audit events atomically", async () => {
  await withApi(async (base, state) => {
    const createdGame = await fetch(base + "/api/admin/games", {
      method: "POST", headers, body: JSON.stringify(game),
    });
    assert.equal(createdGame.status, 201);
    const gameId = (await createdGame.json()).id;

    const createdPack = await fetch(base + "/api/admin/game-packs", {
      method: "POST", headers, body: JSON.stringify(makePack(gameId)),
    });
    assert.equal(createdPack.status, 201);
    const packId = (await createdPack.json()).id;

    const updatedGame = await fetch(base + "/api/admin/games/" + gameId, {
      method: "PUT", headers, body: JSON.stringify({ ...game, name: "Updated Game" }),
    });
    assert.equal(updatedGame.status, 200);
    assert.equal(state.stores.games.get(gameId).name, "Updated Game");

    const updatedPack = await fetch(base + "/api/admin/game-packs/" + packId, {
      method: "PUT", headers, body: JSON.stringify({ ...makePack(gameId), name: "Updated Pack" }),
    });
    assert.equal(updatedPack.status, 200);
    assert.equal(state.stores.gamePacks.get(packId).name, "Updated Pack");

    const deletedPack = await fetch(base + "/api/admin/game-packs/" + packId, { method: "DELETE" });
    assert.equal(deletedPack.status, 200);
    const deletedGame = await fetch(base + "/api/admin/games/" + gameId, { method: "DELETE" });
    assert.equal(deletedGame.status, 200);

    assert.equal(state.stores.games.size, 0);
    assert.equal(state.stores.gamePacks.size, 0);
    const events = [...state.stores.adminAuditOutbox.values()];
    assert.equal(events.length, 6);
    assert.deepEqual(events.map(e => e.action).sort(), [
      "game_created", "game_deleted", "game_pack_created",
      "game_pack_deleted", "game_pack_updated", "game_updated",
    ]);
    assert.equal(events[0].actorUid, "admin-1");
    assert.ok(events.every(e => !JSON.stringify(e).includes("Example Game")));
    assert.equal(state.legacy.length, 0);
  });
});

test("game packs require an existing parent game on create and update", async () => {
  await withApi(async (base, state) => {
    const missingCreate = await fetch(base + "/api/admin/game-packs", {
      method: "POST", headers, body: JSON.stringify(makePack("missing-game")),
    });
    assert.equal(missingCreate.status, 404);

    state.stores.games.set("game-1", { ...game });
    state.stores.gamePacks.set("pack-1", { ...makePack("game-1") });
    const missingUpdate = await fetch(base + "/api/admin/game-packs/pack-1", {
      method: "PUT", headers, body: JSON.stringify(makePack("missing-game")),
    });
    assert.equal(missingUpdate.status, 404);
    assert.equal(state.stores.gamePacks.get("pack-1").gameId, "game-1");
    assert.equal(state.stores.adminAuditOutbox.size, 0);
  });
});

test("a game cannot be deleted while any game pack references it", async () => {
  await withApi(async (base, state) => {
    state.stores.games.set("game-1", { ...game });
    state.stores.gamePacks.set("pack-1", { ...makePack("game-1") });
    const response = await fetch(base + "/api/admin/games/game-1", { method: "DELETE" });
    assert.equal(response.status, 409);
    assert.equal(state.stores.games.has("game-1"), true);
    assert.equal(state.stores.adminAuditOutbox.size, 0);
  });
});

test("game and pack mutations roll back if audit creation fails", async () => {
  await withApi(async (base, state) => {
    const createGame = await fetch(base + "/api/admin/games", {
      method: "POST", headers, body: JSON.stringify(game),
    });
    assert.equal(createGame.status, 500);
    assert.equal(state.stores.games.size, 0);

    state.stores.games.set("game-1", { ...game });
    const createPack = await fetch(base + "/api/admin/game-packs", {
      method: "POST", headers, body: JSON.stringify(makePack("game-1")),
    });
    assert.equal(createPack.status, 500);
    assert.equal(state.stores.gamePacks.size, 0);
    assert.equal(state.stores.adminAuditOutbox.size, 0);
  }, { failAudit: true });
});

test("game artwork URLs reject credential-bearing HTTPS URLs", async () => {
  await withApi(async (base) => {
    const response = await fetch(base + "/api/admin/games", {
      method: "POST", headers, body: JSON.stringify({
        ...game, imageUrl: "https://user:password@example.com/game.png",
      }),
    });
    assert.equal(response.status, 400);
  });
});

test("game catalogue mutations require authentication and validate submitted data", async () => {
  await withApi(async base => {
    const invalid = await fetch(base + "/api/admin/games", {
      method: "POST", headers, body: JSON.stringify({ ...game, imageUrl: "javascript:alert(1)" }),
    });
    assert.equal(invalid.status, 400);
  });
  await withApi(async base => {
    const response = await fetch(base + "/api/admin/games", {
      method: "POST", headers, body: JSON.stringify(game),
    });
    assert.equal(response.status, 401);
  }, { authorized: false });
});

test("game-pack writes reject malformed Firestore parent IDs before opening a transaction", async () => {
  await withApi(async (base, state) => {
    for (const gameId of ["bad/id", ".", "..", "__reserved__"]) {
      const response = await fetch(base + "/api/admin/game-packs", {
        method: "POST", headers, body: JSON.stringify(makePack(gameId)),
      });
      assert.equal(response.status, 400);
    }
    assert.equal(state.stores.gamePacks.size, 0);
    assert.equal(state.stores.adminAuditOutbox.size, 0);
  });
});

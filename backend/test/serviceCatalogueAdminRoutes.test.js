import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { createServiceCatalogueAdminRouter } from "../src/serviceCatalogueAdminRoutes.js";
import { createAdminAuditRecorder } from "../src/adminAuditRecorder.js";

async function withApi(run, {
  authorized = true,
  actorUid = "admin-1",
  failAudit = false,
} = {}) {
  const stores = {
    serviceCatalog: new Map(),
    serviceCatalogNameClaims: new Map(),
    adminAuditOutbox: new Map(),
  };
  let sequence = 0;
  let transactionQueue = Promise.resolve();

  const ref = (collection, id) => ({ collection, id, path: collection + "/" + id });
  const db = {
    collection(name) {
      assert.ok(Object.hasOwn(stores, name), "unexpected collection " + name);
      return {
        doc(id) {
          return ref(name, id || (name === "serviceCatalog"
            ? "service-" + (++sequence)
            : "generated-" + name + "-" + (++sequence)));
        },
        where(field, operator, value) {
          return {
            limit(maximum) {
              return {
                kind: "query",
                collection: name,
                field,
                operator,
                value,
                maximum,
              };
            },
          };
        },
      };
    },
    async runTransaction(callback) {
      const previous = transactionQueue;
      let release;
      transactionQueue = new Promise(resolve => { release = resolve; });
      await previous;
      try {
        const staged = [];
        const transaction = {
          async get(target) {
            if (target.kind === "query") {
              assert.equal(target.collection, "serviceCatalog");
              assert.equal(target.field, "name");
              assert.equal(target.operator, "==");
              const matches = [...stores.serviceCatalog.entries()]
                .filter(([, item]) => item.name === target.value)
                .slice(0, target.maximum)
                .map(([id]) => ({ id, ref: ref("serviceCatalog", id) }));
              return { empty: matches.length === 0, docs: matches };
            }
            const store = stores[target.collection];
            const value = store.get(target.id);
            return {
              exists: store.has(target.id),
              data: () => value ? { ...value } : undefined,
              ref: target,
              id: target.id,
            };
          },
          create(target, data) {
            if (target.collection === "adminAuditOutbox" && failAudit) {
              throw new Error("synthetic audit outbox failure");
            }
            staged.push({ type: "create", ref: target, data: { ...data } });
          },
          set(target, data, options) {
            staged.push({ type: "set", ref: target, data: { ...data }, merge: options?.merge === true });
          },
          delete(target) {
            staged.push({ type: "delete", ref: target });
          },
        };

        const result = await callback(transaction);
        const next = Object.fromEntries(Object.entries(stores)
          .map(([name, store]) => [name, new Map(store)]));
        for (const operation of staged) {
          const store = next[operation.ref.collection];
          if (operation.type === "create") {
            if (store.has(operation.ref.id)) {
              const error = new Error("already exists");
              error.code = 6;
              throw error;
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
          for (const [id, value] of nextStore) stores[name].set(id, value);
        }
        return result;
      } finally {
        release();
      }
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
  app.use("/api/admin/services", createServiceCatalogueAdminRouter({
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

const service = {
  name: "Airtime",
  category: "Airtime & Data",
  icon: "Smartphone",
  description: "Mobile recharge",
  keywords: "phone top up",
  status: "coming_soon",
  sortOrder: 1,
};

const headers = { "content-type": "application/json" };

test("service catalogue create, update, status and delete commit audit rows atomically", async () => {
  await withApi(async (base, state) => {
    const created = await fetch(base + "/api/admin/services", {
      method: "POST", headers, body: JSON.stringify(service),
    });
    assert.equal(created.status, 201);
    const id = (await created.json()).id;
    assert.equal(state.stores.serviceCatalog.get(id).name, "Airtime");
    assert.equal(state.stores.serviceCatalogNameClaims.size, 1);

    const updated = await fetch(base + "/api/admin/services/" + id, {
      method: "PUT", headers, body: JSON.stringify({ ...service, name: "Mobile Airtime" }),
    });
    assert.equal(updated.status, 200);
    assert.equal(state.stores.serviceCatalog.get(id).name, "Mobile Airtime");
    assert.equal(state.stores.serviceCatalogNameClaims.size, 1);

    const status = await fetch(base + "/api/admin/services/" + id + "/status", {
      method: "PATCH", headers, body: JSON.stringify({ status: "disabled" }),
    });
    assert.equal(status.status, 200);
    assert.equal(state.stores.serviceCatalog.get(id).status, "disabled");

    const removed = await fetch(base + "/api/admin/services/" + id, { method: "DELETE" });
    assert.equal(removed.status, 200);
    assert.equal(state.stores.serviceCatalog.size, 0);
    assert.equal(state.stores.serviceCatalogNameClaims.size, 0);

    const events = [...state.stores.adminAuditOutbox.values()];
    assert.equal(events.length, 4);
    assert.deepEqual(events.map(e => e.action).sort(), [
      "service_catalogue_created",
      "service_catalogue_deleted",
      "service_catalogue_status_changed",
      "service_catalogue_updated",
    ]);
    assert.equal(events[0].actorUid, "admin-1");
    assert.equal(events[0].resourceType, "serviceCatalog");
    assert.ok(events.every(e => !JSON.stringify(e).includes("Mobile Airtime")));
    assert.equal(state.legacy.length, 0);
  });
});

test("service catalogue rejects case-insensitive duplicate service names", async () => {
  await withApi(async (base, state) => {
    const first = await fetch(base + "/api/admin/services", {
      method: "POST", headers, body: JSON.stringify(service),
    });
    assert.equal(first.status, 201);
    const duplicate = await fetch(base + "/api/admin/services", {
      method: "POST", headers, body: JSON.stringify({ ...service, name: "AIRTIME" }),
    });
    assert.equal(duplicate.status, 409);
    assert.equal(state.stores.serviceCatalog.size, 1);
    assert.equal(state.stores.adminAuditOutbox.size, 1);
  });
});

test("simultaneous service creates cannot claim the same normalized name twice", async () => {
  await withApi(async (base, state) => {
    const responses = await Promise.all([
      fetch(base + "/api/admin/services", { method: "POST", headers, body: JSON.stringify(service) }),
      fetch(base + "/api/admin/services", { method: "POST", headers, body: JSON.stringify({ ...service, name: "AIRTIME" }) }),
    ]);
    assert.deepEqual(responses.map(r => r.status).sort(), [201, 409]);
    assert.equal(state.stores.serviceCatalog.size, 1);
    assert.equal(state.stores.serviceCatalogNameClaims.size, 1);
    assert.equal(state.stores.adminAuditOutbox.size, 1);
  });
});

test("starter catalogue seed creates once and updates a claimed service on repeat", async () => {
  await withApi(async (base, state) => {
    const first = await fetch(base + "/api/admin/services/seed-starter", {
      method: "POST", headers, body: JSON.stringify({ services: [service] }),
    });
    assert.equal(first.status, 200);
    assert.deepEqual(await first.json(), { created: 1, updated: 0 });

    const second = await fetch(base + "/api/admin/services/seed-starter", {
      method: "POST", headers, body: JSON.stringify({ services: [{ ...service, description: "Updated" }] }),
    });
    assert.equal(second.status, 200);
    assert.deepEqual(await second.json(), { created: 0, updated: 1 });
    assert.equal(state.stores.serviceCatalog.size, 1);
    assert.equal([...state.stores.serviceCatalog.values()][0].description, "Updated");
    assert.equal(state.stores.adminAuditOutbox.size, 2);
    const serviceId = [...state.stores.serviceCatalog.keys()][0];
    const seedEvents = [...state.stores.adminAuditOutbox.values()];
    assert.ok(seedEvents.every(event => event.action === "service_catalogue_seeded"));
    assert.ok(seedEvents.every(event => event.resourceId === serviceId));
    assert.deepEqual(seedEvents[0].changedFields, ["starterSeed"]);
  });
});

test("starter seed claims a single legacy service record without creating a duplicate", async () => {
  await withApi(async (base, state) => {
    state.stores.serviceCatalog.set("legacy-service", { ...service, createdAt: "legacy" });
    const response = await fetch(base + "/api/admin/services/seed-starter", {
      method: "POST", headers, body: JSON.stringify({ services: [{ ...service, description: "Seeded" }] }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { created: 0, updated: 1 });
    assert.equal(state.stores.serviceCatalog.size, 1);
    assert.equal(state.stores.serviceCatalog.get("legacy-service").description, "Seeded");
    assert.equal([...state.stores.serviceCatalogNameClaims.values()][0].serviceId, "legacy-service");
  });
});

test("starter seed rejects duplicate names in one request", async () => {
  await withApi(async (base, state) => {
    const response = await fetch(base + "/api/admin/services/seed-starter", {
      method: "POST", headers,
      body: JSON.stringify({ services: [service, { ...service, name: "AIRTIME" }] }),
    });
    assert.equal(response.status, 400);
    assert.equal(state.stores.serviceCatalog.size, 0);
    assert.equal(state.stores.adminAuditOutbox.size, 0);
  });
});

test("service catalogue mutations roll back when audit outbox creation fails", async () => {
  await withApi(async (base, state) => {
    const created = await fetch(base + "/api/admin/services", {
      method: "POST", headers, body: JSON.stringify(service),
    });
    assert.equal(created.status, 500);
    assert.equal(state.stores.serviceCatalog.size, 0);
    assert.equal(state.stores.serviceCatalogNameClaims.size, 0);
    assert.equal(state.stores.adminAuditOutbox.size, 0);

    const seed = await fetch(base + "/api/admin/services/seed-starter", {
      method: "POST", headers, body: JSON.stringify({ services: [service] }),
    });
    assert.equal(seed.status, 500);
    assert.equal(state.stores.serviceCatalog.size, 0);
    assert.equal(state.stores.serviceCatalogNameClaims.size, 0);
    assert.equal(state.stores.adminAuditOutbox.size, 0);
  }, { failAudit: true });
});

test("service catalogue API rejects invalid categories and requires authentication", async () => {
  await withApi(async (base, state) => {
    const invalid = await fetch(base + "/api/admin/services", {
      method: "POST", headers, body: JSON.stringify({ ...service, category: "Unknown" }),
    });
    assert.equal(invalid.status, 400);
    assert.equal(state.stores.adminAuditOutbox.size, 0);
  });
  await withApi(async base => {
    const response = await fetch(base + "/api/admin/services", {
      method: "POST", headers, body: JSON.stringify(service),
    });
    assert.equal(response.status, 401);
  }, { authorized: false });
});

import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { createServiceProductAdminRouter } from "../src/serviceProductAdminRoutes.js";
import { createAdminAuditRecorder } from "../src/adminAuditRecorder.js";

async function withApi(run, {
  authorized = true,
  superAdmin = true,
  actorUid = "super-admin-1",
  failOutbox = false,
  simulateRetry = false,
  deleteBetweenReadAndCommit = false,
} = {}) {
  const stores = {
    serviceProducts: new Map(),
    privateServiceProductConfig: new Map(),
    adminAuditOutbox: new Map(),
  };
  const versions = new Map();
  const auditIdsSeenByCallback = [];
  const legacyEvents = [];
  let sequence = 0;
  let retryOnce = simulateRetry;
  let interleaveOnce = deleteBetweenReadAndCommit;

  function makeRef(collectionName, id) {
    return { collectionName, id, path: collectionName + "/" + id };
  }

  function versionOf(ref) {
    return versions.get(ref.path) || 0;
  }

  function bump(ref) {
    versions.set(ref.path, versionOf(ref) + 1);
  }

  const db = {
    collection(name) {
      assert.ok(Object.hasOwn(stores, name), "unexpected collection: " + name);
      return {
        doc(id) {
          const generatedId = id || (name === "serviceProducts"
            ? "service-product-" + (++sequence)
            : "generated-" + name + "-" + (++sequence));
          return makeRef(name, generatedId);
        },
      };
    },
    async runTransaction(callback) {
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const staged = [];
        const readVersions = new Map();
        const transaction = {
          async get(ref) {
            readVersions.set(ref.path, versionOf(ref));
            const store = stores[ref.collectionName];
            const value = store.get(ref.id);
            const snapshot = {
              exists: store.has(ref.id),
              data: () => value ? { ...value } : undefined,
            };
            if (interleaveOnce && ref.collectionName === "serviceProducts") {
              interleaveOnce = false;
              store.delete(ref.id);
              bump(ref);
            }
            return snapshot;
          },
          create(ref, data) {
            if (ref.collectionName === "adminAuditOutbox") {
              auditIdsSeenByCallback.push(ref.id);
              if (failOutbox) throw new Error("synthetic outbox create failure");
            }
            staged.push({ operation: "create", ref, data: { ...data } });
          },
          set(ref, data, options) {
            staged.push({
              operation: "set", ref, data: { ...data }, merge: options?.merge === true,
            });
          },
          delete(ref) {
            staged.push({ operation: "delete", ref });
          },
        };

        const result = await callback(transaction);
        if ([...readVersions].some(([path, version]) => {
          const current = versions.get(path) || 0;
          return current !== version;
        })) continue;

        if (retryOnce) {
          retryOnce = false;
          continue;
        }

        const nextStores = Object.fromEntries(Object.entries(stores)
          .map(([name, store]) => [name, new Map(store)]));
        const nextVersions = new Map(versions);
        for (const item of staged) {
          const store = nextStores[item.ref.collectionName];
          const currentVersion = nextVersions.get(item.ref.path) || 0;
          if (item.operation === "create") {
            if (store.has(item.ref.id)) {
              const error = new Error("synthetic already-exists");
              error.code = 6;
              throw error;
            }
            store.set(item.ref.id, item.data);
          } else if (item.operation === "delete") {
            store.delete(item.ref.id);
          } else {
            store.set(item.ref.id, item.merge
              ? { ...(store.get(item.ref.id) || {}), ...item.data }
              : item.data);
          }
          nextVersions.set(item.ref.path, currentVersion + 1);
        }
        for (const [name, nextStore] of Object.entries(nextStores)) {
          stores[name].clear();
          for (const [id, value] of nextStore) stores[name].set(id, value);
        }
        versions.clear();
        for (const [path, version] of nextVersions) versions.set(path, version);
        return result;
      }
      throw new Error("synthetic transaction retry limit exceeded");
    },
  };

  const app = express();
  app.use(express.json());
  app.use("/api", (req, _res, next) => {
    if (authorized) req.firebaseUser = { uid: actorUid };
    next();
  });
  app.use("/api", createAdminAuditRecorder({
    writeEvent: async (event) => { legacyEvents.push(event); },
    retryDelay: async () => {},
  }));
  app.use("/api/admin/service-products", createServiceProductAdminRouter({
    getDb: () => db,
    requireFirebaseAuth: (_req, res, next) => authorized
      ? next() : res.status(401).json({ error: "Authentication required." }),
    requireSuperAdmin: (_req, res, next) => superAdmin
      ? next() : res.status(403).json({ error: "Super administrator access is required." }),
  }));

  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  try {
    await run("http://127.0.0.1:" + address.port, {
      stores, auditIdsSeenByCallback, legacyEvents,
    });
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

const product = {
  service: "gift_cards",
  name: "Gift Card",
  description: "Digital card",
  imageUrl: "https://example.com/card.png",
  category: "US",
  price: 10,
  currency: "USD",
  sortOrder: 1,
  active: false,
  metadata: "provider SKU",
};

test("super-admin service-product operations commit public, private and audit records atomically", async () => {
  await withApi(async (base, state) => {
    const created = await fetch(base + "/api/admin/service-products", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(product),
    });
    assert.equal(created.status, 201);
    const id = (await created.json()).id;
    assert.equal(state.stores.serviceProducts.get(id).metadata, null);
    assert.equal(state.stores.privateServiceProductConfig.get(id).metadata, "provider SKU");

    let events = [...state.stores.adminAuditOutbox.values()];
    assert.equal(events.length, 1);
    assert.equal(events[0].action, "service_product_created");
    assert.equal(events[0].actorUid, "super-admin-1");
    assert.equal(events[0].resourceId, id);
    assert.ok(events[0].changedFields.includes("privateConfiguration"));
    assert.equal(JSON.stringify(events[0]).includes("provider SKU"), false);
    assert.equal(JSON.stringify(events[0]).includes("https://example.com/card.png"), false);

    const updated = await fetch(base + "/api/admin/service-products/" + id, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...product, metadata: "" }),
    });
    assert.equal(updated.status, 200);
    assert.equal(state.stores.privateServiceProductConfig.has(id), false);
    assert.equal(state.stores.serviceProducts.get(id).name, "Gift Card");

    const removed = await fetch(base + "/api/admin/service-products/" + id, { method: "DELETE" });
    assert.equal(removed.status, 200);
    assert.equal(state.stores.serviceProducts.has(id), false);
    assert.equal(state.stores.privateServiceProductConfig.has(id), false);

    events = [...state.stores.adminAuditOutbox.values()];
    assert.equal(events.length, 3);
    assert.deepEqual(events.map((event) => event.action).sort(), [
      "service_product_created", "service_product_deleted", "service_product_updated",
    ]);
    assert.equal(state.legacyEvents.length, 0);
  });
});

test("create, update and delete roll back when audit outbox creation fails", async () => {
  await withApi(async (base, state) => {
    const create = await fetch(base + "/api/admin/service-products", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(product),
    });
    assert.equal(create.status, 500);
    assert.equal(state.stores.serviceProducts.size, 0);
    assert.equal(state.stores.privateServiceProductConfig.size, 0);
    assert.equal(state.stores.adminAuditOutbox.size, 0);

    state.stores.serviceProducts.set("existing-product", {
      service: "gift_cards",
      name: "Before",
      metadata: null,
    });
    state.stores.privateServiceProductConfig.set("existing-product", {
      metadata: "private before",
    });

    const update = await fetch(base + "/api/admin/service-products/existing-product", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(product),
    });
    assert.equal(update.status, 500);
    assert.equal(state.stores.serviceProducts.get("existing-product").name, "Before");
    assert.equal(state.stores.privateServiceProductConfig.get("existing-product").metadata, "private before");
    assert.equal(state.stores.adminAuditOutbox.size, 0);

    const remove = await fetch(base + "/api/admin/service-products/existing-product", {
      method: "DELETE",
    });
    assert.equal(remove.status, 500);
    assert.equal(state.stores.serviceProducts.get("existing-product").name, "Before");
    assert.equal(state.stores.privateServiceProductConfig.get("existing-product").metadata, "private before");
    assert.equal(state.stores.adminAuditOutbox.size, 0);
  }, { failOutbox: true });
});

test("transaction callback retries reuse the same service-product audit event ID", async () => {
  await withApi(async (base, state) => {
    const response = await fetch(base + "/api/admin/service-products", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(product),
    });
    assert.equal(response.status, 201);
    assert.equal(state.auditIdsSeenByCallback.length, 2);
    assert.equal(state.auditIdsSeenByCallback[0], state.auditIdsSeenByCallback[1]);
    assert.equal(state.stores.adminAuditOutbox.size, 1);
  }, { simulateRetry: true });
});

test("update and delete reject missing products without creating audit events", async () => {
  await withApi(async (base, state) => {
    const update = await fetch(base + "/api/admin/service-products/missing-product", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(product),
    });
    assert.equal(update.status, 404);

    const remove = await fetch(base + "/api/admin/service-products/missing-product", {
      method: "DELETE",
    });
    assert.equal(remove.status, 404);
    assert.equal(state.stores.adminAuditOutbox.size, 0);
  });
});

test("a concurrent delete between read and commit causes the update transaction to retry and fail closed", async () => {
  await withApi(async (base, state) => {
    state.stores.serviceProducts.set("product-race", {
      service: "gift_cards",
      name: "Existing",
      metadata: null,
    });
    const update = await fetch(base + "/api/admin/service-products/product-race", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(product),
    });
    assert.equal(update.status, 404);
    assert.equal(state.stores.serviceProducts.has("product-race"), false);
    assert.equal(state.stores.adminAuditOutbox.size, 0);
  }, { deleteBetweenReadAndCommit: true });
});

test("service-product API rejects unsafe artwork URLs, invalid service types and invalid IDs", async () => {
  await withApi(async (base) => {
    const unsafeUrl = await fetch(base + "/api/admin/service-products", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...product, imageUrl: "javascript:alert(1)" }),
    });
    assert.equal(unsafeUrl.status, 400);

    const wrongService = await fetch(base + "/api/admin/service-products", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...product, service: "unknown" }),
    });
    assert.equal(wrongService.status, 400);

    const invalidId = await fetch(base + "/api/admin/service-products/bad%2Fid", {
      method: "DELETE",
    });
    assert.ok([400, 404].includes(invalidId.status));

    const reservedId = await fetch(base + "/api/admin/service-products/__reserved__", {
      method: "DELETE",
    });
    assert.equal(reservedId.status, 400);
  });
});

test("service-product notes reject common credential formats before any write", async () => {
  await withApi(async (base, state) => {
    const unsafeValues = [
      "PAYSTACK_SECRET_KEY=sk_test_12345678901234567890",
      '{"access_token":"opaque-access-token-value"}',
      "Authorization: Bearer abcdefghijklmnopqrstuvwxyz123456",
      "-----BEGIN PRIVATE KEY-----\\nsynthetic-private-key\\n-----END PRIVATE KEY-----",
      "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.signaturevalue123456",
      "ghp_123456789012345678901234567890123456",
    ];
    for (const metadata of unsafeValues) {
      const response = await fetch(base + "/api/admin/service-products", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...product, metadata }),
      });
      assert.equal(response.status, 400, metadata);
    }
    assert.equal(state.stores.serviceProducts.size, 0);
    assert.equal(state.stores.privateServiceProductConfig.size, 0);
    assert.equal(state.stores.adminAuditOutbox.size, 0);
  });
});

test("service-product API requires authentication and super-administrator authorization", async () => {
  await withApi(async (base) => {
    const response = await fetch(base + "/api/admin/service-products", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(product),
    });
    assert.equal(response.status, 401);
  }, { authorized: false });

  await withApi(async (base) => {
    const response = await fetch(base + "/api/admin/service-products", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(product),
    });
    assert.equal(response.status, 403);
  }, { superAdmin: false });
});

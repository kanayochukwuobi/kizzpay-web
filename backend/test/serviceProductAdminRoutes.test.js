import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { createServiceProductAdminRouter } from "../src/serviceProductAdminRoutes.js";

async function withApi(run, { authorized = true, superAdmin = true } = {}) {
  const stores = { serviceProducts: new Map(), privateServiceProductConfig: new Map() };
  let sequence = 0;
  const db = {
    collection(name) {
      const store = stores[name];
      return {
        doc(id) { return {
          id,
          async get() { return { exists: store.has(id), data: () => store.get(id) }; },
          async set(data, options) { store.set(id, options?.merge ? { ...(store.get(id) || {}), ...data } : { ...data }); },
          async delete() { store.delete(id); },
        }; },
      };
    },
    batch() {
      const operations = [];
      return {
        set(ref, data, options) { operations.push(() => ref.set(data, options)); },
        delete(ref) { operations.push(() => ref.delete()); },
        async commit() { for (const operation of operations) await operation(); },
      };
    },
    nextId() { return "product-" + (++sequence); },
  };
  const originalDoc = db.collection("serviceProducts").doc;
  db.collection = ((base) => (name) => {
    const collection = base(name);
    if (name === "serviceProducts") collection.doc = (id) => originalDoc.call(collection, id || db.nextId());
    return collection;
  })(db.collection.bind(db));
  const app = express(); app.use(express.json());
  app.use("/api/admin/service-products", createServiceProductAdminRouter({
    getDb: () => db,
    requireFirebaseAuth: (_req, res, next) => authorized ? next() : res.status(401).json({ error: "Authentication required." }),
    requireSuperAdmin: (_req, res, next) => superAdmin ? next() : res.status(403).json({ error: "Super administrator access is required." }),
  }));
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  try { await run("http://127.0.0.1:" + address.port, stores); }
  finally { await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
}

const product = { service: "gift_cards", name: "Gift Card", description: "Digital card", imageUrl: "https://example.com/card.png", category: "US", price: 10, currency: "USD", sortOrder: 1, active: false, metadata: "provider SKU" };

test("super-admin service-product API stores public and private configuration separately", async () => {
  await withApi(async (base, stores) => {
    const created = await fetch(base + "/api/admin/service-products", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(product) });
    assert.equal(created.status, 201);
    const id = (await created.json()).id;
    assert.equal(stores.serviceProducts.get(id).metadata, null);
    assert.equal(stores.privateServiceProductConfig.get(id).metadata, "provider SKU");
    const updated = await fetch(base + "/api/admin/service-products/" + id, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...product, metadata: "" }) });
    assert.equal(updated.status, 200);
    assert.equal(stores.privateServiceProductConfig.has(id), false);
    assert.equal((await fetch(base + "/api/admin/service-products/" + id, { method: "DELETE" })).status, 200);
    assert.equal(stores.serviceProducts.size, 0);
    assert.equal(stores.privateServiceProductConfig.size, 0);
  });
});

test("super-admin service-product API rejects unsafe artwork URLs and invalid service types", async () => {
  await withApi(async (base) => {
    const response = await fetch(base + "/api/admin/service-products", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...product, imageUrl: "javascript:alert(1)" }) });
    assert.equal(response.status, 400);
    const wrongService = await fetch(base + "/api/admin/service-products", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...product, service: "unknown" }) });
    assert.equal(wrongService.status, 400);
  });
});

test("super-admin service-product API requires authentication", async () => {
  await withApi(async (base) => {
    const response = await fetch(base + "/api/admin/service-products", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(product) });
    assert.equal(response.status, 401);
  }, { authorized: false });
});

test("ordinary administrators cannot read or change private service-product configuration", async () => {
  await withApi(async (base) => {
    const list = await fetch(base + "/api/admin/service-products");
    assert.equal(list.status, 403);
    const create = await fetch(base + "/api/admin/service-products", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(product),
    });
    assert.equal(create.status, 403);
  }, { superAdmin: false });
});

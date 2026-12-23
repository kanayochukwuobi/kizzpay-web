import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { createServiceCatalogueAdminRouter } from "../src/serviceCatalogueAdminRoutes.js";

async function withApi(run, { authorized = true } = {}) {
  const records = new Map(); let sequence = 0;
  const db = {
    collection(name) {
      assert.equal(name, "serviceCatalog");
      return {
        async add(data) { const id = "service-" + (++sequence); records.set(id, { ...data }); return { id }; },
        doc(id) { return {
          async get() { return { exists: records.has(id), data: () => records.get(id) }; },
          async set(data, options) { records.set(id, options?.merge ? { ...(records.get(id) || {}), ...data } : { ...data }); },
          async delete() { records.delete(id); },
        }; },
        where(field, operator, value) {
          assert.equal(field, "name"); assert.equal(operator, "==");
          return { limit: () => ({ get: async () => {
            const found = [...records.entries()].find(([, item]) => item.name === value);
            return found ? { empty: false, docs: [{ ref: this.doc(found[0]) }] } : { empty: true, docs: [] };
          } }) };
        },
      };
    },
    batch() {
      const operations = [];
      return {
        set(ref, data, options) { operations.push(() => ref.set(data, options)); },
        async commit() { for (const operation of operations) await operation(); },
      };
    },
  };
  const app = express(); app.use(express.json());
  app.use("/api/admin/services", createServiceCatalogueAdminRouter({
    getDb: () => db,
    requireFirebaseAuth: (_req, res, next) => authorized ? next() : res.status(401).json({ error: "Authentication required." }),
    requireAdmin: (_req, _res, next) => next(),
  }));
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  try { await run("http://127.0.0.1:" + address.port, records); }
  finally { await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
}

const service = { name: "Airtime", category: "Airtime & Data", icon: "Smartphone", description: "Mobile recharge", keywords: "phone top up", status: "coming_soon", sortOrder: 1 };

test("service catalogue API creates, updates status and deletes services", async () => {
  await withApi(async (base, records) => {
    const created = await fetch(base + "/api/admin/services", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(service) });
    assert.equal(created.status, 201);
    const id = (await created.json()).id;
    const updated = await fetch(base + "/api/admin/services/" + id, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...service, name: "Mobile Airtime" }) });
    assert.equal(updated.status, 200);
    assert.equal(records.get(id).name, "Mobile Airtime");
    const status = await fetch(base + "/api/admin/services/" + id + "/status", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ status: "disabled" }) });
    assert.equal(status.status, 200);
    assert.equal(records.get(id).status, "disabled");
    assert.equal((await fetch(base + "/api/admin/services/" + id, { method: "DELETE" })).status, 200);
    assert.equal(records.size, 0);
  });
});

test("starter catalogue seed creates and updates matching services", async () => {
  await withApi(async (base, records) => {
    const first = await fetch(base + "/api/admin/services/seed-starter", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ services: [service] }) });
    assert.equal(first.status, 200);
    assert.equal((await first.json()).created, 1);
    const second = await fetch(base + "/api/admin/services/seed-starter", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ services: [{ ...service, description: "Updated" }] }) });
    assert.equal(second.status, 200);
    assert.equal((await second.json()).updated, 1);
    assert.equal(records.size, 1);
    assert.equal([...records.values()][0].description, "Updated");
  });
});

test("service catalogue API rejects invalid categories and requires authentication", async () => {
  await withApi(async (base) => {
    const invalid = await fetch(base + "/api/admin/services", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...service, category: "Unknown" }) });
    assert.equal(invalid.status, 400);
  });
  await withApi(async (base) => {
    const response = await fetch(base + "/api/admin/services", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(service) });
    assert.equal(response.status, 401);
  }, { authorized: false });
});

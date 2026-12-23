import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { createAirtimeNetworkAdminRouter } from "../src/airtimeNetworkAdminRoutes.js";

async function withApi(run, { authorized = true } = {}) {
  const records = new Map();
  let sequence = 0;
  const db = { collection(name) {
    assert.equal(name, "airtimeNetworks");
    return {
      async add(data) {
        const id = "network-" + (++sequence);
        records.set(id, { ...data });
        return { id };
      },
      doc(id) {
        return {
          async get() { return { exists: records.has(id), data: () => records.get(id) }; },
          async set(data, options) {
            records.set(id, options?.merge ? { ...(records.get(id) || {}), ...data } : { ...data });
          },
          async delete() { records.delete(id); },
          get id() { return id; },
        };
      },
    };
  } };
  const app = express();
  app.use(express.json());
  app.use("/api/admin/airtime-networks", createAirtimeNetworkAdminRouter({
    getDb: () => db,
    requireFirebaseAuth: (req, res, next) => {
      if (!authorized) return res.status(401).json({ error: "Authentication required." });
      req.firebaseUser = { uid: "admin-1" };
      next();
    },
    requireAdmin: (_req, _res, next) => next(),
  }));
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  try { await run("http://127.0.0.1:" + address.port, records); }
  finally { await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
}

const valid = {
  name: "MTN", code: "MTN", logoUrl: "https://example.com/mtn.png",
  prefixes: ["0803", "0806"], status: "active", sortOrder: 1,
};

test("admin can create, update status, update and delete an airtime network", async () => {
  await withApi(async (base, records) => {
    const created = await fetch(base + "/api/admin/airtime-networks", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(valid),
    });
    assert.equal(created.status, 201);
    const { id } = await created.json();
    assert.equal(records.get(id).code, "MTN");

    const status = await fetch(base + "/api/admin/airtime-networks/" + id + "/status", {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ status: "coming_soon" }),
    });
    assert.equal(status.status, 200);
    assert.equal(records.get(id).active, false);

    const updated = await fetch(base + "/api/admin/airtime-networks/" + id, {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...valid, name: "MTN Nigeria" }),
    });
    assert.equal(updated.status, 200);
    assert.equal(records.get(id).name, "MTN Nigeria");

    const removed = await fetch(base + "/api/admin/airtime-networks/" + id, { method: "DELETE" });
    assert.equal(removed.status, 200);
    assert.equal(records.has(id), false);
  });
});

test("airtime network mutation rejects invalid fields and unknown status", async () => {
  await withApi(async (base) => {
    const invalidResponse = await fetch(base + "/api/admin/airtime-networks", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...valid, logoUrl: "javascript:alert(1)" }),
    });
    assert.equal(invalidResponse.status, 400);
    const statusResponse = await fetch(base + "/api/admin/airtime-networks/network-1/status", {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "unknown" }),
    });
    assert.equal(statusResponse.status, 400);
  });
});

test("airtime network mutation requires authentication", async () => {
  await withApi(async (base) => {
    const response = await fetch(base + "/api/admin/airtime-networks", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(valid),
    });
    assert.equal(response.status, 401);
  }, { authorized: false });
});

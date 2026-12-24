import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { createPromotionAdminRouter } from "../src/promotionAdminRoutes.js";

async function withApi(run, { authorized = true } = {}) {
  const records = new Map(); let sequence = 0;
  const db = { collection(name) {
    assert.equal(name, "promotions");
    return {
      async add(data) { const id = "promotion-" + (++sequence); records.set(id, { ...data }); return { id }; },
      doc(id) { return {
        async get() { return { exists: records.has(id), data: () => records.get(id) }; },
        async set(data, options) { records.set(id, options?.merge ? { ...(records.get(id) || {}), ...data } : { ...data }); },
        async delete() { records.delete(id); },
      }; },
    };
  } };
  const app = express(); app.use(express.json());
  app.use("/api/admin/promotions", createPromotionAdminRouter({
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

const promotion = { label: "KIZZPAY OFFER", title: "Welcome", description: "Introductory offer", action: "Explore", imageUrl: "https://example.com/promo.png", linkUrl: "https://example.com/offer", placement: "dashboard", order: 1, active: false };

test("promotion API creates, updates, toggles and deletes promotions", async () => {
  await withApi(async (base, records) => {
    const created = await fetch(base + "/api/admin/promotions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(promotion) });
    assert.equal(created.status, 201);
    const id = (await created.json()).id;
    const updated = await fetch(base + "/api/admin/promotions/" + id, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...promotion, title: "Updated offer" }) });
    assert.equal(updated.status, 200);
    assert.equal(records.get(id).title, "Updated offer");
    const toggled = await fetch(base + "/api/admin/promotions/" + id + "/active", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ active: true }) });
    assert.equal(toggled.status, 200);
    assert.equal(records.get(id).active, true);
    assert.equal((await fetch(base + "/api/admin/promotions/" + id, { method: "DELETE" })).status, 200);
    assert.equal(records.size, 0);
  });
});

test("promotion API rejects unsafe URLs and invalid placements", async () => {
  await withApi(async (base) => {
    const unsafe = await fetch(base + "/api/admin/promotions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...promotion, linkUrl: "javascript:alert(1)" }) });
    assert.equal(unsafe.status, 400);
    const placement = await fetch(base + "/api/admin/promotions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...promotion, placement: "unknown" }) });
    assert.equal(placement.status, 400);
  });
});

test("promotion API accepts the Fund Wallet placement", async () => {
  await withApi(async (base) => {
    const response = await fetch(base + "/api/admin/promotions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...promotion, placement: "fund_wallet" }),
    });
    assert.equal(response.status, 201);
    const body = await response.json();
    assert.equal(body.promotion.placement, "fund_wallet");
  });
});

test("promotion API requires authentication", async () => {
  await withApi(async (base) => {
    const response = await fetch(base + "/api/admin/promotions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(promotion) });
    assert.equal(response.status, 401);
  }, { authorized: false });
});

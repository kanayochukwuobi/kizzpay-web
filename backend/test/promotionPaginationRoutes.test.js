import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { createPromotionPaginationRouter } from "../src/promotionPaginationRoutes.js";

const SECRET = "test-only-promotion-cursor-secret-32-bytes";
async function withApi({ readCollectionPage = async () => ({ documents: [], hasMore: false, nextCursor: null }), cursorSecret = SECRET, pageSize = 2, recordReadAccess = async () => {} } = {}, run) {
  const app = express();
  app.use("/api", createPromotionPaginationRouter({
    readCollectionPage, cursorSecret, recordReadAccess, customerPageSize: pageSize, adminPageSize: pageSize,
    requireFirebaseAuth: (_req, _res, next) => next(),
    requireAdmin: (_req, _res, next) => next(),
  }));
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  try { await run("http://127.0.0.1:" + address.port); }
  finally { await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
}

test("customer promotion page filters placement and active status with bounded stable ordering", async () => {
  let query;
  await withApi({ readCollectionPage: async (...args) => {
    query = args;
    return {
      documents: [
        { id: "both", data: { title: "Shared", active: true, placement: "both", order: 1 } },
        { id: "inactive", data: { title: "Draft", active: false, placement: "dashboard", order: 2 } },
      ],
      hasMore: false, nextCursor: null,
    };
  } }, async (base) => {
    const response = await fetch(base + "/api/promotions/page?placement=dashboard");
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(body.promotions.map((item) => item.id), ["both"]);
    assert.deepEqual(query, ["promotions", {
      filters: [["active", "==", true], ["placement", "in", ["dashboard", "both"]]],
      orderBy: [
        { field: "order", direction: "asc" },
        { field: "title", direction: "asc" },
        { field: "__name__", direction: "asc" },
      ],
      limit: 2, startAfter: [],
    }]);
  });
});

test("customer promotion page accepts the Fund Wallet placement", async () => {
  let query;
  await withApi({ readCollectionPage: async (...args) => {
    query = args;
    return { documents: [{ id: "fund-banner", data: { title: "Offer", active: true, placement: "fund_wallet", order: 1 } }], hasMore: false, nextCursor: null };
  } }, async (base) => {
    const response = await fetch(base + "/api/promotions/page?placement=fund_wallet");
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.promotions[0].id, "fund-banner");
    assert.deepEqual(query[1].filters, [["active", "==", true], ["placement", "in", ["fund_wallet"]]]);
  });
});

test("customer promotion cursor is signed and placement-bound", async () => {
  await withApi({ readCollectionPage: async () => ({ documents: [], hasMore: true, nextCursor: [2, "Offer", "p1"] }) }, async (base) => {
    const first = await fetch(base + "/api/promotions/page?placement=games");
    const token = (await first.json()).nextCursor;
    assert.equal(typeof token, "string");
    assert.equal((await fetch(base + "/api/promotions/page?placement=games&cursor=" + encodeURIComponent(token))).status, 200);
    assert.equal((await fetch(base + "/api/promotions/page?placement=dashboard&cursor=" + encodeURIComponent(token))).status, 400);
    assert.equal((await fetch(base + "/api/promotions/page?placement=games&cursor=bad")).status, 400);
  });
});

test("admin promotion page is bounded and includes inactive campaigns", async () => {
  let query;
  await withApi({ readCollectionPage: async (...args) => {
    query = args;
    return { documents: [
      { id: "draft", data: { title: "Draft", active: false, placement: "games", order: 4 } },
      { id: "legacy-broken", data: { active: true } },
    ], hasMore: true, nextCursor: ["legacy-broken"] };
  } }, async (base) => {
    const response = await fetch(base + "/api/admin/promotions/page");
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.promotions[0].active, false);
    assert.equal(body.promotions.length, 2);
    assert.equal(body.promotions[1].id, "legacy-broken");
    assert.equal(body.promotions[1].title, "");
    assert.equal(body.hasMore, true);
    assert.equal(typeof body.nextCursor, "string");
    assert.deepEqual(query[1].filters, []);
    assert.deepEqual(query[1].orderBy, [{ field: "__name__", direction: "asc" }]);
    assert.equal(query[1].limit, 2);
  });
});

test("admin promotion listing is audited before reading and fails closed on audit error", async () => {
  const order = [];
  await withApi({
    recordReadAccess: async (_req, action) => { order.push("audit:" + action); },
    readCollectionPage: async () => { order.push("read:promotions"); return { documents: [], hasMore: false, nextCursor: null }; },
  }, async (base) => {
    assert.equal((await fetch(base + "/api/admin/promotions/page")).status, 200);
    assert.deepEqual(order, ["audit:admin_promotions_page", "read:promotions"]);
  });
  let sourceRead = false;
  await withApi({
    recordReadAccess: async () => { throw new Error("audit unavailable"); },
    readCollectionPage: async () => { sourceRead = true; return { documents: [], hasMore: false, nextCursor: null }; },
  }, async (base) => {
    assert.equal((await fetch(base + "/api/admin/promotions/page")).status, 503);
    assert.equal(sourceRead, false);
  });
});

test("promotion pagination validates placement and fails closed without cursor secret", async () => {
  await withApi({ cursorSecret: "weak" }, async (base) => {
    assert.equal((await fetch(base + "/api/promotions/page?placement=dashboard")).status, 503);
  });
  await withApi({}, async (base) => {
    assert.equal((await fetch(base + "/api/promotions/page?placement=unknown")).status, 400);
  });
});

test("promotion URLs reject executable and non-HTTPS schemes", async () => {
  await withApi({ readCollectionPage: async () => ({
    documents: [{
      id: "unsafe",
      data: {
        title: "Offer",
        active: true,
        placement: "dashboard",
        order: 1,
        linkUrl: "javascript:alert(1)",
        imageUrl: "data:text/html,<script>alert(1)</script>",
      },
    }, {
      id: "safe",
      data: {
        title: "Safe offer",
        active: true,
        placement: "dashboard",
        order: 2,
        linkUrl: "https://example.com/offer",
        imageUrl: "/images/promo.webp",
      },
    }],
    hasMore: false,
    nextCursor: null,
  }) }, async (base) => {
    const response = await fetch(base + "/api/promotions/page?placement=dashboard");
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.promotions[0].linkUrl, "");
    assert.equal(body.promotions[0].imageUrl, "");
    assert.equal(body.promotions[1].linkUrl, "https://example.com/offer");
    assert.equal(body.promotions[1].imageUrl, "/images/promo.webp");
  });
});


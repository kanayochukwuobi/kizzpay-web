import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { createDataPlanCursorCodec } from "../src/dataPlanCursor.js";
import { createRefundHistoryAccessAuditRouter } from "../src/refundHistoryAccessRoutes.js";

const SECRET = "refund-history-access-audit-cursor-secret-32-bytes";
const occurredAt = "2026-12-30T14:00:00.000Z";
const eventId = "123e4567-e89b-42d3-a456-426614174000";
const paymentId = "a".repeat(64);
const codec = createDataPlanCursorCodec({ secret: SECRET });
const safeEvent = {
  schemaVersion: 1, eventId, action: "refund_history_read_attempt", outcome: "allowed",
  statusCode: 200, method: "GET", path: "/api/admin/refund-history/page",
  actorUid: "trusted-admin-uid", paymentId, occurredAt,
  expiresAt: new Date(Date.parse(occurredAt) + 90 * 24 * 60 * 60 * 1000),
};

async function withApi({
  authenticated = true, authorized = true, readPage, cursorSecret = SECRET,
} = {}, run) {
  const calls = [];
  const app = express();
  app.use("/api", createRefundHistoryAccessAuditRouter({
    readCollectionPage: async (...args) => {
      calls.push(args);
      return readPage ? readPage(...args) : {
        documents: [{ id: eventId, data: safeEvent }], hasMore: false, nextCursor: null,
      };
    },
    requireFirebaseAuth(_req, res, next) {
      if (!authenticated) return res.status(401).json({ error: "Authentication required." });
      next();
    },
    requireSuperAdmin(_req, res, next) {
      if (!authorized) return res.status(403).json({ error: "Super administrator required." });
      next();
    },
    cursorSecret, pageSize: 2,
  }));
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try { await run("http://127.0.0.1:" + server.address().port, calls); }
  finally { await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
}

test("access audit is super-admin only, bounded and excludes expiry/provider data", async () => {
  await withApi({}, async (base, calls) => {
    const response = await fetch(base + "/api/admin/refund-history-access/page");
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const body = await response.json();
    assert.equal(body.retentionDays, 90);
    assert.deepEqual(body.events[0], {
      id: eventId, action: "refund_history_read_attempt", outcome: "allowed",
      statusCode: 200, actorUid: "trusted-admin-uid", paymentId,
      occurredAt,
    });
    assert.equal(JSON.stringify(body).includes("expiresAt"), false);
    assert.deepEqual(calls[0], ["refundHistoryAccessEvents", {
      filters: [],
      orderBy: [
        { field: "occurredAt", direction: "desc" },
        { field: "__name__", direction: "desc" },
      ],
      limit: 2,
      startAfter: [],
    }]);
  });
});

test("access audit rejects unauthenticated and non-super-admin callers before reading", async () => {
  await withApi({ authenticated: false }, async (base, calls) => {
    assert.equal((await fetch(base + "/api/admin/refund-history-access/page")).status, 401);
    assert.equal(calls.length, 0);
  });
  await withApi({ authorized: false }, async (base, calls) => {
    assert.equal((await fetch(base + "/api/admin/refund-history-access/page")).status, 403);
    assert.equal(calls.length, 0);
  });
});

test("access audit hides malformed events and rejects invalid cursors", async () => {
  await withApi({
    readPage: async () => ({
      documents: [{ id: eventId, data: { ...safeEvent, reference: "raw-payment-reference" } }],
      hasMore: false, nextCursor: null,
    }),
  }, async (base) => {
    const response = await fetch(base + "/api/admin/refund-history-access/page");
    assert.deepEqual((await response.json()).events, []);
  });
  await withApi({}, async (base) => {
    assert.equal((await fetch(base + "/api/admin/refund-history-access/page?cursor=forged")).status, 400);
  });
});

test("access audit cursor preserves timestamp type and ordering", async () => {
  const nextId = "123e4567-e89b-42d3-a456-426614174001";
  const seen = [];
  await withApi({
    readPage: async (_collection, options) => {
      seen.push(options);
      return seen.length === 1
        ? { documents: [{ id: eventId, data: safeEvent }], hasMore: true, nextCursor: [occurredAt, nextId] }
        : { documents: [], hasMore: false, nextCursor: null };
    },
  }, async (base) => {
    const first = await fetch(base + "/api/admin/refund-history-access/page");
    const cursor = (await first.json()).nextCursor;
    const second = await fetch(base + "/api/admin/refund-history-access/page?cursor=" + encodeURIComponent(cursor));
    assert.equal(second.status, 200);
    assert.equal(seen[1].startAfter[0], occurredAt);
    assert.equal(typeof seen[1].startAfter[0], "string");
    assert.equal(seen[1].startAfter[1], nextId);
  });
});

test("access audit fails closed when cursor signing is not configured", async () => {
  await withApi({ cursorSecret: "weak" }, async (base, calls) => {
    assert.equal((await fetch(base + "/api/admin/refund-history-access/page")).status, 503);
    assert.equal(calls.length, 0);
  });
});

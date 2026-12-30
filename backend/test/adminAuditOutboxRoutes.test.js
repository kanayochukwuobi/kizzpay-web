import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { createAdminAuditOutboxRouter } from "../src/adminAuditOutboxRoutes.js";

const SECRET = "test-only-admin-audit-outbox-cursor-secret-32-bytes";

async function withApi(options = {}, run) {
  const app = express();
  app.use("/api", createAdminAuditOutboxRouter({
    readCollectionPage: options.readCollectionPage || (async () => ({ documents: [], hasMore: false })),
    requireFirebaseAuth: (_req, _res, next) => next(),
    requireSuperAdmin: options.requireSuperAdmin || ((_req, _res, next) => next()),
    cursorSecret: options.cursorSecret === undefined ? SECRET : options.cursorSecret,
    pageSize: 2,
  }));
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try { await run("http://127.0.0.1:" + server.address().port); }
  finally { await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
}

test("audit outbox page is super-admin protected, bounded and returns only validated safe fields", async () => {
  let query;
  await withApi({ readCollectionPage: async (...args) => {
    query = args;
    return {
      documents: [
        { id: "b4a3341e-cc6c-4a83-9021-50c74ed44f42", data: {
          schemaVersion: 1,
          eventId: "b4a3341e-cc6c-4a83-9021-50c74ed44f42",
          category: "admin_audit", action: "data_plan_created",
          outcome: "succeeded", severity: "info", actorUid: "admin-1",
          resourceType: "dataPlans", resourceId: "plan-1",
          changedFields: ["name", "price"], method: "POST",
          occurredAt: "2026-12-30T10:00:00.000Z",
          expiresAt: new Date("2027-03-30T10:00:00.000Z"),
        } },
        { id: "f40acb24-ed2d-43a9-bf40-f6fc36a1b7b2", data: {
          schemaVersion: 2,
          eventId: "f40acb24-ed2d-43a9-bf40-f6fc36a1b7b2",
          category: "admin_audit", action: "withdrawal_reversal_signal_received",
          outcome: "succeeded", severity: "warning", actorType: "system",
          actorSystem: "paystack_webhook_worker", sourceEventId: "a".repeat(64),
          resourceType: "withdrawalReversalCases", resourceId: "b".repeat(64),
          changedFields: ["createdAt", "signalCount", "status"],
          occurredAt: "2026-12-30T10:00:00.000Z",
          expiresAt: new Date("2027-03-30T10:00:00.000Z"),
        } },
        { id: "c25c4b19-4a70-4b1f-9729-7cd349a6b2d4", data: {
          eventId: "c25c4b19-4a70-4b1f-9729-7cd349a6b2d4",
          category: "admin_audit", action: "promotion_updated",
          outcome: "succeeded", severity: "warning", actorUid: "admin-2",
          resourceType: "promotions", resourceId: "promotion-2",
          changedFields: ["title", "active"], method: "PUT",
          occurredAt: "2026-12-30T09:00:00.000Z",
          expiresAt: new Date("2027-03-30T09:00:00.000Z"),
        } },
      ],
      hasMore: true, nextCursor: ["2026-12-30T10:00:00.000Z", "event-1"],
    };
  } }, async (base) => {
    const response = await fetch(base + "/api/admin/audit-outbox/page");
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const body = await response.json();
    assert.equal(body.events.length, 2);
    assert.deepEqual(body.events[0].changedFields, ["name", "price"]);
    assert.equal(body.events[0].severity, "info");
    assert.equal(body.events[0].id, "b4a3341e-cc6c-4a83-9021-50c74ed44f42");
    assert.equal("expiresAt" in body.events[0], false);
    assert.equal(body.events[1].actorType, "system");
    assert.equal(body.events[1].actorSystem, "paystack_webhook_worker");
    assert.equal("actorUid" in body.events[1], false);
    assert.equal("sourceEventId" in body.events[1], false);
    assert.equal(body.events[1].method, null);
    assert.equal(body.hasMore, true);
    assert.equal(typeof body.nextCursor, "string");
    assert.equal(query[0], "adminAuditOutbox");
    assert.equal(query[1].limit, 2);
  });
});

test("audit outbox page rejects unauthorized and malformed records", async () => {
  await withApi({ requireSuperAdmin: (_req, res) => res.status(403).end() }, async (base) => {
    assert.equal((await fetch(base + "/api/admin/audit-outbox/page")).status, 403);
  });
  await withApi({ readCollectionPage: async () => ({ documents: [
    { id: "wrong-id", data: { eventId: "other", category: "admin_audit", outcome: "succeeded" } },
    { id: "c25c4b19-4a70-4b1f-9729-7cd349a6b2d4", data: {
      eventId: "c25c4b19-4a70-4b1f-9729-7cd349a6b2d4",
      category: "admin_audit", action: "promotion_updated",
      outcome: "succeeded", severity: "warning", actorUid: "admin-2",
      resourceType: "promotions", resourceId: "promotion-2",
      changedFields: ["title", "active"], method: "PUT",
      occurredAt: "2026-12-30T09:00:00.000Z",
      expiresAt: new Date("2027-03-30T09:00:00.000Z"),
    } },
  ], hasMore: false }) }, async (base) => {
    const body = await (await fetch(base + "/api/admin/audit-outbox/page")).json();
    assert.equal(body.events.length, 1);
    assert.equal(body.events[0].id, "c25c4b19-4a70-4b1f-9729-7cd349a6b2d4");
    assert.equal(body.events[0].actorUid, "admin-2");
  });
});

test("audit outbox page fails closed without cursor secret and rejects invalid cursor", async () => {
  await withApi({ cursorSecret: "weak" }, async (base) => {
    assert.equal((await fetch(base + "/api/admin/audit-outbox/page")).status, 503);
  });
  await withApi({}, async (base) => {
    assert.equal((await fetch(base + "/api/admin/audit-outbox/page?cursor=invalid")).status, 400);
  });
});

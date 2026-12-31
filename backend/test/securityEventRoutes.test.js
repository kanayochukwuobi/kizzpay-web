import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { createSecurityEventRouter } from "../src/securityEventRoutes.js";

const SECRET = "test-only-security-event-cursor-secret-32-bytes";

async function withApi({ readCollectionPage, cursorSecret = SECRET, requireSuperAdmin = (_req, _res, next) => next() } = {}, run) {
  const app = express();
  app.use("/api", createSecurityEventRouter({
    readCollectionPage: readCollectionPage || (async () => ({ documents: [], hasMore: false, nextCursor: null })),
    requireFirebaseAuth: (_req, _res, next) => next(),
    requireSuperAdmin,
    recordReadAccess: async () => {},
    cursorSecret,
    pageSize: 2,
  }));
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  try { await run("http://127.0.0.1:" + address.port); }
  finally { await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
}

test("security events are returned in bounded pages with only safe fields", async () => {
  let query;
  await withApi({
    readCollectionPage: async (...args) => {
      query = args;
      return {
        documents: [{ id: "event-1", data: {
          category: "admin_audit", action: "admin_resource_mutation_failed",
          attemptedAction: "admin_resource_updated", outcome: "rejected",
          severity: "warning", statusCode: 400,
          method: "GET", path: "/api/wallets", actorUid: null,
          ipHash: "hashed-value", userAgent: "browser", occurredAt: "2026-12-23T00:00:00.000Z",
          expiresAt: "private-expiry",
          droppedPreviousWindow: 7,
        } }],
        hasMore: true,
        nextCursor: ["2026-12-23T00:00:00.000Z", "event-1"],
      };
    },
  }, async (base) => {
    const response = await fetch(base + "/api/admin/security-events/page");
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const body = await response.json();
    assert.equal(body.events[0].category, "admin_audit");
    assert.equal(body.events[0].action, "admin_resource_mutation_failed");
    assert.equal(body.events[0].attemptedAction, "admin_resource_updated");
    assert.equal(body.events[0].outcome, "rejected");
    assert.equal(body.events[0].ipHash, "hashed-value");
    assert.equal(body.events[0].droppedPreviousWindow, 7);
    assert.equal("expiresAt" in body.events[0], false);
    assert.equal(body.hasMore, true);
    assert.equal(typeof body.nextCursor, "string");
    assert.deepEqual(query[0], "securityEvents");
    assert.equal(query[1].limit, 2);
  });
});

test("security event endpoint requires super-admin authorization", async () => {
  await withApi({
    requireSuperAdmin: (_req, res) => res.status(403).json({ error: "Super administrator access is required." }),
  }, async (base) => {
    const response = await fetch(base + "/api/admin/security-events/page");
    assert.equal(response.status, 403);
  });
});

test("security event pagination fails closed without a cursor secret", async () => {
  await withApi({ cursorSecret: "weak" }, async (base) => {
    assert.equal((await fetch(base + "/api/admin/security-events/page")).status, 503);
  });
});

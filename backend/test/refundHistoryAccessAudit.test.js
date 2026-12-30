import { createHash } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import {
  createRefundHistoryAccessRecorder,
  REFUND_HISTORY_ACCESS_RETENTION_MS,
} from "../src/refundHistoryAccessAudit.js";

const reference = "kizzpay_0123456789abcdef0123456789abcdef";
const paymentId = createHash("sha256").update(reference).digest("hex");

async function withApi({
  writeEvent = async () => {},
  auth = (req, _res, next) => { req.firebaseUser = { uid: "super-admin-uid" }; next(); },
  superAdmin = (_req, _res, next) => next(),
  clock = () => Date.parse("2026-12-30T14:00:00.000Z"),
  maxWriteAttempts = 3,
  retryDelay = async () => {},
} = {}, run) {
  const events = [];
  const app = express();
  const recordAccess = createRefundHistoryAccessRecorder({
    writeEvent: async (event) => {
      events.push(event);
      return writeEvent(event);
    },
    clock, maxWriteAttempts, retryDelay,
  });
  app.get("/api/admin/refund-history/page", recordAccess, auth, superAdmin, (req, res) => {
    const referenceValue = req.query.reference;
    if (typeof referenceValue !== "string" || !/^kizzpay_[a-f0-9]{32}$/.test(referenceValue)) {
      return res.status(400).json({ error: "Invalid reference." });
    }
    return res.status(200).json({ refunds: [{ providerRefundId: 123, amountMinor: 5000 }] });
  });
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await run("http://127.0.0.1:" + server.address().port, events);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

test("records successful refund history reads with a trusted actor and hashed payment ID only", async () => {
  await withApi({}, async (base, events) => {
    const response = await fetch(base + "/api/admin/refund-history/page?reference=" + reference, {
      headers: { "user-agent": "private browser details" },
    });
    assert.equal(response.status, 200);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(events.length, 1);
    const event = events[0];
    assert.equal(event.actorUid, "super-admin-uid");
    assert.equal(event.paymentId, paymentId);
    assert.equal(event.outcome, "allowed");
    assert.equal(event.statusCode, 200);
    assert.equal(event.action, "refund_history_read_attempt");
    assert.equal(event.method, "GET");
    assert.equal(event.path, "/api/admin/refund-history/page");
    assert.equal(event.expiresAt.getTime() - Date.parse(event.occurredAt), REFUND_HISTORY_ACCESS_RETENTION_MS);
    const json = JSON.stringify(event);
    for (const secret of [reference, "private browser details", "5000", "providerRefundId", "authorization"]) {
      assert.equal(json.includes(secret), false);
    }
  });
});

test("records authentication and authorization denials without trusting supplied actor values", async () => {
  await withApi({
    auth: (req, res, next) => res.status(401).json({ error: "Authentication required." }),
  }, async (base, events) => {
    const response = await fetch(base + "/api/admin/refund-history/page?reference=" + reference);
    assert.equal(response.status, 401);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(events[0].outcome, "unauthenticated");
    assert.equal(events[0].actorUid, null);
    assert.equal(events[0].paymentId, paymentId);
  });

  await withApi({
    auth: (req, _res, next) => { req.firebaseUser = { uid: "ordinary-admin" }; next(); },
    superAdmin: (_req, res) => res.status(403).json({ error: "Super administrator required." }),
  }, async (base, events) => {
    const response = await fetch(base + "/api/admin/refund-history/page?reference=" + reference);
    assert.equal(response.status, 403);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(events[0].outcome, "forbidden");
    assert.equal(events[0].actorUid, "ordinary-admin");
  });
});

test("does not store malformed references and records only fixed audit fields", async () => {
  await withApi({}, async (base, events) => {
    const response = await fetch(base + "/api/admin/refund-history/page?reference=invalid");
    assert.equal(response.status, 400);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(events.length, 1);
    assert.equal(events[0].paymentId, null);
    assert.deepEqual(Object.keys(events[0]).sort(), [
      "action", "actorUid", "eventId", "expiresAt", "method", "occurredAt",
      "outcome", "path", "paymentId", "schemaVersion", "statusCode",
    ].sort());
  });
});

test("retries transient writes using the same event ID and never changes the read response", async () => {
  let attempts = 0;
  const ids = [];
  await withApi({
    maxWriteAttempts: 3,
    retryDelay: async () => {},
    writeEvent: async (event) => {
      attempts += 1;
      ids.push(event.eventId);
      if (attempts < 3) throw Object.assign(new Error("private database details"), { code: "unavailable" });
    },
  }, async (base, events) => {
    const response = await fetch(base + "/api/admin/refund-history/page?reference=" + reference);
    assert.equal(response.status, 200);
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(attempts, 3);
    assert.equal(events.length, 3);
    assert.equal(new Set(ids).size, 1);
  });
});

test("validates recorder configuration", () => {
  assert.throws(() => createRefundHistoryAccessRecorder({}), /configuration is invalid/);
  assert.throws(() => createRefundHistoryAccessRecorder({
    writeEvent: async () => {}, maxWriteAttempts: 6,
  }), /configuration is invalid/);
});

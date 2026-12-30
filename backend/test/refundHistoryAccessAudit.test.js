import { createHash } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import {
  createRefundHistoryAccessRecorder,
  REFUND_HISTORY_ACCESS_RETENTION_MS,
} from "../src/refundHistoryAccessAudit.js";

const reference = "kizzpay_0123456789abcdef0123456789abcdef";
const paymentId = createHash("sha256").update(reference).digest("hex");
const baseTime = Date.parse("2026-12-30T14:00:00.000Z");

test("records an authorized read durably with trusted UID and hashed payment ID only", async () => {
  const events = [];
  const record = createRefundHistoryAccessRecorder({
    writeEvent: async (event) => events.push(event),
    clock: () => baseTime,
  });
  const eventId = await record({
    firebaseUser: { uid: "super-admin-uid" },
    query: { reference },
    headers: { "user-agent": "private browser details" },
    ip: "203.0.113.10",
  });
  assert.equal(events.length, 1);
  const event = events[0];
  assert.equal(eventId, event.eventId);
  assert.equal(event.actorUid, "super-admin-uid");
  assert.equal(event.paymentId, paymentId);
  assert.equal(event.outcome, "authorized");
  assert.equal(event.action, "refund_history_read_attempt");
  assert.equal(event.method, "GET");
  assert.equal(event.path, "/api/admin/refund-history/page");
  assert.equal(event.expiresAt.getTime() - Date.parse(event.occurredAt), REFUND_HISTORY_ACCESS_RETENTION_MS);
  const json = JSON.stringify(event);
  for (const secret of [reference, "private browser details", "203.0.113.10", "amountMinor", "providerRefundId"]) {
    assert.equal(json.includes(secret), false);
  }
  assert.deepEqual(Object.keys(event).sort(), [
    "action", "actorUid", "eventId", "expiresAt", "method", "occurredAt",
    "outcome", "path", "paymentId", "schemaVersion",
  ].sort());
});

test("records malformed payment references only as an authorized attempt with no payment identifier", async () => {
  const events = [];
  const record = createRefundHistoryAccessRecorder({
    writeEvent: async (event) => events.push(event),
    clock: () => baseTime,
  });
  await record({ firebaseUser: { uid: "super-admin-uid" }, query: { reference: "invalid" } });
  assert.equal(events.length, 1);
  assert.equal(events[0].paymentId, null);
  assert.equal(events[0].outcome, "authorized");
});

test("retries transient writes using the same event identity and resolves only after persistence", async () => {
  const events = [];
  const attemptedIds = [];
  let attempts = 0;
  const record = createRefundHistoryAccessRecorder({
    maxWriteAttempts: 3,
    retryDelay: async () => {},
    clock: () => baseTime,
    writeEvent: async (event) => {
      attempts += 1;
      attemptedIds.push(event.eventId);
      if (attempts < 3) throw Object.assign(new Error("private database details"), { code: "unavailable" });
      events.push(event);
    },
  });
  const id = await record({ firebaseUser: { uid: "admin-1" }, query: { reference } });
  assert.equal(attempts, 3);
  assert.equal(events.length, 1);
  assert.equal(id, events[0].eventId);
  assert.equal(new Set(attemptedIds).size, 1);
});

test("rejects an authorized attempt if the audit write remains unavailable", async () => {
  let attempts = 0;
  const record = createRefundHistoryAccessRecorder({
    maxWriteAttempts: 2,
    retryDelay: async () => {},
    clock: () => baseTime,
    writeEvent: async () => {
      attempts += 1;
      throw Object.assign(new Error("private database details"), { code: "unavailable" });
    },
  });
  await assert.rejects(
    () => record({ firebaseUser: { uid: "admin-1" }, query: { reference } }),
    { code: "unavailable" },
  );
  assert.equal(attempts, 2);
});

test("requires a trusted authenticated UID and validates recorder configuration", async () => {
  assert.throws(() => createRefundHistoryAccessRecorder({}), /configuration is invalid/);
  assert.throws(() => createRefundHistoryAccessRecorder({
    writeEvent: async () => {}, maxWriteAttempts: 6,
  }), /configuration is invalid/);
  const record = createRefundHistoryAccessRecorder({ writeEvent: async () => {} });
  await assert.rejects(() => record({ query: { reference } }), /verified super-administrator UID/);
});

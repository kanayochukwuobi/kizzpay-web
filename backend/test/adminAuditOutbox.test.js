import test from "node:test";
import assert from "node:assert/strict";
import {
  createAdminAuditOutboxEvent,
  createWithdrawalReversalAuditOutboxEvent,
  createWithdrawalServiceAuditOutboxEvent,
  isValidAdminAuditOutboxEvent,
} from "../src/adminAuditOutbox.js";

const EVENT_ID = "b4a3341e-cc6c-4a83-9021-50c74ed44f42";
const OCCURRED_AT = "2026-12-30T10:00:00.000Z";

function create(overrides = {}) {
  return createAdminAuditOutboxEvent({
    eventId: EVENT_ID,
    action: "data_plan_created",
    actorUid: "admin-uid",
    resourceType: "dataPlans",
    resourceId: "plan-123",
    changedFields: ["price", "name"],
    method: "POST",
    occurredAt: OCCURRED_AT,
    ...overrides,
  });
}

test("shared audit builder produces a canonical versioned event with a 90-day expiry", () => {
  const event = create();
  assert.equal(event.schemaVersion, 1);
  assert.equal(event.category, "admin_audit");
  assert.equal(event.outcome, "succeeded");
  assert.equal(event.severity, "info");
  assert.deepEqual(event.changedFields, ["name", "price"]);
  assert.equal(event.eventId, EVENT_ID);
  assert.equal(event.expiresAt.getTime() - Date.parse(OCCURRED_AT), 90 * 24 * 60 * 60 * 1000);
  assert.equal(isValidAdminAuditOutboxEvent(event, { documentId: EVENT_ID }), true);
  assert.equal(isValidAdminAuditOutboxEvent(event, { documentId: "different-id" }), false);
});

test("shared builder supports warning severity for a committed release transition", () => {
  const event = create({
    action: "withdrawal_owner_approval_released",
    resourceType: "withdrawalRequests",
    resourceId: "request-123",
    severity: "warning",
  });
  assert.equal(event.severity, "warning");
  assert.equal(isValidAdminAuditOutboxEvent(event, { documentId: EVENT_ID }), true);
});

test("builder rejects malformed IDs, actors, resource identity and action names", () => {
  for (const overrides of [
    { eventId: "not-a-uuid" },
    { actorUid: " admin-with-surrounding-space " },
    { actorUid: "" },
    { resourceType: "bad/type" },
    { resourceId: "bad/path" },
    { action: "UPPER_CASE" },
    { action: "unregistered_admin_action" },
    { action: "promotion_created", resourceType: "dataPlans" },
    { action: "withdrawal_reversal_signal_received", resourceType: "withdrawalReversalCases" },
    { method: "GET" },
  ]) {
    assert.throws(() => create(overrides), TypeError);
  }
});

test("builder rejects unsafe, duplicate or excessive changed-field names", () => {
  assert.throws(() => create({ changedFields: "name" }), TypeError);
  for (const changedFields of [
    ["email"],
    ["transactionPin"],
    ["safe", "safe"],
    Array.from({ length: 31 }, (_, index) => "field" + index),
    ["bad field"],
  ]) {
    assert.throws(() => create({ changedFields }), TypeError);
  }
});

test("validator accepts legacy events without schemaVersion but rejects unexpected fields", () => {
  const event = { ...create() };
  delete event.schemaVersion;
  assert.equal(isValidAdminAuditOutboxEvent(event, { documentId: EVENT_ID }), true);
  assert.equal(isValidAdminAuditOutboxEvent({
    ...event,
    submittedValue: "must-not-be-stored",
  }, { documentId: EVENT_ID }), false);
});

test("system audit v2 identifies the webhook worker without fabricating an administrator actor", () => {
  const event = createWithdrawalReversalAuditOutboxEvent({
    eventId: EVENT_ID,
    sourceEventId: "a".repeat(64),
    resourceId: "b".repeat(64),
    changedFields: ["signalCount", "status", "createdAt"],
    occurredAt: OCCURRED_AT,
  });
  assert.equal(event.schemaVersion, 2);
  assert.equal(event.actorType, "system");
  assert.equal(event.actorSystem, "paystack_webhook_worker");
  assert.equal(event.action, "withdrawal_reversal_signal_received");
  assert.equal(event.resourceType, "withdrawalReversalCases");
  assert.equal(Object.hasOwn(event, "actorUid"), false);
  assert.equal(Object.hasOwn(event, "method"), false);
  assert.deepEqual(event.changedFields, ["createdAt", "signalCount", "status"]);
  assert.equal(isValidAdminAuditOutboxEvent(event, { documentId: EVENT_ID }), true);

  for (const invalid of [
    { ...event, actorType: "admin" },
    { ...event, actorSystem: "unknown_worker" },
    { ...event, sourceEventId: "not-a-hash" },
    { ...event, action: "withdrawal_reversal_compensated" },
    { ...event, resourceType: "withdrawalRequests" },
    { ...event, actorUid: "pretend-human" },
    { ...event, rawPayload: "must-not-be-stored" },
    { ...event, changedFields: ["accountNumberLast4"] },
  ]) {
    assert.equal(isValidAdminAuditOutboxEvent(invalid, { documentId: EVENT_ID }), false);
  }
});

test("withdrawal-service schema v2 records only registered internal transitions", () => {
  const event = createWithdrawalServiceAuditOutboxEvent({
    eventId: EVENT_ID,
    action: "withdrawal_settled",
    resourceId: "b".repeat(64),
    changedFields: ["status", "ledgerId", "settledAt", "providerStatus"],
    occurredAt: OCCURRED_AT,
  });
  assert.equal(event.schemaVersion, 2);
  assert.equal(event.actorType, "system");
  assert.equal(event.actorSystem, "withdrawal_service");
  assert.equal(event.action, "withdrawal_settled");
  assert.equal(event.resourceType, "withdrawalRequests");
  assert.equal(Object.hasOwn(event, "actorUid"), false);
  assert.equal(Object.hasOwn(event, "sourceEventId"), false);
  assert.equal(isValidAdminAuditOutboxEvent(event, { documentId: EVENT_ID }), true);
  for (const invalid of [
    { ...event, actorSystem: "paystack_webhook_worker" },
    { ...event, action: "withdrawal_reversal_signal_received" },
    { ...event, action: "withdrawal_owner_approval_started" },
    { ...event, changedFields: ["providerTransferCode"] },
    { ...event, changedFields: ["amountMinor"] },
    { ...event, sourceEventId: "a".repeat(64) },
  ]) {
    assert.equal(isValidAdminAuditOutboxEvent(invalid, { documentId: EVENT_ID }), false);
  }
});

test("validator rejects expired or malformed events and sensitive field names", () => {
  const event = create();
  assert.equal(isValidAdminAuditOutboxEvent({
    ...event,
    expiresAt: new Date(Date.parse(OCCURRED_AT) - 1),
  }, { documentId: EVENT_ID }), false);
  assert.equal(isValidAdminAuditOutboxEvent({
    ...event,
    expiresAt: new Date(Date.parse(OCCURRED_AT) + 30 * 24 * 60 * 60 * 1000),
  }, { documentId: EVENT_ID }), false);
  assert.equal(isValidAdminAuditOutboxEvent({
    ...event,
    changedFields: ["email"],
  }, { documentId: EVENT_ID }), false);
  assert.equal(isValidAdminAuditOutboxEvent({
    ...event,
    severity: "critical",
  }, { documentId: EVENT_ID }), false);
});

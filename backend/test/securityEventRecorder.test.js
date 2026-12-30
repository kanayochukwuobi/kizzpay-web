import test from "node:test";
import assert from "node:assert/strict";
import { createSecurityEventRecorder } from "../src/securityEventRecorder.js";

test("records security responses without persisting raw IP addresses", async () => {
  const events = [];
  const record = createSecurityEventRecorder({
    hashSecret: "test-security-log-secret-that-is-at-least-32-bytes",
    writeEvent: async (event) => events.push(event),
    clock: () => 1_800_000_000_000,
  });
  record({ ip: "203.0.113.10", path: "/api/admin/overview", method: "GET", headers: { "user-agent": "test" } }, { statusCode: 429 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(events.length, 1);
  assert.equal(events[0].category, "rate_limit");
  assert.equal(events[0].statusCode, 429);
  assert.equal(events[0].ipHash.length, 64);
  assert.equal(JSON.stringify(events[0]).includes("203.0.113.10"), false);
  assert.equal(events[0].userAgent, "test");
});

test("deduplicates repeated events from one source in the same window", async () => {
  const events = [];
  const record = createSecurityEventRecorder({
    writeEvent: async (event) => events.push(event),
    clock: () => 1_800_000_000_000,
  });
  const req = { ip: "203.0.113.11", path: "/api/wallets", method: "GET", headers: {} };
  record(req, { statusCode: 401 });
  record(req, { statusCode: 401 });
  record(req, { statusCode: 403 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(events.length, 2);
  assert.deepEqual(events.map((event) => event.category).sort(), ["authentication_failure", "authorization_failure"]);
});

test("ignores successful responses and validates recorder limits", () => {
  const record = createSecurityEventRecorder({ writeEvent: async () => {} });
  record({ ip: "127.0.0.1", path: "/", method: "GET", headers: {} }, { statusCode: 200 });
  assert.throws(() => createSecurityEventRecorder({ writeEvent: async () => {}, windowMs: 1 }), /limits are invalid/i);
});


test("security event persistence has a per-window write cap", async () => {
  const events = [];
  let time = 1_800_000_000_000;
  const record = createSecurityEventRecorder({
    writeEvent: async (event) => events.push(event),
    maxEventsPerWindow: 1,
    clock: () => time,
  });
  record({ ip: "192.0.2.20", path: "/api/a", method: "GET", headers: {} }, { statusCode: 429 });
  record({ ip: "192.0.2.21", path: "/api/b", method: "GET", headers: {} }, { statusCode: 429 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(events.length, 1);
  time += 60_000;
  record({ ip: "192.0.2.22", path: "/api/c", method: "GET", headers: {} }, { statusCode: 429 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(events.length, 2);
  assert.equal(events[1].droppedPreviousWindow, 1);
});


test("retries transient security-event writes with one stable event identity", async () => {
  const events = [];
  const attemptedIds = [];
  let attempts = 0;
  const record = createSecurityEventRecorder({
    maxWriteAttempts: 3,
    retryDelay: async () => {},
    writeEvent: async (event) => {
      attempts += 1;
      attemptedIds.push(event.eventId);
      if (attempts < 3) throw Object.assign(new Error("temporary write failure"), { code: "unavailable" });
      events.push(event);
    },
    clock: () => 1_800_000_000_000,
  });
  record({ ip: "203.0.113.90", path: "/api/admin/overview", method: "GET", headers: {} }, { statusCode: 403 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(attempts, 3);
  assert.equal(events.length, 1);
  assert.match(events[0].eventId, /^[0-9a-f-]{36}$/i);
  assert.equal(new Set(attemptedIds).size, 1);
  assert.equal(attemptedIds[0], events[0].eventId);
});

test("allows a later event to retry after all persistence attempts fail", async () => {
  let attempts = 0;
  const events = [];
  let fail = true;
  const record = createSecurityEventRecorder({
    maxWriteAttempts: 1,
    retryDelay: async () => {},
    writeEvent: async (event) => {
      attempts += 1;
      if (fail) throw Object.assign(new Error("temporary write failure"), { code: "unavailable" });
      events.push(event);
    },
    clock: () => 1_800_000_000_000,
  });
  const request = { ip: "203.0.113.91", path: "/api/admin/overview", method: "GET", headers: {} };
  const response = { statusCode: 403 };
  record(request, response);
  await new Promise((resolve) => setImmediate(resolve));
  fail = false;
  record(request, response);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(attempts, 2);
  assert.equal(events.length, 1);
});


test("preserves same-source security events for different API endpoints", async () => {
  const events = [];
  const record = createSecurityEventRecorder({
    writeEvent: async (event) => events.push(event),
    clock: () => 1_800_000_000_000,
  });
  const headers = {};
  record({ ip: "203.0.113.12", path: "/api/wallets", method: "GET", headers }, { statusCode: 401 });
  record({ ip: "203.0.113.12", path: "/api/payments", method: "GET", headers }, { statusCode: 401 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(events.length, 2);
  assert.deepEqual(events.map((event) => event.path).sort(), ["/api/payments", "/api/wallets"]);
});

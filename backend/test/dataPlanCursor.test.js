import test from "node:test";
import assert from "node:assert/strict";
import { createDataPlanCursorCodec } from "../src/dataPlanCursor.js";

const SECRET = "test-only-catalogue-cursor-secret-32-bytes-minimum";

function sample(overrides = {}) {
  return {
    networkId: "network_mtn",
    category: "monthly",
    values: [true, 4, 500, "plan-123"],
    ...overrides,
  };
}

test("signed data-plan cursors round-trip their ordered values and query scope", () => {
  const codec = createDataPlanCursorCodec({ secret: SECRET, now: () => 1_800_000_000 });
  const token = codec.encode(sample());
  assert.equal(typeof token, "string");
  assert.deepEqual(codec.decode(token, { networkId: "network_mtn", category: "monthly" }), {
    ok: true,
    values: [true, 4, 500, "plan-123"],
  });
});

test("cursor cannot be reused for a different network or category", () => {
  const codec = createDataPlanCursorCodec({ secret: SECRET, now: () => 1_800_000_000 });
  const token = codec.encode(sample());
  assert.deepEqual(codec.decode(token, { networkId: "network_airtel", category: "monthly" }), {
    ok: false,
    error: "cursor_scope_mismatch",
  });
  assert.deepEqual(codec.decode(token, { networkId: "network_mtn", category: "weekly" }), {
    ok: false,
    error: "cursor_scope_mismatch",
  });
});

test("cursor signature tampering and malformed tokens fail closed", () => {
  const codec = createDataPlanCursorCodec({ secret: SECRET, now: () => 1_800_000_000 });
  const token = codec.encode(sample());
  const [payload, signature] = token.split(".");
  const changedSignature = (signature[0] === "a" ? "b" : "a") + signature.slice(1);
  for (const candidate of [payload + "." + changedSignature, "not-a-cursor", "", "x".repeat(2049)]) {
    assert.deepEqual(codec.decode(candidate, { networkId: "network_mtn", category: "monthly" }), {
      ok: false,
      error: "invalid_cursor",
    });
  }
});

test("expired cursors are rejected", () => {
  let currentTime = 1_800_000_000;
  const codec = createDataPlanCursorCodec({ secret: SECRET, ttlSeconds: 60, now: () => currentTime });
  const token = codec.encode(sample());
  currentTime += 61;
  assert.deepEqual(codec.decode(token, { networkId: "network_mtn", category: "monthly" }), {
    ok: false,
    error: "invalid_cursor",
  });
});

test("cursor codec rejects weak secrets, unsafe lifetimes and invalid cursor values", () => {
  assert.throws(() => createDataPlanCursorCodec({ secret: "short" }), /at least 32 bytes/);
  assert.throws(() => createDataPlanCursorCodec({ secret: SECRET, ttlSeconds: 30 }), /between 60 seconds/);
  const codec = createDataPlanCursorCodec({ secret: SECRET, now: () => 1_800_000_000 });
  for (const values of [
    [1, 4, 500, "plan-123"],
    [true, -1, 500, "plan-123"],
    [true, 4, 0, "plan-123"],
    [true, 4, 500, ""],
    [true, 4, 500],
  ]) {
    assert.throws(() => codec.encode(sample({ values })), /cursor values are invalid/);
  }
});


test("security event cursors accept a bounded ISO timestamp and document ID", () => {
  const codec = createDataPlanCursorCodec({ secret: SECRET, now: () => 1_800_000_000 });
  const token = codec.encode({
    networkId: "security_events",
    category: "admin_security_events",
    values: ["2026-12-23T00:00:00.000Z", "event-123"],
  });
  assert.deepEqual(codec.decode(token, {
    networkId: "security_events",
    category: "admin_security_events",
  }), { ok: true, values: ["2026-12-23T00:00:00.000Z", "event-123"] });
});

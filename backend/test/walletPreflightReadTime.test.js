import assert from "node:assert/strict";
import test from "node:test";
import { validateWalletPreflightReadTime } from "../src/wallet/walletPreflightReadTime.js";

const NOW = Date.parse("2026-12-30T10:00:00.000Z");

test("accepts an explicit recent microsecond-precision read time", () => {
  const result = validateWalletPreflightReadTime({
    readTime: "2026-12-30T09:59:30.123456Z",
    nowMs: NOW,
  });
  assert.equal(result.mode, "recent");
  assert.equal(result.canonicalReadTime, "2026-12-30T09:59:30.123456000Z");
});

test("rejects a recent read time older than one hour", () => {
  assert.throws(
    () => validateWalletPreflightReadTime({
      readTime: "2026-12-30T08:59:59.999999Z",
      nowMs: NOW,
    }),
    (error) => error.code === "PREFLIGHT_READ_TIME_TOO_OLD",
  );
});

test("rejects a future snapshot time", () => {
  assert.throws(
    () => validateWalletPreflightReadTime({
      readTime: "2026-12-30T10:00:00.000001Z",
      nowMs: NOW,
    }),
    (error) => error.code === "PREFLIGHT_READ_TIME_IN_FUTURE",
  );
});

test("rejects a timestamp with sub-microsecond precision in recent mode", () => {
  assert.throws(
    () => validateWalletPreflightReadTime({
      readTime: "2026-12-30T09:59:30.123456001Z",
      nowMs: NOW,
    }),
    (error) => error.code === "PREFLIGHT_READ_TIME_PRECISION_INVALID",
  );
});

test("requires explicit PITR confirmation", () => {
  assert.throws(
    () => validateWalletPreflightReadTime({
      readTime: "2026-12-25T10:00:00Z",
      mode: "pitr",
      earliestVersionTime: "2026-12-24T00:00:00Z",
      nowMs: NOW,
    }),
    (error) => error.code === "PREFLIGHT_PITR_CONFIRMATION_REQUIRED",
  );
});

test("accepts a whole-minute PITR read time within seven days and after earliestVersionTime", () => {
  const result = validateWalletPreflightReadTime({
    readTime: "2026-12-25T10:00:00Z",
    mode: "pitr",
    pitrEnabled: true,
    earliestVersionTime: "2026-12-24T00:00:00Z",
    nowMs: NOW,
  });
  assert.equal(result.mode, "pitr");
  assert.equal(result.canonicalReadTime, "2026-12-25T10:00:00.000000000Z");
});

test("rejects PITR timestamps that are not whole-minute values", () => {
  assert.throws(
    () => validateWalletPreflightReadTime({
      readTime: "2026-12-25T10:00:01Z",
      mode: "pitr",
      pitrEnabled: true,
      earliestVersionTime: "2026-12-24T00:00:00Z",
      nowMs: NOW,
    }),
    (error) => error.code === "PREFLIGHT_PITR_MINUTE_PRECISION_REQUIRED",
  );
});

test("rejects a PITR read time earlier than earliestVersionTime", () => {
  assert.throws(
    () => validateWalletPreflightReadTime({
      readTime: "2026-12-24T00:00:00Z",
      mode: "pitr",
      pitrEnabled: true,
      earliestVersionTime: "2026-12-24T00:01:00Z",
      nowMs: NOW,
    }),
    (error) => error.code === "PREFLIGHT_BEFORE_EARLIEST_VERSION",
  );
});

test("rejects a PITR read time outside the seven-day window", () => {
  assert.throws(
    () => validateWalletPreflightReadTime({
      readTime: "2026-12-23T09:59:00Z",
      mode: "pitr",
      pitrEnabled: true,
      earliestVersionTime: "2026-12-20T00:00:00Z",
      nowMs: NOW,
    }),
    (error) => error.code === "PREFLIGHT_PITR_READ_TIME_TOO_OLD",
  );
});

test("rejects unknown modes and invalid operator clocks", () => {
  assert.throws(
    () => validateWalletPreflightReadTime({
      readTime: "2026-12-30T09:59:30.123456Z",
      mode: "live",
      nowMs: NOW,
    }),
    (error) => error.code === "PREFLIGHT_READ_TIME_MODE_INVALID",
  );
  assert.throws(
    () => validateWalletPreflightReadTime({
      readTime: "2026-12-30T09:59:30.123456Z",
      nowMs: Number.NaN,
    }),
    (error) => error.code === "PREFLIGHT_CLOCK_INVALID",
  );
});

test("normalizes an operator-supplied timezone offset to UTC", () => {
  const result = validateWalletPreflightReadTime({
    readTime: "2026-12-30T10:00:00.123456+02:00",
    nowMs: Date.parse("2026-12-30T08:30:00.000Z"),
  });
  assert.equal(result.canonicalReadTime, "2026-12-30T08:00:00.123456000Z");
});

test("rejects calendar dates that JavaScript would otherwise normalize", () => {
  assert.throws(
    () => validateWalletPreflightReadTime({
      readTime: "2026-02-30T09:00:00Z",
      nowMs: NOW,
    }),
    (error) => error.code === "PREFLIGHT_READ_TIME_INVALID",
  );
});

test("requires earliestVersionTime when PITR mode is selected", () => {
  assert.throws(
    () => validateWalletPreflightReadTime({
      readTime: "2026-12-25T10:00:00Z",
      mode: "pitr",
      pitrEnabled: true,
      nowMs: NOW,
    }),
    (error) => error.code === "PREFLIGHT_READ_TIME_INVALID",
  );
});

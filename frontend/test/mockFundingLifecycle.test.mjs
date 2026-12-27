import test from "node:test";
import assert from "node:assert/strict";
import { FUNDING_CHECKOUT_TIMEOUT_MS } from "../lib/fundingAttemptState.mjs";
import { createMockFundingLifecycle } from "./fixtures/mockFundingLifecycle.mjs";

function createHarness(startAt = 1_800_000_000_000) {
  let now = startAt;
  const lifecycle = createMockFundingLifecycle({ now: () => now });
  return {
    lifecycle,
    setNow(value) { now = value; },
    now() { return now; },
  };
}

test("the five-minute clock begins only after the mock checkout has loaded", () => {
  const { lifecycle, now } = createHarness();
  lifecycle.beginAttempt({ reference: "mock-old", amountMinor: 25000 });

  assert.equal(lifecycle.snapshot().phase, "initializing");
  assert.equal(lifecycle.snapshot().attempts[0].checkoutDeadline, null);
  assert.equal(lifecycle.expireCheckout(), false);

  lifecycle.checkoutLoaded("mock-old");
  const attempt = lifecycle.snapshot().attempts[0];
  assert.equal(attempt.checkoutLoadedAt, now());
  assert.equal(attempt.checkoutDeadline, now() + FUNDING_CHECKOUT_TIMEOUT_MS);
});

test("a checkout expires at exactly five minutes and releases the funding form", () => {
  const { lifecycle, setNow, now } = createHarness();
  lifecycle.beginAttempt({ reference: "mock-timeout", amountMinor: 25000 });
  lifecycle.checkoutLoaded("mock-timeout");

  setNow(now() + FUNDING_CHECKOUT_TIMEOUT_MS - 1);
  assert.equal(lifecycle.expireCheckout(), false);

  setNow(now() + 1);
  assert.equal(lifecycle.expireCheckout(), true);
  const state = lifecycle.snapshot();
  const attempt = state.attempts[0];

  assert.equal(state.phase, "fund_form");
  assert.equal(state.activeReference, null);
  assert.equal(state.canStartNewAttempt, true);
  assert.equal(attempt.status, "abandoned");
  assert.equal(attempt.providerStatus, "pending");
  assert.equal(attempt.abandonmentReason, "timeout");
  assert.equal(attempt.abandonmentPersisted, true);
});

test("browser Back abandons the foreground checkout and retains its reference", () => {
  const { lifecycle } = createHarness();
  lifecycle.beginAttempt({ reference: "mock-back", amountMinor: 12000 });
  lifecycle.checkoutLoaded("mock-back");

  assert.equal(lifecycle.browserBack("mock-back"), true);
  const state = lifecycle.snapshot();
  assert.equal(state.phase, "fund_form");
  assert.equal(state.activeReference, null);
  assert.equal(state.attempts[0].status, "abandoned");
  assert.equal(state.attempts[0].abandonmentReason, "browser_back");
  assert.equal(state.attempts[0].reference, "mock-back");
});

test("the explicit Leave Page action returns to the funding form", () => {
  const { lifecycle } = createHarness();
  lifecycle.beginAttempt({ reference: "mock-leave", amountMinor: 50000 });
  lifecycle.checkoutLoaded("mock-leave");

  lifecycle.leavePage("mock-leave");
  const state = lifecycle.snapshot();
  assert.equal(state.phase, "fund_form");
  assert.equal(state.activeReference, null);
  assert.equal(state.attempts[0].status, "abandoned");
  assert.equal(state.attempts[0].abandonmentReason, "leave_page");
});

test("closing the mock checkout marks the attempt abandoned without losing its history", () => {
  const { lifecycle } = createHarness();
  lifecycle.beginAttempt({ reference: "mock-cancel", amountMinor: 15000 });
  lifecycle.checkoutLoaded("mock-cancel");

  lifecycle.cancelCheckout("mock-cancel");
  const state = lifecycle.snapshot();
  assert.equal(state.phase, "fund_form");
  assert.equal(state.attempts[0].status, "abandoned");
  assert.equal(state.attempts[0].abandonmentReason, "cancelled");
  assert.equal(state.attempts[0].providerStatus, "pending");
});

test("a late pending provider result does not restore an abandoned checkout", () => {
  const { lifecycle } = createHarness();
  lifecycle.beginAttempt({ reference: "mock-pending", amountMinor: 15000 });
  lifecycle.checkoutLoaded("mock-pending");
  lifecycle.markAbandoned("mock-pending", "timeout");
  lifecycle.providerResult("mock-pending", "pending");

  const state = lifecycle.snapshot();
  assert.equal(state.phase, "fund_form");
  assert.equal(state.activeReference, null);
  assert.equal(state.attempts[0].status, "abandoned");
  assert.equal(state.attempts[0].providerStatus, "pending");
  assert.equal(state.canStartNewAttempt, true);
});

test("a new attempt gets a new reference after abandonment is recorded", () => {
  const { lifecycle } = createHarness();
  lifecycle.beginAttempt({ reference: "mock-first", amountMinor: 12000 });
  lifecycle.checkoutLoaded("mock-first");
  lifecycle.markAbandoned("mock-first", "timeout");

  lifecycle.beginAttempt({ reference: "mock-second", amountMinor: 30000 });
  assert.equal(lifecycle.snapshot().activeReference, "mock-second");
  assert.deepEqual(
    lifecycle.snapshot().attempts.map((attempt) => attempt.reference),
    ["mock-first", "mock-second"],
  );
});

test("a failed attempt to persist abandonment keeps a safe retry lock", () => {
  const { lifecycle } = createHarness();
  lifecycle.beginAttempt({ reference: "mock-offline", amountMinor: 22000 });
  lifecycle.checkoutLoaded("mock-offline");
  lifecycle.markAbandoned("mock-offline", "timeout", { persisted: false });

  assert.equal(lifecycle.snapshot().phase, "fund_form");
  assert.equal(lifecycle.snapshot().canStartNewAttempt, false);
  assert.throws(
    () => lifecycle.beginAttempt({ reference: "mock-new-while-offline", amountMinor: 20000 }),
    /has not been recorded/,
  );

  assert.equal(lifecycle.confirmAbandonmentPersisted("mock-offline"), true);
  assert.equal(lifecycle.snapshot().canStartNewAttempt, true);
});

test("a late successful result reconciles an abandoned attempt exactly once", () => {
  const { lifecycle } = createHarness();
  lifecycle.beginAttempt({ reference: "mock-late-success", amountMinor: 48000 });
  lifecycle.checkoutLoaded("mock-late-success");
  lifecycle.markAbandoned("mock-late-success", "timeout");

  assert.equal(lifecycle.providerResult("mock-late-success", "success"), true);
  assert.equal(lifecycle.providerResult("mock-late-success", "success"), false);

  const state = lifecycle.snapshot();
  assert.equal(state.phase, "fund_form");
  assert.equal(state.attempts[0].status, "credited");
  assert.equal(state.attempts[0].providerStatus, "success");
  assert.equal(state.creditCount, 1);
  assert.equal(state.ledgerEntries[0].amountMinor, 48000);
});

test("a late success for an older attempt does not interrupt a newer checkout", () => {
  const { lifecycle } = createHarness();
  lifecycle.beginAttempt({ reference: "mock-old-attempt", amountMinor: 21000 });
  lifecycle.checkoutLoaded("mock-old-attempt");
  lifecycle.markAbandoned("mock-old-attempt", "browser_back");

  lifecycle.beginAttempt({ reference: "mock-new-attempt", amountMinor: 35000 });
  lifecycle.checkoutLoaded("mock-new-attempt");
  lifecycle.providerResult("mock-old-attempt", "success");

  const state = lifecycle.snapshot();
  assert.equal(state.phase, "checkout");
  assert.equal(state.activeReference, "mock-new-attempt");
  assert.equal(state.attempts.find((attempt) => attempt.reference === "mock-old-attempt").status, "credited");
  assert.equal(state.creditCount, 1);
});

test("a provider success received before expiry wins over the timeout", () => {
  const { lifecycle, setNow, now } = createHarness();
  lifecycle.beginAttempt({ reference: "mock-race", amountMinor: 19000 });
  lifecycle.checkoutLoaded("mock-race");
  setNow(now() + FUNDING_CHECKOUT_TIMEOUT_MS);
  lifecycle.providerResult("mock-race", "success");

  assert.equal(lifecycle.expireCheckout(), false);
  const state = lifecycle.snapshot();
  assert.equal(state.phase, "fund_form");
  assert.equal(state.attempts[0].status, "credited");
  assert.equal(state.creditCount, 1);
});

test("an unresolved abandonment cannot be replaced with a second checkout", () => {
  const { lifecycle } = createHarness();
  lifecycle.beginAttempt({ reference: "mock-unrecorded", amountMinor: 20000 });
  lifecycle.checkoutLoaded("mock-unrecorded");
  lifecycle.markAbandoned("mock-unrecorded", "leave_page", { persisted: false });

  assert.throws(
    () => lifecycle.beginAttempt({ reference: "mock-second-unresolved", amountMinor: 30000 }),
    /has not been recorded/,
  );
});

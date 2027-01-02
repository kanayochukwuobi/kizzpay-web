import test from "node:test";
import assert from "node:assert/strict";
import { getFundingAttemptDisposition, getFundingVerificationFailure, FUNDING_CHECKOUT_TIMEOUT_MS, getFundingCheckoutDeadline, hasFundingCheckoutExpired } from "../lib/fundingAttemptState.mjs";

test("an abandoned checkout releases the foreground funding form", () => {
  assert.equal(getFundingAttemptDisposition("abandoned"), "release_form");
});

test("a failed or cancelled checkout offers an explicit retry", () => {
  assert.equal(getFundingAttemptDisposition("failed"), "offer_retry");
  assert.equal(getFundingAttemptDisposition("cancelled"), "offer_retry");
});

test("pending and initialization-uncertain payments keep their reference active", () => {
  assert.equal(getFundingAttemptDisposition("pending"), "keep_reference");
  assert.equal(getFundingAttemptDisposition("initialization_failed"), "keep_reference");
});


test("a timed-out payment check leaves the permanent checking state", () => {
  const failure = getFundingVerificationFailure(true, "AbortError");
  assert.equal(failure.status, "warning");
  assert.match(failure.message, /took too long/);
  assert.match(failure.message, /try checking again/);
});

test("ordinary verification failures remain visible and retryable", () => {
  const failure = getFundingVerificationFailure(false, "Network unavailable");
  assert.equal(failure.status, "error");
  assert.equal(failure.message, "Network unavailable");
});


test("the checkout session window is ten minutes from the checkout-loaded callback", () => {
  const loadedAt = 1_800_000_000_000;
  const deadline = getFundingCheckoutDeadline(loadedAt);
  assert.equal(FUNDING_CHECKOUT_TIMEOUT_MS, 600_000);
  assert.equal(deadline, loadedAt + 600_000);
  assert.equal(hasFundingCheckoutExpired(deadline, loadedAt + 599_999), false);
  assert.equal(hasFundingCheckoutExpired(deadline, loadedAt + 599_999), false);
  assert.equal(hasFundingCheckoutExpired(deadline, loadedAt + 600_000), true);
});

test("invalid checkout timestamps never create an expiry deadline", () => {
  assert.equal(getFundingCheckoutDeadline(-1), null);
  assert.equal(getFundingCheckoutDeadline(Number.NaN), null);
  assert.equal(hasFundingCheckoutExpired(null, 10), false);
});


test("a failed refund is explained without implying the original wallet credit was reversed", async () => {
  const { getFundingSuccessMessage } = await import("../lib/fundingAttemptState.mjs");
  const message = getFundingSuccessMessage("failed");
  assert.match(message, /could not process the refund request/i);
  assert.match(message, /no refund was issued/i);
  assert.match(message, /original payment remains credited/i);
});

test("pending refund messaging distinguishes an already-credited payment from an uncredited one", async () => {
  const { getFundingRefundPendingMessage } = await import("../lib/fundingAttemptState.mjs");
  const previouslyCredited = getFundingRefundPendingMessage(true);
  assert.match(previouslyCredited, /original wallet credit remains unchanged/i);
  assert.match(previouslyCredited, /will not add another wallet credit/i);

  const notYetCredited = getFundingRefundPendingMessage(false);
  assert.match(notYetCredited, /will not credit this funding request/i);
});

test("ordinary successful funding keeps the standard success message", async () => {
  const { getFundingSuccessMessage } = await import("../lib/fundingAttemptState.mjs");
  assert.equal(
    getFundingSuccessMessage(null),
    "KizzPay verified your payment and has credited your spending wallet.",
  );
});

import test from "node:test";
import assert from "node:assert/strict";
import { getFundingAttemptDisposition, getFundingVerificationFailure } from "../lib/fundingAttemptState.mjs";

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

import test from "node:test";
import assert from "node:assert/strict";
import { getFundingAttemptDisposition } from "../lib/fundingAttemptState.mjs";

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

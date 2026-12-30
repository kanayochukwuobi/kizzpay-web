import test from "node:test";
import assert from "node:assert/strict";
import { createPaystackWebhookWorker } from "../src/payments/paystackWebhookWorker.js";

const event = {
  id: "a".repeat(64),
  reference: "kizzpay_0123456789abcdef0123456789abcdef",
  attemptCount: 1,
};

function makeWorker({ payment = { ownerUid: "trusted-owner" }, verifyResult, verifyError } = {}) {
  const calls = { verified: [], completed: [], rescheduled: [] };
  const eventStore = {
    async listDue() { return [event]; },
    async claim(eventId, leaseToken) {
      return { claimed: true, event: { ...event, leaseToken } };
    },
    async complete(eventId, leaseToken, outcome) {
      calls.completed.push({ eventId, leaseToken, outcome });
      return { status: "completed" };
    },
    async reschedule(eventId, leaseToken, options) {
      calls.rescheduled.push({ eventId, leaseToken, options });
      return { status: "scheduled" };
    },
  };
  const paymentStore = {
    async get(reference) {
      assert.equal(reference, event.reference);
      return payment;
    },
  };
  const fundingService = {
    async verify(input) {
      calls.verified.push(input);
      if (verifyError) throw verifyError;
      return verifyResult;
    },
  };
  const worker = createPaystackWebhookWorker({
    eventStore,
    paymentStore,
    fundingService,
    baseDelayMs: 2_000,
    maxDelayMs: 10_000,
  });
  return { worker, calls };
}

test("worker verifies using the owner from trusted payment storage and completes settlement", async () => {
  const { worker, calls } = makeWorker({
    verifyResult: { status: "credited", credited: true },
  });
  const result = await worker.runOnce();
  assert.deepEqual(calls.verified, [{
    ownerUid: "trusted-owner",
    reference: event.reference,
  }]);
  assert.equal(result.completed, 1);
  assert.equal(calls.completed[0].outcome, "credited");
  assert.equal(calls.rescheduled.length, 0);
});

test("worker reschedules an event while provider verification remains pending", async () => {
  const { worker, calls } = makeWorker({
    verifyResult: { status: "pending", credited: false },
  });
  const result = await worker.runOnce();
  assert.equal(result.rescheduled, 1);
  assert.equal(calls.rescheduled[0].options.delayMs, 2_000);
  assert.equal(calls.rescheduled[0].options.errorCode, "PAYMENT_PENDING");
});

test("worker backs off on transient errors without storing private error details", async () => {
  const error = new Error("private provider body or credential details");
  error.code = "PAYMENT_PROVIDER_UNAVAILABLE";
  const { worker, calls } = makeWorker({ verifyError: error });
  await worker.runOnce();
  assert.equal(calls.rescheduled[0].options.errorCode, "PAYMENT_PROVIDER_UNAVAILABLE");
  assert.equal(calls.rescheduled[0].options.delayMs, 2_000);
  assert.equal(JSON.stringify(calls.rescheduled).includes("private provider"), false);
});

test("worker safely closes events for references absent from trusted payment storage", async () => {
  const { worker, calls } = makeWorker({ payment: null, verifyResult: null });
  const result = await worker.runOnce();
  assert.equal(result.ignored, 1);
  assert.equal(calls.completed[0].outcome, "ignored_missing_payment");
  assert.equal(calls.verified.length, 0);
});

test("worker validates queue dependencies and configuration", () => {
  assert.throws(() => createPaystackWebhookWorker({}), /durable webhook event store/);
});

test("worker logs a sanitized diagnostic for Firestore polling failures", async () => {
  const pollingError = new Error(
    "Firestore index required https://console.firebase.google.com/project/demo sk_test_secret whsec_secret Bearer private-token",
  );
  pollingError.code = 9;

  let resolveLogged;
  const logged = new Promise((resolve) => { resolveLogged = resolve; });
  const logger = {
    error(...args) { resolveLogged(args); },
  };
  const worker = createPaystackWebhookWorker({
    eventStore: {
      async listDue() { throw pollingError; },
      async claim() { throw new Error("not used"); },
      async complete() { throw new Error("not used"); },
      async reschedule() { throw new Error("not used"); },
    },
    paymentStore: { async get() { return null; } },
    fundingService: { async verify() { return null; } },
    logger,
  });

  const handle = worker.start();
  try {
    const args = await logged;
    assert.equal(args[0], "Paystack webhook worker failed:");
    assert.equal(args[1], "GRPC_9");
    assert.match(args[2], /Firestore index required/);
    assert.equal(args[2].includes("sk_test_secret"), false);
    assert.equal(args[2].includes("whsec_secret"), false);
    assert.equal(args[2].includes("private-token"), false);
    assert.equal(args[2].includes("https://"), false);
  } finally {
    handle.stop();
  }
});



test("worker retries a refund webhook when the provider refund lookup has not observed it yet", async () => {
  const refundEvent = {
    id: "8".repeat(64),
    eventType: "refund.failed",
    reference: event.reference,
    attemptCount: 1,
  };
  const calls = { completed: [], rescheduled: [] };
  const worker = createPaystackWebhookWorker({
    eventStore: {
      async listDue() { return [refundEvent]; },
      async claim(id, leaseToken) { return { claimed: true, event: { ...refundEvent, leaseToken } }; },
      async complete(id, leaseToken, outcome) { calls.completed.push(outcome); return { status: "completed" }; },
      async reschedule(id, leaseToken, options) { calls.rescheduled.push(options); return { status: "scheduled" }; },
    },
    paymentStore: { async get() { return { ownerUid: "trusted-owner" }; } },
    fundingService: {
      async verify(input) {
        assert.equal(input.requireRefundObservation, true);
        // An older failed status is stored, but the current provider lookup has no record.
        return {
          status: "credited",
          credited: true,
          refundStatus: "failed",
          refundObservationStatus: "none",
        };
      },
    },
  });
  const result = await worker.runOnce();
  assert.equal(result.rescheduled, 1);
  assert.deepEqual(calls.completed, []);
  assert.equal(calls.rescheduled[0].errorCode, "REFUND_STATUS_NOT_CONFIRMED");
});

test("worker completes refund notifications after recording the refund status", async () => {
  const refundEvent = { id: "9".repeat(64), eventType: "refund.pending", reference: event.reference, attemptCount: 1 };
  const completed = [];
  const worker = createPaystackWebhookWorker({
    eventStore: {
      async listDue() { return [refundEvent]; },
      async claim(id, leaseToken) { return { claimed: true, event: { ...refundEvent, leaseToken } }; },
      async complete(id, leaseToken, outcome) { completed.push(outcome); return { status: "completed" }; },
      async reschedule() { throw new Error("a recorded refund should not be rescheduled"); },
    },
    paymentStore: { async get() { return { ownerUid: "trusted-owner" }; } },
    fundingService: { async verify() { return { status: "refund_pending", refundStatus: "pending" }; } },
  });
  const result = await worker.runOnce();
  assert.equal(result.completed, 1);
  assert.deepEqual(completed, ["refund_status_recorded"]);
});

test("worker reconciles transfer outcomes with Paystack before completing the webhook", async () => {
  const transferEvent = {
    id: "d".repeat(64),
    eventType: "transfer.success",
    reference: "kizzpay_wd_" + "e".repeat(32),
    attemptCount: 1,
  };
  const calls = { reconciled: [], completed: [], rescheduled: [] };
  const eventStore = {
    async listDue() { return [transferEvent]; },
    async claim(eventId, leaseToken) {
      return { claimed: true, event: { ...transferEvent, leaseToken } };
    },
    async complete(eventId, leaseToken, outcome) {
      calls.completed.push({ eventId, leaseToken, outcome });
      return { status: "completed" };
    },
    async reschedule(eventId, leaseToken, options) {
      calls.rescheduled.push({ eventId, leaseToken, options });
      return { status: "scheduled" };
    },
  };
  const worker = createPaystackWebhookWorker({
    eventStore,
    paymentStore: { async get() { throw new Error("withdrawals must not query wallet top-ups"); } },
    fundingService: { async verify() { throw new Error("withdrawals must not query wallet top-ups"); } },
    withdrawalService: {
      async reconcileTransferWebhook(input) {
        calls.reconciled.push(input);
        return { found: true, status: "successful" };
      },
    },
    baseDelayMs: 2_000,
    maxDelayMs: 10_000,
  });
  const result = await worker.runOnce();
  assert.deepEqual(calls.reconciled, [{
    reference: transferEvent.reference,
    eventType: "transfer.success",
    eventId: transferEvent.id,
  }]);
  assert.equal(result.completed, 1);
  assert.equal(calls.completed[0].outcome, "withdrawal_successful");
  assert.equal(calls.rescheduled.length, 0);
});


test("worker records a post-settlement reversal review case before completing the inbox event", async () => {
  const transferEvent = {
    id: "c".repeat(64),
    eventType: "transfer.reversed",
    reference: "kizzpay_wd_" + "b".repeat(32),
    attemptCount: 1,
  };
  const calls = { reconciled: [], completed: [], rescheduled: [] };
  const worker = createPaystackWebhookWorker({
    eventStore: {
      async listDue() { return [transferEvent]; },
      async claim(eventId, leaseToken) {
        return { claimed: true, event: { ...transferEvent, leaseToken } };
      },
      async complete(eventId, leaseToken, outcome) {
        calls.completed.push({ eventId, leaseToken, outcome });
        return { status: "completed" };
      },
      async reschedule(eventId, leaseToken, options) {
        calls.rescheduled.push(options);
        return { status: "scheduled" };
      },
    },
    paymentStore: { async get() { throw new Error("transfer events must not query wallet top-ups"); } },
    fundingService: { async verify() { throw new Error("transfer events must not verify wallet top-ups"); } },
    withdrawalService: {
      async reconcileTransferWebhook(input) {
        calls.reconciled.push(input);
        return {
          found: true,
          status: "reversal_review_required",
          caseId: "d".repeat(64),
        };
      },
    },
  });

  const result = await worker.runOnce();
  assert.deepEqual(calls.reconciled, [{
    reference: transferEvent.reference,
    eventType: "transfer.reversed",
    eventId: transferEvent.id,
  }]);
  assert.equal(result.completed, 1);
  assert.equal(calls.completed[0].outcome, "withdrawal_reversal_review_required");
  assert.equal(calls.rescheduled.length, 0);
});

test("worker retries a transfer webhook while Paystack still reports a pending transfer", async () => {
  const transferEvent = {
    id: "f".repeat(64),
    eventType: "transfer.failed",
    reference: "kizzpay_wd_" + "a".repeat(32),
    attemptCount: 1,
  };
  const calls = { rescheduled: [] };
  const worker = createPaystackWebhookWorker({
    eventStore: {
      async listDue() { return [transferEvent]; },
      async claim(eventId, leaseToken) { return { claimed: true, event: { ...transferEvent, leaseToken } }; },
      async complete() { throw new Error("pending transfer must not be completed"); },
      async reschedule(eventId, leaseToken, options) {
        calls.rescheduled.push(options);
        return { status: "scheduled" };
      },
    },
    paymentStore: { async get() { throw new Error("unused"); } },
    fundingService: { async verify() { throw new Error("unused"); } },
    withdrawalService: {
      async reconcileTransferWebhook() { return { found: true, status: "pending" }; },
    },
    baseDelayMs: 2_000,
    maxDelayMs: 10_000,
  });
  const result = await worker.runOnce();
  assert.equal(result.rescheduled, 1);
  assert.equal(calls.rescheduled[0].errorCode, "WITHDRAWAL_PENDING");
});

test("worker retries a previously credited payment when refund verification is unavailable", async () => {
  const { worker, calls } = makeWorker({
    verifyResult: {
      status: "refund_verification_unavailable",
      credited: false,
      previouslyCredited: true,
      refundVerificationRequired: true,
      verificationReason: "refund_lookup_unavailable",
    },
  });
  const result = await worker.runOnce();
  assert.equal(result.rescheduled, 1);
  assert.equal(calls.completed.length, 0);
  assert.equal(calls.rescheduled[0].options.errorCode, "PAYMENT_REFUND_VERIFICATION_UNAVAILABLE");
});



test("worker records a failed refund separately from the original payment credit", async () => {
  const { worker, calls } = makeWorker({
    verifyResult: {
      status: "credited",
      credited: true,
      refundStatus: "failed",
      refundAmountMinor: 0,
    },
  });
  const result = await worker.runOnce();
  assert.equal(result.completed, 1);
  assert.equal(calls.completed[0].outcome, "refund_status_recorded");
  assert.equal(calls.rescheduled.length, 0);
});

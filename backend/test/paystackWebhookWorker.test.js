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


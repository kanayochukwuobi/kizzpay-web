import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import express from "express";
import {
  createPaystackWebhookRouter,
  getPaystackWebhookSecret,
  verifyPaystackWebhookSignature,
} from "../src/payments/paystackWebhook.js";

const secret = "whsec_test_webhook_secret_1234567890";
const nowMs = 1_800_000_000_000;
const timestamp = Math.floor(nowMs / 1000);
const reference = "kizzpay_0123456789abcdef0123456789abcdef";

function makeSignature(rawBody, signedAt = timestamp, keyId = "whk_testkey") {
  const digest = createHmac("sha512", secret)
    .update(`${signedAt}.`)
    .update(rawBody)
    .digest("hex");
  return `t=${signedAt},v1=${keyId}:${digest}`;
}

function makeApp({ eventStore, webhookSecret = secret, now = () => nowMs }) {
  const app = express();
  app.use(express.json({
    verify(req, _res, buffer) {
      req.rawBody = Buffer.from(buffer);
    },
  }));
  app.use("/api/webhooks/paystack", createPaystackWebhookRouter({
    webhookSecret,
    eventStore,
    now,
  }));
  return app;
}

async function postEvent(app, event, { signature, rawText } = {}) {
  const rawBody = Buffer.from(rawText ?? JSON.stringify(event));
  const server = app.listen(0);
  try {
    await new Promise((resolve) => server.once("listening", resolve));
    const address = server.address();
    return await fetch(`http://127.0.0.1:${address.port}/api/webhooks/paystack`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(signature ? { "Paystack-Signature": signature } : {}),
      },
      body: rawBody,
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("webhook secret is optional but validates a configured whsec_ value", () => {
  assert.equal(getPaystackWebhookSecret({}), null);
  assert.equal(getPaystackWebhookSecret({ PAYSTACK_WEBHOOK_SECRET: secret }), secret);
  assert.throws(
    () => getPaystackWebhookSecret({ PAYSTACK_WEBHOOK_SECRET: "not-a-webhook-secret" }),
    /whsec_/,
  );
  assert.throws(
    () => getPaystackWebhookSecret({ PAYSTACK_WEBHOOK_SECRET: "whsec_short" }),
    /whsec_/,
  );
});

test("verifies the timestamped Paystack-Signature against exact raw bytes", () => {
  const rawBody = Buffer.from('{ "event": "charge.success", "data": {"amount":10000} }');
  assert.equal(verifyPaystackWebhookSignature({
    rawBody,
    signatureHeader: makeSignature(rawBody),
    webhookSecret: secret,
    now: () => nowMs,
  }), true);
  assert.equal(verifyPaystackWebhookSignature({
    rawBody,
    signatureHeader: makeSignature(rawBody),
    webhookSecret: "whsec_short",
    now: () => nowMs,
  }), false);
});

test("accepts a matching v1 signature among multiple rotation signatures", () => {
  const rawBody = Buffer.from("{}");
  const valid = makeSignature(rawBody);
  const invalidDigest = "a".repeat(128);
  assert.equal(verifyPaystackWebhookSignature({
    rawBody,
    signatureHeader: `${valid},v1=whk_oldkey:${invalidDigest}`,
    webhookSecret: secret,
    now: () => nowMs,
  }), true);
});

test("rejects a missing or malformed webhook signature", () => {
  const rawBody = Buffer.from("{}");
  for (const signatureHeader of [undefined, "", "t=abc,v1=broken", `t=${timestamp},v1=whk_testkey:abcd`]) {
    assert.equal(verifyPaystackWebhookSignature({
      rawBody,
      signatureHeader,
      webhookSecret: secret,
      now: () => nowMs,
    }), false);
  }
});

test("rejects timestamps outside the five-minute window", () => {
  const rawBody = Buffer.from("{}");
  for (const signedAt of [timestamp - 301, timestamp + 301]) {
    assert.equal(verifyPaystackWebhookSignature({
      rawBody,
      signatureHeader: makeSignature(rawBody, signedAt),
      webhookSecret: secret,
      now: () => nowMs,
    }), false);
  }
});

test("rejects a signature when the raw body has changed", () => {
  const original = Buffer.from('{"event":"charge.success"}');
  const changed = Buffer.from('{ "event":"charge.success"}');
  assert.equal(verifyPaystackWebhookSignature({
    rawBody: changed,
    signatureHeader: makeSignature(original),
    webhookSecret: secret,
    now: () => nowMs,
  }), false);
});

test("rejects an invalid signature before writing to the durable inbox", async () => {
  let enqueues = 0;
  const app = makeApp({ eventStore: { async enqueue() { enqueues += 1; } } });
  const response = await postEvent(app, { event: "charge.success", data: { reference } }, { signature: "invalid" });
  assert.equal(response.status, 401);
  assert.equal(enqueues, 0);
});

test("acknowledges unrelated signed events without enqueuing them", async () => {
  let enqueues = 0;
  const app = makeApp({ eventStore: { async enqueue() { enqueues += 1; } } });
  const event = { event: "transfer.success", data: {} };
  const rawBody = Buffer.from(JSON.stringify(event));
  const response = await postEvent(app, event, { signature: makeSignature(rawBody) });
  assert.equal(response.status, 200);
  assert.equal(enqueues, 0);
});

test("durably enqueues a signed charge.success event before acknowledging it", async () => {
  let received;
  const app = makeApp({
    eventStore: {
      async enqueue(input) {
        received = input;
        return { created: true, eventId: "a".repeat(64) };
      },
    },
  });
  const event = { event: "charge.success", data: { reference, metadata: { customer_uid: "untrusted-value" } } };
  const rawBody = Buffer.from(JSON.stringify(event));
  const response = await postEvent(app, event, { signature: makeSignature(rawBody) });
  assert.equal(response.status, 200);
  assert.deepEqual(received.rawBody, rawBody);
  assert.equal(received.eventType, "charge.success");
  assert.equal(received.reference, reference);
  const body = await response.json();
  assert.equal(body.queued, true);
  assert.equal(body.duplicate, false);
});

test("acknowledges duplicate delivery after the durable inbox identifies it", async () => {
  let calls = 0;
  const app = makeApp({
    eventStore: {
      async enqueue() {
        calls += 1;
        return { created: calls === 1, eventId: "a".repeat(64) };
      },
    },
  });
  const event = { event: "charge.success", data: { reference } };
  const rawBody = Buffer.from(JSON.stringify(event));
  const signature = makeSignature(rawBody);
  const first = await postEvent(app, event, { signature });
  const resent = await postEvent(app, event, { signature });
  assert.equal(first.status, 200);
  assert.equal(resent.status, 200);
  assert.equal(calls, 2);
  assert.equal((await resent.json()).duplicate, true);
});

test("returns a retryable response when durable event persistence fails", async () => {
  const app = makeApp({
    eventStore: {
      async enqueue() {
        const error = new Error("private Firestore detail");
        error.code = "UNAVAILABLE";
        throw error;
      },
    },
  });
  const event = { event: "charge.success", data: { reference } };
  const rawBody = Buffer.from(JSON.stringify(event));
  const response = await postEvent(app, event, { signature: makeSignature(rawBody) });
  assert.equal(response.status, 503);
});


test("durably queues signed refund lifecycle events using the original transaction reference", async () => {
  let received;
  const app = makeApp({
    eventStore: { async enqueue(input) { received = input; return { created: true, eventId: "c".repeat(64) }; } },
  });
  const event = { event: "refund.pending", data: { transaction_reference: reference, domain: "test", amount: "250000", status: "pending" } };
  const rawBody = Buffer.from(JSON.stringify(event));
  const response = await postEvent(app, event, { signature: makeSignature(rawBody) });
  assert.equal(response.status, 200);
  assert.equal(received.eventType, "refund.pending");
  assert.equal(received.reference, reference);
});

test("durably queues signed Paystack transfer outcomes with withdrawal references", async () => {
  let received;
  const app = makeApp({
    eventStore: {
      async enqueue(input) {
        received = input;
        return { created: true, eventId: "b".repeat(64) };
      },
    },
  });
  const transferReference = "kizzpay_wd_" + "c".repeat(32);
  const event = { event: "transfer.success", data: { reference: transferReference, status: "success" } };
  const rawBody = Buffer.from(JSON.stringify(event));
  const response = await postEvent(app, event, { signature: makeSignature(rawBody) });
  assert.equal(response.status, 200);
  assert.equal(received.eventType, "transfer.success");
  assert.equal(received.reference, transferReference);
  assert.deepEqual(received.rawBody, rawBody);
});

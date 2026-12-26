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

function makeSignature(rawBody, signedAt = timestamp, keyId = "whk_testkey") {
  const digest = createHmac("sha512", secret)
    .update(`${signedAt}.`)
    .update(rawBody)
    .digest("hex");
  return `t=${signedAt},v1=${keyId}:${digest}`;
}

function makeApp({ paymentStore, fundingService, webhookSecret = secret, now = () => nowMs }) {
  const app = express();
  app.use(express.json({
    verify(req, _res, buffer) {
      req.rawBody = Buffer.from(buffer);
    },
  }));
  app.use("/api/webhooks/paystack", createPaystackWebhookRouter({
    webhookSecret,
    paymentStore,
    fundingService,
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
});

test("verifies the timestamped Paystack-Signature against exact raw bytes", () => {
  const rawBody = Buffer.from('{ "event": "charge.success", "data": {"amount":10000} }');
  assert.equal(verifyPaystackWebhookSignature({
    rawBody,
    signatureHeader: makeSignature(rawBody),
    webhookSecret: secret,
    now: () => nowMs,
  }), true);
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

test("rejects an invalid signature before reading a payment", async () => {
  let reads = 0;
  const app = makeApp({
    paymentStore: { async get() { reads += 1; return null; } },
    fundingService: { async verify() { throw new Error("must not run"); } },
  });
  const response = await postEvent(app, { event: "charge.success", data: {} }, { signature: "invalid" });
  assert.equal(response.status, 401);
  assert.equal(reads, 0);
});

test("acknowledges unrelated signed events without touching wallet funding", async () => {
  let reads = 0;
  const app = makeApp({
    paymentStore: { async get() { reads += 1; return null; } },
    fundingService: { async verify() { throw new Error("must not run"); } },
  });
  const event = { event: "transfer.success", data: {} };
  const rawBody = Buffer.from(JSON.stringify(event));
  const response = await postEvent(app, event, { signature: makeSignature(rawBody) });
  assert.equal(response.status, 200);
  assert.equal(reads, 0);
});

test("charge.success uses the stored owner and independently verifies the payment", async () => {
  const reference = "kizzpay_0123456789abcdef0123456789abcdef";
  let received;
  const app = makeApp({
    paymentStore: {
      async get(value) {
        assert.equal(value, reference);
        return { ownerUid: "trusted-owner-from-firestore" };
      },
    },
    fundingService: {
      async verify(input) {
        received = input;
        return { status: "credited", credited: true };
      },
    },
  });
  const event = { event: "charge.success", data: { reference, metadata: { customer_uid: "attacker-value" } } };
  const rawBody = Buffer.from(JSON.stringify(event));
  const response = await postEvent(app, event, { signature: makeSignature(rawBody) });
  assert.equal(response.status, 200);
  assert.deepEqual(received, { ownerUid: "trusted-owner-from-firestore", reference });
});

test("acknowledges a signed event for an unknown payment without crediting", async () => {
  let verifies = 0;
  const app = makeApp({
    paymentStore: { async get() { return null; } },
    fundingService: { async verify() { verifies += 1; } },
  });
  const event = {
    event: "charge.success",
    data: { reference: "kizzpay_0123456789abcdef0123456789abcdef" },
  };
  const rawBody = Buffer.from(JSON.stringify(event));
  const response = await postEvent(app, event, { signature: makeSignature(rawBody) });
  assert.equal(response.status, 200);
  assert.equal(verifies, 0);
});

test("returns a retryable error while independent provider verification is pending", async () => {
  const reference = "kizzpay_0123456789abcdef0123456789abcdef";
  const app = makeApp({
    paymentStore: { async get() { return { ownerUid: "trusted-owner" }; } },
    fundingService: { async verify() { return { status: "pending", credited: false }; } },
  });
  const event = { event: "charge.success", data: { reference } };
  const rawBody = Buffer.from(JSON.stringify(event));
  const response = await postEvent(app, event, { signature: makeSignature(rawBody) });
  assert.equal(response.status, 503);
});

test("returns a retryable error for transient processing failures", async () => {
  const reference = "kizzpay_0123456789abcdef0123456789abcdef";
  const app = makeApp({
    paymentStore: { async get() { return { ownerUid: "trusted-owner" }; } },
    fundingService: { async verify() { throw new Error("private provider detail"); } },
  });
  const event = { event: "charge.success", data: { reference } };
  const rawBody = Buffer.from(JSON.stringify(event));
  const response = await postEvent(app, event, { signature: makeSignature(rawBody) });
  assert.equal(response.status, 503);
});


test("keeps a charge.success webhook retryable when local status is still abandoned", async () => {
  const reference = "kizzpay_0123456789abcdef0123456789abcdef";
  const app = makeApp({
    paymentStore: { async get() { return { ownerUid: "trusted-owner" }; } },
    fundingService: { async verify() { return { status: "abandoned", credited: false }; } },
  });
  const event = { event: "charge.success", data: { reference } };
  const rawBody = Buffer.from(JSON.stringify(event));
  const response = await postEvent(app, event, { signature: makeSignature(rawBody) });
  assert.equal(response.status, 503);
});

test("acknowledges repeated and resent charge.success deliveries after idempotent settlement", async () => {
  const reference = "kizzpay_0123456789abcdef0123456789abcdef";
  let verificationCalls = 0;
  const app = makeApp({
    paymentStore: { async get() { return { ownerUid: "trusted-owner" }; } },
    fundingService: {
      async verify(input) {
        verificationCalls += 1;
        assert.deepEqual(input, { ownerUid: "trusted-owner", reference });
        // The real funding service returns this same credited result after its
        // ledger idempotency check on both the original and duplicate delivery.
        return {
          reference,
          status: "credited",
          credited: true,
          alreadyCredited: verificationCalls > 1,
        };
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
  assert.equal(verificationCalls, 2);
});

test("a delayed charge.success delivery succeeds when a later retry confirms settlement", async () => {
  const reference = "kizzpay_0123456789abcdef0123456789abcdef";
  let verificationCalls = 0;
  const app = makeApp({
    paymentStore: { async get() { return { ownerUid: "trusted-owner" }; } },
    fundingService: {
      async verify() {
        verificationCalls += 1;
        if (verificationCalls === 1) {
          return { reference, status: "pending", credited: false };
        }
        return { reference, status: "credited", credited: true };
      },
    },
  });
  const event = { event: "charge.success", data: { reference } };
  const rawBody = Buffer.from(JSON.stringify(event));
  const signature = makeSignature(rawBody);

  const earlyDelivery = await postEvent(app, event, { signature });
  const laterRetry = await postEvent(app, event, { signature });

  assert.equal(earlyDelivery.status, 503);
  assert.equal(laterRetry.status, 200);
  assert.equal(verificationCalls, 2);
});

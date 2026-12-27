import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { createPaystackTransferApprovalCallbackRouter } from "../src/payments/paystackTransferApprovalCallbackRoutes.js";

const approvalToken = "test-only-approval-url-token-with-more-than-32-bytes";

async function withApi(validate, run) {
  const app = express();
  app.use(express.json());
  app.use("/api/paystack/transfer-approval/" + approvalToken, createPaystackTransferApprovalCallbackRouter({
    withdrawalService: { validatePaystackTransferApproval: validate },
    approvalToken,
  }));
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await run("http://127.0.0.1:" + server.address().port);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

test("approves only a request matched by the withdrawal service", async () => {
  let received;
  await withApi(async (input) => { received = input; return true; }, async (base) => {
    const response = await fetch(base + "/api/paystack/transfer-approval/" + approvalToken, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        reference: "kizzpay_wd_" + "a".repeat(32),
        amount: 190000,
        recipient: 12345678,
        currency: "NGN",
        source: "balance",
        domain: "test",
      }),
    });
    assert.equal(response.status, 200);
    assert.equal(received.amountMinor, 190000);
    assert.equal(received.recipientId, 12345678);
    assert.equal(received.currency, "NGN");
  });
});

test("rejects an incorrect approval URL token", async () => {
  await withApi(async () => true, async (base) => {
    const response = await fetch(base + "/api/paystack/transfer-approval/wrong-token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(response.status, 404);
  });
});

test("rejects non-Test domain and unmatched transfer", async () => {
  await withApi(async () => false, async (base) => {
    const foreign = await fetch(base + "/api/paystack/transfer-approval/" + approvalToken, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        reference: "kizzpay_wd_" + "a".repeat(32),
        amount: 190000,
        recipient: 12345678,
        currency: "NGN",
        source: "balance",
        domain: "live",
      }),
    });
    assert.equal(foreign.status, 400);
    const unmatched = await fetch(base + "/api/paystack/transfer-approval/" + approvalToken, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        reference: "kizzpay_wd_" + "a".repeat(32),
        amount: 190000,
        recipient: 98765432,
        currency: "NGN",
        source: "balance",
        domain: "test",
      }),
    });
    assert.equal(unmatched.status, 400);
  });
});

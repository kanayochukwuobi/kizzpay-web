import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createWalletFundingAttemptsRouter } from "../src/payments/walletFundingAttemptsRoutes.js";

function makeApp({ uid = "customer-a", paymentStore, authenticated = true, reconciliationEnabled = false } = {}) {
  const app = express();
  const auth = (req, res, next) => {
    if (!authenticated) return res.status(401).json({ error: "Authentication is required." });
    req.firebaseUser = { uid, email: "customer@example.com" };
    next();
  };
  app.use("/api/wallet-funding", createWalletFundingAttemptsRouter({
    requireFirebaseAuth: auth,
    paymentStore,
    reconciliationEnabled,
  }));
  app.use((req, res) => res.status(404).json({ error: "Route not found" }));
  return app;
}

async function request(app, path, method = "GET") {
  const server = app.listen(0);
  try {
    await new Promise((resolve) => server.once("listening", resolve));
    const address = server.address();
    return await fetch(`http://127.0.0.1:${address.port}${path}`, { method });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("read-only attempts route works without mounting payment-processing routes", async () => {
  let ownerRequest;
  const paymentStore = {
    async listForOwner(uid, limit) {
      ownerRequest = { uid, limit };
      return [{
        ownerUid: "customer-a",
        reference: "kizzpay_0123456789abcdef0123456789abcdef",
        amountMinor: 250000,
        currency: "NGN",
        status: "pending",
        createdAt: "2026-12-24T10:00:00.000Z",
        checkoutAccessCode: "must-not-be-returned",
        checkoutAuthorizationUrl: "https://checkout.paystack.com/private-session",
        idempotencyRequestId: "private-idempotency-document",
      }];
    },
  };

  const app = makeApp({ paymentStore });
  const response = await request(app, "/api/wallet-funding/attempts?limit=5");
  assert.equal(response.status, 200);
  assert.deepEqual(ownerRequest, { uid: "customer-a", limit: 5 });
  assert.equal(response.headers.get("cache-control"), "no-store");
  const body = await response.text();
  assert.match(body, /kizzpay_0123456789abcdef0123456789abcdef/);
  assert.doesNotMatch(body, /must-not-be-returned|private-session|private-idempotency-document/);
  assert.equal(JSON.parse(body).reconciliationEnabled, false);
});

test("read-only attempts route advertises reconciliation only when the backend enables it", async () => {
  const app = makeApp({
    reconciliationEnabled: true,
    paymentStore: { async listForOwner() { return []; } },
  });
  const response = await request(app, "/api/wallet-funding/attempts");
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.reconciliationEnabled, true);
  assert.deepEqual(body.attempts, []);
});

test("read-only attempts router does not expose payment initialization, verification, or abandonment", async () => {
  const app = makeApp({ paymentStore: { async listForOwner() { return []; } } });
  for (const [path, method] of [
    ["/api/wallet-funding/initialize", "POST"],
    ["/api/wallet-funding/verify", "POST"],
    ["/api/wallet-funding/abandon", "POST"],
    ["/api/wallet-funding/reconcile", "POST"],
  ]) {
    const response = await request(app, path, method);
    assert.equal(response.status, 404, path);
  }
});

test("read-only attempts route requires Firebase authentication", async () => {
  const app = makeApp({
    authenticated: false,
    paymentStore: { async listForOwner() { throw new Error("must not run"); } },
  });
  const response = await request(app, "/api/wallet-funding/attempts");
  assert.equal(response.status, 401);
});

test("read-only attempts route returns a safe unavailable response for store errors", async () => {
  const app = makeApp({
    paymentStore: { async listForOwner() { throw new Error("private Firestore details"); } },
  });
  const response = await request(app, "/api/wallet-funding/attempts");
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), {
    error: "Payment history is temporarily unavailable.",
  });
});

test("read-only attempts route drops records that do not belong to the authenticated customer", async () => {
  const paymentStore = {
    async listForOwner() {
      return [
        {
          ownerUid: "customer-a",
          reference: "kizzpay_0123456789abcdef0123456789abcdef",
          amountMinor: 250000,
          currency: "NGN",
          status: "pending",
        },
        {
          ownerUid: "customer-b",
          reference: "kizzpay_fedcba9876543210fedcba9876543210",
          amountMinor: 900000,
          currency: "NGN",
          status: "credited",
        },
      ];
    },
  };

  const response = await request(makeApp({ paymentStore }), "/api/wallet-funding/attempts");
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.attempts.map((record) => record.reference), [
    "kizzpay_0123456789abcdef0123456789abcdef",
  ]);
});

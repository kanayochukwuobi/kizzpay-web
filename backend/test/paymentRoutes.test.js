import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createPaymentRouter } from "../src/payments/paymentRoutes.js";

function makeApp({ uid = "customer-a", service, authenticated = true } = {}) {
  const app = express();
  app.use(express.json());
  const auth = (req, res, next) => {
    if (!authenticated) return res.status(401).json({ error: "Authentication is required." });
    req.firebaseUser = { uid };
    next();
  };
  app.use("/api/payments", createPaymentRouter({ requireFirebaseAuth: auth, fundingService: service }));
  return app;
}

async function request(app, path, body) {
  const server = app.listen(0);
  try {
    await new Promise((resolve) => server.once("listening", resolve));
    const address = server.address();
    return await fetch(`http://127.0.0.1:${address.port}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("payment initialization uses the verified Firebase UID, not a client owner field", async () => {
  let received;
  const service = {
    async initialize(input) {
      received = input;
      return { reference: "kizzpay_ref", status: "pending", authorizationUrl: null };
    },
    async verify() { throw new Error("not used"); },
  };
  const response = await request(makeApp({ service }), "/api/payments/initialize", {
    amount: "250.00",
    ownerUid: "attacker-selected-user",
  });
  assert.equal(response.status, 201);
  assert.deepEqual(received, { ownerUid: "customer-a", amount: "250.00" });
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("payment verification is scoped to the authenticated Firebase UID", async () => {
  let received;
  const service = {
    async initialize() { throw new Error("not used"); },
    async verify(input) {
      received = input;
      return { reference: "kizzpay_ref", status: "pending", credited: false };
    },
  };
  const response = await request(makeApp({ uid: "customer-b", service }), "/api/payments/verify", {
    reference: "kizzpay_ref",
    ownerUid: "customer-a",
  });
  assert.equal(response.status, 200);
  assert.deepEqual(received, { ownerUid: "customer-b", reference: "kizzpay_ref" });
});

test("rejects unauthenticated payment requests", async () => {
  const service = { async initialize() {}, async verify() {} };
  const response = await request(makeApp({ service, authenticated: false }), "/api/payments/initialize", { amount: "100.00" });
  assert.equal(response.status, 401);
});

test("rejects malformed initialization and verification payloads", async () => {
  const service = { async initialize() {}, async verify() {} };
  const app = makeApp({ service });
  assert.equal((await request(app, "/api/payments/initialize", { amount: 100 })).status, 400);
  assert.equal((await request(app, "/api/payments/verify", { reference: 123 })).status, 400);
});

test("maps known funding errors to safe client responses", async () => {
  const service = {
    async initialize() {
      const error = new Error("The minimum wallet funding amount is ₦100.00.");
      error.code = "PAYMENT_AMOUNT_TOO_SMALL";
      throw error;
    },
    async verify() { throw new Error("not used"); },
  };
  const response = await request(makeApp({ service }), "/api/payments/initialize", { amount: "50.00" });
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: "The minimum wallet funding amount is ₦100.00." });
});

test("hides unexpected payment service errors", async () => {
  const service = {
    async initialize() { throw new Error("private provider credentials"); },
    async verify() {},
  };
  const response = await request(makeApp({ service }), "/api/payments/initialize", { amount: "100.00" });
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: "Unable to initialize wallet funding right now." });
});

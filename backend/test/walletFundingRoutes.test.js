import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createWalletFundingRouter } from "../src/payments/walletFundingRoutes.js";
import { createWalletFundingAttemptsRouter } from "../src/payments/walletFundingAttemptsRoutes.js";

function makeApp({ uid = "customer-a", service, paymentStore, localMockPaymentProvider = null, authenticated = true } = {}) {
  const app = express();
  app.use(express.json());
  const auth = (req, res, next) => {
    if (!authenticated) return res.status(401).json({ error: "Authentication is required." });
    req.firebaseUser = { uid, email: "customer@example.com" };
    next();
  };
  const fundingService = {
    ...service,
    async abandonCheckout(input) {
      if (typeof service?.abandonCheckout === "function") return service.abandonCheckout(input);
      return { reference: input.reference, status: "pending", credited: false, checkoutAbandoned: true };
    },
  };
  app.use("/api/wallet-funding", createWalletFundingAttemptsRouter({
    requireFirebaseAuth: auth,
    paymentStore,
  }));
  app.use("/api/wallet-funding", createWalletFundingRouter({
    requireFirebaseAuth: auth,
    fundingService,
    localMockPaymentProvider,
    paymentStore,
  }));
  return app;
}

async function request(app, path, body, extraHeaders = {}) {
  const server = app.listen(0);
  try {
    await new Promise((resolve) => server.once("listening", resolve));
    const address = server.address();
    return await fetch(`http://127.0.0.1:${address.port}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": "test-idempotency-key-000001", ...extraHeaders },
      body: JSON.stringify(body),
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("funding initialization uses the authenticated UID and returns no-store", async () => {
  let received;
  const service = {
    async initialize(input) {
      received = input;
      return {
        reference: "kizzpay_test",
        amountMinor: 25000,
        currency: "NGN",
        status: "pending",
        authorizationUrl: "https://checkout.paystack.com/test-session",
        accessCode: "test-access-code",
        message: "Continue to secure checkout.",
      };
    },
    async verify() { throw new Error("not used"); },
  };
  const response = await request(makeApp({ service }), "/api/wallet-funding/initialize", {
    amount: "250.00",
    ownerUid: "attacker-selected-user",
  });
  assert.equal(response.status, 201);
  assert.deepEqual(received, {
    ownerUid: "customer-a", amount: "250.00", customerEmail: "customer@example.com",
    idempotencyKey: "test-idempotency-key-000001",
  });
  const body = await response.json();
  assert.equal("accessCode" in body, false);
  assert.deepEqual(body, {
    reference: "kizzpay_test",
    amountMinor: 25000,
    currency: "NGN",
    status: "pending",
    authorizationUrl: "https://checkout.paystack.com/test-session",
    message: "Continue to secure checkout.",
    replayed: false,
  });
  assert.equal(response.headers.get("cache-control"), "no-store");
});


test("funding initialization requires a valid idempotency key", async () => {
  let called = false;
  const service = { async initialize() { called = true; }, async verify() {} };
  const response = await request(
    makeApp({ service }),
    "/api/wallet-funding/initialize",
    { amount: "250.00" },
    { "Idempotency-Key": "" },
  );
  assert.equal(response.status, 400);
  assert.equal(called, false);
});

test("funding initialization maps an idempotency payload conflict to HTTP 409", async () => {
  const service = {
    async initialize() {
      throw Object.assign(new Error("key reused"), { code: "IDEMPOTENCY_KEY_REUSED" });
    },
    async verify() {},
  };
  const response = await request(makeApp({ service }), "/api/wallet-funding/initialize", { amount: "500.00" });
  assert.equal(response.status, 409);
});

test("a replayed initialized funding request returns the original checkout details", async () => {
  const reference = "kizzpay_0123456789abcdef0123456789abcdef";
  const service = {
    async initialize() {
      return {
        reference, amountMinor: 50000, currency: "NGN", status: "pending",
        authorizationUrl: "https://checkout.paystack.com/test-session",
        accessCode: "test-access-code", replayed: true,
      };
    },
    async verify() {},
  };
  const response = await request(makeApp({ service }), "/api/wallet-funding/initialize", { amount: "500.00" });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.reference, reference);
  assert.equal(body.authorizationUrl, "https://checkout.paystack.com/test-session");
  assert.equal("accessCode" in body, false);
  assert.equal(body.replayed, true);
});

test("a replayed initialization without a hosted checkout URL remains pending", async () => {
  const service = {
    async initialize() {
      return {
        reference: "kizzpay_abcdef0123456789abcdef0123456789",
        amountMinor: 50000,
        currency: "NGN",
        status: "pending",
        authorizationUrl: null,
        accessCode: null,
        replayed: true,
      };
    },
    async verify() {},
  };
  const response = await request(makeApp({ service }), "/api/wallet-funding/initialize", { amount: "500.00" });
  assert.equal(response.status, 202);
  const body = await response.json();
  assert.equal(body.status, "pending");
  assert.equal("accessCode" in body, false);
});

test("funding initialization rejects non-string amounts", async () => {
  const service = { async initialize() { throw new Error("must not run"); }, async verify() {} };
  const response = await request(makeApp({ service }), "/api/wallet-funding/initialize", { amount: 250 });
  assert.equal(response.status, 400);
});

test("funding verification is owner-scoped to the authenticated UID", async () => {
  let received;
  const service = {
    async initialize() {},
    async verify(input) {
      received = input;
      return { reference: input.reference, status: "credited", credited: true };
    },
  };
  const response = await request(makeApp({ service }), "/api/wallet-funding/verify", {
    reference: "kizzpay_0123456789abcdef0123456789abcdef",
    ownerUid: "attacker-selected-user",
  });
  assert.equal(response.status, 200);
  assert.deepEqual(received, {
    ownerUid: "customer-a",
    reference: "kizzpay_0123456789abcdef0123456789abcdef",
  });
});

test("pending verification returns HTTP 202 and does not imply a credit", async () => {
  const service = {
    async initialize() {},
    async verify() { return { status: "pending", credited: false }; },
  };
  const response = await request(makeApp({ service }), "/api/wallet-funding/verify", { reference: "pending-ref" });
  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), { status: "pending", credited: false });
});

test("funding routes return not found for an owner-scoped missing payment", async () => {
  const error = Object.assign(new Error("Payment was not found."), { code: "PAYMENT_NOT_FOUND" });
  const service = { async initialize() {}, async verify() { throw error; } };
  const response = await request(makeApp({ service }), "/api/wallet-funding/verify", { reference: "unknown" });
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), {
    code: "PAYMENT_NOT_FOUND",
    error: "Payment was not found.",
  });
});

test("funding routes return a safe server error for unexpected provider failures", async () => {
  const service = {
    async initialize() { throw new Error("private provider response"); },
    async verify() {},
  };
  const response = await request(makeApp({ service }), "/api/wallet-funding/initialize", { amount: "250.00" });
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: "Unable to initialize wallet funding right now." });
});

test("funding routes require the authentication middleware to authorize the request", async () => {
  const service = { async initialize() {}, async verify() {} };
  const response = await request(makeApp({ service, authenticated: false }), "/api/wallet-funding/verify", {
    reference: "some-reference",
  });
  assert.equal(response.status, 401);
});

test("funding initialization is limited per authenticated customer", async () => {
  const service = {
    async initialize() { return { reference: "test-ref", status: "pending" }; },
    async verify() { return { status: "pending", credited: false }; },
  };
  const app = makeApp({ service });
  const responses = [];
  for (let index = 0; index < 11; index += 1) {
    responses.push(await request(app, "/api/wallet-funding/initialize", { amount: "250.00" }));
  }
  assert.equal(responses.slice(0, 10).every((response) => response.status === 201), true);
  assert.equal(responses[10].status, 429);
  assert.equal(responses[10].headers.get("retry-after") !== null, true);
});

async function requestGet(app, path) {
  const server = app.listen(0);
  try {
    await new Promise((resolve) => server.once("listening", resolve));
    const address = server.address();
    return await fetch(`http://127.0.0.1:${address.port}${path}`, { method: "GET" });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("funding attempts endpoint returns only records from the authenticated owner", async () => {
  const service = { async initialize() {}, async verify() {} };
  let owner;
  const paymentStore = {
    async listForOwner(uid, limit) {
      owner = { uid, limit };
      return [{
        ownerUid: "customer-a",
        reference: "kizzpay_0123456789abcdef0123456789abcdef",
        amountMinor: 250000,
        currency: "NGN",
        status: "pending",
        customerCheckoutState: "abandoned",
        providerStatus: "ongoing",
        createdAt: "2026-12-24T10:00:00.000Z",
      }];
    },
  };
  const response = await requestGet(makeApp({ service, paymentStore }), "/api/wallet-funding/attempts?limit=20");
  assert.equal(response.status, 200);
  assert.deepEqual(owner, { uid: "customer-a", limit: 20 });
  const body = await response.json();
  assert.equal(body.attempts[0].status, "abandoned");
  assert.equal(body.attempts[0].checkoutAbandoned, true);
  assert.equal(body.attempts[0].providerStatus, "ongoing");
  assert.equal(response.headers.get("cache-control"), "no-store");
});


test("funding attempts never expose stored checkout access codes or idempotency metadata", async () => {
  const service = { async initialize() {}, async verify() {} };
  const paymentStore = {
    async listForOwner() {
      return [{
        reference: "kizzpay_0123456789abcdef0123456789abcdef",
        amountMinor: 250000,
        currency: "NGN",
        status: "pending",
        createdAt: "2026-12-24T10:00:00.000Z",
        checkoutAuthorizationUrl: "https://checkout.paystack.com/private-session",
        checkoutAccessCode: "private-checkout-access-code",
        idempotencyRequestId: "private-hashed-request-id",
      }];
    },
  };
  const response = await requestGet(makeApp({ service, paymentStore }), "/api/wallet-funding/attempts?limit=20");
  assert.equal(response.status, 200);
  const body = await response.text();
  assert.doesNotMatch(body, /private-checkout-access-code|private-session|private-hashed-request-id/);
});

test("reconciliation checks references only for the authenticated owner", async () => {
  const received = [];
  const service = {
    async initialize() {},
    async verify(input) {
      received.push(input);
      return { reference: input.reference, status: "credited", credited: true };
    },
  };
  const references = [
    "kizzpay_0123456789abcdef0123456789abcdef",
    "kizzpay_abcdef0123456789abcdef0123456789",
  ];
  const response = await request(makeApp({ service }), "/api/wallet-funding/reconcile", { references });
  assert.equal(response.status, 200);
  assert.deepEqual(received, references.map((reference) => ({ ownerUid: "customer-a", reference })));
  const body = await response.json();
  assert.equal(body.results.length, 2);
  assert.equal(body.results.every((result) => result.status === "credited"), true);
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("reconciliation rejects malformed and oversized reference batches", async () => {
  const service = { async initialize() {}, async verify() { throw new Error("must not run"); } };
  const malformed = await request(makeApp({ service }), "/api/wallet-funding/reconcile", {
    references: ["not-a-payment-reference"],
  });
  assert.equal(malformed.status, 400);
  const oversized = await request(makeApp({ service }), "/api/wallet-funding/reconcile", {
    references: Array.from({ length: 6 }, (_, index) => "kizzpay_" + String(index).padStart(32, "0")),
  });
  assert.equal(oversized.status, 400);
});

 
test("checkout abandonment uses only the authenticated UID and preserves provider status", async () => {
  let received;
  const reference = "kizzpay_0123456789abcdef0123456789abcdef";
  const service = {
    async initialize() {},
    async verify() {},
    async abandonCheckout(input) {
      received = input;
      return { reference, status: "pending", credited: false, checkoutAbandoned: true };
    },
  };
  const response = await request(makeApp({ service }), "/api/wallet-funding/abandon", {
    reference,
    ownerUid: "attacker-selected-user",
  });
  assert.equal(response.status, 200);
  assert.deepEqual(received, { ownerUid: "customer-a", reference });
  assert.deepEqual(await response.json(), {
    reference, status: "pending", credited: false, checkoutAbandoned: true,
  });
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("checkout abandonment rejects malformed references before reaching the service", async () => {
  let called = false;
  const service = {
    async initialize() {},
    async verify() {},
    async abandonCheckout() { called = true; },
  };
  const response = await request(makeApp({ service }), "/api/wallet-funding/abandon", {
    reference: "not-a-valid-reference",
  });
  assert.equal(response.status, 400);
  assert.equal(called, false);
});

test("checkout abandonment requires authenticated Firebase ownership", async () => {
  const service = { async initialize() {}, async verify() {}, async abandonCheckout() {} };
  const response = await request(makeApp({ service, authenticated: false }), "/api/wallet-funding/abandon", {
    reference: "kizzpay_0123456789abcdef0123456789abcdef",
  });
  assert.equal(response.status, 401);
});

test("previously credited payments with unavailable refund verification return HTTP 202", async () => {
  const service = {
    async initialize() {},
    async verify() {
      return {
        status: "refund_verification_unavailable",
        credited: false,
        previouslyCredited: true,
        refundVerificationRequired: true,
        verificationReason: "refund_lookup_unavailable",
      };
    },
  };
  const response = await request(
    makeApp({ service }),
    "/api/wallet-funding/verify",
    { reference: "kizzpay_0123456789abcdef0123456789abcdef" },
  );
  assert.equal(response.status, 202);
  const body = await response.json();
  assert.equal(body.status, "refund_verification_unavailable");
  assert.equal(body.previouslyCredited, true);
  assert.equal(body.credited, false);
});



test("local mock completion marks only the authenticated owner's ready payment as provider-successful", async () => {
  const reference = "kizzpay_0123456789abcdef0123456789abcdef";
  let providerCalls = 0;
  let receivedReference = null;
  const paymentStore = {
    async get(value) {
      assert.equal(value, reference);
      return {
        reference,
        ownerUid: "customer-a",
        amountMinor: 25000,
        currency: "NGN",
        status: "pending",
        initializationStatus: "ready",
        customerCheckoutState: null,
      };
    },
  };
  const localMockPaymentProvider = {
    name: "local_mock",
    async completeForTest(value) {
      providerCalls += 1;
      receivedReference = value;
      return { reference: value, status: "success", amountMinor: 25000, currency: "NGN", domain: "test" };
    },
  };
  const service = { async initialize() {}, async verify() {} };
  const response = await request(
    makeApp({ service, paymentStore, localMockPaymentProvider }),
    "/api/wallet-funding/test/complete",
    { reference, ownerUid: "attacker-selected-user" },
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    reference,
    status: "success",
    credited: false,
    amountMinor: 25000,
    currency: "NGN",
    message: "The local simulator marked this payment successful. KizzPay will verify it before crediting the wallet.",
  });
  assert.equal(receivedReference, reference);
  assert.equal(providerCalls, 1);
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("local mock completion hides a payment owned by another customer", async () => {
  const reference = "kizzpay_0123456789abcdef0123456789abcdef";
  let providerCalls = 0;
  const paymentStore = {
    async get() {
      return {
        reference,
        ownerUid: "customer-b",
        amountMinor: 25000,
        currency: "NGN",
        status: "pending",
        initializationStatus: "ready",
      };
    },
  };
  const localMockPaymentProvider = {
    name: "local_mock",
    async completeForTest() { providerCalls += 1; },
  };
  const response = await request(
    makeApp({ service: { async initialize() {}, async verify() {} }, paymentStore, localMockPaymentProvider }),
    "/api/wallet-funding/test/complete",
    { reference },
  );
  assert.equal(response.status, 404);
  assert.equal(providerCalls, 0);
});

test("local mock completion rejects abandoned or unresolved checkout sessions", async () => {
  const reference = "kizzpay_0123456789abcdef0123456789abcdef";
  for (const payment of [
    { ownerUid: "customer-a", status: "pending", initializationStatus: "ready", customerCheckoutState: "abandoned" },
    { ownerUid: "customer-a", status: "pending", initializationStatus: "uncertain", customerCheckoutState: null },
    { ownerUid: "customer-a", status: "credited", initializationStatus: "ready", customerCheckoutState: null },
  ]) {
    let providerCalls = 0;
    const response = await request(
      makeApp({
        service: { async initialize() {}, async verify() {} },
        paymentStore: { async get() { return { ...payment, reference, amountMinor: 25000, currency: "NGN" }; } },
        localMockPaymentProvider: { name: "local_mock", async completeForTest() { providerCalls += 1; } },
      }),
      "/api/wallet-funding/test/complete",
      { reference },
    );
    assert.equal(response.status, 409);
    assert.equal(providerCalls, 0);
  }
});

test("local mock completion is not mounted for non-mock providers", async () => {
  const reference = "kizzpay_0123456789abcdef0123456789abcdef";
  const response = await request(
    makeApp({
      service: { async initialize() {}, async verify() {} },
      paymentStore: { async get() { throw new Error("must not run"); } },
      localMockPaymentProvider: { name: "paystack_test", async completeForTest() { throw new Error("must not run"); } },
    }),
    "/api/wallet-funding/test/complete",
    { reference },
  );
  assert.equal(response.status, 404);
});

test("local mock completion rejects malformed references before reading payment state", async () => {
  let readCalls = 0;
  const response = await request(
    makeApp({
      service: { async initialize() {}, async verify() {} },
      paymentStore: { async get() { readCalls += 1; return null; } },
      localMockPaymentProvider: { name: "local_mock", async completeForTest() { throw new Error("must not run"); } },
    }),
    "/api/wallet-funding/test/complete",
    { reference: "not-a-payment-reference" },
  );
  assert.equal(response.status, 400);
  assert.equal(readCalls, 0);
});

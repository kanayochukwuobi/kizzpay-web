import test from "node:test";
import assert from "node:assert/strict";
import { createConfiguredPaymentProvider } from "../src/payments/paymentProviderConfig.js";

const validTestKey = "sk_test_abcdefghijklmnopqrstuvwxyz123456";
const validRestrictedTestKey = "rk_test_abcdefghijklmnopqrstuvwxyz123456";

test("payment provider defaults to disabled when no setting is supplied", () => {
  assert.equal(createConfiguredPaymentProvider({ env: {} }), null);
});

test("disabled provider setting creates no provider", () => {
  assert.equal(
    createConfiguredPaymentProvider({ env: { PAYMENT_PROVIDER: "disabled" } }),
    null,
  );
});

test("paystack_test creates the Test Mode adapter with a test key", () => {
  const provider = createConfiguredPaymentProvider({
    env: {
      PAYMENT_PROVIDER: "paystack_test",
      PAYSTACK_SECRET_KEY: validTestKey,
    },
    fetchImpl: async () => {
      throw new Error("This test must not make a network request.");
    },
  });

  assert.equal(provider.name, "paystack_test");
  assert.equal(typeof provider.initialize, "function");
  assert.equal(typeof provider.verify, "function");
});

test("public HTTPS and local loopback frontends configure wallet callbacks", async () => {
  let callback;
  const publicProvider = createConfiguredPaymentProvider({
    env: {
      PAYMENT_PROVIDER: "paystack_test",
      PAYSTACK_SECRET_KEY: validTestKey,
      FRONTEND_URL: "https://app.example.com",
    },
    fetchImpl: async (_url, options) => {
      const payload = JSON.parse(options.body);
      callback = payload.callback_url;
      if (callback === "http://localhost:3000/dashboard/fund-wallet") {
        assert.equal(payload.metadata.cancel_action, "http://localhost:3000/dashboard/fund-wallet?cancelled=1&reference=kizzpay_0123456789abcdef0123456789abcdef");
      }
      return { ok: true, status: 200, async json() { return { status: true, data: { reference: "kizzpay_0123456789abcdef0123456789abcdef", authorization_url: "https://checkout.paystack.com/test", access_code: "test-access-code" } }; } };
    },
  });
  await publicProvider.initialize({
    reference: "kizzpay_0123456789abcdef0123456789abcdef",
    amountMinor: 10000,
    currency: "NGN",
    customerUid: "customer-a",
    customerEmail: "customer@example.com",
  });
  assert.equal(callback, "https://app.example.com/dashboard/fund-wallet");

  const localProvider = createConfiguredPaymentProvider({
    env: { PAYMENT_PROVIDER: "paystack_test", PAYSTACK_SECRET_KEY: validTestKey, FRONTEND_URL: "http://localhost:3000" },
    fetchImpl: async (_url, options) => {
      callback = JSON.parse(options.body).callback_url;
      return { ok: true, status: 200, async json() { return { status: true, data: { reference: "kizzpay_0123456789abcdef0123456789abcdef", authorization_url: "https://checkout.paystack.com/test", access_code: "test-access-code" } }; } };
    },
  });
  await localProvider.initialize({
    reference: "kizzpay_0123456789abcdef0123456789abcdef",
    amountMinor: 10000,
    currency: "NGN",
    customerUid: "customer-a",
    customerEmail: "customer@example.com",
  });
  assert.equal(callback, "http://localhost:3000/dashboard/fund-wallet");
});

test("local development defaults the Paystack callback to the local Fund Wallet page", async () => {
  let callback;
  const provider = createConfiguredPaymentProvider({
    env: { NODE_ENV: "development", PAYMENT_PROVIDER: "paystack_test", PAYSTACK_SECRET_KEY: validTestKey },
    fetchImpl: async (_url, options) => {
      callback = JSON.parse(options.body).callback_url;
      return { ok: true, status: 200, async json() { return { status: true, data: { reference: "kizzpay_0123456789abcdef0123456789abcdef", authorization_url: "https://checkout.paystack.com/test", access_code: "test-access-code" } }; } };
    },
  });
  await provider.initialize({
    reference: "kizzpay_0123456789abcdef0123456789abcdef",
    amountMinor: 10000,
    currency: "NGN",
    customerUid: "customer-a",
    customerEmail: "customer@example.com",
  });
  assert.equal(callback, "http://localhost:3000/dashboard/fund-wallet");
});

test("paystack_test accepts a restricted Test Mode API key", () => {
  const provider = createConfiguredPaymentProvider({
    env: {
      PAYMENT_PROVIDER: "paystack_test",
      PAYSTACK_SECRET_KEY: validRestrictedTestKey,
    },
    fetchImpl: async () => {
      throw new Error("This test must not make a network request.");
    },
  });
  assert.equal(provider.name, "paystack_test");
});

test("paystack_test rejects a missing API key", () => {
  assert.throws(
    () => createConfiguredPaymentProvider({
      env: { PAYMENT_PROVIDER: "paystack_test" },
    }),
    /valid (?:sk_test_|rk_test_)/,
  );
});

test("paystack_test rejects a key that is not a Test Mode key", () => {
  assert.throws(
    () => createConfiguredPaymentProvider({
      env: {
        PAYMENT_PROVIDER: "paystack_test",
        PAYSTACK_SECRET_KEY: "not-a-test-key",
      },
    }),
    /valid (?:sk_test_|rk_test_)/,
  );
});

test("unknown and live provider modes are rejected", () => {
  for (const mode of ["paystack_live", "live", "stripe", "unknown"]) {
    assert.throws(
      () => createConfiguredPaymentProvider({
        env: { PAYMENT_PROVIDER: mode, PAYSTACK_SECRET_KEY: validTestKey },
      }),
      /Unsupported payment provider/,
    );
  }
});

test("local_mock requires the full emulator-only safety configuration", () => {
  assert.throws(
    () => createConfiguredPaymentProvider({
      env: { NODE_ENV: "development", PAYMENT_PROVIDER: "local_mock" },
    }),
    /ALLOW_LOCAL_MOCK_CHECKOUT=true/,
  );
});

test("local_mock creates a browser checkout URL only for a demo emulator project", async () => {
  const provider = createConfiguredPaymentProvider({
    env: {
      NODE_ENV: "development",
      PAYMENT_PROVIDER: "local_mock",
      ALLOW_LOCAL_MOCK_CHECKOUT: "true",
      FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080",
      FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
      FIREBASE_PROJECT_ID: "demo-kizzpay-local",
      FRONTEND_URL: "http://localhost:3000",
    },
  });
  assert.equal(provider.name, "local_mock");
  const initialized = await provider.initialize({
    reference: "kizzpay_0123456789abcdef0123456789abcdef",
    amountMinor: 10000,
    currency: "NGN",
    customerUid: "emulator-customer",
  });
  assert.equal(
    initialized.authorizationUrl,
    "http://localhost:3000/__test/checkout/kizzpay_0123456789abcdef0123456789abcdef",
  );
  const pending = await provider.verify({
    reference: initialized.reference,
    expectedAmountMinor: 10000,
    expectedCurrency: "NGN",
    expectedCustomerUid: "emulator-customer",
  });
  assert.equal(pending.status, "pending");
  assert.equal(pending.verified, false);
});

test("local_mock refuses production and non-demo Firebase configurations", () => {
  const base = {
    NODE_ENV: "development",
    PAYMENT_PROVIDER: "local_mock",
    ALLOW_LOCAL_MOCK_CHECKOUT: "true",
    FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080",
    FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
    FIREBASE_PROJECT_ID: "demo-kizzpay-local",
    FRONTEND_URL: "http://localhost:3000",
  };
  assert.throws(
    () => createConfiguredPaymentProvider({ env: { ...base, NODE_ENV: "production" } }),
    /only in development/,
  );
  assert.throws(
    () => createConfiguredPaymentProvider({ env: { ...base, FIREBASE_PROJECT_ID: "kizzpay-61446" } }),
    /demo-\*/,
  );
});

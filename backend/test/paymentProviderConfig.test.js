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
    /valid Paystack Test Mode API key/,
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
    /valid Paystack Test Mode API key/,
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

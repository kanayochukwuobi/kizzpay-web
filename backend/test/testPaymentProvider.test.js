import test from "node:test";
import assert from "node:assert/strict";
import { createTestPaymentProvider } from "../src/payments/testPaymentProvider.js";

test("test provider initializes a pending payment without a real checkout URL", async () => {
  const provider = createTestPaymentProvider();
  const result = await provider.initialize({
    reference: "kizzpay_test_ref_001",
    amountMinor: 250000,
    currency: "NGN",
    customerUid: "customer-a",
  });

  assert.equal(result.status, "pending");
  assert.equal(result.authorizationUrl, null);
  assert.match(result.message, /No real payment/);
});

test("test provider verifies only a completed payment with matching owner, amount and currency", async () => {
  const provider = createTestPaymentProvider();
  const payment = {
    reference: "kizzpay_test_ref_002",
    amountMinor: 125000,
    currency: "NGN",
    customerUid: "customer-a",
  };

  await provider.initialize(payment);
  const pending = await provider.verify({
    reference: payment.reference,
    expectedAmountMinor: payment.amountMinor,
    expectedCurrency: payment.currency,
    expectedCustomerUid: payment.customerUid,
  });
  assert.equal(pending.verified, false);
  assert.equal(pending.status, "pending");

  await provider.completeForTest(payment.reference);
  const verified = await provider.verify({
    reference: payment.reference,
    expectedAmountMinor: payment.amountMinor,
    expectedCurrency: payment.currency,
    expectedCustomerUid: payment.customerUid,
  });
  assert.equal(verified.verified, true);
  assert.equal(verified.status, "success");

  const wrongOwner = await provider.verify({
    reference: payment.reference,
    expectedAmountMinor: payment.amountMinor,
    expectedCurrency: payment.currency,
    expectedCustomerUid: "customer-b",
  });
  assert.equal(wrongOwner.verified, false);
  assert.equal(wrongOwner.status, "mismatch");
});

test("test provider resumes identical pending references and rejects conflicting or invalid inputs", async () => {
  const provider = createTestPaymentProvider();
  const payment = {
    reference: "kizzpay_test_ref_003",
    amountMinor: 50000,
    currency: "NGN",
    customerUid: "customer-a",
  };

  await provider.initialize(payment);
  const resumed = await provider.initialize(payment);
  assert.equal(resumed.reference, payment.reference);
  assert.equal(resumed.status, "pending");
  assert.match(resumed.message, /Existing test payment initialization restored/);
  await assert.rejects(
    provider.initialize({ ...payment, amountMinor: 60000 }),
    { code: "PAYMENT_REFERENCE_CONFLICT" },
  );
  await assert.rejects(
    provider.initialize({ ...payment, customerUid: "customer-b" }),
    { code: "PAYMENT_REFERENCE_CONFLICT" },
  );
  await assert.rejects(provider.initialize({ ...payment, amountMinor: 0 }), /positive integer/);
  await assert.rejects(provider.initialize({ ...payment, currency: "EUR" }), /Unsupported payment currency/);
  await assert.rejects(provider.initialize({ ...payment, reference: "short" }), /valid payment reference/);

  await provider.completeForTest(payment.reference);
  await assert.rejects(provider.initialize(payment), { code: "PAYMENT_STATE_CONFLICT" });
});

test("test provider does not allow completing the same payment twice", async () => {
  const provider = createTestPaymentProvider();
  await provider.initialize({
    reference: "kizzpay_test_ref_004",
    amountMinor: 10000,
    currency: "NGN",
    customerUid: "customer-a",
  });
  await provider.completeForTest("kizzpay_test_ref_004");
  await assert.rejects(provider.completeForTest("kizzpay_test_ref_004"), {
    code: "PAYMENT_STATE_CONFLICT",
  });
});

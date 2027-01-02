/**
 * Local-only payment provider for exercising KizzPay's payment state machine.
 *
 * This adapter never contacts a payment network and never moves real money.
 * It is intentionally in-memory and must not be enabled in production.
 */
const SUPPORTED_CURRENCIES = new Set(["NGN", "USD", "GBP"]);

function validatePaymentInput({ reference, amountMinor, currency }) {
  if (typeof reference !== "string" || !/^[A-Za-z0-9_-]{12,80}$/.test(reference)) {
    throw new TypeError("A valid payment reference is required.");
  }
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
    throw new TypeError("Payment amount must be a positive integer in minor units.");
  }
  if (!SUPPORTED_CURRENCIES.has(currency)) {
    throw new TypeError("Unsupported payment currency.");
  }
}

export function createTestPaymentProvider() {
  const payments = new Map();

  return Object.freeze({
    name: "test",

    async initialize({ reference, amountMinor, currency, customerUid }) {
      validatePaymentInput({ reference, amountMinor, currency });
      if (typeof customerUid !== "string" || !customerUid.trim()) {
        throw new TypeError("An authenticated customer is required.");
      }
      if (payments.has(reference)) {
        const existing = payments.get(reference);
        const sameInitialization = existing.amountMinor === amountMinor
          && existing.currency === currency
          && existing.customerUid === customerUid.trim();
        if (!sameInitialization) {
          const error = new Error("Payment reference already exists with different initialization details.");
          error.code = "PAYMENT_REFERENCE_CONFLICT";
          throw error;
        }
        if (existing.status !== "pending") {
          const error = new Error("A completed test payment cannot be initialized again.");
          error.code = "PAYMENT_STATE_CONFLICT";
          throw error;
        }
        return Object.freeze({
          reference,
          status: "pending",
          authorizationUrl: null,
          message: "Existing test payment initialization restored. No real payment has been requested.",
        });
      }

      const payment = Object.freeze({
        reference,
        amountMinor,
        currency,
        customerUid: customerUid.trim(),
        transactionId: payments.size + 1,
        status: "pending",
        createdAt: new Date().toISOString(),
      });
      payments.set(reference, payment);

      return Object.freeze({
        reference,
        status: "pending",
        authorizationUrl: null,
        message: "Test payment initialized. No real payment has been requested.",
      });
    },

    async verify({ reference, expectedAmountMinor, expectedCurrency, expectedCustomerUid }) {
      const payment = payments.get(reference);
      if (!payment) {
        return Object.freeze({ verified: false, status: "not_found", domain: "test" });
      }

      const matches = payment.amountMinor === expectedAmountMinor
        && payment.currency === expectedCurrency
        && payment.customerUid === expectedCustomerUid;

      return Object.freeze({
        verified: matches && payment.status === "success",
        status: matches ? payment.status : "mismatch",
        reference: payment.reference,
        transactionId: payment.transactionId,
        amountMinor: payment.amountMinor,
        currency: payment.currency,
        domain: "test",
      });
    },

    async listRefundsForTransaction({ transactionId, expectedAmountMinor, expectedCurrency }) {
      if (!Number.isSafeInteger(transactionId) || transactionId <= 0
        || !Number.isSafeInteger(expectedAmountMinor) || expectedAmountMinor <= 0
        || !SUPPORTED_CURRENCIES.has(expectedCurrency)) {
        throw new TypeError("Valid local test refund lookup details are required.");
      }
      return Object.freeze({
        status: "none",
        refundAmountMinor: 0,
        processedAmountMinor: 0,
        refundReference: null,
        refundProviderUpdatedAt: null,
        refundCount: 0,
        transactionId,
        transactionAmountMinor: expectedAmountMinor,
        refunds: Object.freeze([]),
        domain: "test",
        currency: expectedCurrency,
      });
    },

    // Test harness only: simulates the provider confirming a payment.
    async completeForTest(reference) {
      const payment = payments.get(reference);
      if (!payment) {
        const error = new Error("Test payment was not found.");
        error.code = "PAYMENT_NOT_FOUND";
        throw error;
      }
      if (payment.status !== "pending") {
        const error = new Error("Only pending test payments can be completed.");
        error.code = "PAYMENT_STATE_CONFLICT";
        throw error;
      }

      const completed = Object.freeze({ ...payment, status: "success" });
      payments.set(reference, completed);
      return Object.freeze({
        reference,
        status: "success",
        amountMinor: completed.amountMinor,
        currency: completed.currency,
        domain: "test",
      });
    },
  });
}

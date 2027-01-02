import test from "node:test";
import assert from "node:assert/strict";
import { createWalletFundingService } from "../src/payments/walletFundingService.js";
import { createTestPaymentProvider } from "../src/payments/testPaymentProvider.js";

function makeHarness({ provider: suppliedProvider, now } = {}) {
  const baseProvider = suppliedProvider || createTestPaymentProvider();
  const provider = typeof baseProvider.listRefundsForTransaction === "function"
    ? {
      ...baseProvider,
      async listRefundsForTransaction(args) {
        const observation = await baseProvider.listRefundsForTransaction(args);
        if (Array.isArray(observation?.refunds)) return observation;
        const rows = observation?.status === "none" ? [] : [{
          providerRefundId: [...String(observation?.refundReference || "refund_ref_123")]
            .reduce((value, character) => ((value * 31) + character.charCodeAt(0)) % 2147483646, 1),
          transactionId: args.transactionId,
          status: observation.status === "partially_refunded" ? "processed" : observation.status,
          amountMinor: observation.status === "failed" ? args.expectedAmountMinor
            : Number.isSafeInteger(observation.refundAmountMinor) && observation.refundAmountMinor > 0
              ? observation.refundAmountMinor : args.expectedAmountMinor,
          currency: observation.currency || args.expectedCurrency,
          domain: observation.domain || "test",
          refundReference: observation.refundReference || "refund_ref_123",
          providerUpdatedAt: observation.refundProviderUpdatedAt || null,
        }];
        return {
          ...observation,
          transactionId: args.transactionId,
          transactionAmountMinor: args.expectedAmountMinor,
          refundCount: rows.length,
          refunds: rows,
        };
      },
    }
    : baseProvider;
  const payments = new Map();
  const ledgerCalls = [];
  const ledgerRecords = new Map();
  let ledgerPostCount = 0;
  const initializationRequests = new Map();
  const paymentStore = {
    async reserveInitialization(record, idempotencyKey) {
      const requestKey = record.ownerUid + ":" + idempotencyKey;
      const existingReference = initializationRequests.get(requestKey);
      if (existingReference) {
        const existing = payments.get(existingReference);
        if (!existing || existing.amountMinor !== record.amountMinor || existing.currency !== record.currency) {
          throw Object.assign(new Error("idempotency key reused with different amount"), { code: "IDEMPOTENCY_KEY_REUSED" });
        }
        return { created: false, payment: { ...existing } };
      }
      if (payments.has(record.reference)) throw new Error("duplicate payment");
      const reserved = { ...record, initializationStatus: "initializing" };
      payments.set(record.reference, reserved);
      initializationRequests.set(requestKey, record.reference);
      return { created: true, payment: { ...reserved } };
    },
    async markInitializationReady(reference, ownerUid, checkout) {
      const record = payments.get(reference);
      if (!record || record.ownerUid !== ownerUid) throw new Error("payment owner mismatch");
      payments.set(reference, { ...record, initializationStatus: "ready",
        checkoutAuthorizationUrl: checkout.authorizationUrl, checkoutAccessCode: checkout.accessCode });
      return { status: "ready" };
    },
    async markInitializationUncertain(reference, ownerUid) {
      const record = payments.get(reference);
      if (!record || record.ownerUid !== ownerUid) throw new Error("payment owner mismatch");
      if (record.initializationStatus === "initializing") {
        payments.set(reference, { ...record, initializationStatus: "uncertain" });
      }
      return { status: "uncertain" };
    },
    async get(reference) {
      const record = payments.get(reference);
      return record ? { ...record } : null;
    },
    async markCheckoutAbandoned(reference, ownerUid) {
      const record = payments.get(reference);
      if (!record || record.ownerUid !== ownerUid) {
        throw Object.assign(new Error("payment owner mismatch"), { code: "PAYMENT_NOT_FOUND" });
      }
      if (record.status === "credited") return { status: "already_credited", paymentStatus: "credited" };
      if (["refunded", "partially_refunded"].includes(record.status)) {
        return { status: "already_resolved", paymentStatus: record.status };
      }
      if (record.customerCheckoutState === "abandoned") {
        return { status: "already_abandoned", paymentStatus: record.status };
      }
      payments.set(reference, {
        ...record,
        customerCheckoutState: "abandoned",
        customerCheckoutAbandonedAt: "SERVER_TIMESTAMP",
        checkoutAuthorizationUrl: null,
        checkoutAccessCode: null,
      });
      return { status: "abandoned", paymentStatus: record.status };
    },
    async markProviderStatus(reference, ownerUid, status, providerStatus) {
      const record = payments.get(reference);
      if (!record || record.ownerUid !== ownerUid) throw new Error("payment owner mismatch");
      if (record.status === status) return { status: "already_updated", paymentStatus: status };
      if (record.status !== "pending") {
        throw Object.assign(new Error("invalid payment transition"), { code: "PAYMENT_STATE_CONFLICT" });
      }
      payments.set(reference, { ...record, status, providerStatus });
      return { status, paymentStatus: status };
    },
    async markPending(reference, ownerUid, providerStatus, diagnostics = {}) {
      const record = payments.get(reference);
      if (!record || record.ownerUid !== ownerUid) throw new Error("payment owner mismatch");
      if (record.status === "credited") throw Object.assign(new Error("already credited"), { code: "PAYMENT_STATE_CONFLICT" });
      const updated = {
        ...record,
        status: "pending",
        providerStatus,
        providerVerificationReason: diagnostics.reason || null,
        providerReportedAmountMinor: diagnostics.reportedAmountMinor ?? null,
        providerRequestedAmountMinor: diagnostics.requestedAmountMinor ?? null,
        providerFeeMinor: diagnostics.feeMinor ?? null,
        providerAmountMatchMode: diagnostics.amountMatchMode || "unknown",
        providerDomain: diagnostics.domain || null,
      };
      payments.set(reference, updated);
      return { status: record.status === "pending" ? "already_pending" : "pending", paymentStatus: "pending" };
    },
    async markRefundStatus(reference, ownerUid, refund) {
      const record = payments.get(reference);
      if (!record || record.ownerUid !== ownerUid) throw new Error("payment owner mismatch");
      if (["processed", "partially_refunded"].includes(record.refundStatus)
        && !["processed", "partially_refunded"].includes(refund.status)) {
        return { status: "unchanged", refundStatus: record.refundStatus };
      }
      const updated = {
        ...record,
        refundStatus: refund.status,
        refundAmountMinor: refund.refundAmountMinor,
        refundReference: refund.refundReference || null,
        refundProviderUpdatedAt: refund.refundProviderUpdatedAt,
      };
      if (refund.refunds.some((item) => item.status === "processed") && record.status === "credited") {
        updated.refundSettlementRequired = true;
      }
      if (["processed", "partially_refunded"].includes(refund.status) && record.status !== "credited") {
        updated.status = refund.status === "processed" ? "refunded" : "partially_refunded";
      }
      payments.set(reference, updated);
      return { status: "updated", paymentStatus: updated.status, refundStatus: refund.status };
    },
  };
  const ledgerStore = {
    async post(record, settlement) {
      ledgerCalls.push({ record, settlement });
      const fingerprint = JSON.stringify(record);
      const existing = ledgerRecords.get(record.idempotencyKey);
      if (existing && existing.fingerprint !== fingerprint) {
        throw Object.assign(new Error("idempotency fingerprint conflict"), { code: "LEDGER_IDEMPOTENCY_CONFLICT" });
      }
      const payment = payments.get(settlement.paymentReference);
      if (!payment || payment.ownerUid !== settlement.paymentOwnerUid
        || payment.amountMinor !== record.entries.find((entry) => entry.accountKind === "wallet").amountMinor) {
        throw Object.assign(new Error("payment mismatch"), { code: "PAYMENT_STATE_CONFLICT" });
      }
      if (payment.status === "credited") {
        if (payment.ledgerId !== existing?.ledgerId) {
          throw Object.assign(new Error("payment already resolved"), { code: "PAYMENT_STATE_CONFLICT" });
        }
        return { status: "already_posted", ledgerId: existing.ledgerId, transaction: record };
      }
      if (!["pending", "failed", "abandoned", "cancelled", "initialization_failed"].includes(payment.status)) {
        throw Object.assign(new Error("payment already resolved"), { code: "PAYMENT_STATE_CONFLICT" });
      }
      assert.equal(settlement.providerVerified, true);
      const ledgerId = existing?.ledgerId || "ledger-entry-1";
      // Simulate a single atomic commit for the payment and ledger journal.
      ledgerRecords.set(record.idempotencyKey, { fingerprint, ledgerId });
      payments.set(settlement.paymentReference, { ...payment, status: "credited", ledgerId });
      if (!existing) ledgerPostCount += 1;
      return { status: existing ? "already_posted" : "posted", ledgerId, transaction: record };
    },
  };
  const service = createWalletFundingService({
    provider, paymentStore, ledgerStore,
    now: now || (() => new Date("2026-12-20T10:00:00.000Z")),
  });
  return { service, provider, payments, ledgerCalls, getLedgerPostCount: () => ledgerPostCount };
}


test("wallet funding initialization reuses one reference for the same idempotency key", async () => {
  let initializeCalls = 0;
  const provider = {
    async initialize({ reference }) {
      initializeCalls += 1;
      return { reference, status: "pending", authorizationUrl: null, accessCode: null };
    },
    async verify() { return { verified: false, status: "pending" }; },
  };
  const { service, payments } = makeHarness({ provider });
  const input = { ownerUid: "customer-a", amount: "1250.00", idempotencyKey: "funding-intent-key-000001" };
  const [first, duplicate] = await Promise.all([service.initialize(input), service.initialize(input)]);
  assert.equal(first.reference, duplicate.reference);
  assert.equal(duplicate.replayed, true);
  assert.equal(payments.size, 1);
  assert.equal(initializeCalls, 1);
});

test("local mock provider can initialize its loopback checkout without a provider access code", async () => {
  const provider = {
    name: "local_mock",
    async initialize({ reference }) {
      return {
        reference,
        status: "pending",
        authorizationUrl: "http://localhost:3000/__test/checkout/" + reference,
        accessCode: null,
      };
    },
    async verify() { return { verified: false, status: "pending" }; },
  };
  const { service, payments } = makeHarness({ provider });
  const initialized = await service.initialize({
    ownerUid: "customer-a",
    amount: "100.00",
    idempotencyKey: "funding-intent-key-localmock-001",
  });
  assert.equal(initialized.status, "pending");
  assert.equal(initialized.authorizationUrl, "http://localhost:3000/__test/checkout/" + initialized.reference);
  assert.equal(initialized.accessCode, null);
  const stored = payments.get(initialized.reference);
  assert.equal(stored.initializationStatus, "ready");
  assert.equal(stored.checkoutAuthorizationUrl, initialized.authorizationUrl);
  assert.equal(stored.checkoutAccessCode, null);
});

test("local mock retry restores an interrupted reservation using the original reference", async () => {
  let initializeCalls = 0;
  const provider = {
    name: "local_mock",
    async initialize({ reference }) {
      initializeCalls += 1;
      if (initializeCalls === 1) throw new Error("simulated interruption");
      return {
        reference,
        status: "pending",
        authorizationUrl: "http://localhost:3000/__test/checkout/" + reference,
        accessCode: null,
      };
    },
    async verify() { return { verified: false, status: "pending" }; },
  };
  const { service, payments, getLedgerPostCount } = makeHarness({ provider });
  const input = {
    ownerUid: "customer-a",
    amount: "100.00",
    idempotencyKey: "funding-intent-key-localmock-recovery-001",
  };
  let firstError;
  try {
    await service.initialize(input);
  } catch (error) {
    firstError = error;
  }
  assert.match(firstError.paymentReference, /^kizzpay_[a-f0-9]{32}$/);
  assert.equal(payments.get(firstError.paymentReference).initializationStatus, "uncertain");

  const restored = await service.initialize(input);
  assert.equal(initializeCalls, 2);
  assert.equal(restored.replayed, true);
  assert.equal(restored.reference, firstError.paymentReference);
  assert.equal(
    restored.authorizationUrl,
    "http://localhost:3000/__test/checkout/" + firstError.paymentReference,
  );
  assert.equal(payments.get(restored.reference).initializationStatus, "ready");
  assert.equal(payments.size, 1);
  assert.equal(getLedgerPostCount(), 0);
});

test("replayed funding initialization restores the same checkout session", async () => {
  let initializeCalls = 0;
  const provider = {
    async initialize({ reference }) {
      initializeCalls += 1;
      return {
        reference,
        status: "pending",
        authorizationUrl: "https://checkout.paystack.com/test-session",
        accessCode: "test-access-code",
      };
    },
    async verify() { return { verified: false, status: "pending" }; },
  };
  const { service, payments } = makeHarness({ provider });
  const input = { ownerUid: "customer-a", amount: "1500", idempotencyKey: "funding-intent-key-000005" };
  const first = await service.initialize(input);
  const replay = await service.initialize(input);
  assert.equal(initializeCalls, 1);
  assert.equal(replay.replayed, true);
  assert.equal(replay.reference, first.reference);
  assert.equal(replay.authorizationUrl, first.authorizationUrl);
  assert.equal(replay.accessCode, first.accessCode);
  assert.equal(payments.size, 1);
});

test("a frozen provider error still returns the reserved pending reference safely", async () => {
  const frozenError = Object.freeze(Object.assign(new Error("provider response timed out"), {
    code: "PAYMENT_PROVIDER_UNAVAILABLE",
  }));
  const provider = {
    async initialize() { throw frozenError; },
    async verify() { return { verified: false, status: "pending" }; },
  };
  const { service, payments } = makeHarness({ provider });
  let resultError;
  try {
    await service.initialize({
      ownerUid: "customer-a", amount: "1000", idempotencyKey: "funding-intent-key-000006",
    });
  } catch (error) {
    resultError = error;
  }
  const [record] = payments.values();
  assert.equal(resultError.paymentReference, record.reference);
  assert.equal(resultError.code, "PAYMENT_PROVIDER_UNAVAILABLE");
  assert.equal(record.initializationStatus, "uncertain");
});

test("wallet funding rejects reuse of an idempotency key with a different amount", async () => {
  const { service, payments } = makeHarness();
  const idempotencyKey = "funding-intent-key-000002";
  await service.initialize({ ownerUid: "customer-a", amount: "1000", idempotencyKey });
  await assert.rejects(
    () => service.initialize({ ownerUid: "customer-a", amount: "2000", idempotencyKey }),
    { code: "IDEMPOTENCY_KEY_REUSED" },
  );
  assert.equal(payments.size, 1);
});

test("an ambiguous initialization retry reuses the reserved reference without calling the provider again", async () => {
  let initializeCalls = 0;
  const provider = {
    async initialize() {
      initializeCalls += 1;
      throw new Error("provider response timed out");
    },
    async verify() { return { verified: false, status: "pending" }; },
  };
  const { service, payments } = makeHarness({ provider });
  const idempotencyKey = "funding-intent-key-000003";
  let firstError;
  try {
    await service.initialize({ ownerUid: "customer-a", amount: "1000", idempotencyKey });
  } catch (error) {
    firstError = error;
  }
  const retried = await service.initialize({ ownerUid: "customer-a", amount: "1000", idempotencyKey });
  assert.equal(initializeCalls, 1);
  assert.equal(retried.replayed, true);
  assert.equal(retried.reference, firstError.paymentReference);
  assert.equal(retried.status, "pending");
  assert.equal(payments.size, 1);
});

test("wallet funding initializes an owner-bound NGN payment", async () => {
  const { service, payments } = makeHarness();
  const result = await service.initialize({ ownerUid: "customer-a", amount: "2500.00" });
  assert.match(result.reference, /^kizzpay_[a-f0-9]{32}$/);
  assert.equal(result.amountMinor, 250000);
  assert.equal(result.currency, "NGN");
  assert.equal(result.status, "pending");
  assert.equal(result.authorizationUrl, null);
  assert.equal(payments.get(result.reference).ownerUid, "customer-a");
});

test("wallet funding rejects invalid amounts and amounts below the minimum", async () => {
  const { service, payments } = makeHarness();
  await assert.rejects(service.initialize({ ownerUid: "customer-a", amount: "0" }), { code: "PAYMENT_AMOUNT_TOO_SMALL" });
  await assert.rejects(service.initialize({ ownerUid: "customer-a", amount: "50" }), { code: "PAYMENT_AMOUNT_TOO_SMALL" });
  await assert.rejects(service.initialize({ ownerUid: "customer-a", amount: 500 }), /decimal strings/);
  assert.equal(payments.size, 0);
});

test("wallet funding does not credit while provider verification is pending", async () => {
  const { service, ledgerCalls } = makeHarness();
  const initialized = await service.initialize({ ownerUid: "customer-a", amount: "1000" });
  const result = await service.verify({ ownerUid: "customer-a", reference: initialized.reference });
  assert.equal(result.status, "pending");
  assert.equal(result.credited, false);
  assert.equal(ledgerCalls.length, 0);
});

test("wallet funding posts one balanced ledger journal and atomically credits its payment", async () => {
  const { service, provider, ledgerCalls, payments } = makeHarness();
  const initialized = await service.initialize({ ownerUid: "customer-a", amount: "1500.50" });
  await provider.completeForTest(initialized.reference);
  const result = await service.verify({ ownerUid: "customer-a", reference: initialized.reference });
  assert.equal(result.status, "credited");
  assert.equal(result.credited, true);
  assert.equal(result.amountMinor, 150050);
  assert.equal(ledgerCalls.length, 1);
  assert.equal(ledgerCalls[0].record.transactionType, "wallet_funding");
  assert.equal(ledgerCalls[0].record.idempotencyKey, `payment:${initialized.reference}`);
  assert.equal(ledgerCalls[0].settlement.paymentReference, initialized.reference);
  assert.equal(result.ledgerId, "ledger-entry-1");
  assert.equal(result.amountMinor, 150050);
  assert.equal(result.currency, "NGN");
  assert.equal(result.createdAt, payments.get(initialized.reference).createdAt);
  assert.equal(payments.get(initialized.reference).status, "credited");
});

test("wallet funding credits only the requested amount when Paystack passes fees to the customer", async () => {
  const provider = {
    async initialize() { return { status: "pending" }; },
    async verify({ reference, expectedAmountMinor, expectedCurrency }) {
      return {
        verified: true, status: "successful", providerStatus: "success", reference,
        transactionId: 123456, amountMinor: expectedAmountMinor + 200000,
        requestedAmountMinor: expectedAmountMinor, feeMinor: 200000,
        amountMatches: true, amountMatchMode: "customer_paid_fee",
        currency: expectedCurrency, domain: "test",
      };
    },
    async listRefundsForTransaction({ expectedCurrency }) {
      return { status: "none", refundAmountMinor: 0, domain: "test", currency: expectedCurrency };
    },
  };
  const { service, ledgerCalls, payments } = makeHarness({ provider });
  const initialized = await service.initialize({ ownerUid: "customer-a", amount: "5000" });
  const result = await service.verify({ ownerUid: "customer-a", reference: initialized.reference });
  assert.equal(result.status, "credited");
  assert.equal(result.amountMinor, 500000);
  assert.equal(ledgerCalls.length, 1);
  assert.equal(ledgerCalls[0].record.entries.find((entry) => entry.accountKind === "wallet").amountMinor, 500000);
  assert.equal(payments.get(initialized.reference).status, "credited");
});

test("wallet funding does not accept terminal provider statuses from outside Test Mode", async () => {
  const provider = {
    async initialize() { return { status: "pending" }; },
    async verify({ reference, expectedAmountMinor, expectedCurrency }) {
      return {
        verified: false,
        status: "failed",
        providerStatus: "failed",
        reference,
        amountMinor: expectedAmountMinor,
        amountMatches: true,
        currency: expectedCurrency,
        domain: "live",
        reason: "wrong_provider_environment",
      };
    },
  };
  const { service, ledgerCalls, payments } = makeHarness({ provider });
  const initialized = await service.initialize({ ownerUid: "customer-a", amount: "5000" });
  const result = await service.verify({ ownerUid: "customer-a", reference: initialized.reference });
  assert.equal(result.status, "pending");
  assert.equal(result.credited, false);
  assert.equal(result.verificationReason, "wrong_provider_environment");
  assert.equal(payments.get(initialized.reference).status, "pending");
  assert.equal(ledgerCalls.length, 0);
});

test("wallet funding records amount mismatch diagnostics but never credits", async () => {
  const provider = {
    async initialize() { return { status: "pending" }; },
    async verify({ reference, expectedCurrency }) {
      return {
        verified: false, status: "pending", providerStatus: "success", reference,
        amountMinor: 502000, requestedAmountMinor: 500000, feeMinor: 1500,
        amountMatches: false, amountMatchMode: "mismatch", reason: "amount_mismatch",
        currency: expectedCurrency, domain: "test",
      };
    },
  };
  const { service, ledgerCalls, payments } = makeHarness({ provider });
  const initialized = await service.initialize({ ownerUid: "customer-a", amount: "5000" });
  const result = await service.verify({ ownerUid: "customer-a", reference: initialized.reference });
  const stored = payments.get(initialized.reference);
  assert.equal(result.status, "pending");
  assert.equal(result.verificationReason, "amount_mismatch");
  assert.equal(stored.providerVerificationReason, "amount_mismatch");
  assert.equal(stored.providerReportedAmountMinor, 502000);
  assert.equal(stored.providerRequestedAmountMinor, 500000);
  assert.equal(stored.providerFeeMinor, 1500);
  assert.equal(ledgerCalls.length, 0);
});

test("wallet funding compares full refunds with Paystack's gross transaction amount", async () => {
  let checkedAmountMinor = null;
  let checkedTransactionId = null;
  const provider = {
    async initialize() { return { status: "pending" }; },
    async verify({ reference, expectedAmountMinor, expectedCurrency }) {
      return { verified: true, status: "successful", providerStatus: "success", reference,
        transactionId: 123456, amountMinor: expectedAmountMinor + 2000,
        requestedAmountMinor: expectedAmountMinor, feeMinor: 2000, amountMatches: true,
        amountMatchMode: "customer_paid_fee", currency: expectedCurrency, domain: "test" };
    },
    async listRefundsForTransaction({ transactionId, expectedAmountMinor }) {
      checkedTransactionId = transactionId;
      checkedAmountMinor = expectedAmountMinor;
      return { status: "partially_refunded", refundAmountMinor: 500000, refundReference: "refund_ref_123",
        refundProviderUpdatedAt: "2026-12-30T10:00:00.000Z", domain: "test", currency: "NGN" };
    },
  };
  const { service, payments, ledgerCalls } = makeHarness({ provider });
  const initialized = await service.initialize({ ownerUid: "customer-a", amount: "5000" });
  const result = await service.verify({ ownerUid: "customer-a", reference: initialized.reference });
  assert.equal(checkedAmountMinor, 502000);
  assert.equal(checkedTransactionId, 123456);
  assert.equal(result.status, "partially_refunded");
  assert.equal(payments.get(initialized.reference).status, "partially_refunded");
  assert.equal(ledgerCalls.length, 0);
});

test("wallet funding does not credit while a Paystack refund is pending", async () => {
  const provider = {
    async initialize() { return { status: "pending" }; },
    async verify({ reference, expectedAmountMinor, expectedCurrency }) {
      return { verified: true, status: "successful", providerStatus: "success", reference,
        transactionId: 123456, amountMinor: expectedAmountMinor, requestedAmountMinor: expectedAmountMinor,
        feeMinor: 0, amountMatches: true, amountMatchMode: "exact_amount", currency: expectedCurrency, domain: "test" };
    },
    async listRefundsForTransaction() {
      return { status: "pending", refundAmountMinor: 500000, refundReference: "refund_ref_123",
        refundProviderUpdatedAt: "2026-12-30T10:00:00.000Z", domain: "test", currency: "NGN" };
    },
  };
  const { service, ledgerCalls, payments } = makeHarness({ provider });
  const initialized = await service.initialize({ ownerUid: "customer-a", amount: "5000" });
  const result = await service.verify({ ownerUid: "customer-a", reference: initialized.reference });
  assert.equal(result.status, "refund_pending");
  assert.equal(result.refundStatus, "pending");
  assert.equal(payments.get(initialized.reference).status, "pending");
  assert.equal(ledgerCalls.length, 0);
});

test("a processed Paystack refund marks an uncredited funding attempt refunded", async () => {
  const provider = {
    async initialize() { return { status: "pending" }; },
    async verify({ reference, expectedAmountMinor, expectedCurrency }) {
      return { verified: true, status: "successful", providerStatus: "success", reference,
        transactionId: 123456, amountMinor: expectedAmountMinor, requestedAmountMinor: expectedAmountMinor,
        feeMinor: 0, amountMatches: true, amountMatchMode: "exact_amount", currency: expectedCurrency, domain: "test" };
    },
    async listRefundsForTransaction() {
      return { status: "processed", refundAmountMinor: 500000, refundReference: "refund_ref_123",
        refundProviderUpdatedAt: "2026-12-30T10:00:00.000Z", domain: "test", currency: "NGN" };
    },
  };
  const { service, ledgerCalls, payments } = makeHarness({ provider });
  const initialized = await service.initialize({ ownerUid: "customer-a", amount: "5000" });
  const result = await service.verify({ ownerUid: "customer-a", reference: initialized.reference });
  assert.equal(result.status, "refunded");
  assert.equal(result.refundStatus, "processed");
  assert.equal(payments.get(initialized.reference).status, "refunded");
  assert.equal(ledgerCalls.length, 0);
});

test("a processed refund on a previously credited payment is flagged for wallet reconciliation", async () => {
  let refundStatus = "none";
  const provider = {
    async initialize() { return { status: "pending" }; },
    async verify({ reference, expectedAmountMinor, expectedCurrency }) {
      return { verified: true, status: "successful", providerStatus: "success", reference,
        transactionId: 123456, amountMinor: expectedAmountMinor, requestedAmountMinor: expectedAmountMinor,
        feeMinor: 0, amountMatches: true, amountMatchMode: "exact_amount", currency: expectedCurrency, domain: "test" };
    },
    async listRefundsForTransaction() {
      return refundStatus === "none"
        ? { status: "none", refundAmountMinor: 0, domain: "test", currency: "NGN" }
        : { status: "processed", refundAmountMinor: 500000, refundReference: "refund_ref_123",
          refundProviderUpdatedAt: "2026-12-30T10:00:00.000Z", domain: "test", currency: "NGN" };
    },
  };
  const { service, ledgerCalls, payments } = makeHarness({ provider });
  const initialized = await service.initialize({ ownerUid: "customer-a", amount: "5000" });
  const credited = await service.verify({ ownerUid: "customer-a", reference: initialized.reference });
  assert.equal(credited.status, "credited");
  refundStatus = "processed";
  const refunded = await service.verify({ ownerUid: "customer-a", reference: initialized.reference });
  assert.equal(refunded.status, "refund_processed_wallet_review_required");
  assert.equal(refunded.walletReconciliationRequired, true);
  assert.equal(payments.get(initialized.reference).status, "credited");
  assert.equal(payments.get(initialized.reference).refundSettlementRequired, true);
  assert.equal(ledgerCalls.length, 1);
});

test("wallet funding prevents another customer from verifying the payment", async () => {
  const { service } = makeHarness();
  const initialized = await service.initialize({ ownerUid: "customer-a", amount: "1000" });
  await assert.rejects(service.verify({ ownerUid: "customer-b", reference: initialized.reference }), { code: "PAYMENT_NOT_FOUND" });
});

test("wallet funding is idempotent after the payment is credited", async () => {
  const { service, provider, ledgerCalls } = makeHarness();
  const initialized = await service.initialize({ ownerUid: "customer-a", amount: "1000" });
  await provider.completeForTest(initialized.reference);
  await service.verify({ ownerUid: "customer-a", reference: initialized.reference });
  const retry = await service.verify({ ownerUid: "customer-a", reference: initialized.reference });
  assert.equal(retry.alreadyCredited, true);
  assert.equal(ledgerCalls.length, 1);
});

test("ambiguous provider initialization failure leaves a verifiable pending payment", async () => {
  const provider = {
    async initialize() { throw new Error("provider unavailable"); },
    async verify({ reference }) {
      return {
        verified: false, status: "pending", providerStatus: "pending", reference,
        amountMinor: 100000, currency: "NGN", reason: "awaiting_provider_confirmation",
      };
    },
  };
  const { service, payments } = makeHarness({ provider });
  let initializationError;
  try {
    await service.initialize({ ownerUid: "customer-a", amount: "1000" });
  } catch (error) {
    initializationError = error;
  }
  assert.match(initializationError.message, /provider unavailable/);
  const [record] = payments.values();
  assert.equal(initializationError.paymentReference, record.reference);
  assert.equal(initializationError.paymentStatus, "pending");
  assert.equal(initializationError.paymentAmountMinor, 100000);
  assert.equal(record.status, "pending");
  const verification = await service.verify({ ownerUid: "customer-a", reference: record.reference });
  assert.equal(verification.status, "pending");
  assert.equal(verification.credited, false);
});

test("concurrent successful verification attempts settle one payment and one ledger journal", async () => {
  const { service, provider, ledgerCalls, payments, getLedgerPostCount } = makeHarness();
  const initialized = await service.initialize({ ownerUid: "customer-a", amount: "1000" });
  await provider.completeForTest(initialized.reference);
  const results = await Promise.all([
    service.verify({ ownerUid: "customer-a", reference: initialized.reference }),
    service.verify({ ownerUid: "customer-a", reference: initialized.reference }),
  ]);
  assert.equal(results.every((result) => result.status === "credited"), true);
  assert.equal(getLedgerPostCount(), 1);
  assert.equal(payments.get(initialized.reference).status, "credited");
  assert.equal(ledgerCalls.every((call) => call.settlement.paymentOwnerUid === "customer-a"), true);
});

test("a later verified success recovers an earlier abandoned payment exactly once", async () => {
  let providerStatus = "abandoned";
  const provider = {
    async initialize() { return { status: "pending" }; },
    async verify({ reference, expectedAmountMinor, expectedCurrency }) {
      return {
        verified: providerStatus === "success",
        status: providerStatus === "success" ? "successful" : providerStatus,
        providerStatus,
        reference,
        transactionId: 123456,
        amountMinor: expectedAmountMinor,
        currency: expectedCurrency,
        domain: "test",
      };
    },
    async listRefundsForTransaction({ expectedCurrency }) {
      return { status: "none", refundAmountMinor: 0, domain: "test", currency: expectedCurrency };
    },
  };
  const { service, payments, getLedgerPostCount } = makeHarness({ provider });
  const initialized = await service.initialize({ ownerUid: "customer-a", amount: "1000" });
  const first = await service.verify({ ownerUid: "customer-a", reference: initialized.reference });
  assert.equal(first.status, "abandoned");
  assert.equal(payments.get(initialized.reference).status, "abandoned");

  providerStatus = "success";
  const concurrentResults = await Promise.all([
    service.verify({ ownerUid: "customer-a", reference: initialized.reference }),
    service.verify({ ownerUid: "customer-a", reference: initialized.reference }),
  ]);
  const repeated = await service.verify({ ownerUid: "customer-a", reference: initialized.reference });
  assert.equal(concurrentResults.every((result) => result.status === "credited"), true);
  assert.equal(repeated.alreadyCredited, true);
  assert.equal(payments.get(initialized.reference).status, "credited");
  assert.equal(getLedgerPostCount(), 1);
});

test("a later provider-pending result reopens a stale abandoned history status", async () => {
  let providerStatus = "abandoned";
  const provider = {
    async initialize() { return { status: "pending" }; },
    async verify({ reference, expectedAmountMinor, expectedCurrency }) {
      return {
        verified: false,
        status: providerStatus,
        providerStatus,
        reference,
        amountMinor: expectedAmountMinor,
        currency: expectedCurrency,
      };
    },
  };
  const { service, payments } = makeHarness({ provider });
  const initialized = await service.initialize({ ownerUid: "customer-a", amount: "1000" });
  await service.verify({ ownerUid: "customer-a", reference: initialized.reference });
  providerStatus = "pending";
  const checked = await service.verify({ ownerUid: "customer-a", reference: initialized.reference });
  assert.equal(checked.status, "pending");
  assert.equal(payments.get(initialized.reference).status, "pending");
});

test("wallet funding rejects malformed references", async () => {
  const { service } = makeHarness();
  await assert.rejects(service.verify({ ownerUid: "customer-a", reference: "not-a-payment" }), /valid payment reference/);
});

test("wallet funding records a provider-confirmed failed payment as failed", async () => {
  const provider = {
    async initialize() { return { status: "pending" }; },
    async verify({ reference }) {
      return { verified: false, status: "failed", providerStatus: "failed", reference,
        amountMinor: 100000, currency: "NGN", domain: "test", reason: "transaction_not_successful" };
    },
  };
  const { service, payments, ledgerCalls } = makeHarness({ provider });
  const initialized = await service.initialize({ ownerUid: "customer-a", amount: "1000" });
  const result = await service.verify({ ownerUid: "customer-a", reference: initialized.reference });
  assert.equal(result.status, "failed");
  assert.equal(result.credited, false);
  assert.equal(payments.get(initialized.reference).status, "failed");
  assert.equal(ledgerCalls.length, 0);
});

test("wallet funding keeps an abandoned provider session distinct from cancellation", async () => {
  const provider = {
    async initialize() { return { status: "pending" }; },
    async verify({ reference }) {
      return { verified: false, status: "abandoned", providerStatus: "abandoned", reference,
        amountMinor: 100000, currency: "NGN", domain: "test", reason: "transaction_not_successful" };
    },
  };
  const { service, payments } = makeHarness({ provider });
  const initialized = await service.initialize({ ownerUid: "customer-a", amount: "1000" });
  const result = await service.verify({ ownerUid: "customer-a", reference: initialized.reference });
  assert.equal(result.status, "abandoned");
  assert.equal(payments.get(initialized.reference).status, "abandoned");
});

 
test("checkout expiry marks the customer session abandoned without falsifying Paystack status", async () => {
  const { service, payments, provider, getLedgerPostCount } = makeHarness();
  const initialized = await service.initialize({ ownerUid: "customer-a", amount: "1000" });
  const abandoned = await service.abandonCheckout({
    ownerUid: "customer-a",
    reference: initialized.reference,
  });
  const stored = payments.get(initialized.reference);
  assert.equal(abandoned.status, "abandoned");
  assert.equal(abandoned.paymentStatus, "pending");
  assert.equal(abandoned.checkoutAbandoned, true);
  assert.equal(stored.status, "pending");
  assert.equal(stored.customerCheckoutState, "abandoned");
  assert.equal(stored.checkoutAccessCode, null);
  assert.equal(stored.checkoutAuthorizationUrl, null);

  await provider.completeForTest(initialized.reference);
  const recovered = await service.verify({ ownerUid: "customer-a", reference: initialized.reference });
  assert.equal(recovered.status, "credited");
  assert.equal(recovered.credited, true);
  assert.equal(payments.get(initialized.reference).status, "credited");
  assert.equal(getLedgerPostCount(), 1);
});

test("leaving checkout still credits a payment Paystack has already confirmed", async () => {
  const { service, provider, payments, getLedgerPostCount } = makeHarness();
  const initialized = await service.initialize({ ownerUid: "customer-a", amount: "1000" });
  await provider.completeForTest(initialized.reference);

  const result = await service.abandonCheckout({
    ownerUid: "customer-a",
    reference: initialized.reference,
  });
  const stored = payments.get(initialized.reference);
  assert.equal(result.status, "credited");
  assert.equal(result.credited, true);
  assert.equal(stored.status, "credited");
  assert.equal(stored.customerCheckoutState, undefined);
  assert.equal(getLedgerPostCount(), 1);
});

test("checkout expiry is owner-scoped", async () => {
  const { service, payments } = makeHarness();
  const initialized = await service.initialize({ ownerUid: "customer-a", amount: "1000" });
  await assert.rejects(
    () => service.abandonCheckout({ ownerUid: "customer-b", reference: initialized.reference }),
    { code: "PAYMENT_NOT_FOUND" },
  );
  assert.equal(payments.get(initialized.reference).customerCheckoutState, undefined);
});

test("checking an expired customer checkout preserves its reusable-form marker while provider is pending", async () => {
  const { service, payments } = makeHarness();
  const initialized = await service.initialize({ ownerUid: "customer-a", amount: "1000" });
  await service.abandonCheckout({ ownerUid: "customer-a", reference: initialized.reference });
  const checked = await service.verify({ ownerUid: "customer-a", reference: initialized.reference });
  assert.equal(checked.status, "abandoned");
  assert.equal(checked.paymentStatus, "pending");
  assert.equal(checked.checkoutAbandoned, true);
  assert.equal(payments.get(initialized.reference).customerCheckoutState, "abandoned");
});

test("a credited payment is not reported confirmed when refund verification becomes unavailable", async () => {
  const localProvider = createTestPaymentProvider();
  let refundLookupFails = false;
  const provider = {
    name: localProvider.name,
    initialize: (...args) => localProvider.initialize(...args),
    verify: async (args) => ({
      ...await localProvider.verify(args),
      transactionId: 778899,
    }),
    completeForTest: (...args) => localProvider.completeForTest(...args),
    async listRefundsForTransaction({ expectedCurrency }) {
      if (refundLookupFails) throw new Error("temporary refund lookup failure");
      return {
        status: "none",
        refundAmountMinor: 0,
        domain: "test",
        currency: expectedCurrency,
      };
    },
  };
  const { service, payments, getLedgerPostCount } = makeHarness({ provider });
  const initialized = await service.initialize({
    ownerUid: "customer-a",
    amount: "1500",
  });
  await provider.completeForTest(initialized.reference);

  const credited = await service.verify({
    ownerUid: "customer-a",
    reference: initialized.reference,
  });
  assert.equal(credited.status, "credited");
  assert.equal(credited.credited, true);
  assert.equal(getLedgerPostCount(), 1);

  refundLookupFails = true;
  const retry = await service.verify({
    ownerUid: "customer-a",
    reference: initialized.reference,
  });
  assert.equal(retry.status, "refund_verification_unavailable");
  assert.equal(retry.credited, false);
  assert.equal(retry.previouslyCredited, true);
  assert.equal(retry.refundVerificationRequired, true);
  assert.equal(retry.verificationReason, "refund_lookup_unavailable");
  assert.equal(payments.get(initialized.reference).status, "credited");
  assert.equal(getLedgerPostCount(), 1);
});

test("a successful provider result without a transaction ID cannot bypass refund verification", async () => {
  const provider = {
    async initialize() { return { status: "pending" }; },
    async verify({ reference, expectedAmountMinor, expectedCurrency }) {
      return {
        verified: true, status: "successful", providerStatus: "success",
        reference, amountMinor: expectedAmountMinor, currency: expectedCurrency, domain: "test",
      };
    },
  };
  const { service, payments, ledgerCalls } = makeHarness({ provider });
  const initialized = await service.initialize({
    ownerUid: "customer-a",
    amount: "1500",
  });
  const result = await service.verify({
    ownerUid: "customer-a",
    reference: initialized.reference,
  });
  assert.equal(result.status, "pending");
  assert.equal(result.credited, false);
  assert.equal(result.verificationReason, "refund_lookup_unavailable");
  assert.equal(payments.get(initialized.reference).status, "pending");
  assert.equal(ledgerCalls.length, 0);
});

test("payments beyond the conservative three-year refund-history bound require review", async () => {
  const nowMs = Date.parse("2026-12-30T10:00:00.000Z");
  const now = () => new Date(nowMs);
  const { service, provider, payments, getLedgerPostCount } = makeHarness({ now });
  const initialized = await service.initialize({
    ownerUid: "customer-a",
    amount: "1500",
  });
  await provider.completeForTest(initialized.reference);
  const credited = await service.verify({
    ownerUid: "customer-a",
    reference: initialized.reference,
  });
  assert.equal(credited.status, "credited");
  assert.equal(getLedgerPostCount(), 1);

  // 1,096 days is just beyond the conservative 1,095-day threshold.
  const stored = payments.get(initialized.reference);
  payments.set(initialized.reference, {
    ...stored,
    createdAt: new Date(nowMs - 1_096 * 24 * 60 * 60 * 1000).toISOString(),
  });
  const retry = await service.verify({
    ownerUid: "customer-a",
    reference: initialized.reference,
  });
  assert.equal(retry.status, "refund_verification_unavailable");
  assert.equal(retry.previouslyCredited, true);
  assert.equal(retry.verificationReason, "refund_history_coverage_unavailable");
  assert.equal(payments.get(initialized.reference).status, "credited");
  assert.equal(getLedgerPostCount(), 1);
});

test("payments inside the conservative 1,095-day refund-history bound remain verifiable", async () => {
  const nowMs = Date.parse("2026-12-30T10:00:00.000Z");
  const now = () => new Date(nowMs);
  const { service, provider, payments, getLedgerPostCount } = makeHarness({ now });
  const initialized = await service.initialize({
    ownerUid: "customer-a",
    amount: "1500",
  });
  await provider.completeForTest(initialized.reference);
  const credited = await service.verify({
    ownerUid: "customer-a",
    reference: initialized.reference,
  });
  assert.equal(credited.status, "credited");

  const stored = payments.get(initialized.reference);
  payments.set(initialized.reference, {
    ...stored,
    createdAt: new Date(nowMs - 1_095 * 24 * 60 * 60 * 1000).toISOString(),
  });
  const checked = await service.verify({
    ownerUid: "customer-a",
    reference: initialized.reference,
  });
  assert.equal(checked.status, "credited");
  assert.equal(checked.credited, true);
  assert.equal(getLedgerPostCount(), 1);
});



test("refund webhook verification exposes a current no-refund observation even when an older failed status is stored", async () => {
  let providerRefundStatus = "failed";
  const provider = {
    async initialize() { return { status: "pending" }; },
    async verify({ reference, expectedAmountMinor, expectedCurrency }) {
      return {
        verified: true, status: "successful", providerStatus: "success", reference,
        transactionId: 123456, amountMinor: expectedAmountMinor, requestedAmountMinor: expectedAmountMinor,
        feeMinor: 0, amountMatches: true, amountMatchMode: "exact_amount",
        currency: expectedCurrency, domain: "test",
      };
    },
    async listRefundsForTransaction() {
      return providerRefundStatus === "failed"
        ? {
          status: "failed", refundAmountMinor: 0, refundReference: "refund_ref_123",
          refundProviderUpdatedAt: "2026-12-30T10:00:00.000Z", domain: "test", currency: "NGN",
        }
        : { status: "none", refundAmountMinor: 0, domain: "test", currency: "NGN" };
    },
  };
  const { service, ledgerCalls, payments } = makeHarness({ provider });
  const initialized = await service.initialize({ ownerUid: "customer-a", amount: "5000" });
  const firstCheck = await service.verify({ ownerUid: "customer-a", reference: initialized.reference });
  assert.equal(firstCheck.refundStatus, "failed");
  assert.equal(payments.get(initialized.reference).refundStatus, "failed");
  assert.equal(ledgerCalls.length, 1);

  providerRefundStatus = "none";
  const webhookCheck = await service.verify({
    ownerUid: "customer-a",
    reference: initialized.reference,
    requireRefundObservation: true,
  });
  assert.equal(webhookCheck.status, "credited");
  assert.equal(webhookCheck.refundStatus, "failed");
  assert.equal(webhookCheck.refundObservationStatus, "none");
  assert.equal(ledgerCalls.length, 1);
});

test("a failed refund remains visible while the original successful payment stays credited", async () => {
  const provider = {
    async initialize() { return { status: "pending" }; },
    async verify({ reference, expectedAmountMinor, expectedCurrency }) {
      return {
        verified: true, status: "successful", providerStatus: "success", reference,
        transactionId: 123456, amountMinor: expectedAmountMinor, requestedAmountMinor: expectedAmountMinor,
        feeMinor: 0, amountMatches: true, amountMatchMode: "exact_amount",
        currency: expectedCurrency, domain: "test",
      };
    },
    async listRefundsForTransaction() {
      return {
        status: "failed", refundAmountMinor: 0, refundReference: "refund_ref_123",
        refundProviderUpdatedAt: "2026-12-30T10:00:00.000Z", domain: "test", currency: "NGN",
      };
    },
  };
  const { service, ledgerCalls, payments } = makeHarness({ provider });
  const initialized = await service.initialize({ ownerUid: "customer-a", amount: "5000" });

  const firstCheck = await service.verify({ ownerUid: "customer-a", reference: initialized.reference });
  assert.equal(firstCheck.status, "credited");
  assert.equal(firstCheck.credited, true);
  assert.equal(firstCheck.refundStatus, "failed");
  assert.equal(firstCheck.refundAmountMinor, 0);

  const payment = payments.get(initialized.reference);
  assert.equal(payment.status, "credited");
  assert.equal(payment.refundStatus, "failed");
  assert.notEqual(payment.refundSettlementRequired, true);
  assert.equal(ledgerCalls.length, 1);

  const secondCheck = await service.verify({ ownerUid: "customer-a", reference: initialized.reference });
  assert.equal(secondCheck.status, "credited");
  assert.equal(secondCheck.refundStatus, "failed");
  assert.equal(ledgerCalls.length, 1, "checking the failed refund must not post another wallet entry");
});


test("wallet funding fails closed when a refund observation has no provider update timestamp", async () => {
  const provider = {
    async initialize() { return { status: "pending" }; },
    async verify({ reference, expectedAmountMinor, expectedCurrency }) {
      return {
        verified: true, status: "successful", providerStatus: "success", reference,
        transactionId: 123456, amountMinor: expectedAmountMinor, requestedAmountMinor: expectedAmountMinor,
        feeMinor: 0, amountMatches: true, amountMatchMode: "exact_amount",
        currency: expectedCurrency, domain: "test",
      };
    },
    async listRefundsForTransaction() {
      return {
        status: "processed", refundAmountMinor: 500000,
        domain: "test", currency: "NGN",
      };
    },
  };
  const { service, payments, ledgerCalls } = makeHarness({ provider });
  const initialized = await service.initialize({ ownerUid: "customer-a", amount: "5000" });
  const result = await service.verify({ ownerUid: "customer-a", reference: initialized.reference });
  assert.equal(result.status, "pending");
  assert.equal(result.credited, false);
  assert.equal(result.verificationReason, "refund_observation_version_unavailable");
  assert.equal(payments.get(initialized.reference).status, "pending");
  assert.equal(payments.get(initialized.reference).refundStatus, undefined);
  assert.equal(ledgerCalls.length, 0);
});

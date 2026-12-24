import test from "node:test";
import assert from "node:assert/strict";
import { createWalletFundingService } from "../src/payments/walletFundingService.js";
import { createTestPaymentProvider } from "../src/payments/testPaymentProvider.js";

function makeHarness({ provider: suppliedProvider, failMarkCreditedOnce = false, now } = {}) {
  const provider = suppliedProvider || createTestPaymentProvider();
  const payments = new Map();
  const ledgerCalls = [];
  const ledgerRecords = new Map();
  let ledgerPostCount = 0;
  const paymentStore = {
    async create(record) {
      if (payments.has(record.reference)) throw new Error("duplicate payment");
      payments.set(record.reference, { ...record });
    },
    async get(reference) {
      const record = payments.get(reference);
      return record ? { ...record } : null;
    },
    async markCredited(reference, ownerUid, ledgerId) {
      const record = payments.get(reference);
      if (!record || record.ownerUid !== ownerUid) throw new Error("payment owner mismatch");
      if (failMarkCreditedOnce) {
        failMarkCreditedOnce = false;
        throw new Error("temporary payment-store failure");
      }
      payments.set(reference, { ...record, status: "credited", ledgerId });
    },
    async markInitializationFailed(reference, ownerUid) {
      const record = payments.get(reference);
      if (!record || record.ownerUid !== ownerUid) throw new Error("payment owner mismatch");
      payments.set(reference, { ...record, status: "initialization_failed" });
    },
    async markProviderStatus(reference, ownerUid, status, providerStatus) {
      const record = payments.get(reference);
      if (!record || record.ownerUid !== ownerUid) throw new Error("payment owner mismatch");
      if (record.status === status) return { status: "already_updated", paymentStatus: status };
      if (record.status !== "pending") throw new Error("invalid payment transition");
      payments.set(reference, { ...record, status, providerStatus });
      return { status, paymentStatus: status };
    },
  };
  const ledgerStore = {
    async post(record) {
      ledgerCalls.push(record);
      const fingerprint = JSON.stringify(record);
      const existing = ledgerRecords.get(record.idempotencyKey);
      if (existing) {
        if (existing.fingerprint !== fingerprint) {
          throw Object.assign(new Error("idempotency fingerprint conflict"), {
            code: "LEDGER_IDEMPOTENCY_CONFLICT",
          });
        }
        return { status: "already_posted", ledgerId: existing.ledgerId, transaction: record };
      }
      const ledgerId = "ledger-entry-1";
      ledgerRecords.set(record.idempotencyKey, { fingerprint, ledgerId });
      ledgerPostCount += 1;
      return { status: "posted", ledgerId, transaction: record };
    },
  };
  const service = createWalletFundingService({
    provider,
    paymentStore,
    ledgerStore,
    now: now || (() => new Date("2026-12-20T10:00:00.000Z")),
  });
  return { service, provider, payments, ledgerCalls, getLedgerPostCount: () => ledgerPostCount };
}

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
  await assert.rejects(service.initialize({ ownerUid: "customer-a", amount: "0" }), {
    code: "PAYMENT_AMOUNT_TOO_SMALL",
  });
  await assert.rejects(service.initialize({ ownerUid: "customer-a", amount: "50" }), {
    code: "PAYMENT_AMOUNT_TOO_SMALL",
  });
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

test("wallet funding posts one balanced ledger journal after successful provider verification", async () => {
  const { service, provider, ledgerCalls, payments } = makeHarness();
  const initialized = await service.initialize({ ownerUid: "customer-a", amount: "1500.50" });
  await provider.completeForTest(initialized.reference);

  const result = await service.verify({ ownerUid: "customer-a", reference: initialized.reference });
  assert.equal(result.status, "credited");
  assert.equal(result.credited, true);
  assert.equal(result.amountMinor, 150050);
  assert.equal(ledgerCalls.length, 1);
  assert.equal(ledgerCalls[0].transactionType, "wallet_funding");
  assert.equal(ledgerCalls[0].idempotencyKey, `payment:${initialized.reference}`);
  assert.equal(ledgerCalls[0].entries.find((entry) => entry.accountKind === "wallet").direction, "credit");
  assert.equal(ledgerCalls[0].entries.find((entry) => entry.accountKind === "system").direction, "debit");
  assert.equal(payments.get(initialized.reference).status, "credited");
});

test("wallet funding prevents another customer from verifying the payment", async () => {
  const { service } = makeHarness();
  const initialized = await service.initialize({ ownerUid: "customer-a", amount: "1000" });
  await assert.rejects(service.verify({
    ownerUid: "customer-b",
    reference: initialized.reference,
  }), { code: "PAYMENT_NOT_FOUND" });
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


test("failed provider initialization marks its pending record unusable", async () => {
  const provider = {
    async initialize() { throw new Error("provider unavailable"); },
    async verify() { throw new Error("must not verify"); },
  };
  const { service, payments } = makeHarness({ provider });
  await assert.rejects(
    service.initialize({ ownerUid: "customer-a", amount: "1000" }),
    /provider unavailable/,
  );
  const [record] = payments.values();
  assert.equal(record.status, "initialization_failed");
  const verification = await service.verify({ ownerUid: "customer-a", reference: record.reference });
  assert.equal(verification.status, "initialization_failed");
  assert.equal(verification.credited, false);
  assert.equal(verification.alreadyResolved, true);
});

test("verification retry reuses one ledger journal when payment status update fails", async () => {
  let clockTick = 0;
  const movingClock = () => new Date(Date.parse("2026-12-20T10:00:00.000Z") + clockTick++ * 1000);
  const { service, provider, ledgerCalls, payments, getLedgerPostCount } = makeHarness({
    failMarkCreditedOnce: true,
    now: movingClock,
  });
  const initialized = await service.initialize({ ownerUid: "customer-a", amount: "1000" });
  await provider.completeForTest(initialized.reference);

  await assert.rejects(
    service.verify({ ownerUid: "customer-a", reference: initialized.reference }),
    /temporary payment-store failure/,
  );
  assert.equal(payments.get(initialized.reference).status, "pending");

  const retry = await service.verify({ ownerUid: "customer-a", reference: initialized.reference });
  assert.equal(retry.status, "credited");
  assert.equal(payments.get(initialized.reference).status, "credited");
  assert.equal(ledgerCalls.length, 2, "both verification attempts reach the idempotent ledger store");
  assert.equal(getLedgerPostCount(), 1, "only one immutable ledger journal is created");
  assert.equal(ledgerCalls[0].createdAt, ledgerCalls[1].createdAt, "retry must preserve the original journal timestamp");
  assert.equal(ledgerCalls[0].idempotencyKey, ledgerCalls[1].idempotencyKey);
});

test("concurrent verification attempts create one ledger journal with a stable fingerprint", async () => {
  let clockTick = 0;
  const movingClock = () => new Date(Date.parse("2026-12-20T10:00:00.000Z") + clockTick++ * 1000);
  const { service, provider, ledgerCalls, payments, getLedgerPostCount } = makeHarness({ now: movingClock });
  const initialized = await service.initialize({ ownerUid: "customer-a", amount: "1000" });
  await provider.completeForTest(initialized.reference);

  const results = await Promise.all([
    service.verify({ ownerUid: "customer-a", reference: initialized.reference }),
    service.verify({ ownerUid: "customer-a", reference: initialized.reference }),
  ]);

  assert.equal(results.every((result) => result.status === "credited"), true);
  assert.equal(ledgerCalls.length, 2);
  assert.equal(getLedgerPostCount(), 1);
  assert.equal(new Set(ledgerCalls.map((record) => record.idempotencyKey)).size, 1);
  assert.equal(new Set(ledgerCalls.map((record) => record.createdAt)).size, 1);
  assert.equal(payments.get(initialized.reference).status, "credited");
});

test("wallet funding rejects malformed references", async () => {
  const { service } = makeHarness();
  await assert.rejects(service.verify({ ownerUid: "customer-a", reference: "not-a-payment" }), /valid payment reference/);
});


test("wallet funding records a provider-confirmed failed payment as failed", async () => {
  const provider = {
    async initialize() { return { status: "pending" }; },
    async verify({ reference }) {
      return {
        verified: false,
        status: "failed",
        providerStatus: "failed",
        reference,
        amountMinor: 100000,
        currency: "NGN",
        reason: "transaction_not_successful",
      };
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
      return {
        verified: false,
        status: "abandoned",
        providerStatus: "abandoned",
        reference,
        amountMinor: 100000,
        currency: "NGN",
        reason: "transaction_not_successful",
      };
    },
  };
  const { service, payments } = makeHarness({ provider });
  const initialized = await service.initialize({ ownerUid: "customer-a", amount: "1000" });
  const result = await service.verify({ ownerUid: "customer-a", reference: initialized.reference });
  assert.equal(result.status, "abandoned");
  assert.equal(payments.get(initialized.reference).status, "abandoned");
});

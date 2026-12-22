import test from "node:test";
import assert from "node:assert/strict";
import { createWalletFundingService } from "../src/payments/walletFundingService.js";
import { createTestPaymentProvider } from "../src/payments/testPaymentProvider.js";

function makeHarness({ provider: suppliedProvider, failMarkCreditedOnce = false } = {}) {
  const provider = suppliedProvider || createTestPaymentProvider();
  const payments = new Map();
  const ledgerCalls = [];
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
  };
  const ledgerStore = {
    async post(record) {
      ledgerCalls.push(record);
      return { status: "posted", ledgerId: "ledger-entry-1", transaction: record };
    },
  };
  const service = createWalletFundingService({
    provider,
    paymentStore,
    ledgerStore,
    now: () => new Date("2026-12-20T10:00:00.000Z"),
  });
  return { service, provider, payments, ledgerCalls };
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
  await assert.rejects(
    service.verify({ ownerUid: "customer-a", reference: record.reference }),
    { code: "PAYMENT_STATE_CONFLICT" },
  );
});

test("verification retry recovers when ledger posting succeeded but payment status update failed", async () => {
  const { service, provider, ledgerCalls, payments } = makeHarness({ failMarkCreditedOnce: true });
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
  assert.equal(ledgerCalls.length, 2);
  assert.equal(ledgerCalls[0].idempotencyKey, ledgerCalls[1].idempotencyKey);
});

test("concurrent verification attempts use the same deterministic ledger idempotency key", async () => {
  const { service, provider, ledgerCalls, payments } = makeHarness();
  const initialized = await service.initialize({ ownerUid: "customer-a", amount: "1000" });
  await provider.completeForTest(initialized.reference);

  const results = await Promise.all([
    service.verify({ ownerUid: "customer-a", reference: initialized.reference }),
    service.verify({ ownerUid: "customer-a", reference: initialized.reference }),
  ]);

  assert.equal(results.every((result) => result.status === "credited"), true);
  assert.equal(new Set(ledgerCalls.map((record) => record.idempotencyKey)).size, 1);
  assert.equal(payments.get(initialized.reference).status, "credited");
});

test("wallet funding rejects malformed references", async () => {
  const { service } = makeHarness();
  await assert.rejects(service.verify({ ownerUid: "customer-a", reference: "not-a-payment" }), /valid payment reference/);
});

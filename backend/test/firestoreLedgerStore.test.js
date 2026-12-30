import test from "node:test";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { createFirestoreLedgerStore, buildLedgerDocumentId } from "../src/wallet/firestoreLedgerStore.js";
import { createLedgerTransaction } from "../src/wallet/ledgerModel.js";
import { buildWalletBalanceDocumentId, buildWalletBalanceMigrationDocumentId } from "../src/wallet/walletBalanceIds.js";

function makeTransaction(overrides = {}) {
  return createLedgerTransaction({
    ownerUid: "customer-1",
    transactionType: "service_purchase",
    idempotencyKey: "purchase-0001",
    currency: "NGN",
    createdAt: "2026-12-19T12:00:00.000Z",
    entries: [
      {
        accountKind: "wallet",
        accountId: "spend_NGN",
        ownerUid: "customer-1",
        walletType: "spend",
        currency: "NGN",
        direction: "debit",
        amountMinor: 25000,
      },
      {
        accountKind: "system",
        systemAccount: "service_clearing",
        currency: "NGN",
        direction: "credit",
        amountMinor: 25000,
      },
    ],
    ...overrides,
  });
}

function makeFakeFirestore({
  migrated = true, balanceMinor = 50000, reservedMinor = 0,
  paymentRecord = null, omitSpendReservedMinor = false, userRecord = null,
} = {}) {
  const documents = new Map();
  if (migrated) {
    documents.set(`walletBalanceMigrations/${buildWalletBalanceMigrationDocumentId("customer-1")}`, {
      ownerUid: "customer-1",
      status: "complete",
      version: 1,
    });
    for (const [walletType, currency, initialBalance] of [
      ["spend", "NGN", balanceMinor],
      ["savings", "NGN", 0],
      ["savings", "USD", 0],
      ["savings", "GBP", 0],
    ]) {
      const summary = {
        ownerUid: "customer-1",
        walletType,
        currency,
        balanceMinor: initialBalance,
      };
      if (!(omitSpendReservedMinor && walletType === "spend" && currency === "NGN")) {
        summary.reservedMinor = walletType === "spend" && currency === "NGN" ? reservedMinor : 0;
      }
      documents.set(`walletAccounts/${buildWalletBalanceDocumentId("customer-1", walletType, currency)}`, summary);
    }
  }
  if (paymentRecord) {
    const paymentId = createHash("sha256").update(paymentRecord.reference).digest("hex");
    documents.set(`walletPayments/${paymentId}`, { ...paymentRecord });
  }
  if (userRecord) documents.set("users/customer-1", structuredClone(userRecord));
  const db = {
    collection(name) {
      return {
        doc(id) {
          return { path: `${name}/${id}`, id };
        },
      };
    },
    async runTransaction(callback) {
      const pendingCreates = [];
      const pendingUpdates = [];
      const transaction = {
        async get(ref) {
          const value = documents.get(ref.path);
          return {
            exists: value !== undefined,
            data: () => value,
          };
        },
        create(ref, value) {
          if (documents.has(ref.path) || pendingCreates.some((item) => item.path === ref.path)) {
            const error = new Error("Document already exists");
            error.code = 6;
            throw error;
          }
          pendingCreates.push({ path: ref.path, value });
        },
        update(ref, value) {
          if (!documents.has(ref.path)) throw new Error("Document does not exist");
          pendingUpdates.push({ path: ref.path, value });
        },
      };

      const result = await callback(transaction);
      for (const item of pendingCreates) documents.set(item.path, item.value);
      for (const item of pendingUpdates) documents.set(item.path, { ...documents.get(item.path), ...item.value });
      return result;
    },
  };

  return { db, documents };
}

test("builds deterministic, owner-scoped ledger document IDs", () => {
  const first = buildLedgerDocumentId("customer-1", "purchase-0001");
  assert.equal(first, buildLedgerDocumentId("customer-1", "purchase-0001"));
  assert.notEqual(first, buildLedgerDocumentId("customer-2", "purchase-0001"));
  assert.match(first, /^[a-f0-9]{64}$/);
});



test("blocks new ledger posts when the owner document contains legacy wallet data", async () => {
  const { db, documents } = makeFakeFirestore({
    userRecord: { uid: "customer-1", legacyWallet: { balanceMinor: 0 } },
  });
  const store = createFirestoreLedgerStore({ db, serverTimestamp: () => "SERVER_TIMESTAMP" });

  await assert.rejects(
    () => store.post(makeTransaction()),
    (error) => error.code === "WALLET_BALANCE_MIGRATION_REQUIRED",
  );
  assert.equal([...documents.keys()].some((path) => path.startsWith("walletLedger/")), false);
  assert.equal(
    documents.get(`walletAccounts/${buildWalletBalanceDocumentId("customer-1", "spend", "NGN")}`).balanceMinor,
    50000,
  );
});

test("does not post a ledger entry when reservedMinor is absent", async () => {
  const { db, documents } = makeFakeFirestore({ omitSpendReservedMinor: true });
  const store = createFirestoreLedgerStore({ db, serverTimestamp: () => "SERVER_TIMESTAMP" });

  await assert.rejects(
    () => store.post(makeTransaction()),
    (error) => error.code === "WALLET_BALANCE_SUMMARY_INVALID",
  );
  assert.equal([...documents.keys()].some((path) => path.startsWith("walletLedger/")), false);
  const spendSummary = documents.get(
    `walletAccounts/${buildWalletBalanceDocumentId("customer-1", "spend", "NGN")}`,
  );
  assert.equal(Object.hasOwn(spendSummary, "reservedMinor"), false);
  assert.equal(spendSummary.balanceMinor, 50000);
});

test("posts a ledger transaction atomically to the wallet ledger collection", async () => {
  const { db, documents } = makeFakeFirestore();
  const store = createFirestoreLedgerStore({
    db,
    serverTimestamp: () => "SERVER_TIMESTAMP",
  });

  const result = await store.post(makeTransaction());
  assert.equal(result.status, "posted");
  assert.equal(documents.size, 6);

  const stored = documents.get(`walletLedger/${result.ledgerId}`);
  assert.equal(stored.ownerUid, "customer-1");
  assert.equal(stored.idempotencyKey, "purchase-0001");
  assert.equal(stored.postedAt, "SERVER_TIMESTAMP");
  assert.equal(stored.transaction.entries.length, 2);
  const balance = documents.get(`walletAccounts/${buildWalletBalanceDocumentId("customer-1", "spend", "NGN")}`);
  assert.equal(balance.balanceMinor, 25000);
});

test("returns the existing record when the same operation is retried", async () => {
  const { db, documents } = makeFakeFirestore();
  const store = createFirestoreLedgerStore({ db, serverTimestamp: () => "SERVER_TIMESTAMP" });
  const record = makeTransaction();

  const first = await store.post(record);
  const retry = await store.post(record);

  assert.equal(first.status, "posted");
  assert.equal(retry.status, "already_posted");
  assert.equal(retry.ledgerId, first.ledgerId);
  assert.equal(documents.size, 6);
});

test("does not apply a retried ledger transaction to the materialized balance twice", async () => {
  const { db, documents } = makeFakeFirestore();
  const store = createFirestoreLedgerStore({ db, serverTimestamp: () => "SERVER_TIMESTAMP" });
  const record = makeTransaction();
  await store.post(record);
  await store.post(record);
  const balance = documents.get(`walletAccounts/${buildWalletBalanceDocumentId("customer-1", "spend", "NGN")}`);
  assert.equal(balance.balanceMinor, 25000);
});

test("credits the correct savings currency summary atomically", async () => {
  const { db, documents } = makeFakeFirestore();
  const store = createFirestoreLedgerStore({ db, serverTimestamp: () => "SERVER_TIMESTAMP" });
  const record = createLedgerTransaction({
    ownerUid: "customer-1",
    transactionType: "wallet_funding",
    idempotencyKey: "savings-credit-001",
    currency: "USD",
    createdAt: "2026-12-20T10:00:00.000Z",
    entries: [
      {
        accountKind: "wallet",
        accountId: "savings_USD",
        ownerUid: "customer-1",
        walletType: "savings",
        currency: "USD",
        direction: "credit",
        amountMinor: 2000,
      },
      {
        accountKind: "system",
        systemAccount: "test_clearing",
        currency: "USD",
        direction: "debit",
        amountMinor: 2000,
      },
    ],
  });
  await store.post(record);
  const usd = documents.get(`walletAccounts/${buildWalletBalanceDocumentId("customer-1", "savings", "USD")}`);
  const ngn = documents.get(`walletAccounts/${buildWalletBalanceDocumentId("customer-1", "savings", "NGN")}`);
  assert.equal(usd.balanceMinor, 2000);
  assert.equal(ngn.balanceMinor, 0);
});

test("blocks ledger posting until the owner's historical balance has been migrated", async () => {
  const { db, documents } = makeFakeFirestore({ migrated: false });
  const store = createFirestoreLedgerStore({ db, serverTimestamp: () => "SERVER_TIMESTAMP" });
  await assert.rejects(
    () => store.post(makeTransaction()),
    (error) => error.code === "WALLET_BALANCE_MIGRATION_REQUIRED",
  );
  assert.equal(documents.size, 0);
});

test("rejects a debit that would make the materialized wallet balance negative", async () => {
  const { db, documents } = makeFakeFirestore({ balanceMinor: 10000 });
  const store = createFirestoreLedgerStore({ db, serverTimestamp: () => "SERVER_TIMESTAMP" });
  await assert.rejects(
    () => store.post(makeTransaction()),
    (error) => error.code === "WALLET_INSUFFICIENT_FUNDS",
  );
  assert.equal(documents.has(`walletLedger/${buildLedgerDocumentId("customer-1", "purchase-0001")}`), false);
});

test("does not let other wallet debits consume funds reserved for a withdrawal", async () => {
  const { db, documents } = makeFakeFirestore({ balanceMinor: 50000, reservedMinor: 30000 });
  const store = createFirestoreLedgerStore({ db, serverTimestamp: () => "SERVER_TIMESTAMP" });
  await assert.rejects(
    () => store.post(makeTransaction()),
    (error) => error.code === "WALLET_INSUFFICIENT_FUNDS",
  );
  const balance = documents.get(`walletAccounts/${buildWalletBalanceDocumentId("customer-1", "spend", "NGN")}`);
  assert.equal(balance.balanceMinor, 50000);
  assert.equal(balance.reservedMinor, 30000);
  assert.equal(documents.has(`walletLedger/${buildLedgerDocumentId("customer-1", "purchase-0001")}`), false);
});

test("rejects reuse of an idempotency key for a different transaction", async () => {
  const { db, documents } = makeFakeFirestore();
  const store = createFirestoreLedgerStore({ db, serverTimestamp: () => "SERVER_TIMESTAMP" });

  await store.post(makeTransaction());
  await assert.rejects(
    () => store.post(makeTransaction({
      entries: [
        {
          accountKind: "wallet",
          accountId: "spend_NGN",
          ownerUid: "customer-1",
          walletType: "spend",
          currency: "NGN",
          direction: "debit",
          amountMinor: 30000,
        },
        {
          accountKind: "system",
          systemAccount: "service_clearing",
          currency: "NGN",
          direction: "credit",
          amountMinor: 30000,
        },
      ],
    })),
    (error) => error.code === "LEDGER_IDEMPOTENCY_CONFLICT",
  );
  assert.equal(documents.size, 6);
});

test("revalidates journal balance before writing to Firestore", async () => {
  const { db, documents } = makeFakeFirestore();
  const store = createFirestoreLedgerStore({ db, serverTimestamp: () => "SERVER_TIMESTAMP" });
  const invalid = {
    ...makeTransaction(),
    entries: [
      {
        accountKind: "wallet",
        accountId: "spend_NGN",
        ownerUid: "customer-1",
        walletType: "spend",
        currency: "NGN",
        direction: "debit",
        amountMinor: 25000,
      },
      {
        accountKind: "system",
        systemAccount: "service_clearing",
        currency: "NGN",
        direction: "credit",
        amountMinor: 24000,
      },
    ],
  };

  await assert.rejects(() => store.post(invalid), /must balance/);
  assert.equal(documents.size, 5);
});

test("rejects invalid Firestore dependencies and unvalidated records", async () => {
  assert.throws(() => createFirestoreLedgerStore({ db: {}, serverTimestamp: () => 1 }), /Firestore Admin/);
  const { db } = makeFakeFirestore();
  assert.throws(() => createFirestoreLedgerStore({ db, serverTimestamp: null }), /timestamp factory/);

  const store = createFirestoreLedgerStore({ db, serverTimestamp: () => "SERVER_TIMESTAMP" });
  await assert.rejects(() => store.post({}), /validated ledger transaction/);
});

function makeFundingTransaction(reference, amountMinor = 100000) {
  return createLedgerTransaction({
    ownerUid: "customer-1",
    transactionType: "wallet_funding",
    idempotencyKey: `payment:${reference}`,
    currency: "NGN",
    createdAt: "2026-12-24T10:00:00.000Z",
    entries: [
      {
        accountKind: "wallet", accountId: "spend_NGN", ownerUid: "customer-1",
        walletType: "spend", currency: "NGN", direction: "credit", amountMinor,
      },
      {
        accountKind: "system", systemAccount: "payment_clearing",
        currency: "NGN", direction: "debit", amountMinor,
      },
    ],
  });
}

test("payment settlement commits the ledger, wallet balance, and payment status together", async () => {
  const reference = `kizzpay_${"a".repeat(32)}`;
  const { db, documents } = makeFakeFirestore({
    balanceMinor: 5000,
    paymentRecord: {
      reference, ownerUid: "customer-1", amountMinor: 100000, currency: "NGN", status: "pending",
      checkoutAuthorizationUrl: "https://checkout.paystack.com/test-session", checkoutAccessCode: "test-access-code",
    },
  });
  const store = createFirestoreLedgerStore({ db, serverTimestamp: () => "SERVER_TIMESTAMP" });
  const result = await store.post(makeFundingTransaction(reference), {
    paymentReference: reference, paymentOwnerUid: "customer-1", providerVerified: true,
  });
  const paymentId = createHash("sha256").update(reference).digest("hex");
  const payment = documents.get(`walletPayments/${paymentId}`);
  const balance = documents.get(`walletAccounts/${buildWalletBalanceDocumentId("customer-1", "spend", "NGN")}`);
  assert.equal(result.status, "posted");
  assert.equal(payment.status, "credited");
  assert.equal(payment.ledgerId, result.ledgerId);
  assert.equal(payment.creditedAt, "SERVER_TIMESTAMP");
  assert.equal(payment.checkoutAuthorizationUrl, null);
  assert.equal(payment.checkoutAccessCode, null);
  assert.equal(balance.balanceMinor, 105000);
  assert.equal(documents.get(`walletLedger/${result.ledgerId}`).fingerprint.length, 64);
});

test("a payment with an active refund cannot be credited by a concurrent ledger settlement", async () => {
  const reference = `kizzpay_${"f".repeat(32)}`;
  const { db, documents } = makeFakeFirestore({
    balanceMinor: 5000,
    paymentRecord: { reference, ownerUid: "customer-1", amountMinor: 100000, currency: "NGN", status: "pending", refundStatus: "processing" },
  });
  const store = createFirestoreLedgerStore({ db, serverTimestamp: () => "SERVER_TIMESTAMP" });
  await assert.rejects(
    () => store.post(makeFundingTransaction(reference), { paymentReference: reference, paymentOwnerUid: "customer-1", providerVerified: true }),
    (error) => error.code === "PAYMENT_STATE_CONFLICT",
  );
  assert.equal(documents.get(`walletAccounts/${buildWalletBalanceDocumentId("customer-1", "spend", "NGN")}`).balanceMinor, 5000);
  assert.equal([...documents.keys()].some((key) => key.startsWith("walletLedger/")), false);
});

test("a terminal payment cannot be recovered without provider verification", async () => {
  const reference = `kizzpay_${"b".repeat(32)}`;
  const { db, documents } = makeFakeFirestore({
    balanceMinor: 5000,
    paymentRecord: { reference, ownerUid: "customer-1", amountMinor: 100000, currency: "NGN", status: "failed" },
  });
  const store = createFirestoreLedgerStore({ db, serverTimestamp: () => "SERVER_TIMESTAMP" });
  await assert.rejects(
    () => store.post(makeFundingTransaction(reference), { paymentReference: reference, paymentOwnerUid: "customer-1" }),
    (error) => error.code === "PAYMENT_STATE_CONFLICT",
  );
  assert.equal(documents.get(`walletAccounts/${buildWalletBalanceDocumentId("customer-1", "spend", "NGN")}`).balanceMinor, 5000);
  assert.equal([...documents.keys()].some((key) => key.startsWith("walletLedger/")), false);
});

test("a provider-verified success recovers an abandoned payment atomically", async () => {
  const reference = `kizzpay_${"e".repeat(32)}`;
  const { db, documents } = makeFakeFirestore({
    balanceMinor: 5000,
    paymentRecord: { reference, ownerUid: "customer-1", amountMinor: 100000, currency: "NGN", status: "abandoned" },
  });
  const store = createFirestoreLedgerStore({ db, serverTimestamp: () => "SERVER_TIMESTAMP" });
  const result = await store.post(makeFundingTransaction(reference), {
    paymentReference: reference, paymentOwnerUid: "customer-1", providerVerified: true,
  });
  const paymentId = createHash("sha256").update(reference).digest("hex");
  const payment = documents.get(`walletPayments/${paymentId}`);
  const balance = documents.get(`walletAccounts/${buildWalletBalanceDocumentId("customer-1", "spend", "NGN")}`);
  assert.equal(result.status, "posted");
  assert.equal(payment.status, "credited");
  assert.equal(payment.ledgerId, result.ledgerId);
  assert.equal(balance.balanceMinor, 105000);
});

test("payment settlement rejects owner and amount mismatches without writing", async () => {
  const reference = `kizzpay_${"c".repeat(32)}`;
  const { db, documents } = makeFakeFirestore({
    balanceMinor: 5000,
    paymentRecord: { reference, ownerUid: "customer-1", amountMinor: 90000, currency: "NGN", status: "pending" },
  });
  const store = createFirestoreLedgerStore({ db, serverTimestamp: () => "SERVER_TIMESTAMP" });
  await assert.rejects(
    () => store.post(makeFundingTransaction(reference), { paymentReference: reference, paymentOwnerUid: "customer-1", providerVerified: true }),
    (error) => error.code === "PAYMENT_STATE_CONFLICT",
  );
  assert.equal(documents.get(`walletAccounts/${buildWalletBalanceDocumentId("customer-1", "spend", "NGN")}`).balanceMinor, 5000);
  assert.equal([...documents.keys()].some((key) => key.startsWith("walletLedger/")), false);
});

test("retrying an already settled payment does not apply the wallet credit twice", async () => {
  const reference = `kizzpay_${"d".repeat(32)}`;
  const { db, documents } = makeFakeFirestore({
    balanceMinor: 5000,
    paymentRecord: { reference, ownerUid: "customer-1", amountMinor: 100000, currency: "NGN", status: "pending" },
  });
  const store = createFirestoreLedgerStore({ db, serverTimestamp: () => "SERVER_TIMESTAMP" });
  const record = makeFundingTransaction(reference);
  const options = { paymentReference: reference, paymentOwnerUid: "customer-1", providerVerified: true };
  const first = await store.post(record, options);
  const retry = await store.post(record, options);
  const balance = documents.get(`walletAccounts/${buildWalletBalanceDocumentId("customer-1", "spend", "NGN")}`);
  assert.equal(first.status, "posted");
  assert.equal(retry.status, "already_posted");
  assert.equal(retry.ledgerId, first.ledgerId);
  assert.equal(balance.balanceMinor, 105000);
});

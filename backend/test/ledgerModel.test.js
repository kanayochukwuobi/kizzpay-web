import test from "node:test";
import assert from "node:assert/strict";
import {
  calculateWalletBalance,
  createLedgerTransaction,
  LEDGER_DIRECTIONS,
} from "../src/wallet/ledgerModel.js";
import { buildWalletAccountId } from "../src/wallet/walletModel.js";

const ownerUid = "customer-1";
const spendAccountId = buildWalletAccountId({
  userId: ownerUid,
  walletType: "spend",
  currency: "NGN",
});

function walletEntry({ walletType = "spend", currency = "NGN", direction, amountMinor }) {
  return {
    accountKind: "wallet",
    accountId: buildWalletAccountId({ userId: ownerUid, walletType, currency }),
    ownerUid,
    walletType,
    currency,
    direction,
    amountMinor,
  };
}

function systemEntry({ systemAccount = "service_clearing", currency = "NGN", direction, amountMinor }) {
  return { accountKind: "system", systemAccount, currency, direction, amountMinor };
}

function transaction(overrides = {}) {
  return createLedgerTransaction({
    ownerUid,
    transactionType: "service_purchase",
    idempotencyKey: "purchase-0001",
    currency: "NGN",
    createdAt: "2026-12-19T12:00:00.000Z",
    entries: [
      walletEntry({ direction: LEDGER_DIRECTIONS.DEBIT, amountMinor: 25000 }),
      systemEntry({ direction: LEDGER_DIRECTIONS.CREDIT, amountMinor: 25000 }),
    ],
    ...overrides,
  });
}

test("creates a balanced, immutable single-currency ledger transaction", () => {
  const result = transaction();
  assert.equal(result.totalMinor, 25000);
  assert.equal(result.currency, "NGN");
  assert.equal(result.entries.length, 2);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.entries), true);
  assert.equal(Object.isFrozen(result.entries[0]), true);
});

test("rejects unbalanced debit and credit totals", () => {
  assert.throws(() => transaction({
    entries: [
      walletEntry({ direction: "debit", amountMinor: 25000 }),
      systemEntry({ direction: "credit", amountMinor: 24000 }),
    ],
  }), /must balance/);
});

test("rejects zero, negative, fractional, and unsafe entry amounts", () => {
  for (const amountMinor of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => transaction({
      entries: [
        walletEntry({ direction: "debit", amountMinor }),
        systemEntry({ direction: "credit", amountMinor }),
      ],
    }), /positive safe integers/);
  }
});

test("rejects a journal transaction that contains no customer wallet entry", () => {
  assert.throws(() => transaction({
    entries: [
      systemEntry({ systemAccount: "provider_clearing", direction: "debit", amountMinor: 1000 }),
      systemEntry({ systemAccount: "service_revenue", direction: "credit", amountMinor: 1000 }),
    ],
  }), /at least one wallet entry/);
});

test("rejects a transaction that mixes spend and savings wallets", () => {
  assert.throws(() => transaction({
    entries: [
      walletEntry({ walletType: "spend", direction: "debit", amountMinor: 1000 }),
      walletEntry({ walletType: "savings", direction: "credit", amountMinor: 1000 }),
    ],
  }), /cannot mix spend and savings/);
});

test("rejects cross-currency journal entries", () => {
  assert.throws(() => transaction({
    entries: [
      walletEntry({ currency: "NGN", direction: "debit", amountMinor: 1000 }),
      systemEntry({ currency: "USD", direction: "credit", amountMinor: 1000 }),
    ],
  }), /same currency/);
});

test("rejects entries belonging to a different customer", () => {
  assert.throws(() => transaction({
    entries: [
      {
        ...walletEntry({ direction: "debit", amountMinor: 1000 }),
        ownerUid: "customer-2",
      },
      systemEntry({ direction: "credit", amountMinor: 1000 }),
    ],
  }), /another customer's wallet/);
});

test("rejects a wallet account ID that does not match its details", () => {
  assert.throws(() => transaction({
    entries: [
      { ...walletEntry({ direction: "debit", amountMinor: 1000 }), accountId: "savings_NGN" },
      systemEntry({ direction: "credit", amountMinor: 1000 }),
    ],
  }), /does not match/);
});

test("requires an idempotency key and valid transaction timestamp", () => {
  assert.throws(() => transaction({ idempotencyKey: "short" }), /Idempotency key/);
  assert.throws(() => transaction({ createdAt: "not-a-date" }), /timestamp/);
});

test("calculates balances from credits and debits for only the requested wallet", () => {
  const transactions = [
    {
      entries: [
        walletEntry({ direction: "credit", amountMinor: 100000 }),
        systemEntry({ direction: "debit", amountMinor: 100000 }),
      ],
    },
    {
      entries: [
        walletEntry({ direction: "debit", amountMinor: 25000 }),
        systemEntry({ direction: "credit", amountMinor: 25000 }),
      ],
    },
    {
      entries: [
        walletEntry({ walletType: "savings", direction: "credit", amountMinor: 80000 }),
        systemEntry({ direction: "debit", amountMinor: 80000 }),
      ],
    },
  ];

  assert.equal(calculateWalletBalance({
    userId: ownerUid,
    walletType: "spend",
    currency: "NGN",
    transactions,
  }), 75000);
  assert.equal(calculateWalletBalance({
    userId: ownerUid,
    walletType: "savings",
    currency: "NGN",
    transactions,
  }), 80000);
});

test("rejects invalid ledger collections and corrupt matching entries", () => {
  assert.throws(() => calculateWalletBalance({
    userId: ownerUid,
    walletType: "spend",
    currency: "NGN",
    transactions: null,
  }), /array/);

  assert.throws(() => calculateWalletBalance({
    userId: ownerUid,
    walletType: "spend",
    currency: "NGN",
    transactions: [{ entries: [{
      accountKind: "wallet",
      accountId: spendAccountId,
      ownerUid,
      walletType: "spend",
      currency: "NGN",
      direction: "unknown",
      amountMinor: 100,
    }] }],
  }), /direction/);
});

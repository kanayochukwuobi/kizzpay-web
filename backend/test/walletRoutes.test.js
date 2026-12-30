import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createWalletRouter } from "../src/wallet/walletRoutes.js";
import { calculateWalletBalance } from "../src/wallet/ledgerModel.js";

function makeRecord(id, ownerUid, walletType, currency, direction, amountMinor, createdAt) {
  return {
    id,
    ownerUid,
    transaction: {
      transactionType: "service_purchase",
      currency,
      createdAt,
      entries: [
        { accountKind: "wallet", accountId: `${walletType}_${currency}`, ownerUid, walletType, currency, direction, amountMinor },
        { accountKind: "system", currency, direction: direction === "debit" ? "credit" : "debit", amountMinor },
      ],
    },
  };
}

function makeApp({
  uid = "customer-a", records = [], fail = false, migrationRequired = false, summaryInvalid = false,
} = {}) {
  const app = express();
  const auth = (req, _res, next) => {
    req.firebaseUser = { uid };
    next();
  };
  const walletReadStore = {
    async getOwnerWalletBalances(ownerUid) {
      if (fail) throw new Error("private Firestore detail");
      if (migrationRequired) {
        const error = new Error("migration required");
        error.code = "WALLET_BALANCE_MIGRATION_REQUIRED";
        throw error;
      }
      if (summaryInvalid) {
        const error = new Error("summary requires manual review");
        error.code = "WALLET_BALANCE_SUMMARY_INVALID";
        throw error;
      }
      const transactions = records
        .filter((record) => record.ownerUid === ownerUid)
        .map((record) => record.transaction);
      return [
        ["spend", "NGN"],
        ["savings", "NGN"],
        ["savings", "USD"],
        ["savings", "GBP"],
      ].map(([walletType, currency]) => ({
        walletType,
        currency,
        balanceMinor: calculateWalletBalance({ userId: ownerUid, walletType, currency, transactions }),
      }));
    },
    async listOwnerTransactionsPage(ownerUid, { limit = 50 } = {}) {
      if (fail) throw new Error("private Firestore detail");
      const owned = records
        .filter((record) => record.ownerUid === ownerUid)
        .sort((a, b) => Date.parse(b.transaction.createdAt) - Date.parse(a.transaction.createdAt));
      return { records: owned.slice(0, limit), nextCursor: owned.length > limit ? Buffer.from(owned[limit - 1].id).toString("base64url") : null };
    },
    async getOwnerTransaction(ownerUid, ledgerId) {
      if (fail) throw new Error("private Firestore detail");
      return records.find((record) => record.ownerUid === ownerUid && record.id === ledgerId) || null;
    },
  };
  app.use("/api/wallets", createWalletRouter({ requireFirebaseAuth: auth, walletReadStore }));
  return app;
}

async function request(app, path) {
  const server = app.listen(0);
  try {
    await new Promise((resolve) => server.once("listening", resolve));
    const address = server.address();
    return await fetch(`http://127.0.0.1:${address.port}${path}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("wallet summary returns four separate zero-balance accounts for the authenticated owner", async () => {
  const response = await request(makeApp(), "/api/wallets");
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.wallets.map(({ walletType, currency, balanceMinor }) =>
    [walletType, currency, balanceMinor]), [
    ["spend", "NGN", 0],
    ["savings", "NGN", 0],
    ["savings", "USD", 0],
    ["savings", "GBP", 0],
  ]);
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("returns a temporary unavailable response while legacy balances await migration", async () => {
  const response = await request(makeApp({ migrationRequired: true }), "/api/wallets");
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), {
    error: "Your wallet history needs review before balances can be displayed. Please contact support.",
  });
});


test("returns the support-review response for an invalid wallet summary", async () => {
  const response = await request(makeApp({ summaryInvalid: true }), "/api/wallets");
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), {
    error: "Your wallet history needs review before balances can be displayed. Please contact support.",
  });
});

test("wallet summary calculates balances from only the authenticated owner's ledger", async () => {
  const records = [
    makeRecord("a1", "customer-a", "spend", "NGN", "credit", 50000, "2026-12-18T10:00:00.000Z"),
    makeRecord("a2", "customer-a", "spend", "NGN", "debit", 12000, "2026-12-19T10:00:00.000Z"),
    makeRecord("b1", "customer-b", "spend", "NGN", "credit", 900000, "2026-12-19T11:00:00.000Z"),
    makeRecord("a3", "customer-a", "savings", "USD", "credit", 2500, "2026-12-19T12:00:00.000Z"),
  ];
  const body = await (await request(makeApp({ records }), "/api/wallets")).json();
  assert.equal(body.wallets.find((wallet) => wallet.walletType === "spend").balanceMinor, 38000);
  assert.equal(body.wallets.find((wallet) => wallet.walletType === "savings" && wallet.currency === "USD").balanceMinor, 2500);
  assert.equal(body.wallets.find((wallet) => wallet.walletType === "savings" && wallet.currency === "NGN").balanceMinor, 0);
});

test("transaction history returns only the selected wallet's safe transaction summaries", async () => {
  const records = [
    makeRecord("s1", "customer-a", "spend", "NGN", "debit", 12000, "2026-12-18T10:00:00.000Z"),
    makeRecord("u1", "customer-a", "savings", "USD", "credit", 2500, "2026-12-19T10:00:00.000Z"),
  ];
  const response = await request(makeApp({ records }), "/api/wallets/savings/USD/transactions");
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.wallet, { walletType: "savings", currency: "USD" });
  assert.equal(body.transactions.length, 1);
  assert.equal(body.transactions[0].id, "u1");
  assert.equal(body.transactions[0].amountMinor, 2500);
  assert.equal("ownerUid" in body.transactions[0], false);
});


test("unified history returns all wallet activity newest first for the authenticated owner", async () => {
  const records = [
    makeRecord("older", "customer-a", "spend", "NGN", "debit", 12000, "2026-12-18T10:00:00.000Z"),
    makeRecord("newer", "customer-a", "spend", "NGN", "credit", 50000, "2026-12-19T10:00:00.000Z"),
    makeRecord("private", "customer-b", "spend", "NGN", "credit", 90000, "2026-12-20T10:00:00.000Z"),
  ];
  const response = await request(makeApp({ records }), "/api/wallets/history");
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.transactions.map((item) => item.id), ["newer", "older"]);
  assert.equal(body.transactions[0].direction, "credit");
  assert.equal(body.transactions[0].amountMinor, 50000);
  assert.equal(body.transactions[0].status, "successful");
  assert.equal("ownerUid" in body.transactions[0], false);
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("unified history uses the Firestore posted timestamp when a legacy transaction timestamp is missing", async () => {
  const record = makeRecord("timestamp-fallback", "customer-a", "spend", "NGN", "credit", 50000, null);
  record.postedAt = { seconds: 1797760800, nanoseconds: 0 };
  const response = await request(makeApp({ records: [record] }), "/api/wallets/history");
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.transactions[0].createdAt, new Date(1797760800 * 1000).toISOString());
});

test("unified history enforces page size and returns a continuation cursor", async () => {
  const records = [
    makeRecord("newest", "customer-a", "spend", "NGN", "credit", 50000, "2026-12-20T10:00:00.000Z"),
    makeRecord("older", "customer-a", "spend", "NGN", "debit", 12000, "2026-12-19T10:00:00.000Z"),
  ];
  const response = await request(makeApp({ records }), "/api/wallets/history?limit=1");
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.transactions.map((item) => item.id), ["newest"]);
  assert.equal(body.nextCursor, Buffer.from("newest").toString("base64url"));
});

test("unified history details only return a transaction owned by the signed-in customer", async () => {
  const records = [makeRecord("owned-record", "customer-a", "spend", "NGN", "debit", 12000, "2026-12-18T10:00:00.000Z")];
  const response = await request(makeApp({ records }), "/api/wallets/history/owned-record");
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.transaction.id, "owned-record");
  assert.equal(body.transaction.amountMinor, 12000);
  assert.equal("ownerUid" in body.transaction, false);
});

test("unified history does not reveal another customer's transaction", async () => {
  const records = [makeRecord("private-record", "customer-b", "spend", "NGN", "credit", 12000, "2026-12-18T10:00:00.000Z")];
  const response = await request(makeApp({ records }), "/api/wallets/history/private-record");
  assert.equal(response.status, 404);
});

test("rejects unsupported wallet and currency combinations", async () => {
  const response = await request(makeApp(), "/api/wallets/spend/USD/transactions");
  assert.equal(response.status, 400);
});

test("returns a safe error when wallet storage is unavailable", async () => {
  const response = await request(makeApp({ fail: true }), "/api/wallets");
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: "Unable to load your wallets right now." });
});


test("wallet-funding transaction details expose the payment reference as the receipt reference", async () => {
  const paymentReference = "kizzpay_0123456789abcdef0123456789abcdef";
  const record = makeRecord("funding-ledger-id", "customer-a", "spend", "NGN", "credit", 500000, "2026-12-26T12:00:00.000Z");
  record.transaction.transactionType = "wallet_funding";
  record.idempotencyKey = `payment:${paymentReference}`;
  const response = await request(makeApp({ records: [record] }), "/api/wallets/history/funding-ledger-id");
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.transaction.reference, paymentReference);
  assert.equal(body.transaction.id, "funding-ledger-id");
});

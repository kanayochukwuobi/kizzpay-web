import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createWalletRouter } from "../src/wallet/walletRoutes.js";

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

function makeApp({ uid = "customer-a", records = [], fail = false } = {}) {
  const app = express();
  const auth = (req, _res, next) => {
    req.firebaseUser = { uid };
    next();
  };
  const walletReadStore = {
    async listOwnerTransactions(ownerUid) {
      if (fail) throw new Error("private Firestore detail");
      return records.filter((record) => record.ownerUid === ownerUid);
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

test("rejects unsupported wallet and currency combinations", async () => {
  const response = await request(makeApp(), "/api/wallets/spend/USD/transactions");
  assert.equal(response.status, 400);
});

test("returns a safe error when wallet storage is unavailable", async () => {
  const response = await request(makeApp({ fail: true }), "/api/wallets");
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: "Unable to load your wallets right now." });
});

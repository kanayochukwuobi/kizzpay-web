import test from "node:test";
import assert from "node:assert/strict";
import {
  WALLET_TYPES,
  buildWalletAccountId,
  createWalletAccountRecord,
  parseAmountToMinorUnits,
  validateWalletAccount,
} from "../src/wallet/walletModel.js";

test("spend balance is restricted to NGN", () => {
  assert.deepEqual(
    validateWalletAccount({ userId: "customer-1", walletType: WALLET_TYPES.SPEND, currency: "NGN" }),
    { userId: "customer-1", walletType: "spend", currency: "NGN" },
  );
  assert.throws(
    () => validateWalletAccount({ userId: "customer-1", walletType: WALLET_TYPES.SPEND, currency: "USD" }),
    /only supports NGN/,
  );
});

test("savings wallet supports separate NGN, USD, and GBP accounts", () => {
  for (const currency of ["NGN", "USD", "GBP"]) {
    const record = createWalletAccountRecord({
      userId: "customer-1",
      walletType: WALLET_TYPES.SAVINGS,
      currency,
    });
    assert.equal(record.ownerUid, "customer-1");
    assert.equal(record.walletType, "savings");
    assert.equal(record.currency, currency);
    assert.equal(record.balanceMinor, 0);
    assert.equal(record.status, "pending_provider_setup");
  }
});

test("spend and savings accounts have different identifiers", () => {
  assert.equal(
    buildWalletAccountId({ userId: "customer-1", walletType: "spend", currency: "NGN" }),
    "spend_NGN",
  );
  assert.equal(
    buildWalletAccountId({ userId: "customer-1", walletType: "savings", currency: "NGN" }),
    "savings_NGN",
  );
});

test("money is converted to integer minor units without floating-point arithmetic", () => {
  assert.equal(parseAmountToMinorUnits("1250", "NGN"), 125000);
  assert.equal(parseAmountToMinorUnits("1250.5", "NGN"), 125050);
  assert.equal(parseAmountToMinorUnits("0.01", "USD"), 1);
  assert.equal(parseAmountToMinorUnits("17.99", "GBP"), 1799);
});

test("money parsing rejects invalid precision, signs, and numeric inputs", () => {
  for (const amount of ["-1.00", "1.234", "1,000.00", "01.00", "abc", ""]) {
    assert.throws(() => parseAmountToMinorUnits(amount, "NGN"));
  }
  assert.throws(() => parseAmountToMinorUnits(10.25, "NGN"), /decimal strings/);
});

test("wallet validation rejects missing owners and unsupported currencies", () => {
  assert.throws(
    () => validateWalletAccount({ userId: " ", walletType: "savings", currency: "USD" }),
    /user ID/,
  );
  assert.throws(
    () => validateWalletAccount({ userId: "customer-1", walletType: "savings", currency: "EUR" }),
    /Unsupported wallet currency/,
  );
  assert.throws(
    () => validateWalletAccount({ userId: "customer-1", walletType: "other", currency: "NGN" }),
    /Unsupported wallet type/,
  );
});

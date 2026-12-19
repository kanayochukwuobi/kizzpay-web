import {
  WALLET_CURRENCIES,
  buildWalletAccountId,
  validateWalletAccount,
} from "./walletModel.js";

export const LEDGER_DIRECTIONS = Object.freeze({
  DEBIT: "debit",
  CREDIT: "credit",
});

function requireText(value, field, minLength = 1, maxLength = 128) {
  if (typeof value !== "string") {
    throw new TypeError(`${field} must be a string.`);
  }

  const normalized = value.trim();
  if (normalized.length < minLength || normalized.length > maxLength) {
    throw new TypeError(`${field} must be between ${minLength} and ${maxLength} characters.`);
  }

  return normalized;
}

function requirePositiveMinorAmount(value) {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new TypeError("Ledger entry amounts must be positive safe integers in minor units.");
  }
  return value;
}

function normalizeEntry(entry, ownerUid, currency) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    throw new TypeError("Every ledger entry must be an object.");
  }

  if (!Object.values(LEDGER_DIRECTIONS).includes(entry.direction)) {
    throw new TypeError("Ledger entry direction must be debit or credit.");
  }

  const amountMinor = requirePositiveMinorAmount(entry.amountMinor);

  if (entry.accountKind === "wallet") {
    const account = validateWalletAccount({
      userId: entry.ownerUid,
      walletType: entry.walletType,
      currency: entry.currency,
    });

    if (account.userId !== ownerUid) {
      throw new TypeError("A customer ledger transaction cannot include another customer's wallet.");
    }
    if (account.currency !== currency) {
      throw new TypeError("All entries in a ledger transaction must use the same currency.");
    }

    const accountId = buildWalletAccountId(account);
    if (entry.accountId !== accountId) {
      throw new TypeError("Wallet ledger entry account ID does not match its wallet details.");
    }

    return Object.freeze({
      accountKind: "wallet",
      accountId,
      ownerUid,
      walletType: account.walletType,
      currency,
      direction: entry.direction,
      amountMinor,
    });
  }

  if (entry.accountKind === "system") {
    const systemAccount = requireText(entry.systemAccount, "System account", 2, 80);
    if (entry.currency !== currency) {
      throw new TypeError("All entries in a ledger transaction must use the same currency.");
    }

    return Object.freeze({
      accountKind: "system",
      accountId: `system:${systemAccount}:${currency}`,
      systemAccount,
      currency,
      direction: entry.direction,
      amountMinor,
    });
  }

  throw new TypeError("Ledger entries must reference a wallet or system account.");
}

/**
 * Builds a balanced, single-currency journal transaction.
 * Persistence must enforce idempotency and append-only access controls.
 */
export function createLedgerTransaction({
  ownerUid,
  transactionType,
  idempotencyKey,
  currency,
  entries,
  createdAt,
}) {
  const normalizedOwnerUid = requireText(ownerUid, "Owner ID", 1, 128);
  const normalizedType = requireText(transactionType, "Transaction type", 2, 64);
  if (!/^[a-z][a-z0-9_]*$/.test(normalizedType)) {
    throw new TypeError("Transaction type must use lowercase letters, numbers, and underscores.");
  }

  const normalizedKey = requireText(idempotencyKey, "Idempotency key", 8, 128);

  if (!Object.hasOwn(WALLET_CURRENCIES, currency)) {
    throw new TypeError("Unsupported ledger currency.");
  }

  if (!Array.isArray(entries) || entries.length < 2) {
    throw new TypeError("A ledger transaction requires at least two entries.");
  }

  if (typeof createdAt !== "string" || !createdAt.trim() || !Number.isFinite(Date.parse(createdAt))) {
    throw new TypeError("A valid transaction timestamp is required.");
  }

  const normalizedEntries = entries.map((entry) => normalizeEntry(entry, normalizedOwnerUid, currency));
  const walletTypes = new Set(
    normalizedEntries.filter((entry) => entry.accountKind === "wallet").map((entry) => entry.walletType),
  );

  if (walletTypes.size === 0) {
    throw new TypeError("A customer ledger transaction must include at least one wallet entry.");
  }
  if (walletTypes.size > 1) {
    throw new TypeError("A ledger transaction cannot mix spend and savings wallets.");
  }

  let debits = 0;
  let credits = 0;
  for (const entry of normalizedEntries) {
    if (entry.direction === LEDGER_DIRECTIONS.DEBIT) debits += entry.amountMinor;
    else credits += entry.amountMinor;

    if (!Number.isSafeInteger(debits) || !Number.isSafeInteger(credits)) {
      throw new RangeError("Ledger transaction total exceeds the safe integer limit.");
    }
  }

  if (debits !== credits) {
    throw new TypeError("Ledger transaction debits and credits must balance.");
  }

  return Object.freeze({
    schemaVersion: 1,
    ownerUid: normalizedOwnerUid,
    transactionType: normalizedType,
    idempotencyKey: normalizedKey,
    currency,
    totalMinor: debits,
    createdAt: new Date(createdAt).toISOString(),
    entries: Object.freeze(normalizedEntries),
  });
}

/**
 * Calculates a wallet balance from persisted ledger transactions.
 * Credits increase the balance; debits decrease it.
 */
export function calculateWalletBalance({ userId, walletType, currency, transactions }) {
  const account = validateWalletAccount({ userId, walletType, currency });
  if (!Array.isArray(transactions)) {
    throw new TypeError("Ledger transactions must be supplied as an array.");
  }

  const accountId = buildWalletAccountId(account);
  let balanceMinor = 0;

  for (const transaction of transactions) {
    if (!transaction || !Array.isArray(transaction.entries)) continue;

    for (const entry of transaction.entries) {
      if (entry.accountKind !== "wallet" || entry.accountId !== accountId) continue;
      if (entry.ownerUid !== account.userId || entry.walletType !== account.walletType || entry.currency !== account.currency) {
        throw new TypeError("Ledger entry wallet details do not match the requested account.");
      }

      if (!Number.isSafeInteger(entry.amountMinor) || entry.amountMinor <= 0) {
        throw new TypeError("Ledger entry amount is invalid.");
      }

      if (entry.direction === LEDGER_DIRECTIONS.CREDIT) balanceMinor += entry.amountMinor;
      else if (entry.direction === LEDGER_DIRECTIONS.DEBIT) balanceMinor -= entry.amountMinor;
      else throw new TypeError("Ledger entry direction is invalid.");

      if (!Number.isSafeInteger(balanceMinor)) {
        throw new RangeError("Calculated wallet balance exceeds the safe integer limit.");
      }
    }
  }

  return balanceMinor;
}

export const WALLET_TYPES = Object.freeze({
  SPEND: "spend",
  SAVINGS: "savings",
});

export const WALLET_CURRENCIES = Object.freeze({
  NGN: Object.freeze({ code: "NGN", minorUnitDigits: 2 }),
  USD: Object.freeze({ code: "USD", minorUnitDigits: 2 }),
  GBP: Object.freeze({ code: "GBP", minorUnitDigits: 2 }),
});

export const SPEND_WALLET_CURRENCY = "NGN";

export function validateWalletAccount({ userId, walletType, currency }) {
  if (typeof userId !== "string" || !userId.trim()) {
    throw new TypeError("A valid user ID is required.");
  }

  if (!Object.values(WALLET_TYPES).includes(walletType)) {
    throw new TypeError("Unsupported wallet type.");
  }

  if (!Object.hasOwn(WALLET_CURRENCIES, currency)) {
    throw new TypeError("Unsupported wallet currency.");
  }

  if (walletType === WALLET_TYPES.SPEND && currency !== SPEND_WALLET_CURRENCY) {
    throw new TypeError("The KizzPay spend balance only supports NGN.");
  }

  return Object.freeze({
    userId: userId.trim(),
    walletType,
    currency,
  });
}

export function buildWalletAccountId({ userId, walletType, currency }) {
  const account = validateWalletAccount({ userId, walletType, currency });
  return `${account.walletType}_${account.currency}`;
}

// Amounts are accepted as decimal strings and stored as integer minor units.
// Avoid JavaScript floating-point arithmetic for money.
export function parseAmountToMinorUnits(amount, currency) {
  const currencyConfig = WALLET_CURRENCIES[currency];
  if (!currencyConfig) throw new TypeError("Unsupported wallet currency.");
  if (typeof amount !== "string") {
    throw new TypeError("Money amounts must be supplied as decimal strings.");
  }

  const normalized = amount.trim();
  const match = normalized.match(/^(0|[1-9]\d*)(?:\.(\d{1,2}))?$/);
  if (!match) throw new TypeError("Enter a valid non-negative money amount.");

  const whole = BigInt(match[1]);
  const fraction = BigInt((match[2] || "").padEnd(currencyConfig.minorUnitDigits, "0"));
  const minorUnits = whole * (10n ** BigInt(currencyConfig.minorUnitDigits)) + fraction;

  if (minorUnits > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError("The money amount is too large.");
  }

  return Number(minorUnits);
}

export function createWalletAccountRecord({ userId, walletType, currency }) {
  const account = validateWalletAccount({ userId, walletType, currency });
  return {
    ownerUid: account.userId,
    walletType: account.walletType,
    currency: account.currency,
    balanceMinor: 0,
    status: "pending_provider_setup",
  };
}

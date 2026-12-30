const LEGACY_WALLET_FIELD_NAMES = new Set([
  "wallet", "wallets", "walletbalance", "walletbalances",
  "balance", "balances", "balanceminor", "accountbalance", "availablebalance",
  "spendbalance", "savingsbalance", "spendbalanceminor", "savingsbalanceminor",
]);

/**
 * Conservatively detects wallet/balance-shaped data embedded in a user profile.
 * A positive match requires human review; it does not interpret or migrate values.
 */
export function containsLegacyWalletField(value, depth = 0) {
  if (depth > 6 || value === null || typeof value !== "object") return false;
  if (Array.isArray(value)) {
    return value.some((item) => containsLegacyWalletField(item, depth + 1));
  }
  return Object.entries(value).some(([key, nested]) => {
    const normalizedKey = key.toLowerCase().replace(/[^a-z0-9]/g, "");
    return LEGACY_WALLET_FIELD_NAMES.has(normalizedKey)
      || containsLegacyWalletField(nested, depth + 1);
  });
}

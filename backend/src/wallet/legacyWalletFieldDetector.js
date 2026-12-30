/**
 * Conservatively detects wallet/balance-shaped data embedded in a user profile.
 * Any key containing "wallet" or "balance" requires human review; values are
 * never interpreted or migrated. This deliberately favors false positives
 * over silently discarding a legacy balance with an unfamiliar field name.
 */
export function containsLegacyWalletField(value, depth = 0) {
  if (depth > 6 || value === null || typeof value !== "object") return false;
  if (Array.isArray(value)) {
    return value.some((item) => containsLegacyWalletField(item, depth + 1));
  }
  return Object.entries(value).some(([key, nested]) => {
    const normalizedKey = key.toLowerCase().replace(/[^a-z0-9]/g, "");
    return normalizedKey.includes("wallet") || normalizedKey.includes("balance")
      || containsLegacyWalletField(nested, depth + 1);
  });
}

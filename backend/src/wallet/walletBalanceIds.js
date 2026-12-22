import { createHash } from "node:crypto";

function hash(value) {
  return createHash("sha256").update(value).digest("hex");
}

export function buildWalletBalanceDocumentId(ownerUid, walletType, currency) {
  if (typeof ownerUid !== "string" || !ownerUid.trim()
    || typeof walletType !== "string" || !walletType.trim()
    || typeof currency !== "string" || !currency.trim()) {
    throw new TypeError("A valid wallet balance identity is required.");
  }
  return hash(`${ownerUid.trim()}\\0${walletType.trim()}\\0${currency.trim()}`);
}

export function buildWalletBalanceMigrationDocumentId(ownerUid) {
  if (typeof ownerUid !== "string" || !ownerUid.trim()) {
    throw new TypeError("A valid wallet balance migration owner is required.");
  }
  return hash(`${ownerUid.trim()}\\0wallet-balance-migration-v1`);
}

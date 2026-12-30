import { createHash } from "node:crypto";
import { createLedgerTransaction } from "./ledgerModel.js";
import { buildWalletBalanceDocumentId, buildWalletBalanceMigrationDocumentId } from "./walletBalanceIds.js";
import { containsLegacyWalletField } from "./legacyWalletFieldDetector.js";

function hash(value) {
  return createHash("sha256").update(value).digest("hex");
}

function validateTransactionRecord(record) {
  if (!record || typeof record !== "object" || Array.isArray(record)) {
    throw new TypeError("A validated ledger transaction is required.");
  }
  if (typeof record.ownerUid !== "string" || !record.ownerUid.trim()) {
    throw new TypeError("A validated ledger transaction owner is required.");
  }
  if (typeof record.idempotencyKey !== "string" || record.idempotencyKey.length < 8) {
    throw new TypeError("Ledger transaction idempotency key is required.");
  }
  if (!Array.isArray(record.entries) || record.entries.length < 2) {
    throw new TypeError("Ledger transaction entries are invalid.");
  }
}

const RECOVERABLE_PAYMENT_STATUSES = new Set(["pending", "failed", "abandoned", "cancelled", "initialization_failed"]);

function paymentConflict(message = "The payment has already been resolved.") {
  const error = new Error(message);
  error.code = "PAYMENT_STATE_CONFLICT";
  return error;
}

function validateSettlement(record, options) {
  if (options === undefined || options === null) return null;
  const { paymentReference, paymentOwnerUid, providerVerified } = options;
  if (providerVerified !== true) {
    throw paymentConflict("A provider-verified payment is required before wallet settlement.");
  }
  if (typeof paymentReference !== "string" || !/^kizzpay_[a-f0-9]{32}$/.test(paymentReference)
    || typeof paymentOwnerUid !== "string" || !paymentOwnerUid.trim()) {
    throw new TypeError("Valid payment settlement ownership details are required.");
  }
  if (record.transactionType !== "wallet_funding"
    || record.ownerUid !== paymentOwnerUid.trim()
    || record.idempotencyKey !== `payment:${paymentReference}`
    || record.currency !== "NGN") {
    throw paymentConflict("The ledger transaction does not match its payment.");
  }
  const walletCredits = record.entries.filter((entry) =>
    entry.accountKind === "wallet" && entry.direction === "credit");
  const amountMinor = walletCredits.reduce((sum, entry) => sum + entry.amountMinor, 0);
  const clearingDebits = record.entries.filter((entry) =>
    entry.accountKind === "system" && entry.direction === "debit"
      && entry.systemAccount === "payment_clearing" && entry.currency === "NGN");
  if (record.entries.length !== 2 || walletCredits.length !== 1 || walletCredits[0].walletType !== "spend"
    || walletCredits[0].currency !== "NGN" || walletCredits[0].ownerUid !== paymentOwnerUid.trim()
    || walletCredits[0].accountId !== "spend_NGN" || !Number.isSafeInteger(amountMinor) || amountMinor <= 0
    || clearingDebits.length !== 1 || clearingDebits[0].amountMinor !== amountMinor) {
    throw paymentConflict("The wallet credit does not match the payment.");
  }
  return { paymentReference, paymentOwnerUid: paymentOwnerUid.trim(), amountMinor };
}

export function buildLedgerDocumentId(ownerUid, idempotencyKey) {
  if (typeof ownerUid !== "string" || !ownerUid.trim()) {
    throw new TypeError("A valid ledger owner is required.");
  }
  if (typeof idempotencyKey !== "string" || idempotencyKey.trim().length < 8) {
    throw new TypeError("A valid idempotency key is required.");
  }
  return hash(`${ownerUid.trim()}\0${idempotencyKey.trim()}`);
}

/**
 * Trusted backend-only Firestore ledger writer.
 * When settlement details are supplied, payment state, journal, and wallet
 * balance are committed in one Firestore transaction.
 */
export function createFirestoreLedgerStore({ db, serverTimestamp }) {
  if (!db || typeof db.runTransaction !== "function" || typeof db.collection !== "function") {
    throw new TypeError("A valid Firestore Admin database instance is required.");
  }
  if (typeof serverTimestamp !== "function") {
    throw new TypeError("A server timestamp factory is required.");
  }

  return Object.freeze({
    async post(transactionRecord, settlementOptions) {
      validateTransactionRecord(transactionRecord);
      const validatedRecord = createLedgerTransaction(transactionRecord);
      const settlement = validateSettlement(validatedRecord, settlementOptions);
      const ledgerId = buildLedgerDocumentId(validatedRecord.ownerUid, validatedRecord.idempotencyKey);
      const fingerprint = hash(JSON.stringify(validatedRecord));
      const ledgerRef = db.collection("walletLedger").doc(ledgerId);
      const ownerUid = validatedRecord.ownerUid;
      const userRef = db.collection("users").doc(ownerUid);
      const migrationRef = db.collection("walletBalanceMigrations")
        .doc(buildWalletBalanceMigrationDocumentId(ownerUid));
      const paymentRef = settlement
        ? db.collection("walletPayments").doc(hash(settlement.paymentReference))
        : null;
      const deltas = new Map();
      for (const entry of validatedRecord.entries) {
        if (entry.accountKind !== "wallet") continue;
        const key = `${entry.walletType}:${entry.currency}`;
        const current = deltas.get(key) || {
          walletType: entry.walletType, currency: entry.currency, deltaMinor: 0,
        };
        current.deltaMinor += entry.direction === "credit" ? entry.amountMinor : -entry.amountMinor;
        if (!Number.isSafeInteger(current.deltaMinor)) {
          throw new RangeError("Wallet balance change exceeds the safe integer limit.");
        }
        deltas.set(key, current);
      }
      const balanceRefs = [...deltas.values()].map((delta) => ({
        ...delta,
        ref: db.collection("walletAccounts").doc(
          buildWalletBalanceDocumentId(ownerUid, delta.walletType, delta.currency),
        ),
      }));

      return db.runTransaction(async (firestoreTransaction) => {
        // Firestore requires every read to happen before the first write.
        const userSnapshot = await firestoreTransaction.get(userRef);
        if (userSnapshot.exists && containsLegacyWalletField(userSnapshot.data() || {})) {
          const error = new Error("Legacy wallet information requires manual review before posting a new wallet journal.");
          error.code = "WALLET_BALANCE_MIGRATION_REQUIRED";
          throw error;
        }
        const paymentSnapshot = paymentRef ? await firestoreTransaction.get(paymentRef) : null;
        const existingSnapshot = await firestoreTransaction.get(ledgerRef);
        const migrationSnapshot = await firestoreTransaction.get(migrationRef);
        const balanceSnapshots = [];
        for (const item of balanceRefs) {
          balanceSnapshots.push({ ...item, snapshot: await firestoreTransaction.get(item.ref) });
        }

        if (settlement) {
          if (!paymentSnapshot?.exists) throw paymentConflict("The payment record was not found.");
          const payment = paymentSnapshot.data();
          if (payment.ownerUid !== settlement.paymentOwnerUid
            || payment.amountMinor !== settlement.amountMinor || payment.currency !== "NGN"
            || payment.reference !== settlement.paymentReference) {
            throw paymentConflict("The payment record does not match this wallet credit.");
          }
          if (["pending", "processing", "needs_attention", "processed", "partially_refunded"].includes(payment.refundStatus)
            || ["refunded", "partially_refunded"].includes(payment.status)) {
            throw paymentConflict("This payment has a refund in progress or has already been refunded.");
          }
          if (payment.status === "credited") {
            if (payment.ledgerId !== ledgerId || !existingSnapshot.exists
              || existingSnapshot.data().fingerprint !== fingerprint) {
              throw paymentConflict("The payment is linked to a different ledger transaction.");
            }
          } else if (!RECOVERABLE_PAYMENT_STATUSES.has(payment.status)) {
            throw paymentConflict();
          }
        }

        if (existingSnapshot.exists) {
          const existing = existingSnapshot.data();
          if (existing.fingerprint !== fingerprint) {
            const error = new Error("This idempotency key has already been used for a different transaction.");
            error.code = "LEDGER_IDEMPOTENCY_CONFLICT";
            throw error;
          }
          if (settlement && paymentSnapshot.data().status !== "credited") {
            firestoreTransaction.update(paymentRef, {
              status: "credited", ledgerId, checkoutAuthorizationUrl: null, checkoutAccessCode: null,
              creditedAt: serverTimestamp(), updatedAt: serverTimestamp(),
            });
          }
          return Object.freeze({
            status: "already_posted", ledgerId, transaction: existing.transaction,
          });
        }

        if (!migrationSnapshot.exists || migrationSnapshot.data()?.status !== "complete"
          || migrationSnapshot.data()?.version !== 1) {
          const error = new Error("Wallet balances must be migrated before new ledger entries can be posted.");
          error.code = "WALLET_BALANCE_MIGRATION_REQUIRED";
          throw error;
        }

        const nextBalances = balanceSnapshots.map((item) => {
          if (!item.snapshot.exists) {
            const error = new Error("A migrated wallet balance record is missing.");
            error.code = "WALLET_BALANCE_SUMMARY_MISSING";
            throw error;
          }
          const current = item.snapshot.data();
          if (current.ownerUid !== ownerUid || current.walletType !== item.walletType
            || current.currency !== item.currency || !Number.isSafeInteger(current.balanceMinor)
            || current.balanceMinor < 0) {
            const error = new Error("The stored wallet balance record is invalid.");
            error.code = "WALLET_BALANCE_SUMMARY_INVALID";
            throw error;
          }
          const reservedMinor = current.reservedMinor;
          if (!Object.hasOwn(current, "reservedMinor") || !Number.isSafeInteger(reservedMinor)
            || reservedMinor < 0 || reservedMinor > current.balanceMinor) {
            const error = new Error("The stored wallet reservation is invalid.");
            error.code = "WALLET_BALANCE_SUMMARY_INVALID";
            throw error;
          }
          const balanceMinor = current.balanceMinor + item.deltaMinor;
          if (!Number.isSafeInteger(balanceMinor) || balanceMinor < reservedMinor) {
            const error = new Error("This transaction would create an invalid or negative wallet balance.");
            error.code = "WALLET_INSUFFICIENT_FUNDS";
            throw error;
          }
          return { ...item, balanceMinor };
        });

        const storedRecord = {
          ...validatedRecord,
          entries: validatedRecord.entries.map((entry) => ({ ...entry })),
        };
        firestoreTransaction.create(ledgerRef, {
          ownerUid, idempotencyKey: validatedRecord.idempotencyKey,
          fingerprint, transaction: storedRecord, postedAt: serverTimestamp(),
        });
        for (const item of nextBalances) {
          firestoreTransaction.update(item.ref, {
            balanceMinor: item.balanceMinor, updatedAt: serverTimestamp(),
          });
        }
        if (settlement) {
          firestoreTransaction.update(paymentRef, {
            status: "credited", ledgerId, checkoutAuthorizationUrl: null, checkoutAccessCode: null,
            creditedAt: serverTimestamp(), updatedAt: serverTimestamp(),
          });
        }
        return Object.freeze({ status: "posted", ledgerId, transaction: storedRecord });
      });
    },
  });
}

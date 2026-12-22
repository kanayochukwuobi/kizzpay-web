import { createHash } from "node:crypto";
import { createLedgerTransaction } from "./ledgerModel.js";
import { buildWalletBalanceDocumentId, buildWalletBalanceMigrationDocumentId } from "./walletBalanceIds.js";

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
 * Creates a Firestore-backed append-only ledger writer.
 *
 * The caller must pass a transaction produced by createLedgerTransaction().
 * Firestore Admin SDK access bypasses client security rules; only trusted
 * backend code should receive this store.
 */
export function createFirestoreLedgerStore({ db, serverTimestamp }) {
  if (!db || typeof db.runTransaction !== "function" || typeof db.collection !== "function") {
    throw new TypeError("A valid Firestore Admin database instance is required.");
  }
  if (typeof serverTimestamp !== "function") {
    throw new TypeError("A server timestamp factory is required.");
  }

  return Object.freeze({
    async post(transactionRecord) {
      validateTransactionRecord(transactionRecord);
      const validatedRecord = createLedgerTransaction(transactionRecord);

      const ledgerId = buildLedgerDocumentId(
        validatedRecord.ownerUid,
        validatedRecord.idempotencyKey,
      );
      const fingerprint = hash(JSON.stringify(validatedRecord));
      const ledgerRef = db.collection("walletLedger").doc(ledgerId);
      const ownerUid = validatedRecord.ownerUid;
      const migrationRef = db.collection("walletBalanceMigrations")
        .doc(buildWalletBalanceMigrationDocumentId(ownerUid));
      const deltas = new Map();
      for (const entry of validatedRecord.entries) {
        if (entry.accountKind !== "wallet") continue;
        const key = `${entry.walletType}: ${entry.currency}`;
        const current = deltas.get(key) || {
          walletType: entry.walletType,
          currency: entry.currency,
          deltaMinor: 0,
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
        const existingSnapshot = await firestoreTransaction.get(ledgerRef);
        const migrationSnapshot = await firestoreTransaction.get(migrationRef);
        const balanceSnapshots = [];
        for (const item of balanceRefs) {
          balanceSnapshots.push({
            ...item,
            snapshot: await firestoreTransaction.get(item.ref),
          });
        }

        if (existingSnapshot.exists) {
          const existing = existingSnapshot.data();
          if (existing.fingerprint !== fingerprint) {
            const error = new Error("This idempotency key has already been used for a different transaction.");
            error.code = "LEDGER_IDEMPOTENCY_CONFLICT";
            throw error;
          }

          return Object.freeze({
            status: "already_posted",
            ledgerId,
            transaction: existing.transaction,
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
          const balanceMinor = current.balanceMinor + item.deltaMinor;
          if (!Number.isSafeInteger(balanceMinor) || balanceMinor < 0) {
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
          ownerUid: validatedRecord.ownerUid,
          idempotencyKey: validatedRecord.idempotencyKey,
          fingerprint,
          transaction: storedRecord,
          postedAt: serverTimestamp(),
        });
        for (const item of nextBalances) {
          firestoreTransaction.update(item.ref, {
            balanceMinor: item.balanceMinor,
            updatedAt: serverTimestamp(),
          });
        }

        return Object.freeze({
          status: "posted",
          ledgerId,
          transaction: storedRecord,
        });
      });
    },
  });
}

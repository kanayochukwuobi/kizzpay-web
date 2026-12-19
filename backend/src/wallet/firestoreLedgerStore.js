import { createHash } from "node:crypto";
import { createLedgerTransaction } from "./ledgerModel.js";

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

      return db.runTransaction(async (firestoreTransaction) => {
        const existingSnapshot = await firestoreTransaction.get(ledgerRef);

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

        return Object.freeze({
          status: "posted",
          ledgerId,
          transaction: storedRecord,
        });
      });
    },
  });
}

import { FieldValue } from "firebase-admin/firestore";
import { buildWalletBalanceDocumentId, buildWalletBalanceMigrationDocumentId } from "./walletBalanceIds.js";
import { containsLegacyWalletField } from "./legacyWalletFieldDetector.js";

/**
 * Reads owner-scoped wallet summaries and ledger history.
 * A missing owner is initialized only after a transactional check confirms
 * there is no historical payment, funding-reservation, withdrawal or ledger
 * activity, and no existing summary to overwrite.
 * The UID must come from verified backend authentication, never request input.
 */
const WALLET_DEFINITIONS = [
  ["spend", "NGN"],
  ["savings", "NGN"],
  ["savings", "USD"],
  ["savings", "GBP"],
];

function migrationRequiredError() {
  const error = new Error("Wallet balance migration is required before balances can be displayed.");
  error.code = "WALLET_BALANCE_MIGRATION_REQUIRED";
  return error;
}

async function initializeEmptyWalletForNewOwner(db, ownerUid, migrationRef) {
  if (typeof db.runTransaction !== "function") {
    throw new TypeError("Firestore transactions are required to initialize wallet balances.");
  }
  await db.runTransaction(async (transaction) => {
    const migration = await transaction.get(migrationRef);
    if (migration.exists) return;

    const userSnapshot = await transaction.get(db.collection("users").doc(ownerUid));
    if (userSnapshot.exists && containsLegacyWalletField(userSnapshot.data() || {})) {
      throw migrationRequiredError();
    }

    const historicalCollections = [
      "walletPayments",
      "walletFundingRequests",
      "withdrawalRequests",
    ];
    let historicalReads;
    try {
      historicalReads = await Promise.all(historicalCollections.map((collectionName) =>
        transaction.get(
          db.collection(collectionName).where("ownerUid", "==", ownerUid).limit(1),
        )
      ));
    } catch {
      throw migrationRequiredError();
    }
    if (historicalReads.some((snapshot) =>
      !snapshot || snapshot.empty !== true
      || !Array.isArray(snapshot.docs) || snapshot.docs.length > 0
    )) {
      throw migrationRequiredError();
    }

    let existingLedger;
    try {
      existingLedger = await transaction.get(
        db.collection("walletLedger").where("ownerUid", "==", ownerUid).limit(1),
      );
    } catch {
      throw migrationRequiredError();
    }
    if (!existingLedger || existingLedger.empty !== true
      || !Array.isArray(existingLedger.docs) || existingLedger.docs.length > 0) {
      throw migrationRequiredError();
    }

    const existingAccounts = [];
    for (const [walletType, currency] of WALLET_DEFINITIONS) {
      const ref = db.collection("walletAccounts")
        .doc(buildWalletBalanceDocumentId(ownerUid, walletType, currency));
      existingAccounts.push(await transaction.get(ref));
    }
    if (existingAccounts.some((snapshot) => snapshot.exists)) {
      throw migrationRequiredError();
    }

    for (const [walletType, currency] of WALLET_DEFINITIONS) {
      const ref = db.collection("walletAccounts")
        .doc(buildWalletBalanceDocumentId(ownerUid, walletType, currency));
      transaction.set(ref, {
        ownerUid,
        walletType,
        currency,
        balanceMinor: 0,
        reservedMinor: 0,
        updatedAt: FieldValue.serverTimestamp(),
      });
    }
    transaction.create(migrationRef, {
      ownerUid,
      status: "complete",
      version: 1,
      ledgerRecords: 0,
      completedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
  });
}

export function createFirestoreWalletReadStore({ db }) {
  if (!db || typeof db.collection !== "function") {
    throw new TypeError("A valid Firestore Admin database instance is required.");
  }

  return Object.freeze({
    async getOwnerWalletBalances(ownerUid) {
      if (typeof ownerUid !== "string" || !ownerUid.trim()) {
        throw new TypeError("A valid wallet owner is required.");
      }
      const normalizedOwner = ownerUid.trim();
      const userSnapshot = await db.collection("users").doc(normalizedOwner).get();
      if (userSnapshot.exists && containsLegacyWalletField(userSnapshot.data() || {})) {
        throw migrationRequiredError();
      }
      const migrationRef = db.collection("walletBalanceMigrations")
        .doc(buildWalletBalanceMigrationDocumentId(normalizedOwner));
      let migration = await migrationRef.get();
      if (!migration.exists) {
        await initializeEmptyWalletForNewOwner(db, normalizedOwner, migrationRef);
        migration = await migrationRef.get();
      }
      if (!migration.exists || migration.data()?.status !== "complete"
        || migration.data()?.version !== 1) {
        throw migrationRequiredError();
      }

      const snapshots = await Promise.all(WALLET_DEFINITIONS.map(([walletType, currency]) =>
        db.collection("walletAccounts")
          .doc(buildWalletBalanceDocumentId(normalizedOwner, walletType, currency))
          .get()
      ));

      return snapshots.map((snapshot, index) => {
        const [walletType, currency] = WALLET_DEFINITIONS[index];
        if (!snapshot.exists) {
          const error = new Error("A migrated wallet balance record is missing.");
          error.code = "WALLET_BALANCE_SUMMARY_MISSING";
          throw error;
        }
        const data = snapshot.data();
        const reservedMinor = data.reservedMinor;
        if (data.ownerUid !== normalizedOwner || data.walletType !== walletType
          || data.currency !== currency || !Number.isSafeInteger(data.balanceMinor)
          || data.balanceMinor < 0 || !Object.hasOwn(data, "reservedMinor")
          || !Number.isSafeInteger(reservedMinor) || reservedMinor < 0
          || reservedMinor > data.balanceMinor) {
          const error = new Error("A wallet balance record is invalid.");
          error.code = "WALLET_BALANCE_SUMMARY_INVALID";
          throw error;
        }
        return { walletType, currency, balanceMinor: data.balanceMinor - reservedMinor };
      });
    },

    async listOwnerTransactionsPage(ownerUid, { limit = 50, cursor } = {}) {
      if (typeof ownerUid !== "string" || !ownerUid.trim()) {
        throw new TypeError("A valid wallet owner is required.");
      }
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
        throw new TypeError("A transaction page limit between 1 and 100 is required.");
      }

      let query = db.collection("walletLedger")
        .where("ownerUid", "==", ownerUid.trim())
        .orderBy("postedAt", "desc");

      if (cursor !== undefined && cursor !== null && cursor !== "") {
        if (typeof cursor !== "string" || !/^[A-Za-z0-9_-]{1,256}$/.test(cursor)) {
          throw new TypeError("A valid transaction cursor is required.");
        }
        const cursorId = Buffer.from(cursor, "base64url").toString("utf8");
        if (!cursorId || Buffer.from(cursorId, "utf8").toString("base64url") !== cursor) {
          throw new TypeError("A valid transaction cursor is required.");
        }
        const cursorSnapshot = await db.collection("walletLedger").doc(cursorId).get();
        if (!cursorSnapshot.exists || cursorSnapshot.data()?.ownerUid !== ownerUid.trim()) {
          throw new TypeError("The transaction cursor is invalid for this account.");
        }
        query = query.startAfter(cursorSnapshot);
      }

      const snapshot = await query.limit(limit + 1).get();
      const hasMore = snapshot.docs.length > limit;
      const pageDocs = hasMore ? snapshot.docs.slice(0, limit) : snapshot.docs;
      const records = pageDocs.map((document) => {
        const data = document.data();
        if (data.ownerUid !== ownerUid.trim()) return null;
        return {
          id: document.id,
          ownerUid: data.ownerUid,
          idempotencyKey: data.idempotencyKey ?? null,
          transaction: data.transaction,
          postedAt: data.postedAt ?? null,
        };
      }).filter(Boolean);

      return {
        records,
        nextCursor: hasMore && pageDocs.length
          ? Buffer.from(pageDocs[pageDocs.length - 1].id, "utf8").toString("base64url")
          : null,
      };
    },

    async getOwnerTransaction(ownerUid, ledgerId) {
      if (typeof ownerUid !== "string" || !ownerUid.trim()) {
        throw new TypeError("A valid wallet owner is required.");
      }
      if (typeof ledgerId !== "string" || !ledgerId.trim() || ledgerId.includes("/")) {
        throw new TypeError("A valid ledger transaction ID is required.");
      }

      const snapshot = await db.collection("walletLedger").doc(ledgerId).get();
      if (!snapshot.exists) return null;
      const data = snapshot.data();
      if (data.ownerUid !== ownerUid.trim()) return null;
      return {
        id: snapshot.id,
        ownerUid: data.ownerUid,
        idempotencyKey: data.idempotencyKey ?? null,
        transaction: data.transaction,
        postedAt: data.postedAt ?? null,
      };
    },
  });
}

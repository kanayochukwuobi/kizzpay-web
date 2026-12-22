import { buildWalletBalanceDocumentId, buildWalletBalanceMigrationDocumentId } from "./walletBalanceIds.js";

/**
 * Read-only access to a customer's wallet ledger.
 * The UID must come from verified backend authentication, never request input.
 */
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
      const migrationRef = db.collection("walletBalanceMigrations")
        .doc(buildWalletBalanceMigrationDocumentId(normalizedOwner));
      const migration = await migrationRef.get();
      if (!migration.exists || migration.data()?.status !== "complete"
        || migration.data()?.version !== 1) {
        const error = new Error("Wallet balance migration is required before balances can be displayed.");
        error.code = "WALLET_BALANCE_MIGRATION_REQUIRED";
        throw error;
      }

      const definitions = [
        ["spend", "NGN"],
        ["savings", "NGN"],
        ["savings", "USD"],
        ["savings", "GBP"],
      ];
      const snapshots = await Promise.all(definitions.map(([walletType, currency]) =>
        db.collection("walletAccounts")
          .doc(buildWalletBalanceDocumentId(normalizedOwner, walletType, currency))
          .get()
      ));

      return snapshots.map((snapshot, index) => {
        const [walletType, currency] = definitions[index];
        if (!snapshot.exists) {
          const error = new Error("A migrated wallet balance record is missing.");
          error.code = "WALLET_BALANCE_SUMMARY_MISSING";
          throw error;
        }
        const data = snapshot.data();
        if (data.ownerUid !== normalizedOwner || data.walletType !== walletType
          || data.currency !== currency || !Number.isSafeInteger(data.balanceMinor)
          || data.balanceMinor < 0) {
          const error = new Error("A wallet balance record is invalid.");
          error.code = "WALLET_BALANCE_SUMMARY_INVALID";
          throw error;
        }
        return { walletType, currency, balanceMinor: data.balanceMinor };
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

    async listOwnerTransactions(ownerUid, { limit } = {}) {
      if (typeof ownerUid !== "string" || !ownerUid.trim()) {
        throw new TypeError("A valid wallet owner is required.");
      }

      let query = db.collection("walletLedger")
        .where("ownerUid", "==", ownerUid.trim());
      if (limit !== undefined) {
        if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
          throw new TypeError("A transaction page limit between 1 and 100 is required.");
        }
        query = query.orderBy("postedAt", "desc").limit(limit);
      }
      const snapshot = await query.get();

      return snapshot.docs.map((document) => {
        const data = document.data();
        // Treat stored data as untrusted and verify ownership again.
        if (data.ownerUid !== ownerUid.trim()) return null;
        return {
          id: document.id,
          ownerUid: data.ownerUid,
          transaction: data.transaction,
          postedAt: data.postedAt ?? null,
        };
      }).filter(Boolean);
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
        transaction: data.transaction,
        postedAt: data.postedAt ?? null,
      };
    },
  });
}

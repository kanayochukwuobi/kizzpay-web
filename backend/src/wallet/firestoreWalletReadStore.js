/**
 * Read-only access to a customer's wallet ledger.
 * The UID must come from verified backend authentication, never request input.
 */
export function createFirestoreWalletReadStore({ db }) {
  if (!db || typeof db.collection !== "function") {
    throw new TypeError("A valid Firestore Admin database instance is required.");
  }

  return Object.freeze({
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

/**
 * Read-only access to a customer's wallet ledger.
 * The UID must come from verified backend authentication, never request input.
 */
export function createFirestoreWalletReadStore({ db }) {
  if (!db || typeof db.collection !== "function") {
    throw new TypeError("A valid Firestore Admin database instance is required.");
  }

  return Object.freeze({
    async listOwnerTransactions(ownerUid) {
      if (typeof ownerUid !== "string" || !ownerUid.trim()) {
        throw new TypeError("A valid wallet owner is required.");
      }

      const snapshot = await db.collection("walletLedger")
        .where("ownerUid", "==", ownerUid.trim())
        .get();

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
  });
}

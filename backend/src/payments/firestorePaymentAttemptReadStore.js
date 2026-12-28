/**
 * Firestore adapter exposing only the owner-scoped wallet payment history read.
 * This deliberately has no payment initialization, verification, or write methods.
 */
export function createFirestorePaymentAttemptReadStore({ db }) {
  if (!db || typeof db.collection !== "function") {
    throw new TypeError("A valid Firestore Admin database instance is required.");
  }

  const payments = db.collection("walletPayments");

  return Object.freeze({
    async listForOwner(ownerUid, limit = 50) {
      if (typeof ownerUid !== "string" || !ownerUid.trim()) {
        throw new TypeError("A payment owner is required.");
      }
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
        throw new TypeError("Payment history limit must be between 1 and 100.");
      }

      const snapshot = await payments
        .where("ownerUid", "==", ownerUid.trim())
        .orderBy("createdAt", "desc")
        .limit(limit)
        .get();

      return Object.freeze(snapshot.docs.map((document) =>
        Object.freeze({ ...document.data() })
      ));
    },
  });
}

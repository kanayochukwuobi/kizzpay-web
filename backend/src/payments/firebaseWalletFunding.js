import { FieldValue, getFirestore } from "firebase-admin/firestore";
import { getFirebaseAdminApp } from "../firebaseAdmin.js";
import { createFirestoreWalletFundingService } from "./firestoreWalletFunding.js";

/**
 * Production Firebase composition for wallet funding.
 * The caller must explicitly inject a verified provider. This module never
 * selects a provider or enables payment processing automatically.
 */
export function createFirebaseWalletFundingService({ provider }) {
  if (!provider || typeof provider.initialize !== "function" || typeof provider.verify !== "function") {
    throw new TypeError("A verified payment provider must be supplied.");
  }

  const db = getFirestore(getFirebaseAdminApp());
  return createFirestoreWalletFundingService({
    db,
    serverTimestamp: () => FieldValue.serverTimestamp(),
    provider,
  });
}

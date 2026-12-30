import { FieldValue, getFirestore } from "firebase-admin/firestore";
import { getFirebaseAdminApp } from "../firebaseAdmin.js";
import { createFirestoreWalletFundingComponents as createComponents } from "./firestoreWalletFunding.js";

/**
 * Production Firebase composition for wallet funding.
 * The caller must explicitly inject a verified provider.
 */
export function createFirebaseWalletFundingComponents({ provider }) {
  if (!provider || typeof provider.initialize !== "function" || typeof provider.verify !== "function") {
    throw new TypeError("A verified payment provider must be supplied.");
  }

  const db = getFirestore(getFirebaseAdminApp());
  return createComponents({
    db,
    serverTimestamp: () => FieldValue.serverTimestamp(),
    provider,
  });
}

export function createFirebaseWalletFundingService({ provider }) {
  return createFirebaseWalletFundingComponents({ provider }).fundingService;
}

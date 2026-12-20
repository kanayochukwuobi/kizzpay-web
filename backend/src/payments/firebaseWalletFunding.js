import { FieldValue, getFirestore } from "firebase-admin/firestore";
import { getFirebaseAdminApp } from "../firebaseAdmin.js";
import { createFirestoreLedgerStore } from "../wallet/firestoreLedgerStore.js";
import { createFirestorePaymentStore } from "./firestorePaymentStore.js";
import { createWalletFundingService } from "./walletFundingService.js";

/**
 * Builds the funding service with trusted Firebase Admin persistence.
 * A real, independently verifiable provider must be injected by the caller.
 * The local test provider is deliberately not selected here.
 */
export function createFirebaseWalletFundingService({ provider }) {
  if (!provider || typeof provider.initialize !== "function" || typeof provider.verify !== "function") {
    throw new TypeError("A verified payment provider must be supplied.");
  }

  const db = getFirestore(getFirebaseAdminApp());
  const serverTimestamp = () => FieldValue.serverTimestamp();
  const paymentStore = createFirestorePaymentStore({ db, serverTimestamp });
  const ledgerStore = createFirestoreLedgerStore({ db, serverTimestamp });

  return createWalletFundingService({
    provider,
    paymentStore,
    ledgerStore,
  });
}

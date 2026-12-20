import { createFirestorePaymentStore } from "./firestorePaymentStore.js";
import { createWalletFundingService } from "./walletFundingService.js";
import { createFirestoreLedgerStore } from "../wallet/firestoreLedgerStore.js";

/**
 * Composes the funding service with trusted Firebase Admin persistence.
 * A payment provider must be explicitly injected; this module never selects
 * or enables a provider automatically.
 */
export function createFirestoreWalletFundingService({
  db,
  serverTimestamp,
  provider,
  now,
}) {
  const paymentStore = createFirestorePaymentStore({ db, serverTimestamp });
  const ledgerStore = createFirestoreLedgerStore({ db, serverTimestamp });

  return createWalletFundingService({
    provider,
    paymentStore,
    ledgerStore,
    ...(now ? { now } : {}),
  });
}

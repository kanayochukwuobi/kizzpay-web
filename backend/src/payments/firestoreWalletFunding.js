import { createFirestorePaymentStore } from "./firestorePaymentStore.js";
import { createWalletFundingService } from "./walletFundingService.js";
import { createFirestoreLedgerStore } from "../wallet/firestoreLedgerStore.js";

/**
 * Composes wallet funding with trusted Firebase Admin persistence.
 * A provider must be explicitly injected; this module never selects one.
 */
export function createFirestoreWalletFundingComponents({
  db,
  serverTimestamp,
  provider,
  now,
}) {
  const paymentStore = createFirestorePaymentStore({
    db,
    serverTimestamp,
    allowLocalCheckout: provider.name === "local_mock",
  });
  const ledgerStore = createFirestoreLedgerStore({ db, serverTimestamp });
  const fundingService = createWalletFundingService({
    provider,
    paymentStore,
    ledgerStore,
    ...(now ? { now } : {}),
  });

  return Object.freeze({ fundingService, paymentStore });
}

/** Backwards-compatible service-only composition. */
export function createFirestoreWalletFundingService(options) {
  return createFirestoreWalletFundingComponents(options).fundingService;
}

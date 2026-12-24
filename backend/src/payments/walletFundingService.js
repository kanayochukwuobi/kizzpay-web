import { randomUUID } from "node:crypto";
import { createLedgerTransaction } from "../wallet/ledgerModel.js";
import { parseAmountToMinorUnits } from "../wallet/walletModel.js";

const PAYMENT_CURRENCY = "NGN";
const MIN_FUNDING_MINOR = 10000; // ₦100.00

function safePaymentError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

/**
 * Coordinates wallet-funding payments.
 *
 * paymentStore contract:
 * - create(record): persist a pending payment; reject duplicate references.
 * - get(reference): return a payment record or null.
 * - markCredited(reference, ownerUid, ledgerId): owner-scoped status update.
 *
 * The ledger writer remains the source of truth for wallet balances. Its
 * deterministic idempotency key makes retries safe if a process stops between
 * posting the ledger journal and marking the payment record credited.
 */
export function createWalletFundingService({ provider, paymentStore, ledgerStore, now = () => new Date() }) {
  if (!provider || typeof provider.initialize !== "function" || typeof provider.verify !== "function") {
    throw new TypeError("A payment provider is required.");
  }
  if (!paymentStore || typeof paymentStore.create !== "function"
    || typeof paymentStore.get !== "function" || typeof paymentStore.markCredited !== "function"
    || typeof paymentStore.markInitializationFailed !== "function"
    || typeof paymentStore.markProviderStatus !== "function") {
    throw new TypeError("A payment store is required.");
  }
  if (!ledgerStore || typeof ledgerStore.post !== "function") {
    throw new TypeError("A wallet ledger writer is required.");
  }

  return Object.freeze({
    async initialize({ ownerUid, amount, customerEmail }) {
      if (typeof ownerUid !== "string" || !ownerUid.trim()) {
        throw new TypeError("An authenticated wallet owner is required.");
      }
      const amountMinor = parseAmountToMinorUnits(amount, PAYMENT_CURRENCY);
      if (amountMinor < MIN_FUNDING_MINOR) {
        throw safePaymentError("The minimum wallet funding amount is ₦100.00.", "PAYMENT_AMOUNT_TOO_SMALL");
      }

      const reference = `kizzpay_${randomUUID().replaceAll("-", "")}`;
      const payment = {
        reference,
        ownerUid: ownerUid.trim(),
        amountMinor,
        currency: PAYMENT_CURRENCY,
        status: "pending",
        createdAt: now().toISOString(),
      };

      // Persist the owner-bound payment before returning an initialization result.
      await paymentStore.create(payment);
      let initialized;
      try {
        initialized = await provider.initialize({
          reference,
          amountMinor,
          currency: PAYMENT_CURRENCY,
          customerUid: payment.ownerUid,
          customerEmail,
        });
      } catch (error) {
        // Do not leave an initialization that failed at the provider marked as
        // a usable pending payment. The transition is owner-scoped and retry-safe.
        try {
          await paymentStore.markInitializationFailed(reference, payment.ownerUid);
        } catch {
          // Preserve the original provider error; a later reconciliation can
          // inspect any record whose failure transition could not be persisted.
        }
        throw error;
      }

      return Object.freeze({
        reference,
        amountMinor,
        currency: PAYMENT_CURRENCY,
        status: initialized.status,
        authorizationUrl: initialized.authorizationUrl ?? null,
        accessCode: initialized.accessCode ?? null,
        message: initialized.message,
      });
    },

    async verify({ ownerUid, reference }) {
      if (typeof ownerUid !== "string" || !ownerUid.trim()) {
        throw new TypeError("An authenticated wallet owner is required.");
      }
      if (typeof reference !== "string" || !/^kizzpay_[a-f0-9]{32}$/.test(reference)) {
        throw new TypeError("A valid payment reference is required.");
      }

      const payment = await paymentStore.get(reference);
      if (!payment || payment.ownerUid !== ownerUid.trim()) {
        throw safePaymentError("Payment was not found.", "PAYMENT_NOT_FOUND");
      }
      if (payment.status === "credited") {
        return Object.freeze({ reference, status: "credited", alreadyCredited: true });
      }
      if (["failed", "abandoned", "cancelled", "initialization_failed"].includes(payment.status)) {
        return Object.freeze({ reference, status: payment.status, credited: false, alreadyResolved: true });
      }
      if (payment.status !== "pending") {
        throw safePaymentError("This payment cannot be verified in its current state.", "PAYMENT_STATE_CONFLICT");
      }

      const result = await provider.verify({
        reference,
        expectedAmountMinor: payment.amountMinor,
        expectedCurrency: payment.currency,
        expectedCustomerUid: payment.ownerUid,
      });
      const identityMatches = result.reference === payment.reference
        && result.amountMinor === payment.amountMinor
        && result.currency === payment.currency;
      if (!identityMatches) {
        return Object.freeze({
          reference,
          status: "pending",
          credited: false,
          verificationReason: result.reason || "provider_verification_incomplete",
        });
      }

      if (["failed", "abandoned", "cancelled"].includes(result.status)) {
        const transition = await paymentStore.markProviderStatus(
          reference,
          payment.ownerUid,
          result.status,
          result.providerStatus,
        );
        return Object.freeze({
          reference,
          status: result.status,
          credited: false,
          providerStatus: result.providerStatus || null,
          alreadyResolved: transition.status === "already_updated",
        });
      }

      if (result.verified !== true || !["successful", "success"].includes(result.status)) {
        return Object.freeze({
          reference,
          status: "pending",
          credited: false,
          verificationReason: result.reason || "provider_verification_incomplete",
        });
      }

      // Use the immutable payment creation timestamp so every verification
      // retry produces the same ledger fingerprint for this idempotency key.
      const timestamp = payment.createdAt;
      const ledgerRecord = createLedgerTransaction({
        ownerUid: payment.ownerUid,
        transactionType: "wallet_funding",
        idempotencyKey: `payment:${payment.reference}`,
        currency: PAYMENT_CURRENCY,
        createdAt: timestamp,
        entries: [
          {
            accountKind: "wallet",
            accountId: "spend_NGN",
            ownerUid: payment.ownerUid,
            walletType: "spend",
            currency: PAYMENT_CURRENCY,
            direction: "credit",
            amountMinor: payment.amountMinor,
          },
          {
            accountKind: "system",
            systemAccount: "payment_clearing",
            currency: PAYMENT_CURRENCY,
            direction: "debit",
            amountMinor: payment.amountMinor,
          },
        ],
      });

      const posted = await ledgerStore.post(ledgerRecord);
      await paymentStore.markCredited(reference, payment.ownerUid, posted.ledgerId);

      return Object.freeze({
        reference,
        status: "credited",
        credited: true,
        amountMinor: payment.amountMinor,
        currency: PAYMENT_CURRENCY,
      });
    },
  });
}

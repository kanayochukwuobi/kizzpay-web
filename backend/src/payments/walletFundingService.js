import { randomUUID } from "node:crypto";
import { createLedgerTransaction } from "../wallet/ledgerModel.js";
import { parseAmountToMinorUnits } from "../wallet/walletModel.js";

const PAYMENT_CURRENCY = "NGN";
const MIN_FUNDING_MINOR = 10000; // ₦100.00
const RECHECKABLE_PAYMENT_STATUSES = new Set(["pending", "failed", "abandoned", "cancelled", "initialization_failed"]);

function safePaymentError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

export function createWalletFundingService({ provider, paymentStore, ledgerStore, now = () => new Date() }) {
  if (!provider || typeof provider.initialize !== "function" || typeof provider.verify !== "function") {
    throw new TypeError("A payment provider is required.");
  }
  if (!paymentStore || typeof paymentStore.create !== "function"
    || typeof paymentStore.get !== "function" || typeof paymentStore.markProviderStatus !== "function") {
    throw new TypeError("A payment store is required.");
  }
  if (!ledgerStore || typeof ledgerStore.post !== "function") {
    throw new TypeError("A wallet ledger writer is required.");
  }

  async function currentPaymentResult(reference, ownerUid) {
    const current = await paymentStore.get(reference);
    if (!current || current.ownerUid !== ownerUid) {
      throw safePaymentError("Payment was not found.", "PAYMENT_NOT_FOUND");
    }
    if (current.status === "credited") {
      return Object.freeze({
        reference, status: "credited", credited: true, alreadyCredited: true,
        amountMinor: current.amountMinor, currency: current.currency,
        ledgerId: current.ledgerId, createdAt: current.createdAt,
      });
    }
    if (["failed", "abandoned", "cancelled", "initialization_failed"].includes(current.status)) {
      return Object.freeze({ reference, status: current.status, credited: false, alreadyResolved: true });
    }
    return Object.freeze({ reference, status: "pending", credited: false });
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
        reference, ownerUid: ownerUid.trim(), amountMinor, currency: PAYMENT_CURRENCY,
        status: "pending", createdAt: now().toISOString(),
      };
      await paymentStore.create(payment);
      // A timeout or lost response is ambiguous: the provider may have created
      // the transaction. Keep the reference pending so verification can reconcile it.
      let initialized;
      try {
        initialized = await provider.initialize({
          reference, amountMinor, currency: PAYMENT_CURRENCY,
          customerUid: payment.ownerUid, customerEmail,
        });
      } catch (error) {
        // Return the owner-bound reference to the authenticated client. A lost
        // provider response must remain reconcilable instead of becoming orphaned.
        if (error && typeof error === "object") {
          error.paymentReference = reference;
          error.paymentAmountMinor = amountMinor;
          error.paymentStatus = "pending";
        }
        throw error;
      }
      return Object.freeze({
        reference, amountMinor, currency: PAYMENT_CURRENCY, status: initialized.status,
        authorizationUrl: initialized.authorizationUrl ?? null,
        accessCode: initialized.accessCode ?? null, message: initialized.message,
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
        return Object.freeze({
          reference, status: "credited", credited: true, alreadyCredited: true,
          amountMinor: payment.amountMinor, currency: payment.currency,
          ledgerId: payment.ledgerId, createdAt: payment.createdAt,
        });
      }
      // Only a credited payment is final. Provider-terminal states are rechecked:
      // a later provider success must recover an earlier local terminal outcome.
      if (!RECHECKABLE_PAYMENT_STATUSES.has(payment.status)) {
        throw safePaymentError("This payment cannot be verified in its current state.", "PAYMENT_STATE_CONFLICT");
      }

      const result = await provider.verify({
        reference, expectedAmountMinor: payment.amountMinor,
        expectedCurrency: payment.currency, expectedCustomerUid: payment.ownerUid,
      });
      const identityMatches = result.reference === payment.reference
        && result.amountMinor === payment.amountMinor && result.currency === payment.currency;
      if (!identityMatches) {
        return Object.freeze({
          reference, status: "pending", credited: false,
          verificationReason: result.reason || "provider_verification_incomplete",
        });
      }

      if (["failed", "abandoned", "cancelled"].includes(result.status)) {
        try {
          const transition = await paymentStore.markProviderStatus(
            reference, payment.ownerUid, result.status, result.providerStatus,
          );
          return Object.freeze({
            reference, status: result.status, credited: false,
            providerStatus: result.providerStatus || null,
            alreadyResolved: transition.status === "already_updated",
          });
        } catch (error) {
          if (error?.code !== "PAYMENT_STATE_CONFLICT") throw error;
          return currentPaymentResult(reference, payment.ownerUid);
        }
      }
      if (result.status === "pending" && typeof paymentStore.markPending === "function") {
        try {
          await paymentStore.markPending(reference, payment.ownerUid, result.providerStatus);
        } catch (error) {
          if (error?.code !== "PAYMENT_STATE_CONFLICT") throw error;
          return currentPaymentResult(reference, payment.ownerUid);
        }
        return currentPaymentResult(reference, payment.ownerUid);
      }

      if (result.verified !== true || !["successful", "success"].includes(result.status)) {
        return Object.freeze({
          reference, status: "pending", credited: false,
          verificationReason: result.reason || "provider_verification_incomplete",
        });
      }

      const ledgerRecord = createLedgerTransaction({
        ownerUid: payment.ownerUid, transactionType: "wallet_funding",
        idempotencyKey: `payment:${payment.reference}`, currency: PAYMENT_CURRENCY,
        createdAt: payment.createdAt,
        entries: [
          {
            accountKind: "wallet", accountId: "spend_NGN", ownerUid: payment.ownerUid,
            walletType: "spend", currency: PAYMENT_CURRENCY, direction: "credit",
            amountMinor: payment.amountMinor,
          },
          {
            accountKind: "system", systemAccount: "payment_clearing",
            currency: PAYMENT_CURRENCY, direction: "debit", amountMinor: payment.amountMinor,
          },
        ],
      });

      let posted;
      try {
        posted = await ledgerStore.post(ledgerRecord, {
          paymentReference: reference, paymentOwnerUid: payment.ownerUid, providerVerified: true,
        });
      } catch (error) {
        if (error?.code !== "PAYMENT_STATE_CONFLICT") throw error;
        return currentPaymentResult(reference, payment.ownerUid);
      }
      return Object.freeze({
        reference, status: "credited", credited: true,
        amountMinor: payment.amountMinor, currency: PAYMENT_CURRENCY,
        ledgerId: posted.ledgerId, createdAt: payment.createdAt,
        alreadyCredited: posted.status === "already_posted",
      });
    },
  });
}

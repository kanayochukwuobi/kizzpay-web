import { randomUUID } from "node:crypto";
import { createLedgerTransaction } from "../wallet/ledgerModel.js";
import { parseAmountToMinorUnits } from "../wallet/walletModel.js";

const PAYMENT_CURRENCY = "NGN";

// Paystack documents a three-year refund-list history window. Use 1,095 days
// as a conservative bound so leap-year edge dates never claim unseen history.
const PAYSTACK_REFUND_HISTORY_WINDOW_MS = 1_095 * 24 * 60 * 60 * 1000;

function hasCompleteRefundHistoryWindow(createdAt, now) {
  if (typeof createdAt !== "string") return false;
  const createdAtMs = Date.parse(createdAt);
  const current = now();
  const currentMs = current instanceof Date ? current.getTime() : Number.NaN;
  return Number.isFinite(createdAtMs) && Number.isFinite(currentMs)
    && createdAtMs <= currentMs
    && currentMs - createdAtMs <= PAYSTACK_REFUND_HISTORY_WINDOW_MS;
}
const MIN_FUNDING_MINOR = 10000; // ₦100.00
const RECHECKABLE_PAYMENT_STATUSES = new Set(["pending", "failed", "abandoned", "cancelled", "initialization_failed"]);

function safePaymentError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function isLocalMockCheckoutUrl(value) {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.protocol === "http:"
      && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
      && url.port === "3000"
      && !url.username
      && !url.password
      && /^\/__test\/checkout\/kizzpay_[a-f0-9]{32}$/.test(url.pathname)
      && !url.search
      && !url.hash;
  } catch {
    return false;
  }
}

export function createWalletFundingService({ provider, paymentStore, ledgerStore, now = () => new Date() }) {
  if (!provider || typeof provider.initialize !== "function" || typeof provider.verify !== "function") {
    throw new TypeError("A payment provider is required.");
  }
  if (!paymentStore || typeof paymentStore.reserveInitialization !== "function"
    || typeof paymentStore.markInitializationReady !== "function"
    || typeof paymentStore.markInitializationUncertain !== "function"
    || typeof paymentStore.get !== "function" || typeof paymentStore.markProviderStatus !== "function"
    || typeof paymentStore.markCheckoutAbandoned !== "function") {
    throw new TypeError("A payment store with initialization idempotency support is required.");
  }
  if (!ledgerStore || typeof ledgerStore.post !== "function") {
    throw new TypeError("A wallet ledger writer is required.");
  }

  async function currentPaymentResult(reference, ownerUid) {
    const current = await paymentStore.get(reference);
    if (!current || current.ownerUid !== ownerUid) {
      throw safePaymentError("Payment was not found.", "PAYMENT_NOT_FOUND");
    }
    const diagnostics = {
      verificationReason: current.providerVerificationReason || null,
      providerStatus: current.providerStatus || null,
      providerReportedAmountMinor: Number.isSafeInteger(current.providerReportedAmountMinor) ? current.providerReportedAmountMinor : null,
      providerRequestedAmountMinor: Number.isSafeInteger(current.providerRequestedAmountMinor) ? current.providerRequestedAmountMinor : null,
      providerFeeMinor: Number.isSafeInteger(current.providerFeeMinor) ? current.providerFeeMinor : null,
      providerAmountMatchMode: current.providerAmountMatchMode || null,
      refundStatus: current.refundStatus || null,
      refundAmountMinor: Number.isSafeInteger(current.refundAmountMinor) ? current.refundAmountMinor : null,
      refundProcessedAmountMinor: Number.isSafeInteger(current.refundProcessedAmountMinor)
        ? current.refundProcessedAmountMinor : 0,
      refundRecordCount: Number.isSafeInteger(current.refundRecordCount) ? current.refundRecordCount : 0,
      refundSettlementRequired: current.refundSettlementRequired === true,
      refundReference: typeof current.refundReference === "string" ? current.refundReference : null,
      checkoutAbandoned: current.customerCheckoutState === "abandoned" && current.status !== "credited",
    };
    if (current.status === "credited") {
      if (["processed", "partially_refunded"].includes(current.refundStatus)) {
        return Object.freeze({ reference, status: "refund_processed_wallet_review_required", credited: false,
          previouslyCredited: true, walletReconciliationRequired: true,
          amountMinor: current.amountMinor, currency: current.currency, ...diagnostics });
      }
      if (["pending", "processing", "needs_attention"].includes(current.refundStatus)) {
        return Object.freeze({ reference, status: "refund_pending", credited: false,
          previouslyCredited: true,
          ...(diagnostics.refundProcessedAmountMinor > 0 ? { walletReconciliationRequired: true } : {}),
          amountMinor: current.amountMinor, currency: current.currency, ...diagnostics });
      }
      return Object.freeze({ reference, status: "credited", credited: true, alreadyCredited: true,
        amountMinor: current.amountMinor, currency: current.currency,
        ledgerId: current.ledgerId, createdAt: current.createdAt, ...diagnostics });
    }
    if (["refunded", "partially_refunded"].includes(current.status)) {
      return Object.freeze({ reference, status: current.status, credited: false, alreadyResolved: true,
        amountMinor: current.amountMinor, currency: current.currency, ...diagnostics });
    }
    if (["pending", "processing", "needs_attention"].includes(current.refundStatus)) {
      return Object.freeze({ reference, status: "refund_pending", credited: false,
        amountMinor: current.amountMinor, currency: current.currency, ...diagnostics });
    }
    if (current.customerCheckoutState === "abandoned" && current.status === "pending") {
      return Object.freeze({ reference, status: "abandoned", credited: false,
        alreadyResolved: true, paymentStatus: "pending",
        amountMinor: current.amountMinor, currency: current.currency, ...diagnostics });
    }
    if (["failed", "abandoned", "cancelled", "initialization_failed"].includes(current.status)) {
      return Object.freeze({ reference, status: current.status, credited: false, alreadyResolved: true, ...diagnostics });
    }
    return Object.freeze({ reference, status: "pending", credited: false,
      amountMinor: current.amountMinor, currency: current.currency, ...diagnostics });
  }
  return Object.freeze({
    async abandonCheckout({ ownerUid, reference }) {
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

      // Leaving the hosted page is not proof that payment failed. Ask Paystack
      // first so a transaction that already succeeded is credited normally.
      // If verification is unavailable or still pending, close only the customer
      // checkout session and retain the original payment for later reconciliation.
      let verified = null;
      try {
        verified = await this.verify({ ownerUid: payment.ownerUid, reference });
      } catch {
        // Provider/network failure must not strand the customer on the funding form.
      }
      if (verified && verified.status !== "pending") return verified;

      const latest = await paymentStore.get(reference);
      if (!latest || latest.ownerUid !== ownerUid.trim()) {
        throw safePaymentError("Payment was not found.", "PAYMENT_NOT_FOUND");
      }
      if (latest.status === "credited"
        || ["refunded", "partially_refunded"].includes(latest.status)) {
        return currentPaymentResult(reference, latest.ownerUid);
      }
      await paymentStore.markCheckoutAbandoned(reference, latest.ownerUid);
      return currentPaymentResult(reference, latest.ownerUid);
    },

    async initialize({ ownerUid, amount, customerEmail, idempotencyKey = randomUUID() }) {
      if (typeof ownerUid !== "string" || !ownerUid.trim()) {
        throw new TypeError("An authenticated wallet owner is required.");
      }
      if (typeof idempotencyKey !== "string" || !/^[A-Za-z0-9_-]{20,128}$/.test(idempotencyKey)) {
        throw new TypeError("A valid wallet funding idempotency key is required.");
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
      const reservation = await paymentStore.reserveInitialization(payment, idempotencyKey);
      if (!reservation?.created) {
        const existing = reservation?.payment;
        if (!existing || existing.ownerUid !== payment.ownerUid) {
          throw safePaymentError("Payment request could not be recovered.", "PAYMENT_INITIALIZATION_CONFLICT");
        }
        if (existing.amountMinor !== amountMinor || existing.currency !== PAYMENT_CURRENCY) {
          throw safePaymentError("This request key was already used for a different amount. Start a new funding request.", "IDEMPOTENCY_KEY_REUSED");
        }
        if (existing.status === "credited") {
          return Object.freeze({
            reference: existing.reference, amountMinor: existing.amountMinor, currency: existing.currency,
            status: "credited", authorizationUrl: null, accessCode: null, replayed: true,
            message: "This funding request has already been completed.",
          });
        }
        const hasRestorablePaystackCheckout = typeof existing.checkoutAuthorizationUrl === "string"
          && typeof existing.checkoutAccessCode === "string" && existing.checkoutAccessCode.trim().length > 0;
        const hasRestorableLocalMockCheckout = provider.name === "local_mock"
          && existing.checkoutAccessCode === null
          && isLocalMockCheckoutUrl(existing.checkoutAuthorizationUrl);
        if (existing.initializationStatus === "ready"
          && (hasRestorablePaystackCheckout || hasRestorableLocalMockCheckout)) {
          return Object.freeze({
            reference: existing.reference, amountMinor: existing.amountMinor, currency: existing.currency,
            status: existing.status, authorizationUrl: existing.checkoutAuthorizationUrl,
            accessCode: existing.checkoutAccessCode, replayed: true,
            message: "Your existing secure checkout session has been restored.",
          });
        }
        const canRecoverLocalMockInitialization = provider.name === "local_mock"
          && existing.status === "pending"
          && ["initializing", "uncertain"].includes(existing.initializationStatus)
          && existing.checkoutAuthorizationUrl == null
          && existing.checkoutAccessCode == null
          && existing.customerCheckoutState !== "abandoned";
        if (canRecoverLocalMockInitialization) {
          let authorizationUrl = null;
          try {
            const initialized = await provider.initialize({
              reference: existing.reference,
              amountMinor: existing.amountMinor,
              currency: existing.currency,
              customerUid: existing.ownerUid,
              customerEmail,
            });
            const accessCode = typeof initialized?.accessCode === "string" && initialized.accessCode.trim()
              ? initialized.accessCode.trim() : null;
            authorizationUrl = typeof initialized?.authorizationUrl === "string"
              ? initialized.authorizationUrl : null;
            if (!initialized || initialized.reference !== existing.reference
              || initialized.status !== "pending"
              || accessCode !== null
              || !isLocalMockCheckoutUrl(authorizationUrl)) {
              throw safePaymentError("The local checkout session could not be safely restored.", "PAYMENT_PROVIDER_RESPONSE_INVALID");
            }
            await paymentStore.markInitializationReady(existing.reference, payment.ownerUid, {
              authorizationUrl,
              accessCode: null,
            });
            const restored = await paymentStore.get(existing.reference);
            if (!restored || restored.ownerUid !== payment.ownerUid
              || restored.status !== "pending"
              || restored.initializationStatus !== "ready"
              || restored.checkoutAuthorizationUrl !== authorizationUrl
              || restored.checkoutAccessCode !== null) {
              throw safePaymentError("The local checkout session could not be confirmed as ready.", "PAYMENT_INITIALIZATION_CONFLICT");
            }
          } catch (error) {
            try {
              await paymentStore.markInitializationUncertain(existing.reference, payment.ownerUid);
            } catch {
              // Keep the original error; the owner-bound reservation remains available for recovery.
            }
            const pendingError = new Error(
              error instanceof Error && error.message
                ? error.message
                : "The local checkout recovery response was interrupted.",
              { cause: error },
            );
            if (typeof error?.code === "string") pendingError.code = error.code;
            pendingError.paymentReference = existing.reference;
            pendingError.paymentAmountMinor = existing.amountMinor;
            pendingError.paymentStatus = "pending";
            throw pendingError;
          }
          return Object.freeze({
            reference: existing.reference,
            amountMinor: existing.amountMinor,
            currency: existing.currency,
            status: "pending",
            authorizationUrl,
            accessCode: null,
            replayed: true,
            message: "Your existing local checkout session has been restored.",
          });
        }
        return Object.freeze({
          reference: existing.reference, amountMinor: existing.amountMinor, currency: existing.currency,
          status: existing.status === "pending" ? "pending" : existing.status,
          authorizationUrl: null, accessCode: null, replayed: true,
          message: "This funding request is already being processed. Check its status before starting another request.",
        });
      }

      let initialized;
      try {
        initialized = await provider.initialize({
          reference, amountMinor, currency: PAYMENT_CURRENCY,
          customerUid: payment.ownerUid, customerEmail,
        });
        if (!initialized || (initialized.reference != null && initialized.reference !== reference)) {
          throw safePaymentError("The checkout session response was incomplete.", "PAYMENT_PROVIDER_RESPONSE_INVALID");
        }
        const authorizationUrl = typeof initialized.authorizationUrl === "string" ? initialized.authorizationUrl : null;
        const accessCode = typeof initialized.accessCode === "string" && initialized.accessCode.trim()
          ? initialized.accessCode.trim() : null;
        const isLocalMockCheckoutWithoutAccessCode = provider.name === "local_mock"
          && authorizationUrl !== null
          && accessCode === null
          && isLocalMockCheckoutUrl(authorizationUrl);
        if ((authorizationUrl === null) !== (accessCode === null)
          && !isLocalMockCheckoutWithoutAccessCode) {
          throw safePaymentError("The checkout session response was incomplete.", "PAYMENT_PROVIDER_RESPONSE_INVALID");
        }
        await paymentStore.markInitializationReady(reference, payment.ownerUid, {
          authorizationUrl,
          accessCode,
        });
      } catch (error) {
        try {
          await paymentStore.markInitializationUncertain(reference, payment.ownerUid);
        } catch {
          // Keep the original provider/store error; the reserved payment remains owner-bound.
        }
        // A timeout or lost response is ambiguous: the provider may have created
        // the transaction. Preserve this same reference so it can be reconciled.
        const pendingError = new Error(
          error instanceof Error && error.message
            ? error.message
            : "The funding initialization response was interrupted.",
          { cause: error },
        );
        if (typeof error?.code === "string") pendingError.code = error.code;
        pendingError.paymentReference = reference;
        pendingError.paymentAmountMinor = amountMinor;
        pendingError.paymentStatus = "pending";
        throw pendingError;
      }
      return Object.freeze({
        reference, amountMinor, currency: PAYMENT_CURRENCY, status: initialized.status,
        authorizationUrl: initialized.authorizationUrl,
        accessCode: typeof initialized.accessCode === "string" ? initialized.accessCode.trim() : null, replayed: false, message: initialized.message,
      });
    },

    async verify({ ownerUid, reference, requireRefundObservation = false }) {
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
      if (["refunded", "partially_refunded"].includes(payment.status)) {
        return currentPaymentResult(reference, payment.ownerUid);
      }
      // Credited payments are rechecked so dashboard-initiated refunds can be detected.
      if (payment.status !== "credited" && !RECHECKABLE_PAYMENT_STATUSES.has(payment.status)) {
        throw safePaymentError("This payment cannot be verified in its current state.", "PAYMENT_STATE_CONFLICT");
      }

      const result = await provider.verify({
        reference, expectedAmountMinor: payment.amountMinor,
        expectedCurrency: payment.currency, expectedCustomerUid: payment.ownerUid,
      });
      let refundCheck = null;
      const isProviderSuccess = result?.verified === true
        && ["successful", "success"].includes(result.status);
      const refundLookupRequired = payment.status === "credited" || isProviderSuccess;

      async function refundLookupUnavailable(reason = "refund_lookup_unavailable") {
        if (payment.status !== "credited" && typeof paymentStore.markPending === "function") {
          try {
            await paymentStore.markPending(reference, payment.ownerUid, result?.providerStatus, {
              reason,
              reportedAmountMinor: result?.amountMinor,
              requestedAmountMinor: result?.requestedAmountMinor,
              feeMinor: result?.feeMinor,
              amountMatchMode: result?.amountMatchMode,
              domain: result?.domain,
            });
          } catch (error) {
            if (error?.code !== "PAYMENT_STATE_CONFLICT") throw error;
          }
        }
        const previouslyCredited = payment.status === "credited";
        return Object.freeze({
          reference,
          status: previouslyCredited ? "refund_verification_unavailable" : "pending",
          credited: false,
          ...(previouslyCredited ? { previouslyCredited: true } : {}),
          refundVerificationRequired: true,
          verificationReason: reason,
          providerStatus: result?.providerStatus || null,
          providerReportedAmountMinor: result?.amountMinor,
          providerRequestedAmountMinor: result?.requestedAmountMinor,
          providerFeeMinor: result?.feeMinor,
          providerAmountMatchMode: result?.amountMatchMode || null,
        });
      }

      if (refundLookupRequired) {
        if (!hasCompleteRefundHistoryWindow(payment.createdAt, now)) {
          return refundLookupUnavailable("refund_history_coverage_unavailable");
        }
        if (!Number.isSafeInteger(result.transactionId) || result.transactionId <= 0
          || typeof provider.listRefundsForTransaction !== "function") {
          return refundLookupUnavailable();
        }
        try {
          refundCheck = await provider.listRefundsForTransaction({
            transactionId: result.transactionId,
            // Compare a refund with the amount Paystack actually charged,
            // which can include a customer-paid processing fee.
            expectedAmountMinor: Number.isSafeInteger(result.amountMinor)
              ? result.amountMinor : payment.amountMinor,
            expectedCurrency: payment.currency,
          });
          const providerRefundUpdatedAtMs = typeof refundCheck?.refundProviderUpdatedAt === "string"
            ? Date.parse(refundCheck.refundProviderUpdatedAt) : Number.NaN;
          const transactionAmountMinor = Number.isSafeInteger(result.amountMinor)
            ? result.amountMinor : payment.amountMinor;
          if (!refundCheck || !["none", "failed", "pending", "processing", "needs_attention",
            "processed", "partially_refunded"].includes(refundCheck.status)
            || refundCheck.domain !== "test" || refundCheck.currency !== payment.currency
            || refundCheck.transactionId !== result.transactionId
            || refundCheck.transactionAmountMinor !== transactionAmountMinor
            || !Array.isArray(refundCheck.refunds)
            || refundCheck.refunds.length !== refundCheck.refundCount
            || refundCheck.refunds.length > 200
            || !Number.isSafeInteger(refundCheck.refundAmountMinor)
            || refundCheck.refundAmountMinor < 0
            || refundCheck.refundAmountMinor > transactionAmountMinor
            || (refundCheck.status === "none" && (refundCheck.refundAmountMinor !== 0 || refundCheck.refunds.length !== 0))
            || (refundCheck.status !== "none" && (refundCheck.refunds.length === 0 || !Number.isFinite(providerRefundUpdatedAtMs)))) {
            return refundLookupUnavailable("refund_observation_version_unavailable");
          }
        } catch {
          return refundLookupUnavailable();
        }
      }
      if (requireRefundObservation === true && refundCheck?.status === "none") {
        // A refund webhook must not be completed from a stale locally stored
        // refund status when the current provider lookup has no matching record.
        const current = await currentPaymentResult(reference, payment.ownerUid);
        return Object.freeze({ ...current, refundObservationStatus: "none" });
      }
      if (refundCheck && refundCheck.status !== "none") {
        if (typeof paymentStore.markRefundStatus !== "function") {
          return Object.freeze({ reference, status: "pending", credited: false,
            verificationReason: "refund_status_storage_unavailable",
            refundStatus: refundCheck.status, refundAmountMinor: refundCheck.refundAmountMinor });
        }
        const storedRefund = await paymentStore.markRefundStatus(reference, payment.ownerUid, refundCheck);
        const effectiveRefundStatus = storedRefund?.refundStatus;
        if (!["failed", "pending", "processing", "needs_attention", "processed", "partially_refunded"].includes(effectiveRefundStatus)) {
          return refundLookupUnavailable("refund_status_storage_unavailable");
        }
        if (["pending", "processing", "needs_attention", "processed", "partially_refunded"].includes(effectiveRefundStatus)) {
          return currentPaymentResult(reference, payment.ownerUid);
        }
      }
      if (result.status === "reversed") {
        return Object.freeze({ reference, status: "reversal_review", credited: false,
          verificationReason: "transaction_reversed", providerStatus: result.providerStatus || "reversed" });
      }
      // A credited journal is final. After checking for refunds/reversals, return
      // its saved result instead of asking the ledger to post the same entry again.
      if (payment.status === "credited") {
        return currentPaymentResult(reference, payment.ownerUid);
      }
      const amountMatches = result.amountMatches === true
        || (result.amountMatches == null && result.amountMinor === payment.amountMinor);
      const identityMatches = result.reference === payment.reference
        && result.domain === "test"
        && amountMatches && result.currency === payment.currency;
      const verificationDiagnostics = {
        reason: result.reason || (!amountMatches ? "amount_mismatch" : null),
        reportedAmountMinor: result.amountMinor,
        requestedAmountMinor: result.requestedAmountMinor,
        feeMinor: result.feeMinor,
        amountMatchMode: result.amountMatchMode,
        domain: result.domain,
      };
      if (!identityMatches) {
        if (typeof paymentStore.markPending === "function") {
          try {
            await paymentStore.markPending(reference, payment.ownerUid, result.providerStatus, verificationDiagnostics);
          } catch (error) {
            if (error?.code !== "PAYMENT_STATE_CONFLICT") throw error;
            return currentPaymentResult(reference, payment.ownerUid);
          }
        }
        const current = await currentPaymentResult(reference, payment.ownerUid);
        return Object.freeze({
          ...current,
          verificationReason: result.reason || (!amountMatches ? "amount_mismatch" : "provider_verification_incomplete"),
          providerReportedAmountMinor: result.amountMinor,
          providerRequestedAmountMinor: result.requestedAmountMinor,
          providerFeeMinor: result.feeMinor,
          providerAmountMatchMode: result.amountMatchMode || "mismatch",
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
          await paymentStore.markPending(reference, payment.ownerUid, result.providerStatus, {
            ...verificationDiagnostics,
            reason: result.reason || "provider_status_pending",
          });
        } catch (error) {
          if (error?.code !== "PAYMENT_STATE_CONFLICT") throw error;
          return currentPaymentResult(reference, payment.ownerUid);
        }
        return currentPaymentResult(reference, payment.ownerUid);
      }

      if (result.verified !== true || !["successful", "success"].includes(result.status)) {
        const current = await currentPaymentResult(reference, payment.ownerUid);
        return Object.freeze({
          ...current,
          status: current.status === "credited" ? "credited" : "pending",
          credited: current.status === "credited",
          verificationReason: result.reason || "provider_verification_incomplete",
          providerReportedAmountMinor: result.amountMinor,
          providerRequestedAmountMinor: result.requestedAmountMinor,
          providerFeeMinor: result.feeMinor,
          providerAmountMatchMode: result.amountMatchMode || null,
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
        ...(refundCheck && refundCheck.status !== "none" ? {
          refundStatus: refundCheck.status,
          refundAmountMinor: refundCheck.refundAmountMinor,
        } : {}),
      });
    },
  });
}

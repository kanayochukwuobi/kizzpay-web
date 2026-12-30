import { createHash } from "node:crypto";

function paymentDocumentId(reference) {
  if (typeof reference !== "string" || !/^kizzpay_[a-f0-9]{32}$/.test(reference)) {
    throw new TypeError("A valid payment reference is required.");
  }
  return createHash("sha256").update(reference).digest("hex");
}

function idempotencyDocumentId(ownerUid, idempotencyKey) {
  if (typeof ownerUid !== "string" || !ownerUid.trim()
    || typeof idempotencyKey !== "string" || !/^[A-Za-z0-9_-]{20,128}$/.test(idempotencyKey)) {
    throw new TypeError("A valid owner and wallet funding idempotency key are required.");
  }
  return createHash("sha256").update(ownerUid.trim() + "\0" + idempotencyKey).digest("hex");
}

function idempotencyError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function validatePaymentRecord(record) {
  if (!record || typeof record !== "object" || Array.isArray(record)) {
    throw new TypeError("A payment record is required.");
  }
  if (typeof record.ownerUid !== "string" || !record.ownerUid.trim()) {
    throw new TypeError("A payment owner is required.");
  }
  if (typeof record.reference !== "string" || !/^kizzpay_[a-f0-9]{32}$/.test(record.reference)) {
    throw new TypeError("A valid payment reference is required.");
  }
  if (!Number.isSafeInteger(record.amountMinor) || record.amountMinor <= 0) {
    throw new TypeError("A positive integer payment amount is required.");
  }
  if (record.currency !== "NGN" || record.status !== "pending"
    || typeof record.createdAt !== "string" || !Number.isFinite(Date.parse(record.createdAt))) {
    throw new TypeError("The pending NGN payment record is invalid.");
  }
}

/**
 * Trusted backend-only Firestore payment store.
 * Provider-terminal statuses are observations, not irreversible outcomes.
 * A later provider-pending result can reopen an attempt, and a later verified
 * success can recover it through atomic ledger settlement. Credited is final.
 * Client Firestore rules must deny all client access to payments.
 */
export function createFirestorePaymentStore({ db, serverTimestamp }) {
  if (!db || typeof db.collection !== "function" || typeof db.runTransaction !== "function") {
    throw new TypeError("A valid Firestore Admin database instance is required.");
  }
  if (typeof serverTimestamp !== "function") {
    throw new TypeError("A server timestamp factory is required.");
  }

  const collection = db.collection("walletPayments");
  const requestCollection = db.collection("walletFundingRequests");

  return Object.freeze({
    async create(record) {
      validatePaymentRecord(record);
      const ref = collection.doc(paymentDocumentId(record.reference));
      await ref.create({
        ...record,
        ownerUid: record.ownerUid.trim(),
        createdAt: record.createdAt,
        updatedAt: serverTimestamp(),
        ledgerId: null,
      });
      return Object.freeze({ ...record });
    },

    async reserveInitialization(record, idempotencyKey) {
      validatePaymentRecord(record);
      const requestId = idempotencyDocumentId(record.ownerUid, idempotencyKey);
      const requestRef = requestCollection.doc(requestId);
      const paymentRef = collection.doc(paymentDocumentId(record.reference));

      // Concurrent requests with the same key can both initially read a missing
      // reservation. If another transaction wins the create race, re-read the
      // winning reservation instead of returning a duplicate-create error.
      for (let collisionAttempt = 0; collisionAttempt < 2; collisionAttempt += 1) {
        try {
          return await db.runTransaction(async (transaction) => {
            const requestSnapshot = await transaction.get(requestRef);
            if (requestSnapshot.exists) {
              const request = requestSnapshot.data();
              if (request.ownerUid !== record.ownerUid.trim()) {
                throw idempotencyError("Payment request could not be recovered.", "PAYMENT_INITIALIZATION_CONFLICT");
              }
              if (request.amountMinor !== record.amountMinor || request.currency !== record.currency) {
                throw idempotencyError("This request key was already used for a different amount.", "IDEMPOTENCY_KEY_REUSED");
              }
              const existingPaymentRef = collection.doc(paymentDocumentId(request.reference));
              const existingPaymentSnapshot = await transaction.get(existingPaymentRef);
              if (!existingPaymentSnapshot.exists) {
                throw idempotencyError("The original funding request record is unavailable.", "PAYMENT_INITIALIZATION_CONFLICT");
              }
              return Object.freeze({
                created: false,
                payment: Object.freeze({ ...existingPaymentSnapshot.data() }),
              });
            }

            const paymentData = {
              ...record,
              ownerUid: record.ownerUid.trim(),
              idempotencyRequestId: requestId,
              initializationStatus: "initializing",
              createdAt: record.createdAt,
              updatedAt: serverTimestamp(),
              ledgerId: null,
            };
            transaction.create(requestRef, {
              ownerUid: record.ownerUid.trim(),
              reference: record.reference,
              amountMinor: record.amountMinor,
              currency: record.currency,
              status: "initializing",
              createdAt: record.createdAt,
              updatedAt: serverTimestamp(),
            });
            transaction.create(paymentRef, paymentData);
            return Object.freeze({ created: true, payment: Object.freeze({ ...paymentData }) });
          });
        } catch (error) {
          const alreadyExists = error?.code === 6 || error?.code === "6" || error?.code === "already-exists";
          if (!alreadyExists || collisionAttempt === 1) throw error;
        }
      }
      throw idempotencyError("Payment request could not be reserved.", "PAYMENT_INITIALIZATION_CONFLICT");
    },

    async markInitializationReady(reference, ownerUid, checkout) {
      if (typeof ownerUid !== "string" || !ownerUid.trim() || !checkout
        || !((checkout.authorizationUrl === null && checkout.accessCode === null)
          || (typeof checkout.authorizationUrl === "string"
            && typeof checkout.accessCode === "string" && checkout.accessCode.trim()))) {
        throw new TypeError("A valid owner and initialized checkout session are required.");
      }
      let checkoutUrl = null;
      if (typeof checkout.authorizationUrl === "string") {
        try {
          checkoutUrl = new URL(checkout.authorizationUrl);
        } catch {
          throw new TypeError("A valid checkout URL is required.");
        }
        if (checkoutUrl.protocol !== "https:" || checkoutUrl.hostname !== "checkout.paystack.com"
          || checkoutUrl.username || checkoutUrl.password) {
          throw new TypeError("The checkout URL is not an approved secure payment URL.");
        }
      }

      const paymentRef = collection.doc(paymentDocumentId(reference));
      return db.runTransaction(async (transaction) => {
        const paymentSnapshot = await transaction.get(paymentRef);
        if (!paymentSnapshot.exists || paymentSnapshot.data().ownerUid !== ownerUid.trim()) {
          throw idempotencyError("Payment was not found.", "PAYMENT_NOT_FOUND");
        }
        const payment = paymentSnapshot.data();
        if (payment.status !== "pending" || !payment.idempotencyRequestId) {
          throw idempotencyError("Payment initialization can no longer be completed.", "PAYMENT_STATE_CONFLICT");
        }
        const requestRef = requestCollection.doc(payment.idempotencyRequestId);
        const requestSnapshot = await transaction.get(requestRef);
        if (!requestSnapshot.exists || requestSnapshot.data().ownerUid !== ownerUid.trim()) {
          throw idempotencyError("The original funding request record is unavailable.", "PAYMENT_INITIALIZATION_CONFLICT");
        }
        const request = requestSnapshot.data();
        if (request.status === "ready") return Object.freeze({ status: "already_ready" });
        if (request.status !== "initializing") {
          throw idempotencyError("Payment initialization is already being reconciled.", "PAYMENT_STATE_CONFLICT");
        }
        transaction.update(paymentRef, {
          initializationStatus: "ready",
          checkoutAuthorizationUrl: checkoutUrl ? checkoutUrl.toString() : null,
          checkoutAccessCode: checkoutUrl ? checkout.accessCode.trim() : null,
          initializationCompletedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        transaction.update(requestRef, { status: "ready", updatedAt: serverTimestamp() });
        return Object.freeze({ status: "ready" });
      });
    },

    async markInitializationUncertain(reference, ownerUid) {
      if (typeof ownerUid !== "string" || !ownerUid.trim()) {
        throw new TypeError("A payment owner is required.");
      }
      const paymentRef = collection.doc(paymentDocumentId(reference));
      return db.runTransaction(async (transaction) => {
        const paymentSnapshot = await transaction.get(paymentRef);
        if (!paymentSnapshot.exists || paymentSnapshot.data().ownerUid !== ownerUid.trim()) {
          throw idempotencyError("Payment was not found.", "PAYMENT_NOT_FOUND");
        }
        const payment = paymentSnapshot.data();
        if (!payment.idempotencyRequestId) {
          throw idempotencyError("The original funding request record is unavailable.", "PAYMENT_INITIALIZATION_CONFLICT");
        }
        if (payment.status !== "pending") {
          return Object.freeze({ status: "already_resolved", paymentStatus: payment.status });
        }
        const requestRef = requestCollection.doc(payment.idempotencyRequestId);
        const requestSnapshot = await transaction.get(requestRef);
        if (!requestSnapshot.exists || requestSnapshot.data().ownerUid !== ownerUid.trim()) {
          throw idempotencyError("The original funding request record is unavailable.", "PAYMENT_INITIALIZATION_CONFLICT");
        }
        if (requestSnapshot.data().status !== "initializing") {
          return Object.freeze({ status: "already_resolved" });
        }
        transaction.update(paymentRef, { initializationStatus: "uncertain", updatedAt: serverTimestamp() });
        transaction.update(requestRef, { status: "uncertain", updatedAt: serverTimestamp() });
        return Object.freeze({ status: "uncertain" });
      });
    },


    async get(reference) {
      const ref = collection.doc(paymentDocumentId(reference));
      const snapshot = await ref.get();
      if (!snapshot.exists) return null;
      return Object.freeze({ ...snapshot.data() });
    },

    async listForOwner(ownerUid, limit = 50) {
      if (typeof ownerUid !== "string" || !ownerUid.trim()) {
        throw new TypeError("A payment owner is required.");
      }
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
        throw new TypeError("Payment history limit must be between 1 and 100.");
      }
      const snapshot = await collection
        .where("ownerUid", "==", ownerUid.trim())
        .orderBy("createdAt", "desc")
        .limit(limit)
        .get();
      return Object.freeze(snapshot.docs
        .map((document) => Object.freeze({ ...document.data() })));
    },

    async markInitializationFailed(reference, ownerUid) {
      if (typeof ownerUid !== "string" || !ownerUid.trim()) {
        throw new TypeError("A payment owner is required.");
      }
      const ref = collection.doc(paymentDocumentId(reference));
      return db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        if (!snapshot.exists || snapshot.data().ownerUid !== ownerUid.trim()) {
          const error = new Error("Payment was not found.");
          error.code = "PAYMENT_NOT_FOUND";
          throw error;
        }
        const payment = snapshot.data();
        if (payment.status === "initialization_failed") {
          return Object.freeze({ status: "already_failed" });
        }
        if (payment.status !== "pending") {
          const error = new Error("Payment cannot be marked as initialization-failed from its current state.");
          error.code = "PAYMENT_STATE_CONFLICT";
          throw error;
        }
        transaction.update(ref, {
          status: "initialization_failed",
          initializationFailedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        return Object.freeze({ status: "initialization_failed" });
      });
    },

    async markCheckoutAbandoned(reference, ownerUid) {
      if (typeof ownerUid !== "string" || !ownerUid.trim()) {
        throw new TypeError("A payment owner is required.");
      }
      const ref = collection.doc(paymentDocumentId(reference));
      return db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        if (!snapshot.exists || snapshot.data().ownerUid !== ownerUid.trim()) {
          throw idempotencyError("Payment was not found.", "PAYMENT_NOT_FOUND");
        }
        const payment = snapshot.data();
        if (payment.status === "credited") {
          return Object.freeze({ status: "already_credited", paymentStatus: "credited" });
        }
        if (["refunded", "partially_refunded"].includes(payment.status)) {
          return Object.freeze({ status: "already_resolved", paymentStatus: payment.status });
        }
        if (payment.customerCheckoutState === "abandoned") {
          return Object.freeze({ status: "already_abandoned", paymentStatus: payment.status });
        }
        transaction.update(ref, {
          customerCheckoutState: "abandoned",
          customerCheckoutAbandonedAt: serverTimestamp(),
          checkoutAuthorizationUrl: null,
          checkoutAccessCode: null,
          updatedAt: serverTimestamp(),
        });
        return Object.freeze({ status: "abandoned", paymentStatus: payment.status });
      });
    },

    async markProviderStatus(reference, ownerUid, status, providerStatus) {
      if (typeof ownerUid !== "string" || !ownerUid.trim()) {
        throw new TypeError("A payment owner is required.");
      }
      if (!["failed", "abandoned", "cancelled"].includes(status)) {
        throw new TypeError("A terminal provider payment status is required.");
      }
      const ref = collection.doc(paymentDocumentId(reference));
      return db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        if (!snapshot.exists || snapshot.data().ownerUid !== ownerUid.trim()) {
          const error = new Error("Payment was not found.");
          error.code = "PAYMENT_NOT_FOUND";
          throw error;
        }
        const payment = snapshot.data();
        if (payment.status === status) {
          return Object.freeze({ status: "already_updated", paymentStatus: status });
        }
        if (payment.status !== "pending") {
          const error = new Error("Payment cannot transition from its current state.");
          error.code = "PAYMENT_STATE_CONFLICT";
          throw error;
        }
        transaction.update(ref, {
          status,
          providerStatus: typeof providerStatus === "string" ? providerStatus.slice(0, 40) : null,
          checkoutAuthorizationUrl: null,
          checkoutAccessCode: null,
          resolvedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        return Object.freeze({ status, paymentStatus: status });
      });
    },

    async markPending(reference, ownerUid, providerStatus, diagnostics = {}) {
      if (typeof ownerUid !== "string" || !ownerUid.trim()) {
        throw new TypeError("A payment owner is required.");
      }
      const ref = collection.doc(paymentDocumentId(reference));
      return db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        if (!snapshot.exists || snapshot.data().ownerUid !== ownerUid.trim()) {
          const error = new Error("Payment was not found.");
          error.code = "PAYMENT_NOT_FOUND";
          throw error;
        }
        const payment = snapshot.data();
        if (payment.status === "credited") {
          const error = new Error("A credited payment cannot be reopened.");
          error.code = "PAYMENT_STATE_CONFLICT";
          throw error;
        }
        if (payment.status !== "pending"
          && !["failed", "abandoned", "cancelled", "initialization_failed"].includes(payment.status)) {
          const error = new Error("Payment cannot be reopened from its current state.");
          error.code = "PAYMENT_STATE_CONFLICT";
          throw error;
        }
        const safeDiagnostics = diagnostics && typeof diagnostics === "object" ? diagnostics : {};
        const patch = {
          providerStatus: typeof providerStatus === "string" ? providerStatus.slice(0, 40) : "unknown",
          providerVerificationReason: typeof safeDiagnostics.reason === "string"
            && /^[a-z][a-z0-9_]{0,79}$/.test(safeDiagnostics.reason) ? safeDiagnostics.reason : null,
          providerReportedAmountMinor: Number.isSafeInteger(safeDiagnostics.reportedAmountMinor)
            && safeDiagnostics.reportedAmountMinor >= 0 ? safeDiagnostics.reportedAmountMinor : null,
          providerRequestedAmountMinor: Number.isSafeInteger(safeDiagnostics.requestedAmountMinor)
            && safeDiagnostics.requestedAmountMinor >= 0 ? safeDiagnostics.requestedAmountMinor : null,
          providerFeeMinor: Number.isSafeInteger(safeDiagnostics.feeMinor)
            && safeDiagnostics.feeMinor >= 0 ? safeDiagnostics.feeMinor : null,
          providerAmountMatchMode: ["exact_amount", "customer_paid_fee", "mismatch"].includes(safeDiagnostics.amountMatchMode)
            ? safeDiagnostics.amountMatchMode : "unknown",
          providerDomain: safeDiagnostics.domain === "test" || safeDiagnostics.domain === "live" ? safeDiagnostics.domain : null,
          providerVerifiedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        if (payment.status !== "pending") {
          patch.status = "pending";
          patch.checkoutAuthorizationUrl = null;
          patch.checkoutAccessCode = null;
          patch.resolvedAt = null;
        }
        transaction.update(ref, patch);
        return Object.freeze({
          status: payment.status === "pending" ? "already_pending" : "pending",
          paymentStatus: "pending",
        });
      });
    },

    async markRefundStatus(reference, ownerUid, refund) {
      if (typeof ownerUid !== "string" || !ownerUid.trim() || !refund || typeof refund !== "object") {
        throw new TypeError("A valid payment owner and refund status are required.");
      }
      const allowedStatuses = new Set(["pending", "processing", "needs_attention", "failed", "processed", "partially_refunded"]);
      if (!allowedStatuses.has(refund.status) || refund.domain !== "test" || refund.currency !== "NGN"
        || !Number.isSafeInteger(refund.refundAmountMinor) || refund.refundAmountMinor < 0) {
        throw new TypeError("The Test Mode refund details are invalid.");
      }
      if (refund.refundReference !== null && refund.refundReference !== undefined
        && (typeof refund.refundReference !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(refund.refundReference))) {
        throw new TypeError("The refund reference is invalid.");
      }
      const providerUpdatedAtMs = typeof refund.refundProviderUpdatedAt === "string"
        ? Date.parse(refund.refundProviderUpdatedAt) : Number.NaN;
      if (!Number.isFinite(providerUpdatedAtMs)) {
        throw new TypeError("A valid provider refund update timestamp is required.");
      }
      const providerUpdatedAt = new Date(providerUpdatedAtMs).toISOString();
      const ref = collection.doc(paymentDocumentId(reference));
      return db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        if (!snapshot.exists || snapshot.data().ownerUid !== ownerUid.trim()) {
          const error = new Error("Payment was not found.");
          error.code = "PAYMENT_NOT_FOUND";
          throw error;
        }
        const payment = snapshot.data();
        if (payment.refundProviderUpdatedAt !== null && payment.refundProviderUpdatedAt !== undefined) {
          const existingProviderUpdatedAtMs = typeof payment.refundProviderUpdatedAt === "string"
            ? Date.parse(payment.refundProviderUpdatedAt) : Number.NaN;
          if (!Number.isFinite(existingProviderUpdatedAtMs)) {
            const error = new Error("The saved refund observation version is invalid.");
            error.code = "PAYMENT_REFUND_VERSION_INVALID";
            throw error;
          }
          if (providerUpdatedAtMs <= existingProviderUpdatedAtMs) {
            return Object.freeze({ status: "unchanged", refundStatus: payment.refundStatus || null,
              staleObservation: providerUpdatedAtMs < existingProviderUpdatedAtMs });
          }
        }
        // A fully processed refund is terminal for the original transaction.
        // A partial refund is not: a later, newer refund attempt may be pending.
        if (payment.refundStatus === "processed" && refund.status !== "processed") {
          return Object.freeze({ status: "unchanged", refundStatus: payment.refundStatus });
        }
        const patch = {
          refundStatus: refund.status,
          refundAmountMinor: refund.refundAmountMinor,
          refundReference: refund.refundReference || null,
          refundProviderUpdatedAt: providerUpdatedAt,
          refundCurrency: "NGN",
          refundDomain: "test",
          refundUpdatedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        if (["processed", "partially_refunded"].includes(refund.status)) {
          if (payment.status === "credited") {
            patch.refundSettlementRequired = true;
          } else if (!["refunded", "partially_refunded"].includes(payment.status)) {
            patch.status = refund.status === "processed" ? "refunded" : "partially_refunded";
            patch.checkoutAuthorizationUrl = null;
            patch.checkoutAccessCode = null;
            patch.resolvedAt = serverTimestamp();
            patch.refundSettlementRequired = false;
          }
          patch.refundProcessedAt = serverTimestamp();
        }
        transaction.update(ref, patch);
        return Object.freeze({ status: "updated", paymentStatus: patch.status || payment.status, refundStatus: refund.status });
      });
    },

    async markCredited(reference, ownerUid, ledgerId) {
      if (typeof ownerUid !== "string" || !ownerUid.trim()
        || typeof ledgerId !== "string" || !ledgerId.trim()) {
        throw new TypeError("A payment owner and ledger ID are required.");
      }
      const ref = collection.doc(paymentDocumentId(reference));

      return db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        if (!snapshot.exists) {
          const error = new Error("Payment was not found.");
          error.code = "PAYMENT_NOT_FOUND";
          throw error;
        }

        const payment = snapshot.data();
        if (payment.ownerUid !== ownerUid.trim()) {
          const error = new Error("Payment was not found.");
          error.code = "PAYMENT_NOT_FOUND";
          throw error;
        }
        if (payment.status === "credited") {
          if (payment.ledgerId !== ledgerId) {
            const error = new Error("Payment is already linked to another ledger transaction.");
            error.code = "PAYMENT_LEDGER_CONFLICT";
            throw error;
          }
          return Object.freeze({ status: "already_credited", ledgerId });
        }
        if (payment.status !== "pending") {
          const error = new Error("Payment cannot be credited from its current state.");
          error.code = "PAYMENT_STATE_CONFLICT";
          throw error;
        }

        transaction.update(ref, {
          status: "credited",
          ledgerId,
          checkoutAuthorizationUrl: null,
          checkoutAccessCode: null,
          creditedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        return Object.freeze({ status: "credited", ledgerId });
      });
    },
  });
}

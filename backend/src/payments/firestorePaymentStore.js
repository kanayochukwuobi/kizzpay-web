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

function isAllowedLocalMockCheckoutUrl(url) {
  return url.protocol === "http:"
    && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    && url.port === "3000"
    && !url.username
    && !url.password
    && /^\/__test\/checkout\/kizzpay_[a-f0-9]{32}$/.test(url.pathname)
    && !url.search
    && !url.hash;
}

const REFUND_STATUSES = new Set(["pending", "processing", "needs_attention", "failed", "processed"]);
const MAX_REFUND_RECORDS_PER_PAYMENT = 200;
const REFUND_RECORD_FIELDS = new Set([
  "schemaVersion", "paymentId", "providerRefundId", "transactionId", "status",
  "amountMinor", "currency", "domain", "refundReference", "providerUpdatedAt", "observedAt",
]);

function refundDocumentId(paymentId, providerRefundId) {
  if (typeof paymentId !== "string" || !/^[a-f0-9]{64}$/.test(paymentId)
    || !Number.isSafeInteger(providerRefundId) || providerRefundId <= 0) {
    throw new TypeError("A valid payment ID and provider refund ID are required.");
  }
  return createHash("sha256").update(paymentId + "\0" + providerRefundId).digest("hex");
}

function refundVersion(record) {
  const updatedAt = typeof record?.providerUpdatedAt === "string"
    ? Date.parse(record.providerUpdatedAt) : Number.NaN;
  return Number.isFinite(updatedAt) ? updatedAt : null;
}

function sameRefundObservation(left, right) {
  return left.providerRefundId === right.providerRefundId
    && left.transactionId === right.transactionId
    && left.status === right.status
    && left.amountMinor === right.amountMinor
    && left.currency === right.currency
    && left.domain === right.domain
    && (left.refundReference || null) === (right.refundReference || null)
    && left.providerUpdatedAt === right.providerUpdatedAt;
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
export function createFirestorePaymentStore({ db, serverTimestamp, allowLocalCheckout = false }) {
  if (!db || typeof db.collection !== "function" || typeof db.runTransaction !== "function") {
    throw new TypeError("A valid Firestore Admin database instance is required.");
  }
  if (typeof serverTimestamp !== "function") {
    throw new TypeError("A server timestamp factory is required.");
  }

  const collection = db.collection("walletPayments");
  const refundCollection = db.collection("walletPaymentRefunds");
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
      if (typeof ownerUid !== "string" || !ownerUid.trim() || !checkout) {
        throw new TypeError("A valid owner and initialized checkout session are required.");
      }
      const hasNoCheckout = checkout.authorizationUrl === null && checkout.accessCode === null;
      const hasPaystackCheckout = typeof checkout.authorizationUrl === "string"
        && typeof checkout.accessCode === "string" && checkout.accessCode.trim().length > 0;
      const hasLocalMockCheckout = allowLocalCheckout === true
        && typeof checkout.authorizationUrl === "string"
        && checkout.accessCode === null;
      if (!hasNoCheckout && !hasPaystackCheckout && !hasLocalMockCheckout) {
        throw new TypeError("A valid owner and initialized checkout session are required.");
      }
      let checkoutUrl = null;
      if (typeof checkout.authorizationUrl === "string") {
        try {
          checkoutUrl = new URL(checkout.authorizationUrl);
        } catch {
          throw new TypeError("A valid checkout URL is required.");
        }
        const isPaystackCheckout = checkoutUrl.protocol === "https:"
          && checkoutUrl.hostname === "checkout.paystack.com"
          && !checkoutUrl.username
          && !checkoutUrl.password;
        const isLocalMockCheckout = allowLocalCheckout === true
          && checkout.accessCode === null
          && isAllowedLocalMockCheckoutUrl(checkoutUrl);
        if (!isPaystackCheckout && !isLocalMockCheckout) {
          throw new TypeError("The checkout URL is not an approved payment URL.");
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
        const normalInitialization = request.status === "initializing"
          && payment.initializationStatus === "initializing";
        const localMockRecovery = allowLocalCheckout === true
          && request.status === "uncertain"
          && payment.initializationStatus === "uncertain"
          && payment.customerCheckoutState !== "abandoned";
        if (!normalInitialization && !localMockRecovery) {
          throw idempotencyError("Payment initialization is already being reconciled.", "PAYMENT_STATE_CONFLICT");
        }
        transaction.update(paymentRef, {
          initializationStatus: "ready",
          checkoutAuthorizationUrl: checkoutUrl ? checkoutUrl.toString() : null,
          checkoutAccessCode: checkoutUrl && typeof checkout.accessCode === "string" ? checkout.accessCode.trim() : null,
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
        throw new TypeError("A valid payment owner and refund observation are required.");
      }
      if (!Number.isSafeInteger(refund.transactionId) || refund.transactionId <= 0
        || !Number.isSafeInteger(refund.transactionAmountMinor) || refund.transactionAmountMinor <= 0
        || !Array.isArray(refund.refunds) || refund.refunds.length < 1
        || refund.refunds.length > MAX_REFUND_RECORDS_PER_PAYMENT
        || refund.refundCount !== refund.refunds.length
        || refund.domain !== "test" || refund.currency !== "NGN") {
        throw new TypeError("The Test Mode per-refund observation is invalid.");
      }

      const seenIds = new Set();
      const normalizedRefunds = refund.refunds.map((item) => {
        if (!item || !Number.isSafeInteger(item.providerRefundId) || item.providerRefundId <= 0
          || seenIds.has(item.providerRefundId)
          || item.transactionId !== refund.transactionId
          || !REFUND_STATUSES.has(item.status)
          || !Number.isSafeInteger(item.amountMinor) || item.amountMinor <= 0
          || item.currency !== "NGN" || item.domain !== "test"
          || (item.refundReference !== null && item.refundReference !== undefined
            && (typeof item.refundReference !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(item.refundReference)))
          || refundVersion(item) === null) {
          throw new TypeError("A provider refund record is invalid or missing its update timestamp.");
        }
        seenIds.add(item.providerRefundId);
        return Object.freeze({
          providerRefundId: item.providerRefundId,
          transactionId: item.transactionId,
          status: item.status,
          amountMinor: item.amountMinor,
          currency: "NGN",
          domain: "test",
          refundReference: item.refundReference || null,
          providerUpdatedAt: new Date(refundVersion(item)).toISOString(),
        });
      });

      const paymentId = paymentDocumentId(reference);
      const paymentRef = collection.doc(paymentId);
      const refundRefs = normalizedRefunds.map((item) => ({
        item,
        ref: refundCollection.doc(refundDocumentId(paymentId, item.providerRefundId)),
      }));

      return db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(paymentRef);
        if (!snapshot.exists || snapshot.data().ownerUid !== ownerUid.trim()) {
          throw idempotencyError("Payment was not found.", "PAYMENT_NOT_FOUND");
        }
        const payment = snapshot.data();
        if (payment.currency !== "NGN" || payment.reference !== reference) {
          throw idempotencyError("The saved payment identity is invalid.", "PAYMENT_REFUND_IDENTITY_INVALID");
        }

        // Read the payment and every refund row before issuing any writes.
        const childSnapshots = [];
        for (const entry of refundRefs) childSnapshots.push(await transaction.get(entry.ref));

        if (payment.refundProviderIds !== undefined) {
          if (!Array.isArray(payment.refundProviderIds)
            || payment.refundProviderIds.some((id) => !Number.isSafeInteger(id) || id <= 0)
            || new Set(payment.refundProviderIds).size !== payment.refundProviderIds.length
            || payment.refundProviderIds.some((id) => !seenIds.has(id))) {
            throw idempotencyError("The provider refund history is incomplete or inconsistent.", "PAYMENT_REFUND_HISTORY_INCOMPLETE");
          }
        }

        const effectiveRefunds = [];
        const pendingWrites = [];
        let staleObservationCount = 0;
        for (let index = 0; index < refundRefs.length; index += 1) {
          const { item, ref } = refundRefs[index];
          const childSnapshot = childSnapshots[index];
          if (!childSnapshot.exists) {
            const record = {
              schemaVersion: 1,
              paymentId,
              providerRefundId: item.providerRefundId,
              transactionId: item.transactionId,
              status: item.status,
              amountMinor: item.amountMinor,
              currency: item.currency,
              domain: item.domain,
              refundReference: item.refundReference,
              providerUpdatedAt: item.providerUpdatedAt,
              observedAt: serverTimestamp(),
            };
            effectiveRefunds.push(record);
            pendingWrites.push({ kind: "create", ref, record });
            continue;
          }

          const saved = childSnapshot.data();
          if (!saved || Object.keys(saved).some((key) => !REFUND_RECORD_FIELDS.has(key))
            || saved.schemaVersion !== 1 || saved.paymentId !== paymentId
            || saved.providerRefundId !== item.providerRefundId
            || saved.transactionId !== refund.transactionId || !REFUND_STATUSES.has(saved.status)
            || !Number.isSafeInteger(saved.amountMinor) || saved.amountMinor <= 0
            || saved.currency !== "NGN" || saved.domain !== "test"
            || refundVersion(saved) === null
            || (saved.refundReference !== null && saved.refundReference !== undefined
              && (typeof saved.refundReference !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(saved.refundReference)))) {
            throw idempotencyError("A saved provider refund record is invalid.", "PAYMENT_REFUND_RECORD_INVALID");
          }

          const savedVersion = refundVersion(saved);
          const incomingVersion = refundVersion(item);
          if (incomingVersion < savedVersion) {
            staleObservationCount += 1;
            effectiveRefunds.push(saved);
            continue;
          }
          if (incomingVersion === savedVersion) {
            if (!sameRefundObservation(saved, item)) {
              throw idempotencyError("Conflicting refund states share the same provider timestamp.", "PAYMENT_REFUND_VERSION_CONFLICT");
            }
            effectiveRefunds.push(saved);
            continue;
          }
          // A processed refund is terminal for that provider refund ID.
          if (saved.status === "processed" && item.status !== "processed") {
            staleObservationCount += 1;
            effectiveRefunds.push(saved);
            continue;
          }

          const record = {
            schemaVersion: 1,
            paymentId,
            providerRefundId: item.providerRefundId,
            transactionId: item.transactionId,
            status: item.status,
            amountMinor: item.amountMinor,
            currency: item.currency,
            domain: item.domain,
            refundReference: item.refundReference,
            providerUpdatedAt: item.providerUpdatedAt,
            observedAt: serverTimestamp(),
          };
          effectiveRefunds.push(record);
          pendingWrites.push({ kind: "update", ref, record });
        }

        const sumAmounts = (items) => items.reduce((total, item) => total + item.amountMinor, 0);
        const processedAmountMinor = sumAmounts(effectiveRefunds.filter((item) => item.status === "processed"));
        const activeRefunds = effectiveRefunds
          .filter((item) => ["pending", "processing", "needs_attention"].includes(item.status));
        const activeAmountMinor = sumAmounts(activeRefunds);
        const refundAmountMinor = processedAmountMinor + activeAmountMinor;
        if (![processedAmountMinor, activeAmountMinor, refundAmountMinor].every(Number.isSafeInteger)
          || refundAmountMinor > refund.transactionAmountMinor) {
          throw idempotencyError("The combined provider refund amount exceeds the verified transaction.", "PAYMENT_REFUND_AMOUNT_INVALID");
        }

        const failedRefunds = effectiveRefunds.filter((item) => item.status === "failed");
        const latest = [...effectiveRefunds].sort((left, right) =>
          refundVersion(right) - refundVersion(left)
          || left.providerRefundId - right.providerRefundId)[0] || null;
        const refundStatus = activeRefunds.some((item) => item.status === "needs_attention") ? "needs_attention"
          : activeRefunds.some((item) => item.status === "processing") ? "processing"
            : activeRefunds.length ? "pending"
              : processedAmountMinor >= refund.transactionAmountMinor ? "processed"
                : processedAmountMinor > 0 ? "partially_refunded"
                  : failedRefunds.length ? "failed" : "none";

        for (const write of pendingWrites) {
          if (write.kind === "create") transaction.create(write.ref, write.record);
          else transaction.update(write.ref, write.record);
        }

        const patch = {
          refundStatus,
          refundAmountMinor,
          refundProcessedAmountMinor: processedAmountMinor,
          refundRecordCount: effectiveRefunds.length,
          refundProviderIds: effectiveRefunds.map((item) => item.providerRefundId).sort((a, b) => a - b),
          refundReference: latest?.refundReference || null,
          refundProviderUpdatedAt: latest?.providerUpdatedAt || null,
          refundCurrency: "NGN",
          refundDomain: "test",
          refundTransactionAmountMinor: refund.transactionAmountMinor,
          refundUpdatedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        if (payment.status === "credited" && processedAmountMinor > 0) {
          patch.refundSettlementRequired = true;
          patch.refundProcessedAt = serverTimestamp();
        } else if (payment.status !== "credited"
          && ["processed", "partially_refunded"].includes(refundStatus)
          && !["refunded", "partially_refunded"].includes(payment.status)) {
          patch.status = refundStatus === "processed" ? "refunded" : "partially_refunded";
          patch.checkoutAuthorizationUrl = null;
          patch.checkoutAccessCode = null;
          patch.resolvedAt = serverTimestamp();
          patch.refundSettlementRequired = false;
          patch.refundProcessedAt = serverTimestamp();
        }
        transaction.update(paymentRef, patch);
        return Object.freeze({
          status: pendingWrites.length ? "updated" : "unchanged",
          paymentStatus: patch.status || payment.status,
          refundStatus,
          refundAmountMinor,
          refundProcessedAmountMinor: processedAmountMinor,
          refundRecordCount: effectiveRefunds.length,
          staleObservationCount,
        });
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

import { createHash } from "node:crypto";

function eventDocumentId(rawBody) {
  if (!Buffer.isBuffer(rawBody) || rawBody.length < 1 || rawBody.length > 256 * 1024) {
    throw new TypeError("A valid bounded webhook body is required.");
  }
  return createHash("sha256").update(rawBody).digest("hex");
}

function safeEventId(value) {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

function safeLeaseToken(value) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{20,128}$/.test(value);
}

/**
 * Durable, backend-only Paystack webhook inbox.
 *
 * nextAttemptAt doubles as the lease expiry while a worker owns an event.
 * Keeping an event pending until it is completed means an interrupted worker
 * can be recovered by another process after its lease expires.
 */
export function createFirestorePaystackWebhookEventStore({
  db,
  serverTimestamp,
  now = () => Date.now(),
}) {
  if (!db || typeof db.collection !== "function" || typeof db.runTransaction !== "function") {
    throw new TypeError("A valid Firestore Admin database instance is required.");
  }
  if (typeof serverTimestamp !== "function" || typeof now !== "function") {
    throw new TypeError("Webhook event timestamp functions are required.");
  }

  const collection = db.collection("paystackWebhookEvents");
  const clock = () => {
    const value = now();
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new TypeError("The webhook event clock must return a valid millisecond timestamp.");
    }
    return value;
  };

  return Object.freeze({
    async enqueue({ rawBody, eventType, reference }) {
      const supportedCharge = eventType === "charge.success"
        && typeof reference === "string" && /^kizzpay_[a-f0-9]{32}$/.test(reference);
      const supportedRefund = ["refund.pending", "refund.processing", "refund.needs-attention", "refund.failed", "refund.processed"].includes(eventType)
        && typeof reference === "string" && /^kizzpay_[a-f0-9]{32}$/.test(reference);
      const supportedTransfer = ["transfer.success", "transfer.failed", "transfer.reversed"].includes(eventType)
        && typeof reference === "string" && /^kizzpay_wd_[a-f0-9]{32}$/.test(reference);
      if (!supportedCharge && !supportedRefund && !supportedTransfer) {
        throw new TypeError("A supported Paystack event and valid reference are required.");
      }
      const eventId = eventDocumentId(rawBody);
      const ref = collection.doc(eventId);
      return db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        if (snapshot.exists) {
          const existing = snapshot.data();
          // A later signed delivery can revive a dead-letter event, but never
          // reopens an already completed event or disrupts an active lease.
          if (existing.status === "failed") {
            const receivedAt = clock();
            transaction.update(ref, {
              status: "pending",
              attemptCount: 0,
              nextAttemptAt: receivedAt,
              leaseToken: null,
              lastErrorCode: null,
              requeuedAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
            return Object.freeze({ created: false, requeued: true, eventId, status: "pending" });
          }
          return Object.freeze({ created: false, requeued: false, eventId, status: existing.status });
        }
        const receivedAt = clock();
        transaction.create(ref, {
          eventId,
          eventType,
          reference,
          status: "pending",
          attemptCount: 0,
          nextAttemptAt: receivedAt,
          leaseToken: null,
          lastErrorCode: null,
          receivedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        return Object.freeze({ created: true, requeued: false, eventId, status: "pending" });
      });
    },

    async listDue(limit = 10) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
        throw new TypeError("Webhook event batch size must be between 1 and 100.");
      }
      const snapshot = await collection
        .where("status", "==", "pending")
        .where("nextAttemptAt", "<=", clock())
        .orderBy("nextAttemptAt", "asc")
        .limit(limit)
        .get();
      return Object.freeze(snapshot.docs.map((document) =>
        Object.freeze({ id: document.id, ...document.data() })));
    },

    async claim(eventId, leaseToken, leaseMs = 60_000) {
      if (!safeEventId(eventId) || !safeLeaseToken(leaseToken)
        || !Number.isInteger(leaseMs) || leaseMs < 10_000 || leaseMs > 300_000) {
        throw new TypeError("A valid webhook event lease is required.");
      }
      const ref = collection.doc(eventId);
      return db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        if (!snapshot.exists) return Object.freeze({ claimed: false, reason: "missing" });
        const event = snapshot.data();
        const currentTime = clock();
        if (event.status !== "pending" || !Number.isSafeInteger(event.nextAttemptAt)
          || event.nextAttemptAt > currentTime) {
          return Object.freeze({ claimed: false, reason: "not_due" });
        }
        const attemptCount = (Number.isSafeInteger(event.attemptCount) ? event.attemptCount : 0) + 1;
        transaction.update(ref, {
          attemptCount,
          leaseToken,
          nextAttemptAt: currentTime + leaseMs,
          lastAttemptAt: currentTime,
          updatedAt: serverTimestamp(),
        });
        return Object.freeze({
          claimed: true,
          event: Object.freeze({ id: eventId, ...event, attemptCount, leaseToken }),
        });
      });
    },

    async complete(eventId, leaseToken, outcome = "credited") {
      if (!safeEventId(eventId) || !safeLeaseToken(leaseToken)
        || !["credited", "ignored_missing_payment", "refund_status_recorded", "withdrawal_successful", "withdrawal_failed",
          "withdrawal_reversed", "withdrawal_reversal_review_required", "ignored_missing_withdrawal"].includes(outcome)) {
        throw new TypeError("A valid webhook completion is required.");
      }
      const ref = collection.doc(eventId);
      return db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        if (!snapshot.exists) return Object.freeze({ status: "missing" });
        const event = snapshot.data();
        if (event.status === "completed") return Object.freeze({ status: "already_completed" });
        if (event.status !== "pending" || event.leaseToken !== leaseToken) {
          return Object.freeze({ status: "stale_lease" });
        }
        transaction.update(ref, {
          status: "completed",
          outcome,
          leaseToken: null,
          nextAttemptAt: null,
          completedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        return Object.freeze({ status: "completed" });
      });
    },

    async reschedule(eventId, leaseToken, {
      delayMs,
      maxAttempts = 12,
      errorCode = "WEBHOOK_PROCESSING_FAILED",
    } = {}) {
      if (!safeEventId(eventId) || !safeLeaseToken(leaseToken)
        || !Number.isInteger(delayMs) || delayMs < 0 || delayMs > 7_200_000
        || !Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 100
        || typeof errorCode !== "string" || !/^[A-Z0-9_]{1,80}$/.test(errorCode)) {
        throw new TypeError("A valid webhook retry schedule is required.");
      }
      const ref = collection.doc(eventId);
      return db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        if (!snapshot.exists) return Object.freeze({ status: "missing" });
        const event = snapshot.data();
        if (event.status !== "pending" || event.leaseToken !== leaseToken) {
          return Object.freeze({ status: "stale_lease" });
        }
        const failed = event.attemptCount >= maxAttempts;
        transaction.update(ref, {
          status: failed ? "failed" : "pending",
          leaseToken: null,
          nextAttemptAt: failed ? null : clock() + delayMs,
          lastErrorCode: errorCode,
          ...(failed ? { failedAt: serverTimestamp() } : {}),
          updatedAt: serverTimestamp(),
        });
        return Object.freeze({ status: failed ? "failed" : "scheduled" });
      });
    },
  });
}

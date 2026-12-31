import { randomUUID } from "node:crypto";

const DEFAULTS = Object.freeze({
  pollIntervalMs: 5_000,
  batchSize: 10,
  leaseMs: 60_000,
  maxAttempts: 12,
  baseDelayMs: 30_000,
  maxDelayMs: 1_800_000,
});

function retryDelay(attemptCount, baseDelayMs, maxDelayMs) {
  return Math.min(baseDelayMs * (2 ** Math.max(0, attemptCount - 1)), maxDelayMs);
}

function safeErrorCode(error) {
  const code = error?.code;
  if (typeof code === "string" && /^[A-Z0-9_]{1,80}$/.test(code)) return code;

  const grpcCode = typeof code === "number" && Number.isInteger(code)
    ? String(code)
    : typeof code === "string" && /^\d{1,2}$/.test(code) ? code : null;
  if (grpcCode !== null) return `GRPC_${grpcCode}`;

  const normalized = typeof code === "string" ? code.toLowerCase().replaceAll("_", "-") : "";
  const knownCodes = {
    "failed-precondition": "FAILED_PRECONDITION",
    "permission-denied": "PERMISSION_DENIED",
    unavailable: "UNAVAILABLE",
    "deadline-exceeded": "DEADLINE_EXCEEDED",
    "not-found": "NOT_FOUND",
    "already-exists": "ALREADY_EXISTS",
    "resource-exhausted": "RESOURCE_EXHAUSTED",
    unauthenticated: "UNAUTHENTICATED",
    "invalid-argument": "INVALID_ARGUMENT",
  };
  return knownCodes[normalized] || "WEBHOOK_PROCESSING_FAILED";
}

function safeErrorMessage(error) {
  if (typeof error?.message !== "string") return "No diagnostic message was provided.";
  return error.message
    .replace(/(?:sk|rk)_(?:test|live)_[A-Za-z0-9]+/g, "[redacted]")
    .replace(/whsec_[A-Za-z0-9]+/g, "[redacted]")
    .replace(/Bearer\s+[^\s,;]+/gi, "Bearer [redacted]")
    .replace(/https?:\/\/[^\s]+/g, "[url]")
    .replace(/[\r\n\t]+/g, " ")
    .slice(0, 240);
}

/**
 * Processes durable webhook inbox records. Firestore leases permit several
 * backend instances to poll safely; ledger settlement remains independently
 * idempotent if a worker loses its lease while a provider request is in flight.
 */
export function createPaystackWebhookWorker({
  eventStore,
  paymentStore,
  fundingService,
  withdrawalService,
  pollIntervalMs = DEFAULTS.pollIntervalMs,
  batchSize = DEFAULTS.batchSize,
  leaseMs = DEFAULTS.leaseMs,
  maxAttempts = DEFAULTS.maxAttempts,
  baseDelayMs = DEFAULTS.baseDelayMs,
  maxDelayMs = DEFAULTS.maxDelayMs,
  logger = console,
}) {
  if (!eventStore || typeof eventStore.listDue !== "function"
    || typeof eventStore.claim !== "function" || typeof eventStore.complete !== "function"
    || typeof eventStore.reschedule !== "function") {
    throw new TypeError("A durable webhook event store is required.");
  }
  if (!paymentStore || typeof paymentStore.get !== "function"
    || !fundingService || typeof fundingService.verify !== "function") {
    throw new TypeError("Trusted payment lookup and verification services are required.");
  }
  if (!Number.isInteger(pollIntervalMs) || pollIntervalMs < 250 || pollIntervalMs > 60_000
    || !Number.isInteger(batchSize) || batchSize < 1 || batchSize > 100
    || !Number.isInteger(leaseMs) || leaseMs < 10_000 || leaseMs > 300_000
    || !Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 100
    || !Number.isInteger(baseDelayMs) || baseDelayMs < 1_000
    || !Number.isInteger(maxDelayMs) || maxDelayMs < baseDelayMs) {
    throw new TypeError("Webhook worker configuration is invalid.");
  }

  async function processOne(candidate) {
    const leaseToken = randomUUID();
    const claim = await eventStore.claim(candidate.id, leaseToken, leaseMs);
    if (!claim?.claimed) return "skipped";

    const event = claim.event;
    try {
      if (typeof event.eventType === "string" && event.eventType.startsWith("transfer.")) {
        if (!withdrawalService || typeof withdrawalService.reconcileTransferWebhook !== "function") {
          throw Object.assign(new Error("Withdrawal webhook reconciliation is unavailable."), {
            code: "WITHDRAWAL_RECONCILIATION_UNAVAILABLE",
          });
        }
        const result = await withdrawalService.reconcileTransferWebhook({
          reference: event.reference,
          eventType: event.eventType,
          eventId: event.id,
        });
        if (!result?.found) {
          await eventStore.complete(event.id, leaseToken, "ignored_missing_withdrawal");
          return "ignored";
        }
        if (result.status === "reversal_review_required") {
          await eventStore.complete(event.id, leaseToken, "withdrawal_reversal_review_required");
          return "completed";
        }
        if (["successful", "failed", "reversed"].includes(result.status)) {
          await eventStore.complete(event.id, leaseToken, "withdrawal_" + result.status);
          return "completed";
        }
        const retry = await eventStore.reschedule(event.id, leaseToken, {
          delayMs: retryDelay(event.attemptCount, baseDelayMs, maxDelayMs),
          maxAttempts,
          errorCode: "WITHDRAWAL_PENDING",
        });
        return retry.status === "failed" ? "failed" : "rescheduled";
      }

      const payment = await paymentStore.get(event.reference);
      if (!payment) {
        await eventStore.complete(event.id, leaseToken, "ignored_missing_payment");
        return "ignored";
      }

      const isRefundEvent = typeof event.eventType === "string" && event.eventType.startsWith("refund.");
      const result = await fundingService.verify({
        ownerUid: payment.ownerUid,
        reference: event.reference,
        ...(isRefundEvent ? { requireRefundObservation: true } : {}),
      });
      if (isRefundEvent && result?.refundObservationStatus === "none") {
        const retry = await eventStore.reschedule(event.id, leaseToken, {
          delayMs: retryDelay(event.attemptCount, baseDelayMs, maxDelayMs),
          maxAttempts,
          errorCode: "REFUND_STATUS_NOT_CONFIRMED",
        });
        return retry.status === "failed" ? "failed" : "rescheduled";
      }
      if (result?.refundStatus === "failed") {
        await eventStore.complete(event.id, leaseToken, "refund_status_recorded");
        return "completed";
      }
      if (result?.status === "credited" && result.credited === true) {
        await eventStore.complete(event.id, leaseToken, "credited");
        return "completed";
      }
      if (["refund_pending", "refunded", "partially_refunded", "refund_processed_wallet_review_required"].includes(result?.status)) {
        await eventStore.complete(event.id, leaseToken, "refund_status_recorded");
        return "completed";
      }

      const errorCode = typeof result?.verificationReason === "string"
        && /^[A-Z0-9_]{1,80}$/.test(result.verificationReason)
        ? result.verificationReason
        : typeof result?.status === "string" && /^[a-z_]{1,40}$/.test(result.status)
          ? `PAYMENT_${result.status.toUpperCase()}`
          : "PAYMENT_SETTLEMENT_NOT_CONFIRMED";
      const retry = await eventStore.reschedule(event.id, leaseToken, {
        delayMs: retryDelay(event.attemptCount, baseDelayMs, maxDelayMs),
        maxAttempts,
        errorCode,
      });
      return retry.status === "failed" ? "failed" : "rescheduled";
    } catch (error) {
      const retry = await eventStore.reschedule(event.id, leaseToken, {
        delayMs: retryDelay(event.attemptCount, baseDelayMs, maxDelayMs),
        maxAttempts,
        errorCode: safeErrorCode(error),
      });
      return retry.status === "failed" ? "failed" : "rescheduled";
    }
  }

  async function runOnce() {
    const dueEvents = await eventStore.listDue(batchSize);
    const results = [];
    for (const event of dueEvents) {
      results.push(await processOne(event));
    }
    return Object.freeze({
      discovered: dueEvents.length,
      completed: results.filter((value) => value === "completed").length,
      ignored: results.filter((value) => value === "ignored").length,
      rescheduled: results.filter((value) => value === "rescheduled").length,
      failed: results.filter((value) => value === "failed").length,
      skipped: results.filter((value) => value === "skipped").length,
    });
  }

  let timer = null;
  let running = false;
  async function tick() {
    if (running) return;
    running = true;
    try {
      await runOnce();
    } catch (error) {
      logger.error("Paystack webhook worker failed:", safeErrorCode(error), safeErrorMessage(error));
    } finally {
      running = false;
    }
  }

  return Object.freeze({
    runOnce,
    start() {
      if (timer) return Object.freeze({ stop() { clearInterval(timer); timer = null; } });
      timer = setInterval(() => { void tick(); }, pollIntervalMs);
      timer.unref?.();
      void tick();
      return Object.freeze({
        stop() {
          if (timer) clearInterval(timer);
          timer = null;
        },
      });
    },
  });
}

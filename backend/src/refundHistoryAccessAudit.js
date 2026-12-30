import { createHash, randomUUID } from "node:crypto";

export const REFUND_HISTORY_ACCESS_RETENTION_DAYS = 90;
export const REFUND_HISTORY_ACCESS_RETENTION_MS =
  REFUND_HISTORY_ACCESS_RETENTION_DAYS * 24 * 60 * 60 * 1000;

const PAYMENT_REFERENCE = /^kizzpay_[a-f0-9]{32}$/;
const MAX_WRITE_ATTEMPTS = 3;

/**
 * Durably records an authorized read attempt before refund data is fetched.
 * Only the trusted Firebase UID and SHA-256 payment-document ID are retained.
 */
export function createRefundHistoryAccessRecorder({
  writeEvent,
  clock = Date.now,
  maxWriteAttempts = MAX_WRITE_ATTEMPTS,
  retryDelay = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  if (typeof writeEvent !== "function" || typeof clock !== "function"
    || !Number.isInteger(maxWriteAttempts) || maxWriteAttempts < 1 || maxWriteAttempts > 5
    || typeof retryDelay !== "function") {
    throw new TypeError("Refund history access audit configuration is invalid.");
  }

  return async function recordRefundHistoryAccess(req) {
    const now = clock();
    if (!Number.isFinite(now) || now < 0) {
      throw new TypeError("Refund history access audit clock is invalid.");
    }
    const actorUid = typeof req?.firebaseUser?.uid === "string"
      && req.firebaseUser.uid.trim().length > 0
      && req.firebaseUser.uid.length <= 128
      ? req.firebaseUser.uid.trim() : null;
    if (!actorUid) {
      throw new TypeError("A verified super-administrator UID is required for refund history access audit.");
    }

    const reference = typeof req.query?.reference === "string" ? req.query.reference.trim() : "";
    const paymentId = PAYMENT_REFERENCE.test(reference)
      ? createHash("sha256").update(reference).digest("hex")
      : null;
    const occurredAt = new Date(now).toISOString();
    const event = Object.freeze({
      schemaVersion: 1,
      eventId: randomUUID(),
      action: "refund_history_read_attempt",
      outcome: "authorized",
      method: "GET",
      path: "/api/admin/refund-history/page",
      actorUid,
      paymentId,
      occurredAt,
      expiresAt: new Date(now + REFUND_HISTORY_ACCESS_RETENTION_MS),
    });

    let lastError;
    for (let attempt = 1; attempt <= maxWriteAttempts; attempt += 1) {
      try {
        await writeEvent(event);
        return event.eventId;
      } catch (error) {
        lastError = error;
        if (attempt < maxWriteAttempts) {
          await retryDelay(Math.min(1_000, 100 * (2 ** (attempt - 1))));
        }
      }
    }
    throw lastError || new Error("Refund history access audit write failed.");
  };
}

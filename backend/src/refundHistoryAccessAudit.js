import { createHash, randomUUID } from "node:crypto";

export const REFUND_HISTORY_ACCESS_RETENTION_DAYS = 90;
export const REFUND_HISTORY_ACCESS_RETENTION_MS =
  REFUND_HISTORY_ACCESS_RETENTION_DAYS * 24 * 60 * 60 * 1000;

const PAYMENT_REFERENCE = /^kizzpay_[a-f0-9]{32}$/;
const MAX_WRITE_ATTEMPTS = 3;

export function refundHistoryAccessOutcome(statusCode) {
  if (statusCode === 200) return "allowed";
  if (statusCode === 400) return "invalid_request";
  if (statusCode === 401) return "unauthenticated";
  if (statusCode === 403) return "forbidden";
  if (statusCode === 404) return "not_found";
  if (statusCode === 429) return "rate_limited";
  if (statusCode >= 500) return "unavailable";
  return "rejected";
}

/**
 * Records refund-history read attempts after the response status is known.
 * Only the trusted Firebase UID and a SHA-256 payment-document ID are retained.
 * Raw payment references, IP addresses, user agents and refund payloads are excluded.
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

  return function recordRefundHistoryAccess(req, res, next) {
    res.once("finish", () => {
      const now = clock();
      if (!Number.isFinite(now) || now < 0) {
        console.error("Refund history access audit could not be created: invalid_clock");
        return;
      }

      const statusCode = Number(res.statusCode);
      if (!Number.isInteger(statusCode) || statusCode < 100 || statusCode > 599) return;
      const reference = typeof req.query?.reference === "string" ? req.query.reference.trim() : "";
      const paymentId = PAYMENT_REFERENCE.test(reference)
        ? createHash("sha256").update(reference).digest("hex")
        : null;
      const actorUid = typeof req.firebaseUser?.uid === "string"
        && req.firebaseUser.uid.trim().length > 0
        && req.firebaseUser.uid.length <= 128
        ? req.firebaseUser.uid.trim() : null;
      const occurredAt = new Date(now).toISOString();
      const event = Object.freeze({
        schemaVersion: 1,
        eventId: randomUUID(),
        action: "refund_history_read_attempt",
        outcome: refundHistoryAccessOutcome(statusCode),
        statusCode,
        method: "GET",
        path: "/api/admin/refund-history/page",
        actorUid,
        paymentId,
        occurredAt,
        expiresAt: new Date(now + REFUND_HISTORY_ACCESS_RETENTION_MS),
      });

      const persist = async () => {
        let lastError;
        for (let attempt = 1; attempt <= maxWriteAttempts; attempt += 1) {
          try {
            await writeEvent(event);
            return;
          } catch (error) {
            lastError = error;
            if (attempt < maxWriteAttempts) {
              await retryDelay(Math.min(1_000, 100 * (2 ** (attempt - 1))));
            }
          }
        }
        throw lastError;
      };

      void persist().catch((error) => {
        // Do not log event contents, payment references, actor identifiers or provider data.
        console.error("Refund history access audit persistence failed:", error?.code || "write_failed");
      });
    });
    next();
  };
}

import { createHmac, randomUUID } from "node:crypto";

const WINDOW_MS = 60_000;
const MAX_ENTRIES = 10_000;

export function createSecurityEventRecorder({
  writeEvent,
  hashSecret = "",
  windowMs = WINDOW_MS,
  maxEntries = MAX_ENTRIES,
  maxEventsPerWindow = 300,
  maxWriteAttempts = 3,
  retryDelay = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  clock = Date.now,
}) {
  if (typeof writeEvent !== "function") {
    throw new TypeError("A security event writer is required.");
  }
  if (!Number.isInteger(windowMs) || windowMs < 1_000
    || !Number.isInteger(maxEntries) || maxEntries < 1
    || !Number.isInteger(maxEventsPerWindow) || maxEventsPerWindow < 1
    || !Number.isInteger(maxWriteAttempts) || maxWriteAttempts < 1 || maxWriteAttempts > 5
    || typeof retryDelay !== "function") {
    throw new TypeError("Security event recorder limits are invalid.");
  }

  const recordedWindows = new Map();
  const pendingWrites = new Set();
  let activeWindow = null;
  let eventsWrittenThisWindow = 0;
  let droppedPreviousWindow = 0;
  let droppedInActiveWindow = 0;

  return function recordSecurityEvent(req, res) {
    const statusCode = Number(res.statusCode);
    const category = statusCode === 429 ? "rate_limit"
      : statusCode === 401 ? "authentication_failure"
        : statusCode === 403 ? "authorization_failure"
          : statusCode >= 500 ? "server_error" : null;
    if (!category) return;

    const now = clock();
    const window = Math.floor(now / windowMs);
    if (activeWindow !== window) {
      activeWindow = window;
      eventsWrittenThisWindow = 0;
      droppedPreviousWindow = droppedInActiveWindow;
      droppedInActiveWindow = 0;
    }
    const ip = String(req.ip || req.socket?.remoteAddress || "unknown").slice(0, 128);
    const method = String(req.method || "UNKNOWN").slice(0, 12);
    const requestPath = String(req.path || "/");
    const path = requestPath.startsWith("/paystack/transfer-approval/")
      ? "/paystack/transfer-approval/[token]"
      : requestPath.slice(0, 180);
    const dedupeKey = JSON.stringify([category, ip, method, path, window]);
    if (recordedWindows.has(dedupeKey) || pendingWrites.has(dedupeKey)) return;

    if (recordedWindows.size >= maxEntries) {
      for (const [key, timestamp] of recordedWindows) {
        if (now - timestamp >= windowMs * 2) recordedWindows.delete(key);
      }
      while (recordedWindows.size >= maxEntries) {
        const oldestKey = recordedWindows.keys().next().value;
        if (oldestKey === undefined) break;
        recordedWindows.delete(oldestKey);
      }
    }
    if (eventsWrittenThisWindow >= maxEventsPerWindow) {
      droppedInActiveWindow += 1;
      return;
    }
    eventsWrittenThisWindow += 1;

    const ipHash = typeof hashSecret === "string" && Buffer.byteLength(hashSecret, "utf8") >= 32
      ? createHmac("sha256", hashSecret).update(ip).digest("hex")
      : null;
    const userAgent = String(req.headers?.["user-agent"] || "").slice(0, 180);
    const event = {
      eventId: randomUUID(),
      category,
      severity: category === "server_error" ? "error" : "warning",
      statusCode,
      method,
      path,
      actorUid: typeof req.firebaseUser?.uid === "string" ? req.firebaseUser.uid : null,
      ipHash,
      userAgent,
      occurredAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 90 * 24 * 60 * 60 * 1000),
      droppedPreviousWindow: droppedPreviousWindow || 0,
    };

    pendingWrites.add(dedupeKey);
    const persistWithRetry = async () => {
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
    void persistWithRetry().then(() => {
      // Deduplicate only after durable persistence; a failed write may be retried
      // by a later request in the same window.
      recordedWindows.set(dedupeKey, now);
    }).catch((error) => {
      // Never include request credentials, raw IP addresses or event payloads in logs.
      console.error("Security event could not be persisted after retries:", error?.code || "write_failed");
    }).finally(() => {
      pendingWrites.delete(dedupeKey);
    });
  };
}

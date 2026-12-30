import express from "express";
import { createHmac, randomUUID } from "node:crypto";

const ALLOWED_ACTIONS = new Set(["login_succeeded", "logout_initiated"]);
const WINDOW_MS = 60_000;
const MAX_EVENTS_PER_UID_WINDOW = 10;

export function createSessionAuditRouter({
  requireFirebaseAuth,
  writeEvent,
  hashSecret = "",
  maxWriteAttempts = 3,
  retryDelay = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  clock = Date.now,
}) {
  if (typeof requireFirebaseAuth !== "function" || typeof writeEvent !== "function") {
    throw new TypeError("Session audit authentication and event writer are required.");
  }
  if (!Number.isInteger(maxWriteAttempts) || maxWriteAttempts < 1 || maxWriteAttempts > 5
    || typeof retryDelay !== "function") {
    throw new TypeError("Session audit persistence retry configuration is invalid.");
  }

  const router = express.Router();
  const windows = new Map();

  router.post("/auth/session-events", requireFirebaseAuth, async (req, res) => {
    const action = req.body?.action;
    if (!ALLOWED_ACTIONS.has(action)) {
      return res.status(400).json({ error: "The session event is invalid." });
    }

    const now = clock();
    const uid = req.firebaseUser.uid;
    const window = Math.floor(now / WINDOW_MS);
    const key = uid + ":" + window;
    const current = windows.get(key) || 0;
    if (current >= MAX_EVENTS_PER_UID_WINDOW) {
      return res.status(429).json({ error: "Session audit events are temporarily limited." });
    }
    windows.set(key, current + 1);
    if (windows.size > 10_000) {
      for (const existingKey of windows.keys()) {
        if (!existingKey.endsWith(":" + window)) windows.delete(existingKey);
        if (windows.size <= 5_000) break;
      }
      while (windows.size >= 10_000) {
        const oldestKey = windows.keys().next().value;
        if (oldestKey === undefined) break;
        windows.delete(oldestKey);
      }
    }

    const ip = String(req.ip || req.socket?.remoteAddress || "unknown").slice(0, 128);
    const ipHash = typeof hashSecret === "string" && Buffer.byteLength(hashSecret, "utf8") >= 32
      ? createHmac("sha256", hashSecret).update(ip).digest("hex")
      : null;
    const event = {
      eventId: randomUUID(),
      category: "account_activity",
      action,
      severity: "info",
      statusCode: 200,
      method: "POST",
      path: "/api/auth/session-events",
      actorUid: uid,
      ipHash,
      userAgent: String(req.headers?.["user-agent"] || "").slice(0, 180),
      occurredAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 90 * 24 * 60 * 60 * 1000),
    };

    try {
      let persisted = false;
      let lastError;
      for (let attempt = 1; attempt <= maxWriteAttempts; attempt += 1) {
        try {
          await writeEvent(event);
          persisted = true;
          break;
        } catch (error) {
          lastError = error;
          if (attempt < maxWriteAttempts) {
            await retryDelay(Math.min(1_000, 100 * (2 ** (attempt - 1))));
          }
        }
      }
      if (!persisted) throw lastError;
      return res.status(204).end();
    } catch (error) {
      console.error("Session audit event could not be persisted after retries:", error?.code || "write_failed");
      return res.status(503).json({ error: "Session activity could not be recorded." });
    }
  });

  return router;
}

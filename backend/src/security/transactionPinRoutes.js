import { Router } from "express";

function statusFor(error) {
  switch (error?.code) {
    case "TRANSACTION_PIN_NOT_SET":
    case "TRANSACTION_PIN_ALREADY_SET":
    case "TRANSACTION_PIN_STATE_CHANGED":
    case "TRANSACTION_PIN_UNCHANGED":
      return 409;
    case "TRANSACTION_PIN_CONFIRMATION_MISMATCH":
    case "TRANSACTION_PIN_INVALID":
      return 400;
    case "TRANSACTION_PIN_LOCKED":
      return 429;
    case "TRANSACTION_PIN_SERVICE_UNAVAILABLE":
    case "TRANSACTION_PIN_RECORD_INVALID":
      return 503;
    default:
      return error instanceof TypeError ? 400 : 500;
  }
}

function sendError(res, error, fallback) {
  const status = statusFor(error);
  if (status === 429 && Number.isInteger(error?.retryAfterSeconds)) {
    res.set("Retry-After", String(error.retryAfterSeconds));
  }
  const message = [400, 409, 429].includes(status) ? error.message : fallback;
  console.error("Transaction PIN request failed:", error?.code || "TRANSACTION_PIN_REQUEST_FAILED");
  return res.status(status).set("Cache-Control", "no-store").json({
    error: message,
    ...(typeof error?.code === "string" ? { code: error.code } : {}),
  });
}

function userRateLimit({ windowMs, maxRequests }) {
  const buckets = new Map();
  return (req, res, next) => {
    const uid = req.firebaseUser?.uid;
    if (!uid) return res.status(401).set("Cache-Control", "no-store").json({ error: "Authentication is required." });
    const now = Date.now();
    let bucket = buckets.get(uid);
    if (!bucket || now - bucket.startedAt >= windowMs) {
      bucket = { startedAt: now, count: 0 };
      buckets.set(uid, bucket);
    }
    bucket.count += 1;
    if (bucket.count > maxRequests) {
      const retry = Math.max(1, Math.ceil((bucket.startedAt + windowMs - now) / 1000));
      return res.status(429).set("Retry-After", String(retry)).set("Cache-Control", "no-store")
        .json({ error: "Too many PIN changes. Please wait before trying again." });
    }
    if (buckets.size > 10_000) {
      for (const [key, value] of buckets) {
        if (now - value.startedAt >= windowMs) buckets.delete(key);
      }
    }
    return next();
  };
}

export function createTransactionPinRouter({ requireFirebaseAuth, transactionPinService }) {
  if (typeof requireFirebaseAuth !== "function"
    || !transactionPinService
    || typeof transactionPinService.getStatus !== "function"
    || typeof transactionPinService.setPin !== "function"
    || typeof transactionPinService.changePin !== "function") {
    throw new TypeError("Transaction PIN routes require authentication and a PIN service.");
  }
  const router = Router();
  router.use(requireFirebaseAuth);
  router.use((req, res, next) => {
    if (req.firebaseUser?.email_verified !== true) {
      return res.status(403).set("Cache-Control", "no-store")
        .json({ error: "Verify your email before configuring a transaction PIN." });
    }
    return next();
  });

  router.get("/transaction-pin/status", userRateLimit({ windowMs: 60_000, maxRequests: 30 }), async (req, res) => {
    try {
      const result = await transactionPinService.getStatus({ uid: req.firebaseUser.uid });
      return res.set("Cache-Control", "no-store").json(result);
    } catch (error) {
      return sendError(res, error, "Transaction PIN status is temporarily unavailable.");
    }
  });

  router.post("/transaction-pin", userRateLimit({ windowMs: 10 * 60_000, maxRequests: 5 }), async (req, res) => {
    try {
      const result = await transactionPinService.setPin({
        uid: req.firebaseUser.uid,
        pin: req.body?.pin,
        confirmPin: req.body?.confirmPin,
      });
      return res.status(201).set("Cache-Control", "no-store").json(result);
    } catch (error) {
      return sendError(res, error, "The transaction PIN could not be configured.");
    }
  });

  router.put("/transaction-pin", userRateLimit({ windowMs: 10 * 60_000, maxRequests: 5 }), async (req, res) => {
    try {
      const result = await transactionPinService.changePin({
        uid: req.firebaseUser.uid,
        currentPin: req.body?.currentPin,
        newPin: req.body?.newPin,
        confirmPin: req.body?.confirmPin,
      });
      return res.set("Cache-Control", "no-store").json(result);
    } catch (error) {
      return sendError(res, error, "The transaction PIN could not be changed.");
    }
  });
  return router;
}

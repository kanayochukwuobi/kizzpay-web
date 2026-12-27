import { Router } from "express";

function createUserRateLimiter({ windowMs, maxRequests, operation }) {
  const buckets = new Map();
  let requestsSinceCleanup = 0;

  return (req, res, next) => {
    const uid = req.firebaseUser?.uid;
    if (!uid) return res.status(401).json({ error: "Authentication is required." });

    const now = Date.now();
    const key = `${operation}:${uid}`;
    let bucket = buckets.get(key);

    if (!bucket || now - bucket.startedAt >= windowMs) {
      bucket = { startedAt: now, count: 0 };
      buckets.set(key, bucket);
    }

    bucket.count += 1;
    requestsSinceCleanup += 1;

    // Periodically remove expired entries and keep this process-local fallback bounded.
    if (requestsSinceCleanup >= 256) {
      requestsSinceCleanup = 0;
      for (const [bucketKey, entry] of buckets) {
        if (now - entry.startedAt >= windowMs) buckets.delete(bucketKey);
      }
    }
    while (buckets.size > 10_000) {
      const oldestKey = buckets.keys().next().value;
      if (oldestKey === undefined) break;
      buckets.delete(oldestKey);
    }

    const remaining = Math.max(0, maxRequests - bucket.count);
    res.set("RateLimit-Limit", String(maxRequests));
    res.set("RateLimit-Remaining", String(remaining));
    res.set("RateLimit-Reset", String(Math.ceil((bucket.startedAt + windowMs) / 1000)));

    if (bucket.count > maxRequests) {
      res.set("Retry-After", String(Math.max(1, Math.ceil((bucket.startedAt + windowMs - now) / 1000))));
      return res.status(429).json({ error: "Too many payment requests. Please wait before trying again." });
    }
    next();
  };
}

function statusForFundingError(error) {
  switch (error?.code) {
    case "PAYMENT_NOT_FOUND":
      return 404;
    case "PAYMENT_AMOUNT_TOO_SMALL":
      return 400;
    case "PAYMENT_STATE_CONFLICT":
    case "PAYMENT_LEDGER_CONFLICT":
    case "LEDGER_IDEMPOTENCY_CONFLICT":
    case "IDEMPOTENCY_KEY_REUSED":
    case "PAYMENT_INITIALIZATION_CONFLICT":
      return 409;
    default:
      return error instanceof TypeError ? 400 : 500;
  }
}

/**
 * Customer funding routes. The owner UID is always taken from verified
 * Firebase middleware; request bodies never select an account owner.
 */
export function createWalletFundingRouter({ requireFirebaseAuth, fundingService, paymentStore }) {
  if (typeof requireFirebaseAuth !== "function") {
    throw new TypeError("Wallet funding routes require Firebase authentication middleware.");
  }
  if (!fundingService || typeof fundingService.initialize !== "function"
    || typeof fundingService.verify !== "function"
    || typeof fundingService.abandonCheckout !== "function") {
    throw new TypeError("Wallet funding routes require a funding service.");
  }

  const router = Router();
  router.use(requireFirebaseAuth);

  router.get("/attempts", createUserRateLimiter({ windowMs: 60_000, maxRequests: 60, operation: "funding-attempts" }), async (req, res) => {
    if (!paymentStore || typeof paymentStore.listForOwner !== "function") {
      return res.status(503).set("Cache-Control", "no-store").json({ error: "Payment history is temporarily unavailable." });
    }
    const parsedLimit = Number(req.query.limit || 50);
    const limit = Number.isInteger(parsedLimit) ? Math.min(100, Math.max(1, parsedLimit)) : 50;
    try {
      const records = await paymentStore.listForOwner(req.firebaseUser.uid, limit);
      return res.set("Cache-Control", "no-store").json({
        attempts: records.map((record) => ({
          reference: record.reference,
          amountMinor: record.amountMinor,
          currency: record.currency,
          status: record.status !== "credited" && record.customerCheckoutState === "abandoned"
            ? "abandoned" : record.status,
          checkoutAbandoned: record.customerCheckoutState === "abandoned" && record.status !== "credited",
          providerStatus: record.providerStatus || null,
          providerVerificationReason: record.providerVerificationReason || null,
          providerReportedAmountMinor: Number.isSafeInteger(record.providerReportedAmountMinor) ? record.providerReportedAmountMinor : null,
          providerRequestedAmountMinor: Number.isSafeInteger(record.providerRequestedAmountMinor) ? record.providerRequestedAmountMinor : null,
          providerFeeMinor: Number.isSafeInteger(record.providerFeeMinor) ? record.providerFeeMinor : null,
          providerAmountMatchMode: record.providerAmountMatchMode || null,
          refundStatus: record.refundStatus || null,
          refundAmountMinor: Number.isSafeInteger(record.refundAmountMinor) ? record.refundAmountMinor : null,
          refundReference: typeof record.refundReference === "string" ? record.refundReference : null,
          refundSettlementRequired: record.refundSettlementRequired === true,
          refundUpdatedAt: record.refundUpdatedAt?.toDate instanceof Function
            ? record.refundUpdatedAt.toDate().toISOString()
            : (typeof record.refundUpdatedAt === "string" ? record.refundUpdatedAt : null),
          createdAt: record.createdAt,
          resolvedAt: record.resolvedAt || null,
        })),
      });
    } catch (error) {
      console.error("Wallet funding attempts read failed:", error?.code || "PAYMENT_HISTORY_READ_FAILED");
      return res.status(503).set("Cache-Control", "no-store").json({ error: "Payment history is temporarily unavailable." });
    }
  });

  router.post("/initialize", createUserRateLimiter({ windowMs: 60_000, maxRequests: 10, operation: "funding-initialize" }), async (req, res) => {
    const amount = req.body?.amount;
    const idempotencyKey = req.get("Idempotency-Key");
    if (typeof amount !== "string") {
      return res.status(400).json({ error: "Amount must be supplied as a decimal string." });
    }
    if (typeof idempotencyKey !== "string" || !/^[A-Za-z0-9_-]{20,128}$/.test(idempotencyKey)) {
      return res.status(400).set("Cache-Control", "no-store").json({
        error: "A valid Idempotency-Key header is required for wallet funding.",
      });
    }

    try {
      const result = await fundingService.initialize({
        ownerUid: req.firebaseUser.uid,
        amount,
        customerEmail: req.firebaseUser.email,
        idempotencyKey,
      });
      const responseStatus = result.status === "credited"
        ? 200
        : result.replayed
          ? (result.accessCode ? 200 : 202)
          : 201;
      return res.status(responseStatus).set("Cache-Control", "no-store").json({
        reference: result.reference,
        amountMinor: result.amountMinor,
        currency: result.currency,
        status: result.status,
        authorizationUrl: result.authorizationUrl,
        accessCode: result.accessCode,
        replayed: result.replayed === true,
        message: result.message,
      });
    } catch (error) {
      console.error("Wallet funding initialization failed:", error?.code || error?.message);
      if (typeof error?.paymentReference === "string"
        && /^kizzpay_[a-f0-9]{32}$/.test(error.paymentReference)
        && error.paymentStatus === "pending"
        && Number.isSafeInteger(error.paymentAmountMinor)) {
        return res.status(202).set("Cache-Control", "no-store").json({
          reference: error.paymentReference,
          amountMinor: error.paymentAmountMinor,
          currency: "NGN",
          status: "pending",
          authorizationUrl: null,
          accessCode: null,
          message: "The provider response was interrupted. This payment remains pending and can be checked safely.",
        });
      }
      const status = statusForFundingError(error);
      return res.status(status).set("Cache-Control", "no-store").json({
        error: status === 400 ? error.message : "Unable to initialize wallet funding right now.",
      });
    }
  });

  router.post("/reconcile", createUserRateLimiter({ windowMs: 60_000, maxRequests: 3, operation: "funding-reconcile" }), async (req, res) => {
    const references = req.body?.references;
    if (!Array.isArray(references) || references.length < 1 || references.length > 5
      || references.some((reference) => typeof reference !== "string"
        || !/^kizzpay_[a-f0-9]{32}$/.test(reference))) {
      return res.status(400).set("Cache-Control", "no-store").json({
        error: "Supply between 1 and 5 valid payment references.",
      });
    }

    const uniqueReferences = [...new Set(references)];
    const results = await Promise.all(uniqueReferences.map(async (reference) => {
      try {
        return await fundingService.verify({ ownerUid: req.firebaseUser.uid, reference });
      } catch {
        return { reference, status: "unavailable", credited: false };
      }
    }));
    return res.set("Cache-Control", "no-store").json({ results });
  });

  router.post("/abandon", createUserRateLimiter({ windowMs: 60_000, maxRequests: 6, operation: "funding-abandon" }), async (req, res) => {
    const reference = req.body?.reference;
    if (typeof reference !== "string" || !/^kizzpay_[a-f0-9]{32}$/.test(reference)) {
      return res.status(400).set("Cache-Control", "no-store").json({
        error: "A valid payment reference is required.",
      });
    }
    try {
      const result = await fundingService.abandonCheckout({
        ownerUid: req.firebaseUser.uid,
        reference,
      });
      return res.set("Cache-Control", "no-store").json(result);
    } catch (error) {
      console.error("Wallet funding checkout expiry failed:", error?.code || "CHECKOUT_ABANDON_FAILED");
      const status = statusForFundingError(error);
      return res.status(status).set("Cache-Control", "no-store").json({
        code: typeof error?.code === "string" ? error.code : "CHECKOUT_ABANDON_FAILED",
        error: status === 400 || status === 404
          ? error.message
          : "Unable to close this checkout session right now.",
      });
    }
  });

  router.post("/verify", createUserRateLimiter({ windowMs: 60_000, maxRequests: 30, operation: "funding-verify" }), async (req, res) => {
    const reference = req.body?.reference;
    if (typeof reference !== "string") {
      return res.status(400).json({ error: "A payment reference is required." });
    }

    try {
      const result = await fundingService.verify({
        ownerUid: req.firebaseUser.uid,
        reference,
      });
      const status = result.status === "pending" ? 202 : 200;
      return res.status(status).set("Cache-Control", "no-store").json(result);
    } catch (error) {
      console.error("Wallet funding verification failed:", error?.code || error?.message);
      const status = statusForFundingError(error);
      return res.status(status).set("Cache-Control", "no-store").json({
        code: typeof error?.code === "string" ? error.code : "PAYMENT_VERIFICATION_FAILED",
        error: status === 400 || status === 404
          ? error.message
          : "Unable to verify this payment right now.",
      });
    }
  });

  return router;
}

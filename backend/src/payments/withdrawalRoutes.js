import { Router } from "express";
import { createBoundedUserRateLimiter } from "../security/boundedUserRateLimiter.js";

function userRateLimit({ windowMs, maxRequests, operation }) {
  return createBoundedUserRateLimiter({
    windowMs, maxRequests, keyFor: (req) => operation + ":" + (req.firebaseUser?.uid || ""),
    message: "Too many withdrawal requests. Please wait and try again.",
    noStore: true,
    includeRateLimitHeaders: true,
  });
}

function statusForError(error) {
  switch (error?.code) {
    case "WITHDRAWALS_DISABLED":
      return 403;
    case "WITHDRAWAL_NOT_FOUND":
    case "WITHDRAWAL_BENEFICIARY_NOT_FOUND":
      return 404;
    case "WALLET_INSUFFICIENT_FUNDS":
    case "WITHDRAWAL_BELOW_MINIMUM":
    case "WITHDRAWAL_AMOUNT_TOO_SMALL":
    case "WITHDRAWAL_PROFILE_INCOMPLETE":
      return 400;
    case "IDEMPOTENCY_KEY_REUSED":
    case "IDEMPOTENCY_KEY_REQUIRED":
    case "WITHDRAWAL_STATE_CONFLICT":
    case "WITHDRAWAL_RESERVATION_CONFLICT":
    case "WITHDRAWAL_LEDGER_CONFLICT":
    case "WITHDRAWAL_PROVIDER_MISMATCH":
      return 409;
    case "TEST_BANK_UNAVAILABLE":
    case "TEST_BENEFICIARY_VERIFICATION_FAILED":
    case "PAYMENT_PROVIDER_AUTHORIZATION_FAILED":
    case "PAYMENT_PROVIDER_RATE_LIMITED":
    case "PAYMENT_PROVIDER_UNAVAILABLE":
      return 503;
    case "WALLET_BALANCE_MIGRATION_REQUIRED":
    case "WALLET_BALANCE_SUMMARY_MISSING":
    case "WALLET_BALANCE_SUMMARY_INVALID":
    case "WITHDRAWAL_SETTINGS_INVALID":
    case "TRANSACTION_PIN_SERVICE_UNAVAILABLE":
      return 503;
    case "TRANSACTION_PIN_LOCKED":
      return 429;
    case "TRANSACTION_PIN_NOT_SET":
    case "TRANSACTION_PIN_ALREADY_SET":
    case "TRANSACTION_PIN_STATE_CHANGED":
      return 409;
    case "TRANSACTION_PIN_INVALID":
    case "TRANSACTION_PIN_CONFIRMATION_MISMATCH":
      return 400;
    default:
      return error instanceof TypeError || error instanceof RangeError ? 400 : 500;
  }
}

function sendError(res, error, fallback) {
  const status = statusForError(error);
  const clientMessage = [400, 403, 404, 409, 429].includes(status)
    ? error.message
    : fallback;
  if (status === 429 && Number.isInteger(error?.retryAfterSeconds)) {
    res.set("Retry-After", String(error.retryAfterSeconds));
  }
  console.error("Withdrawal request failed:", error?.code || "WITHDRAWAL_REQUEST_FAILED");
  return res.status(status).set("Cache-Control", "no-store").json({
    error: clientMessage,
    ...(typeof error?.code === "string" ? { code: error.code } : {}),
  });
}

export function createWithdrawalRouter({ requireFirebaseAuth, withdrawalService, verifyTransactionPin }) {
  if (typeof requireFirebaseAuth !== "function") {
    throw new TypeError("Withdrawal routes require Firebase authentication middleware.");
  }
  if (!withdrawalService || typeof withdrawalService.createTestBeneficiary !== "function"
    || typeof withdrawalService.listBeneficiaries !== "function"
    || typeof withdrawalService.createRequest !== "function"
    || typeof withdrawalService.listRequests !== "function"
    || typeof withdrawalService.verifyRequest !== "function"
    || typeof verifyTransactionPin !== "function") {
    throw new TypeError("Withdrawal routes require the Test Mode withdrawal service.");
  }

  const router = Router();
  router.use(requireFirebaseAuth);

  router.get("/beneficiaries", userRateLimit({
    windowMs: 60_000, maxRequests: 30, operation: "withdrawal-beneficiary-list",
  }), async (req, res) => {
    try {
      const beneficiaries = await withdrawalService.listBeneficiaries({
        ownerUid: req.firebaseUser.uid,
      });
      return res.set("Cache-Control", "no-store").json({ beneficiaries });
    } catch (error) {
      return sendError(res, error, "Saved bank accounts are temporarily unavailable.");
    }
  });

  router.post("/beneficiaries/test-account", userRateLimit({
    windowMs: 60_000, maxRequests: 5, operation: "withdrawal-test-beneficiary",
  }), async (req, res) => {
    try {
      const result = await withdrawalService.createTestBeneficiary({
        ownerUid: req.firebaseUser.uid,
      });
      return res.status(result.reused ? 200 : 201).set("Cache-Control", "no-store").json(result);
    } catch (error) {
      return sendError(res, error, "The Paystack Test Mode bank account could not be verified.");
    }
  });

  router.get("/requests", userRateLimit({
    windowMs: 60_000, maxRequests: 30, operation: "withdrawal-request-list",
  }), async (req, res) => {
    try {
      const withdrawals = await withdrawalService.listRequests({
        ownerUid: req.firebaseUser.uid,
      });
      return res.set("Cache-Control", "no-store").json({ withdrawals });
    } catch (error) {
      return sendError(res, error, "Withdrawal history is temporarily unavailable.");
    }
  });

  router.post("/requests", userRateLimit({
    windowMs: 60_000, maxRequests: 5, operation: "withdrawal-create",
  }), async (req, res) => {
    const idempotencyKey = req.get("Idempotency-Key");
    if (typeof idempotencyKey !== "string" || !/^[A-Za-z0-9_-]{20,128}$/.test(idempotencyKey)) {
      return res.status(400).set("Cache-Control", "no-store").json({
        error: "A valid Idempotency-Key header is required.",
        code: "IDEMPOTENCY_KEY_REQUIRED",
      });
    }
    const pin = req.body?.pin;
    if (typeof pin !== "string" || !/^\d{4}$/.test(pin)) {
      return res.status(400).set("Cache-Control", "no-store").json({
        error: "Enter your four-digit transaction PIN.",
        code: "TRANSACTION_PIN_INVALID",
      });
    }
    try {
      await verifyTransactionPin({ uid: req.firebaseUser.uid, pin });
      const result = await withdrawalService.createRequest({
        ownerUid: req.firebaseUser.uid,
        amount: req.body?.amount,
        beneficiaryId: req.body?.beneficiaryId,
        idempotencyKey,
      });
      const statusCode = result.status === "successful" ? 200
        : result.status === "pending" ? 202 : 200;
      return res.status(statusCode).set("Cache-Control", "no-store").json(result);
    } catch (error) {
      return sendError(res, error, "Unable to process this Test Mode withdrawal right now.");
    }
  });

  router.post("/requests/:requestId/verify", userRateLimit({
    windowMs: 60_000, maxRequests: 10, operation: "withdrawal-verify",
  }), async (req, res) => {
    try {
      const result = await withdrawalService.verifyRequest({
        ownerUid: req.firebaseUser.uid,
        requestId: req.params.requestId,
      });
      return res.status(result.status === "pending" ? 202 : 200)
        .set("Cache-Control", "no-store").json(result);
    } catch (error) {
      return sendError(res, error, "Unable to verify this Test Mode withdrawal right now.");
    }
  });

  return router;
}

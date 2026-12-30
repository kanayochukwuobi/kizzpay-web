import express from "express";
import { createAdminReadAccessMiddleware } from "../adminReadAccessAudit.js";

const REQUEST_ID_PATTERN = /^[a-f0-9]{64}$/;
const OTP_PATTERN = /^\d{6}$/;

function createUserRateLimit({ windowMs, maxRequests, operation }) {
  const buckets = new Map();
  return (req, res, next) => {
    const uid = typeof req.firebaseUser?.uid === "string" ? req.firebaseUser.uid : "";
    const requestId = typeof req.params?.requestId === "string" ? req.params.requestId : "";
    const key = uid + ":" + operation + ":" + requestId;
    const now = Date.now();
    let bucket = buckets.get(key);
    if (!bucket || now - bucket.startedAt >= windowMs) {
      bucket = { startedAt: now, count: 0 };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    if (bucket.count > maxRequests) {
      return res.status(429).set("Cache-Control", "no-store").json({
        error: "Too many transfer approval attempts. Please wait before trying again.",
        code: "TRANSFER_APPROVAL_RATE_LIMITED",
      });
    }
    if (buckets.size > 5000) {
      for (const [entryKey, entry] of buckets) {
        if (now - entry.startedAt >= windowMs) buckets.delete(entryKey);
        if (buckets.size <= 4000) break;
      }
    }
    return next();
  };
}

function sendApprovalError(res, error, fallback) {
  const code = typeof error?.code === "string" ? error.code : "";
  const status = code === "WITHDRAWAL_NOT_FOUND" ? 404
    : ["WITHDRAWAL_OTP_NOT_PENDING", "OTP_APPROVAL_IN_PROGRESS", "OTP_APPROVAL_CLAIM_STATE_INVALID",
      "OTP_APPROVAL_RECONCILIATION_REQUIRED", "OTP_FINALIZATION_RATE_LIMIT_STATE_INVALID", "OTP_RESEND_IN_PROGRESS",
      "TRANSFER_OTP_RESEND_RECONCILIATION_REQUIRED"].includes(code) ? 409
      : code === "TRANSFER_OTP_INVALID" ? 400
        : ["TRANSFER_OTP_RATE_LIMITED", "TRANSFER_OTP_RESEND_RATE_LIMITED"].includes(code) ? 429
          : 503;
  const message = [
    "WITHDRAWAL_NOT_FOUND",
    "WITHDRAWAL_OTP_NOT_PENDING",
    "OTP_APPROVAL_IN_PROGRESS",
    "OTP_APPROVAL_CLAIM_STATE_INVALID",
    "OTP_APPROVAL_RECONCILIATION_REQUIRED",
    "OTP_FINALIZATION_RATE_LIMIT_STATE_INVALID",
    "TRANSFER_OTP_RATE_LIMITED",
    "OTP_RESEND_IN_PROGRESS",
    "TRANSFER_OTP_RESEND_RECONCILIATION_REQUIRED",
    "TRANSFER_OTP_INVALID",
    "TRANSFER_OTP_FINALIZATION_FAILED",
    "TRANSFER_OTP_RESEND_FAILED",
    "TRANSFER_OTP_ATTEMPT_RECORDING_FAILED",
  ].includes(code) && typeof error?.message === "string"
    ? error.message
    : fallback;
  return res.status(status).set("Cache-Control", "no-store").json({
    error: message,
    code: code || "TRANSFER_APPROVAL_UNAVAILABLE",
  });
}

export function createPaystackTransferApprovalRouter({
  requireFirebaseAuth,
  requireSuperAdmin,
  recordReadAccess,
  withdrawalService,
}) {
  if (typeof requireFirebaseAuth !== "function" || typeof requireSuperAdmin !== "function" || typeof recordReadAccess !== "function") {
    throw new TypeError("Super administrator authentication middleware is required.");
  }
  if (!withdrawalService
    || typeof withdrawalService.listPaystackTransferApprovals !== "function"
    || typeof withdrawalService.verifyPaystackTransferApproval !== "function"
    || typeof withdrawalService.resendPaystackTransferOtp !== "function"
    || typeof withdrawalService.finalizePaystackTransferOtp !== "function") {
    throw new TypeError("Paystack Test Mode transfer approval services are required.");
  }

  const router = express.Router();
  router.use(requireFirebaseAuth, requireSuperAdmin);

  router.get("/admin/paystack-transfer-approvals", createUserRateLimit({
    windowMs: 60_000, maxRequests: 30, operation: "list",
  }), createAdminReadAccessMiddleware({ recordReadAccess, action: "paystack_transfer_approvals_page" }), async (_req, res) => {
    try {
      const approvals = await withdrawalService.listPaystackTransferApprovals();
      return res.set("Cache-Control", "no-store").json({ approvals });
    } catch (error) {
      return sendApprovalError(res, error, "Paystack transfer approvals could not be loaded.");
    }
  });

  router.post("/admin/paystack-transfer-approvals/:requestId/verify", createUserRateLimit({
    windowMs: 60_000, maxRequests: 20, operation: "verify",
  }), async (req, res) => {
    if (!REQUEST_ID_PATTERN.test(req.params.requestId || "")) {
      return res.status(400).set("Cache-Control", "no-store").json({
        error: "A valid withdrawal request is required.",
        code: "WITHDRAWAL_REQUEST_INVALID",
      });
    }
    try {
      const result = await withdrawalService.verifyPaystackTransferApproval({
        requestId: req.params.requestId,
      });
      return res.set("Cache-Control", "no-store").json(result);
    } catch (error) {
      return sendApprovalError(res, error, "The Test Mode transfer status could not be checked.");
    }
  });

  router.post("/admin/paystack-transfer-approvals/:requestId/resend-otp", createUserRateLimit({
    windowMs: 10 * 60_000, maxRequests: 2, operation: "resend",
  }), async (req, res) => {
    if (!REQUEST_ID_PATTERN.test(req.params.requestId || "")) {
      return res.status(400).set("Cache-Control", "no-store").json({
        error: "A valid withdrawal request is required.",
        code: "WITHDRAWAL_REQUEST_INVALID",
      });
    }
    try {
      const result = await withdrawalService.resendPaystackTransferOtp({
        requestId: req.params.requestId,
        operatorUid: req.firebaseUser.uid,
      });
      return res.set("Cache-Control", "no-store").json(result);
    } catch (error) {
      return sendApprovalError(res, error, "A new Test Mode transfer OTP could not be requested.");
    }
  });

  router.post("/admin/paystack-transfer-approvals/:requestId/finalize", createUserRateLimit({
    windowMs: 10 * 60_000, maxRequests: 5, operation: "finalize",
  }), async (req, res) => {
    if (!REQUEST_ID_PATTERN.test(req.params.requestId || "")) {
      return res.status(400).set("Cache-Control", "no-store").json({
        error: "A valid withdrawal request is required.",
        code: "WITHDRAWAL_REQUEST_INVALID",
      });
    }
    const otp = typeof req.body?.otp === "string" ? req.body.otp : "";
    if (!OTP_PATTERN.test(otp)) {
      return res.status(400).set("Cache-Control", "no-store").json({
        error: "Enter the six-digit Paystack transfer OTP.",
        code: "TRANSFER_OTP_INVALID",
      });
    }
    try {
      const result = await withdrawalService.finalizePaystackTransferOtp({
        requestId: req.params.requestId,
        otp,
        operatorUid: req.firebaseUser.uid,
      });
      return res.status(result.status === "pending" ? 202 : 200)
        .set("Cache-Control", "no-store").json(result);
    } catch (error) {
      return sendApprovalError(res, error, "Paystack could not confirm the Test Mode transfer approval.");
    }
  });

  return router;
}

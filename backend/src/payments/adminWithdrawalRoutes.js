import express from "express";
import { createAdminReadAccessMiddleware } from "../adminReadAccessAudit.js";

const REQUEST_ID_PATTERN = /^[a-f0-9]{64}$/;

function createUserRateLimit({ windowMs, maxRequests, operation }) {
  const buckets = new Map();
  return (req, res, next) => {
    const uid = typeof req.firebaseUser?.uid === "string" ? req.firebaseUser.uid : "";
    const key = uid + ":" + operation;
    const now = Date.now();
    let bucket = buckets.get(key);
    if (!bucket || now - bucket.startedAt >= windowMs) {
      bucket = { startedAt: now, count: 0 };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    if (bucket.count > maxRequests) {
      return res.status(429).set("Cache-Control", "no-store").json({
        error: "Too many withdrawal-register requests. Please wait before trying again.",
        code: "WITHDRAWAL_ADMIN_RATE_LIMITED",
      });
    }
    if (buckets.size > 5_000) {
      for (const [entryKey, entry] of buckets) {
        if (now - entry.startedAt >= windowMs) buckets.delete(entryKey);
        if (buckets.size <= 4_000) break;
      }
    }
    return next();
  };
}

function recentAuthentication(req) {
  const authTime = req.firebaseUser?.auth_time;
  if (!Number.isSafeInteger(authTime) || authTime <= 0) return false;
  const ageSeconds = Math.floor(Date.now() / 1000) - authTime;
  return ageSeconds >= 0 && ageSeconds <= 300;
}

function sendAdminWithdrawalError(res, error, fallback) {
  const code = typeof error?.code === "string" ? error.code : "";
  const status = code === "WITHDRAWAL_NOT_FOUND" ? 404
    : code === "WITHDRAWAL_CRITICAL_CONFIRMATION_REQUIRED" ? 400
      : [
        "WITHDRAWAL_OWNER_APPROVAL_NOT_REQUIRED",
        "WITHDRAWAL_OWNER_APPROVAL_IN_PROGRESS",
        "WITHDRAWAL_OWNER_APPROVAL_STATE_CHANGED",
      ].includes(code) ? 409 : 503;
  const message = status === 400 || status === 404 || status === 409
    ? error.message : fallback;
  console.error("Admin withdrawal operation failed:", code || "WITHDRAWAL_ADMIN_OPERATION_FAILED");
  return res.status(status).set("Cache-Control", "no-store").json({
    error: message,
    code: code || "WITHDRAWAL_ADMIN_OPERATION_FAILED",
  });
}

export function createAdminWithdrawalRouter({
  requireFirebaseAuth,
  requireAdmin,
  requireSuperAdmin,
  recordReadAccess,
  withdrawalService,
  superAdminUid = process.env.SUPER_ADMIN_UID || "",
  superAdminEmail = process.env.SUPER_ADMIN_EMAIL || "",
}) {
  if (typeof requireFirebaseAuth !== "function" || typeof requireAdmin !== "function"
    || typeof requireSuperAdmin !== "function" || typeof recordReadAccess !== "function" || !withdrawalService
    || typeof withdrawalService.listAdminWithdrawals !== "function"
    || typeof withdrawalService.approveHighValueWithdrawal !== "function") {
    throw new TypeError("Owner-only withdrawal register dependencies are required.");
  }

  const router = express.Router();
  const configuredOwnerUid = typeof superAdminUid === "string" ? superAdminUid.trim() : "";
  const configuredOwnerEmail = typeof superAdminEmail === "string" ? superAdminEmail.trim().toLowerCase() : "";
  router.use(requireFirebaseAuth);

  router.get("/admin/withdrawals", requireAdmin, createUserRateLimit({
    windowMs: 60_000, maxRequests: 30, operation: "withdrawal-register-list",
  }), createAdminReadAccessMiddleware({ recordReadAccess, action: "admin_withdrawals_page" }), async (req, res) => {
    const requestedLimit = Number(req.query.limit);
    const limit = Number.isInteger(requestedLimit) && requestedLimit >= 1 && requestedLimit <= 100
      ? requestedLimit : 50;
    const cursor = typeof req.query.cursor === "string" ? req.query.cursor : null;
    if (cursor !== null && !REQUEST_ID_PATTERN.test(cursor)) {
      return res.status(400).set("Cache-Control", "no-store").json({
        error: "The withdrawal register cursor is invalid.",
        code: "WITHDRAWAL_CURSOR_INVALID",
      });
    }
    try {
      const page = await withdrawalService.listAdminWithdrawals({ limit, cursor });
      const tokenEmail = typeof req.firebaseUser?.email === "string"
        ? req.firebaseUser.email.trim().toLowerCase() : "";
      const canApproveHighValue = Boolean(
        configuredOwnerUid && configuredOwnerEmail
        && req.firebaseUser?.uid === configuredOwnerUid
        && req.firebaseUser?.email_verified === true
        && tokenEmail === configuredOwnerEmail
        && req.firebaseUserProfile?.role === "admin"
      );
      return res.set("Cache-Control", "no-store").json({ ...page, canApproveHighValue });
    } catch (error) {
      return sendAdminWithdrawalError(res, error, "The withdrawal register is temporarily unavailable.");
    }
  });

  router.post("/admin/withdrawals/:requestId/approve", requireSuperAdmin, createUserRateLimit({
    windowMs: 10 * 60_000, maxRequests: 5, operation: "withdrawal-owner-approval",
  }), async (req, res) => {
    if (!REQUEST_ID_PATTERN.test(req.params.requestId || "")) {
      return res.status(400).set("Cache-Control", "no-store").json({
        error: "A valid withdrawal request is required.",
        code: "WITHDRAWAL_REQUEST_INVALID",
      });
    }
    if (!recentAuthentication(req)) {
      return res.status(403).set("Cache-Control", "no-store").json({
        error: "Re-authenticate your owner account before approving a high-value withdrawal.",
        code: "WITHDRAWAL_OWNER_REAUTH_REQUIRED",
      });
    }

    const criticalConfirmation = typeof req.body?.criticalConfirmation === "string"
      ? req.body.criticalConfirmation : "";
    try {
      const result = await withdrawalService.approveHighValueWithdrawal({
        requestId: req.params.requestId,
        operatorUid: req.firebaseUser.uid,
        criticalConfirmation,
      });
      // The withdrawal store committed the authoritative owner-approval audit row.
      req.adminAuditDurable = true;
      return res.status(result.status === "pending" ? 202 : 200)
        .set("Cache-Control", "no-store").json(result);
    } catch (error) {
      return sendAdminWithdrawalError(res, error, "The high-value Test Mode withdrawal could not be approved.");
    }
  });

  return router;
}

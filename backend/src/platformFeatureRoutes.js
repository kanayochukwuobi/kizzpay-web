import express from "express";
import { randomUUID } from "node:crypto";
import { createAdminAuditOutboxEvent } from "./adminAuditOutbox.js";
import { createAdminReadAccessMiddleware } from "./adminReadAccessAudit.js";

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function getFeatureSettings(snapshot) {
  const settings = snapshot?.exists ? snapshot.data() || {} : {};
  const walletComingSoon = settings.walletComingSoon !== false;
  const withdrawalFeeMinor = Number.isSafeInteger(settings.withdrawalFeeMinor)
    && settings.withdrawalFeeMinor >= 0 ? settings.withdrawalFeeMinor : 0;
  const withdrawalMinimumMinor = Number.isSafeInteger(settings.withdrawalMinimumMinor)
    && settings.withdrawalMinimumMinor > 0 ? settings.withdrawalMinimumMinor : 100_000;
  const withdrawalMonitorThresholdMinor = Number.isSafeInteger(settings.withdrawalMonitorThresholdMinor)
    && settings.withdrawalMonitorThresholdMinor > 0 ? settings.withdrawalMonitorThresholdMinor : 10_000_000;
  const withdrawalOwnerApprovalThresholdMinor = Number.isSafeInteger(settings.withdrawalOwnerApprovalThresholdMinor)
    && settings.withdrawalOwnerApprovalThresholdMinor > 0 ? settings.withdrawalOwnerApprovalThresholdMinor : 50_000_000;
  const withdrawalCriticalThresholdMinor = Number.isSafeInteger(settings.withdrawalCriticalThresholdMinor)
    && settings.withdrawalCriticalThresholdMinor > 0 ? settings.withdrawalCriticalThresholdMinor : 100_000_000;

  return {
    walletComingSoon,
    walletStatus: walletComingSoon ? "coming_soon" : "temporarily_unavailable",
    // Never advertise withdrawals as enabled when their fee is missing or invalid.
    withdrawalEnabled: settings.withdrawalEnabled === true
      && withdrawalFeeMinor > 0 && withdrawalMinimumMinor > withdrawalFeeMinor
      && withdrawalOwnerApprovalThresholdMinor >= withdrawalMonitorThresholdMinor
      && withdrawalCriticalThresholdMinor >= withdrawalOwnerApprovalThresholdMinor,
    withdrawalFeeMinor,
    withdrawalMinimumMinor,
    withdrawalMonitorThresholdMinor,
    withdrawalOwnerApprovalThresholdMinor,
    withdrawalCriticalThresholdMinor,
  };
}

const SETTING_KEYS = [
  "walletComingSoon",
  "withdrawalEnabled",
  "withdrawalFeeMinor",
  "withdrawalMinimumMinor",
  "withdrawalMonitorThresholdMinor",
  "withdrawalOwnerApprovalThresholdMinor",
  "withdrawalCriticalThresholdMinor",
];
const ALLOWED_KEYS = new Set(SETTING_KEYS);

function validateFeaturePatch(body) {
  const keys = Object.keys(body);
  if (keys.length === 0 || keys.some((key) => !ALLOWED_KEYS.has(key))) {
    throw httpError(400, "Provide one or more supported platform settings.");
  }
  if (Object.hasOwn(body, "walletComingSoon") && typeof body.walletComingSoon !== "boolean") {
    throw httpError(400, "walletComingSoon must be a boolean.");
  }
  if (Object.hasOwn(body, "withdrawalEnabled") && typeof body.withdrawalEnabled !== "boolean") {
    throw httpError(400, "withdrawalEnabled must be a boolean.");
  }
  if (Object.hasOwn(body, "withdrawalFeeMinor")
    && (!Number.isSafeInteger(body.withdrawalFeeMinor) || body.withdrawalFeeMinor < 0)) {
    throw httpError(400, "withdrawalFeeMinor must be a non-negative safe integer.");
  }
  if (Object.hasOwn(body, "withdrawalMinimumMinor")
    && (!Number.isSafeInteger(body.withdrawalMinimumMinor) || body.withdrawalMinimumMinor <= 0)) {
    throw httpError(400, "withdrawalMinimumMinor must be a positive safe integer.");
  }
  for (const key of [
    "withdrawalMonitorThresholdMinor",
    "withdrawalOwnerApprovalThresholdMinor",
    "withdrawalCriticalThresholdMinor",
  ]) {
    if (Object.hasOwn(body, key) && (!Number.isSafeInteger(body[key]) || body[key] <= 0)) {
      throw httpError(400, key + " must be a positive safe integer.");
    }
  }
}

function normalizedPersistedSettings(settings) {
  return {
    walletComingSoon: settings.walletComingSoon,
    withdrawalEnabled: settings.withdrawalEnabled,
    withdrawalFeeMinor: settings.withdrawalFeeMinor,
    withdrawalMinimumMinor: settings.withdrawalMinimumMinor,
    withdrawalMonitorThresholdMinor: settings.withdrawalMonitorThresholdMinor,
    withdrawalOwnerApprovalThresholdMinor: settings.withdrawalOwnerApprovalThresholdMinor,
    withdrawalCriticalThresholdMinor: settings.withdrawalCriticalThresholdMinor,
  };
}

function validateEffectiveSettings(settings) {
  if (settings.withdrawalEnabled && settings.withdrawalFeeMinor <= 0) {
    throw httpError(400, "Set a positive withdrawal fee before enabling withdrawals.");
  }
  if (settings.withdrawalMinimumMinor <= settings.withdrawalFeeMinor) {
    throw httpError(400, "The minimum withdrawal must be greater than the withdrawal fee.");
  }
  if (settings.withdrawalOwnerApprovalThresholdMinor < settings.withdrawalMonitorThresholdMinor
    || settings.withdrawalCriticalThresholdMinor < settings.withdrawalOwnerApprovalThresholdMinor) {
    throw httpError(400, "Risk thresholds must be ordered: monitoring, owner approval, then critical review.");
  }
}

export function createPlatformFeatureRouter({ getDb, requireFirebaseAuth, requireSuperAdmin, recordReadAccess }) {
  if (typeof getDb !== "function" || typeof requireFirebaseAuth !== "function"
    || typeof requireSuperAdmin !== "function" || typeof recordReadAccess !== "function") {
    throw new TypeError("Platform feature routes require Firestore and owner authorization.");
  }

  const router = express.Router();

  router.get("/platform/features", async (_req, res) => {
    try {
      const snapshot = await getDb().collection("platformSettings").doc("features").get();
      const settings = getFeatureSettings(snapshot);
      // Public clients need customer-facing availability and pricing only.
      // Internal withdrawal risk thresholds are deliberately excluded.
      return res.set("Cache-Control", "no-store").json({
        walletComingSoon: settings.walletComingSoon,
        walletStatus: settings.walletStatus,
        withdrawalEnabled: settings.withdrawalEnabled,
        withdrawalFeeMinor: settings.withdrawalFeeMinor,
        withdrawalMinimumMinor: settings.withdrawalMinimumMinor,
      });
    } catch (error) {
      console.error("Platform feature settings read failed:", error?.code || "read_failed");
      return res.status(503).set("Cache-Control", "no-store").json({
        error: "Platform settings are temporarily unavailable.",
      });
    }
  });

  router.get("/admin/platform/features", requireFirebaseAuth, requireSuperAdmin, createAdminReadAccessMiddleware({ recordReadAccess, action: "admin_platform_feature_settings_page" }), async (_req, res) => {
    try {
      const snapshot = await getDb().collection("platformSettings").doc("features").get();
      return res.set("Cache-Control", "no-store").json(getFeatureSettings(snapshot));
    } catch (error) {
      console.error("Admin platform feature settings read failed:", error?.code || "read_failed");
      return res.status(503).set("Cache-Control", "no-store").json({
        error: "Admin platform settings are temporarily unavailable.",
      });
    }
  });

  router.put("/admin/platform/features", requireFirebaseAuth, requireSuperAdmin, async (req, res) => {
    const body = req.body && typeof req.body === "object" && !Array.isArray(req.body)
      ? req.body : {};
    try {
      validateFeaturePatch(body);
      const actorUid = typeof req.firebaseUser?.uid === "string" ? req.firebaseUser.uid : "";
      if (!actorUid) throw httpError(401, "A verified super-administrator identity is required.");

      const db = getDb();
      const settingsRef = db.collection("platformSettings").doc("features");
      const auditEventId = randomUUID();
      const auditRef = db.collection("adminAuditOutbox").doc(auditEventId);
      const timestamp = new Date().toISOString();

      const nextSettings = await db.runTransaction(async (transaction) => {
        const existingSnapshot = await transaction.get(settingsRef);
        const current = normalizedPersistedSettings(getFeatureSettings(existingSnapshot));
        const merged = { ...current, ...body };
        validateEffectiveSettings(merged);

        transaction.set(settingsRef, {
          ...merged,
          updatedAt: timestamp,
          updatedBy: actorUid,
        }, { merge: true });
        transaction.create(auditRef, createAdminAuditOutboxEvent({
          eventId: auditEventId,
          action: "platform_feature_settings_updated",
          actorUid,
          resourceType: "platformSettings",
          resourceId: "features",
          changedFields: Object.keys(body).filter((key) => ALLOWED_KEYS.has(key)),
          method: "PUT",
          occurredAt: timestamp,
        }));
        return merged;
      });

      // The settings document and its audit event have both committed.
      req.adminAuditDurable = true;
      return res.set("Cache-Control", "no-store").json(getFeatureSettings({
        exists: true,
        data: () => nextSettings,
      }));
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 500;
      if (status === 500) {
        console.error("Platform feature settings update failed:", error?.code || "write_failed");
      }
      return res.status(status).set("Cache-Control", "no-store").json({
        error: status === 500 ? "Unable to update platform settings." : error.message,
      });
    }
  });

  return router;
}

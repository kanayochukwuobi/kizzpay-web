import express from "express";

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
    withdrawalEnabled: settings.withdrawalEnabled === true,
    withdrawalFeeMinor,
    withdrawalMinimumMinor,
    withdrawalMonitorThresholdMinor,
    withdrawalOwnerApprovalThresholdMinor,
    withdrawalCriticalThresholdMinor,
  };
}

export function createPlatformFeatureRouter({ getDb, requireFirebaseAuth, requireSuperAdmin }) {
  if (typeof getDb !== "function" || typeof requireFirebaseAuth !== "function"
    || typeof requireSuperAdmin !== "function") {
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

  router.get("/admin/platform/features", requireFirebaseAuth, requireSuperAdmin, async (_req, res) => {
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
    const allowedKeys = new Set([
      "walletComingSoon", "withdrawalEnabled", "withdrawalFeeMinor", "withdrawalMinimumMinor",
      "withdrawalMonitorThresholdMinor", "withdrawalOwnerApprovalThresholdMinor",
      "withdrawalCriticalThresholdMinor",
    ]);
    const keys = Object.keys(body);

    if (keys.length === 0 || keys.some((key) => !allowedKeys.has(key))) {
      return res.status(400).json({ error: "Provide one or more supported platform settings." });
    }
    if (Object.hasOwn(body, "walletComingSoon") && typeof body.walletComingSoon !== "boolean") {
      return res.status(400).json({ error: "walletComingSoon must be a boolean." });
    }
    if (Object.hasOwn(body, "withdrawalEnabled") && typeof body.withdrawalEnabled !== "boolean") {
      return res.status(400).json({ error: "withdrawalEnabled must be a boolean." });
    }
    if (Object.hasOwn(body, "withdrawalFeeMinor")
      && (!Number.isSafeInteger(body.withdrawalFeeMinor) || body.withdrawalFeeMinor < 0)) {
      return res.status(400).json({ error: "withdrawalFeeMinor must be a non-negative safe integer." });
    }
    if (Object.hasOwn(body, "withdrawalMinimumMinor")
      && (!Number.isSafeInteger(body.withdrawalMinimumMinor) || body.withdrawalMinimumMinor <= 0)) {
      return res.status(400).json({ error: "withdrawalMinimumMinor must be a positive safe integer." });
    }
    for (const key of [
      "withdrawalMonitorThresholdMinor",
      "withdrawalOwnerApprovalThresholdMinor",
      "withdrawalCriticalThresholdMinor",
    ]) {
      if (Object.hasOwn(body, key) && (!Number.isSafeInteger(body[key]) || body[key] <= 0)) {
        return res.status(400).json({ error: key + " must be a positive safe integer." });
      }
    }

    try {
      const settingsRef = getDb().collection("platformSettings").doc("features");
      const existingSnapshot = await settingsRef.get();
      const current = getFeatureSettings(existingSnapshot);
      const nextFeeMinor = Object.hasOwn(body, "withdrawalFeeMinor")
        ? body.withdrawalFeeMinor : current.withdrawalFeeMinor;
      const nextMinimumMinor = Object.hasOwn(body, "withdrawalMinimumMinor")
        ? body.withdrawalMinimumMinor : current.withdrawalMinimumMinor;
      if (nextMinimumMinor <= nextFeeMinor) {
        return res.status(400).json({
          error: "The minimum withdrawal must be greater than the withdrawal fee.",
        });
      }
      const nextMonitor = Object.hasOwn(body, "withdrawalMonitorThresholdMinor")
        ? body.withdrawalMonitorThresholdMinor : current.withdrawalMonitorThresholdMinor;
      const nextOwnerApproval = Object.hasOwn(body, "withdrawalOwnerApprovalThresholdMinor")
        ? body.withdrawalOwnerApprovalThresholdMinor : current.withdrawalOwnerApprovalThresholdMinor;
      const nextCritical = Object.hasOwn(body, "withdrawalCriticalThresholdMinor")
        ? body.withdrawalCriticalThresholdMinor : current.withdrawalCriticalThresholdMinor;
      if (nextOwnerApproval < nextMonitor || nextCritical < nextOwnerApproval) {
        return res.status(400).json({
          error: "Risk thresholds must be ordered: monitoring, owner approval, then critical review.",
        });
      }
      await settingsRef.set({
        ...body,
        updatedAt: new Date().toISOString(),
        updatedBy: req.firebaseUser.uid,
      }, { merge: true });
      const snapshot = await settingsRef.get();
      return res.set("Cache-Control", "no-store").json(getFeatureSettings(snapshot));
    } catch (error) {
      console.error("Platform feature settings update failed:", error?.code || "write_failed");
      return res.status(500).set("Cache-Control", "no-store").json({
        error: "Unable to update platform settings.",
      });
    }
  });

  return router;
}

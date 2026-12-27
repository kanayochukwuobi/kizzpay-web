import express from "express";

function getFeatureSettings(snapshot) {
  const settings = snapshot?.exists ? snapshot.data() || {} : {};
  const walletComingSoon = settings.walletComingSoon !== false;
  const withdrawalFeeMinor = Number.isSafeInteger(settings.withdrawalFeeMinor)
    && settings.withdrawalFeeMinor >= 0 ? settings.withdrawalFeeMinor : 0;
  const withdrawalMinimumMinor = Number.isSafeInteger(settings.withdrawalMinimumMinor)
    && settings.withdrawalMinimumMinor > 0 ? settings.withdrawalMinimumMinor : 100_000;

  return {
    walletComingSoon,
    walletStatus: walletComingSoon ? "coming_soon" : "temporarily_unavailable",
    withdrawalEnabled: settings.withdrawalEnabled === true,
    withdrawalFeeMinor,
    withdrawalMinimumMinor,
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
      return res.set("Cache-Control", "no-store").json(getFeatureSettings(snapshot));
    } catch (error) {
      console.error("Platform feature settings read failed:", error?.code || "read_failed");
      return res.status(503).set("Cache-Control", "no-store").json({
        error: "Platform settings are temporarily unavailable.",
      });
    }
  });

  router.put("/admin/platform/features", requireFirebaseAuth, requireSuperAdmin, async (req, res) => {
    const body = req.body && typeof req.body === "object" && !Array.isArray(req.body)
      ? req.body : {};
    const allowedKeys = new Set(["walletComingSoon", "withdrawalEnabled", "withdrawalFeeMinor", "withdrawalMinimumMinor"]);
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

import express from "express";

export function createPlatformFeatureRouter({ getDb, requireFirebaseAuth, requireSuperAdmin }) {
  if (typeof getDb !== "function" || typeof requireFirebaseAuth !== "function"
    || typeof requireSuperAdmin !== "function") {
    throw new TypeError("Platform feature routes require Firestore and owner authorization.");
  }

  const router = express.Router();

  router.get("/platform/features", async (_req, res) => {
    try {
      const snapshot = await getDb().collection("platformSettings").doc("features").get();
      const comingSoon = !snapshot.exists || snapshot.data()?.walletComingSoon !== false;
      return res.set("Cache-Control", "no-store").json({
        walletComingSoon: comingSoon,
        walletStatus: comingSoon ? "coming_soon" : "temporarily_unavailable",
      });
    } catch (error) {
      console.error("Platform feature settings read failed:", error?.code || "read_failed");
      return res.status(503).set("Cache-Control", "no-store").json({
        error: "Platform settings are temporarily unavailable.",
      });
    }
  });

  router.put("/admin/platform/features", requireFirebaseAuth, requireSuperAdmin, async (req, res) => {
    if (typeof req.body?.walletComingSoon !== "boolean") {
      return res.status(400).json({ error: "walletComingSoon must be a boolean." });
    }
    try {
      await getDb().collection("platformSettings").doc("features").set({
        walletComingSoon: req.body.walletComingSoon,
        updatedAt: new Date().toISOString(),
        updatedBy: req.firebaseUser.uid,
      }, { merge: true });
      return res.set("Cache-Control", "no-store").json({
        walletComingSoon: req.body.walletComingSoon,
        walletStatus: req.body.walletComingSoon ? "coming_soon" : "temporarily_unavailable",
      });
    } catch (error) {
      console.error("Platform feature settings update failed:", error?.code || "write_failed");
      return res.status(500).set("Cache-Control", "no-store").json({
        error: "Unable to update platform settings.",
      });
    }
  });

  return router;
}

import express from "express";

export function createAdminOverviewRouter({ countDocuments, requireFirebaseAuth, requireAdmin }) {
  if (typeof countDocuments !== "function") throw new TypeError("A catalogue count reader is required.");
  if (typeof requireFirebaseAuth !== "function" || typeof requireAdmin !== "function") {
    throw new TypeError("Administrator authentication middleware is required.");
  }
  const router = express.Router();
  router.get("/admin/overview", requireFirebaseAuth, requireAdmin, async (_req, res) => {
    try {
      const [services, activeServices, promotions, activePromotions] = await Promise.all([
        countDocuments("serviceCatalog"),
        countDocuments("serviceCatalog", [["status", "==", "active"]]),
        countDocuments("promotions"),
        countDocuments("promotions", [["active", "==", true]]),
      ]);
      return res.set("Cache-Control", "no-store").json({
        services, activeServices, promotions, activePromotions,
      });
    } catch (error) {
      console.error("Admin overview count query failed:", error?.message || error);
      return res.status(503).json({ error: "Overview data is temporarily unavailable." });
    }
  });
  return router;
}

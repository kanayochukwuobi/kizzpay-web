import express from "express";

export function createAdminOverviewRouter({
  countDocuments,
  requireFirebaseAuth,
  requireAdmin,
  superAdminUid = process.env.SUPER_ADMIN_UID || "",
  superAdminEmail = process.env.SUPER_ADMIN_EMAIL || "",
}) {
  if (typeof countDocuments !== "function") throw new TypeError("A catalogue count reader is required.");
  if (typeof requireFirebaseAuth !== "function" || typeof requireAdmin !== "function") {
    throw new TypeError("Administrator authentication middleware is required.");
  }
  const configuredSuperAdminUid = typeof superAdminUid === "string" ? superAdminUid.trim() : "";
  const configuredSuperAdminEmail = typeof superAdminEmail === "string" ? superAdminEmail.trim().toLowerCase() : "";
  const router = express.Router();
  router.get("/admin/overview", requireFirebaseAuth, requireAdmin, async (req, res) => {
    try {
      const [services, activeServices, promotions, activePromotions] = await Promise.all([
        countDocuments("serviceCatalog"),
        countDocuments("serviceCatalog", [["status", "==", "active"]]),
        countDocuments("promotions"),
        countDocuments("promotions", [["active", "==", true]]),
      ]);
      const tokenEmail = typeof req.firebaseUser?.email === "string"
        ? req.firebaseUser.email.trim().toLowerCase()
        : "";
      const isSuperAdmin = Boolean(
        configuredSuperAdminUid
        && configuredSuperAdminEmail
        && req.firebaseUser?.uid === configuredSuperAdminUid
        && req.firebaseUser?.email_verified === true
        && tokenEmail === configuredSuperAdminEmail
        && req.firebaseUserProfile?.role === "admin"
      );
      return res.set("Cache-Control", "no-store").json({
        services, activeServices, promotions, activePromotions, isSuperAdmin,
      });
    } catch (error) {
      console.error("Admin overview count query failed:", error?.message || error);
      return res.status(503).json({ error: "Overview data is temporarily unavailable." });
    }
  });
  return router;
}

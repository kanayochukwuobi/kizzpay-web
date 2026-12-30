import express from "express";
import { createDataPlanCursorCodec } from "./dataPlanCursor.js";
import { safePublicUrl } from "./safePublicUrl.js";
import { createAdminReadAccessMiddleware } from "./adminReadAccessAudit.js";

export function createAirtimeNetworkAdminPaginationRouter({
  readCollectionPage, requireFirebaseAuth, requireAdmin, recordReadAccess, cursorSecret, pageSize = 50,
}) {
  if (typeof readCollectionPage !== "function" || !requireFirebaseAuth || !requireAdmin || typeof recordReadAccess !== "function") {
    throw new TypeError("Airtime network pagination dependencies are required.");
  }
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw new TypeError("Airtime network page size must be between 1 and 100.");
  }
  const codec = typeof cursorSecret === "string" && Buffer.byteLength(cursorSecret, "utf8") >= 32
    ? createDataPlanCursorCodec({ secret: cursorSecret }) : null;
  const scope = { networkId: "airtime_networks_admin", category: "airtime_networks_admin" };
  const router = express.Router();
  const auditRead = createAdminReadAccessMiddleware({ recordReadAccess, action: "admin_airtime_networks_page" });

  router.get("/admin/airtime-networks/page", requireFirebaseAuth, requireAdmin, auditRead, async (req, res) => {
    if (!codec) return res.status(503).json({ error: "Airtime network pagination is not configured." });
    const token = req.query.cursor === undefined ? "" : String(req.query.cursor);
    let startAfter = [];
    if (token) {
      const decoded = codec.decode(token, scope);
      if (!decoded.ok) return res.status(400).json({ error: "The airtime network cursor is invalid or expired. Reload the list." });
      startAfter = decoded.values;
    }
    try {
      const result = await readCollectionPage("airtimeNetworks", {
        filters: [],
        orderBy: [{ field: "__name__", direction: "asc" }],
        limit: pageSize,
        startAfter,
      });
      const networks = result.documents.map(({ id, data = {} }) => {
        const storedStatus = typeof data.status === "string" ? data.status : "";
        const status = ["active", "coming_soon", "disabled"].includes(storedStatus)
          ? storedStatus : data.active === true ? "active" : "disabled";
        const code = typeof data.code === "string" ? data.code.trim().toUpperCase() : "";
        const sortOrder = Number(data.sortOrder ?? 0);
        const prefixes = Array.isArray(data.prefixes)
          ? [...new Set(data.prefixes.filter((value) =>
            typeof value === "string" && /^\d{3,6}$/.test(value)
          ))].slice(0, 40)
          : [];
        return {
          id,
          name: typeof data.name === "string" ? data.name.trim().slice(0, 60) : "",
          code: /^[A-Z0-9_-]{2,20}$/.test(code) ? code : "",
          logoUrl: safePublicUrl(data.logoUrl),
          prefixes,
          status,
          active: status === "active",
          sortOrder: Number.isInteger(sortOrder) && sortOrder >= 0 && sortOrder <= 100000 ? sortOrder : 0,
        };
      });
      const nextCursor = result.hasMore && result.nextCursor
        ? codec.encode({ ...scope, values: result.nextCursor }) : null;
      return res.set("Cache-Control", "no-store").json({
        networks, hasMore: result.hasMore === true, nextCursor, pageSize,
      });
    } catch (error) {
      console.error("Admin airtime network page read failed:", error?.message || error);
      return res.status(503).json({ error: "Airtime networks are temporarily unavailable." });
    }
  });
  return router;
}

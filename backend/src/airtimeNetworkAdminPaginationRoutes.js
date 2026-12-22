import express from "express";
import { createDataPlanCursorCodec } from "./dataPlanCursor.js";

export function createAirtimeNetworkAdminPaginationRouter({
  readCollectionPage, requireFirebaseAuth, requireAdmin, cursorSecret, pageSize = 50,
}) {
  if (typeof readCollectionPage !== "function" || !requireFirebaseAuth || !requireAdmin) {
    throw new TypeError("Airtime network pagination dependencies are required.");
  }
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw new TypeError("Airtime network page size must be between 1 and 100.");
  }
  const codec = typeof cursorSecret === "string" && Buffer.byteLength(cursorSecret, "utf8") >= 32
    ? createDataPlanCursorCodec({ secret: cursorSecret }) : null;
  const scope = { networkId: "airtime_networks_admin", category: "airtime_networks_admin" };
  const router = express.Router();

  router.get("/admin/airtime-networks/page", requireFirebaseAuth, requireAdmin, async (req, res) => {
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
        orderBy: [
          { field: "sortOrder", direction: "asc" },
          { field: "__name__", direction: "asc" },
        ],
        limit: pageSize,
        startAfter,
      });
      const networks = result.documents.map(({ id, data = {} }) => {
        const status = data.status || (data.active === true ? "active" : "disabled");
        return {
          id,
          name: data.name || "",
          code: data.code || "",
          logoUrl: data.logoUrl || "",
          prefixes: Array.isArray(data.prefixes) ? data.prefixes : [],
          status,
          active: status === "active",
          sortOrder: Number(data.sortOrder ?? 0),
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

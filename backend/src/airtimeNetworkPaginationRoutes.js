import express from "express";
import { createDataPlanCursorCodec } from "./dataPlanCursor.js";
import { safePublicUrl } from "./safePublicUrl.js";
import { inspectServiceAvailability } from "./catalogueAvailability.js";

const PAGE_SIZE = 100;
const CURSOR_SCOPE = { networkId: "customer_airtime_networks", category: "airtime_networks" };

export function createAirtimeNetworkPaginationRouter({
  readCollectionPage, readServiceCataloguePage = readCollectionPage, cursorSecret, pageSize = PAGE_SIZE,
}) {
  if (typeof readCollectionPage !== "function") throw new TypeError("A paginated airtime network reader is required.");
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw new TypeError("Airtime network page size must be between 1 and 100.");
  }
  const codec = typeof cursorSecret === "string" && Buffer.byteLength(cursorSecret, "utf8") >= 32
    ? createDataPlanCursorCodec({ secret: cursorSecret }) : null;
  const router = express.Router();

  router.get("/airtime-networks/page", async (req, res) => {
    if (!codec) return res.status(503).json({ error: "Airtime network pagination is not configured." });
    const token = req.query.cursor === undefined ? "" : String(req.query.cursor);
    let startAfter = [];
    if (token) {
      const decoded = codec.decode(token, CURSOR_SCOPE);
      if (!decoded.ok) return res.status(400).json({ error: "The airtime network cursor is invalid or expired. Reload the list." });
      startAfter = decoded.values;
    }
    try {
      const service = await inspectServiceAvailability(readServiceCataloguePage, "Airtime");
      if (service.inconsistent) return res.status(503).json({ error: "Airtime availability is temporarily unavailable." });
      if (!service.active) return res.status(404).json({ error: "Airtime is currently unavailable." });
      const page = await readCollectionPage("airtimeNetworks", {
        filters: [],
        orderBy: [{ field: "__name__", direction: "asc" }],
        limit: pageSize,
        startAfter,
      });
      const networks = page.documents.map(({ id, data = {} }) => {
        const status = data.status || (data.active === true ? "active" : "disabled");
        return {
          id, name: String(data.name || ""), code: String(data.code || ""),
          logoUrl: safePublicUrl(data.logoUrl),
          prefixes: Array.isArray(data.prefixes) ? data.prefixes : [],
          status, active: status === "active", sortOrder: Number(data.sortOrder ?? 0),
        };
      }).filter((item) => item.name && ["active", "coming_soon", "disabled"].includes(item.status))
        .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
      const nextCursor = page.hasMore && page.nextCursor
        ? codec.encode({ ...CURSOR_SCOPE, values: page.nextCursor }) : null;
      return res.set("Cache-Control", "no-store").json({
        networks, hasMore: page.hasMore === true, nextCursor, pageSize,
      });
    } catch (error) {
      console.error("Airtime network page read failed:", error?.code || "read_failed");
      return res.status(503).json({ error: "Airtime networks are temporarily unavailable." });
    }
  });
  return router;
}

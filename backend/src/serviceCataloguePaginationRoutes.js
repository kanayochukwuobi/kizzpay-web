import express from "express";
import { createDataPlanCursorCodec } from "./dataPlanCursor.js";
import { createAdminReadAccessMiddleware } from "./adminReadAccessAudit.js";

const CUSTOMER_PAGE_SIZE = 24;
const ADMIN_PAGE_SIZE = 50;
const CATEGORIES = ["Airtime & Data", "Bills & Utilities", "Digital & Fun", "More"];
const CUSTOMER_CURSOR_SCOPE = { networkId: "service_catalogue", category: "service_catalogue" };
const ADMIN_CURSOR_SCOPE = { networkId: "service_catalogue", category: "admin_service_catalogue" };

function mapService({ id, data = {} }) {
  return {
    id,
    name: String(data.name || ""),
    category: String(data.category || ""),
    description: String(data.description || ""),
    icon: String(data.icon || "Smartphone"),
    keywords: String(data.keywords || ""),
    status: String(data.status || "coming_soon"),
    sortOrder: Number(data.sortOrder ?? 0),
  };
}

export function createServiceCataloguePaginationRouter({
  readCollectionPage, requireFirebaseAuth, requireAdmin, recordReadAccess, cursorSecret,
  customerPageSize = CUSTOMER_PAGE_SIZE, adminPageSize = ADMIN_PAGE_SIZE,
}) {
  if (typeof readCollectionPage !== "function" || !requireFirebaseAuth || !requireAdmin || typeof recordReadAccess !== "function") {
    throw new TypeError("Paginated service catalogue readers and administrator middleware are required.");
  }
  if (![customerPageSize, adminPageSize].every((n) => Number.isInteger(n) && n >= 1 && n <= 100)) {
    throw new TypeError("Service catalogue page sizes must be between 1 and 100.");
  }
  const codec = typeof cursorSecret === "string" && Buffer.byteLength(cursorSecret, "utf8") >= 32
    ? createDataPlanCursorCodec({ secret: cursorSecret }) : null;
  const router = express.Router();
  const auditRead = createAdminReadAccessMiddleware({ recordReadAccess, action: "admin_service_catalogue_page" });

  async function readPage(req, res, admin) {
    if (!codec) return res.status(503).json({ error: "Service catalogue pagination is not configured." });
    const scope = admin ? ADMIN_CURSOR_SCOPE : CUSTOMER_CURSOR_SCOPE;
    const token = req.query.cursor === undefined ? "" : String(req.query.cursor);
    let startAfter = [];
    if (token) {
      const decoded = codec.decode(token, scope);
      if (!decoded.ok) return res.status(400).json({ error: "The service catalogue cursor is invalid or expired. Reload the list." });
      startAfter = decoded.values;
    }
    try {
      const result = await readCollectionPage("serviceCatalog", {
        filters: admin ? [] : [["status", "in", ["active", "coming_soon"]]],
        orderBy: admin ? [
          { field: "sortOrder", direction: "asc" },
          { field: "name", direction: "asc" },
          { field: "__name__", direction: "asc" },
        ] : [
          { field: "category", direction: "asc" },
          { field: "sortOrder", direction: "asc" },
          { field: "name", direction: "asc" },
          { field: "__name__", direction: "asc" },
        ],
        limit: admin ? adminPageSize : customerPageSize,
        startAfter,
      });
      const services = result.documents.map(mapService).filter((item) =>
        item.name
        && (admin || (CATEGORIES.includes(item.category) && ["active", "coming_soon"].includes(item.status)))
        && Number.isFinite(item.sortOrder) && item.sortOrder >= 0
      );
      const nextCursor = result.hasMore && result.nextCursor
        ? codec.encode({ ...scope, values: result.nextCursor }) : null;
      return res.set("Cache-Control", "no-store").json({
        services, hasMore: result.hasMore === true, nextCursor,
        pageSize: admin ? adminPageSize : customerPageSize,
      });
    } catch (error) {
      console.error("Service catalogue page read failed:", error?.message || error);
      return res.status(503).json({ error: "Service catalogue is temporarily unavailable." });
    }
  }

  router.get("/services/page", (req, res) => readPage(req, res, false));
  router.get("/admin/services/page", requireFirebaseAuth, requireAdmin, auditRead, (req, res) => readPage(req, res, true));
  return router;
}

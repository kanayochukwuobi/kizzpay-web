import express from "express";
import { createDataPlanCursorCodec } from "./dataPlanCursor.js";
import { safePublicUrl } from "./safePublicUrl.js";
import { createAdminReadAccessMiddleware } from "./adminReadAccessAudit.js";
import { sanitizeServiceProductMetadata } from "./serviceProductMetadata.js";
import { inspectServiceAvailability } from "./catalogueAvailability.js";

const PAGE_SIZE = 24;
const ADMIN_PAGE_SIZE = 50;
const SERVICE_TYPES = new Set(["gift_cards", "foreign_numbers", "cable_tv", "electricity"]);
const SERVICE_NAMES = {
  gift_cards: "Gift Cards",
  foreign_numbers: "Foreign Numbers",
  cable_tv: "Cable TV",
  electricity: "Electricity",
};
const CURSOR_CATEGORY = "service_products";

function mapPublicProduct(document) {
  const data = document.data || {};
  return {
    id: document.id,
    service: String(data.service || ""),
    name: String(data.name || ""),
    description: String(data.description || ""),
    imageUrl: safePublicUrl(data.imageUrl),
    category: String(data.category || ""),
    price: Number(data.price || 0),
    currency: String(data.currency || "NGN"),
    sortOrder: Number(data.sortOrder ?? 0),
    active: data.active === true,
  };
}

function validProduct(product) {
  return product.name.length > 0
    && Number.isFinite(product.sortOrder) && product.sortOrder >= 0
    && Number.isFinite(product.price) && product.price >= 0;
}

export function createServiceProductPaginationRouter({
  readCollectionPage,
  readServiceCataloguePage = readCollectionPage,
  getDb,
  requireFirebaseAuth,
  requireSuperAdmin,
  recordReadAccess,
  cursorSecret,
  pageSize = PAGE_SIZE,
  adminPageSize = ADMIN_PAGE_SIZE,
}) {
  if (typeof readCollectionPage !== "function" || typeof getDb !== "function"
    || !requireFirebaseAuth || !requireSuperAdmin || typeof recordReadAccess !== "function") {
    throw new TypeError("Paginated service-product readers and super-administrator middleware are required.");
  }
  if (![pageSize, adminPageSize].every((value) => Number.isInteger(value) && value >= 1 && value <= 100)) {
    throw new TypeError("Service-product page sizes must be between 1 and 100.");
  }
  const codec = typeof cursorSecret === "string" && Buffer.byteLength(cursorSecret, "utf8") >= 32
    ? createDataPlanCursorCodec({ secret: cursorSecret })
    : null;
  const router = express.Router();

  async function readPage(req, res, { admin }) {
    const service = String(req.query.service || "").trim();
    if (!SERVICE_TYPES.has(service)) return res.status(400).json({ error: "A valid service is required." });
    if (!codec) return res.status(503).json({ error: "Service-product pagination is not configured." });
    const token = req.query.cursor === undefined ? "" : String(req.query.cursor);
    let startAfter = [];
    if (token) {
      const decoded = codec.decode(token, { networkId: service, category: CURSOR_CATEGORY });
      if (!decoded.ok) return res.status(400).json({ error: "The service-product page cursor is invalid, expired or belongs to another service. Reload the list." });
      startAfter = decoded.values;
    }

    try {
      if (!admin) {
        const serviceStatus = await inspectServiceAvailability(readServiceCataloguePage, SERVICE_NAMES[service]);
        if (serviceStatus.inconsistent) return res.status(503).json({ error: "Service availability is temporarily unavailable." });
        if (!serviceStatus.active) return res.status(404).json({ error: "This service is currently unavailable." });
      }
      const page = await readCollectionPage("serviceProducts", {
        filters: [["service", "==", service], ...(admin ? [] : [["active", "==", true]])],
        // Admins must be able to find and repair legacy/malformed records.
        // Document-ID ordering includes records missing sortOrder or name.
        orderBy: admin ? [
          { field: "__name__", direction: "asc" },
        ] : [
          { field: "sortOrder", direction: "asc" },
          { field: "name", direction: "asc" },
          { field: "__name__", direction: "asc" },
        ],
        limit: admin ? adminPageSize : pageSize,
        startAfter,
      });
      const products = page.documents.map(mapPublicProduct).filter((item) =>
        item.service === service && (admin || (validProduct(item) && item.active))
      );
      if (admin) {
        const refs = page.documents.map(({ id }) => getDb().collection("privateServiceProductConfig").doc(id));
        const snapshots = refs.length ? await getDb().getAll(...refs) : [];
        const privateById = new Map(snapshots.map((snapshot) => [
          snapshot.id,
          snapshot.exists ? sanitizeServiceProductMetadata(snapshot.data()?.metadata) : "",
        ]));
        const legacyById = new Map(page.documents.map(({ id, data = {} }) => [
          id,
          sanitizeServiceProductMetadata(data.metadata),
        ]));
        for (const item of products) {
          item.metadata = privateById.get(item.id) || legacyById.get(item.id) || "";
        }
      }
      const nextCursor = page.hasMore && page.nextCursor
        ? codec.encode({ networkId: service, category: CURSOR_CATEGORY, values: page.nextCursor })
        : null;
      return res.set("Cache-Control", "no-store").json({
        products,
        hasMore: page.hasMore === true,
        nextCursor,
        pageSize: admin ? adminPageSize : pageSize,
      });
    } catch (error) {
      console.error("Service-product page read failed:", error?.message || error);
      return res.status(503).json({ error: "Service products are temporarily unavailable." });
    }
  }

  router.get("/service-products/page", (req, res) => readPage(req, res, { admin: false }));
  router.get("/admin/service-products", requireFirebaseAuth, requireSuperAdmin,
    createAdminReadAccessMiddleware({ recordReadAccess, action: "admin_service_products_page" }),
    (req, res) => readPage(req, res, { admin: true }));
  return router;
}

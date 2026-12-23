import express from "express";
import { createDataPlanCursorCodec } from "./dataPlanCursor.js";

const CUSTOMER_PAGE_SIZE = 24;
const ADMIN_PAGE_SIZE = 50;
const VALID_PLACEMENTS = new Set(["dashboard", "more_services", "airtime", "games", "gift_cards", "foreign_numbers", "cable_tv", "electricity"]);
const ADMIN_SCOPE = { networkId: "admin_all", category: "admin_promotions" };

function customerPlacements(placement) {
  return placement === "dashboard" || placement === "more_services" || placement === "airtime"
    ? [placement, "both"] : [placement];
}
function safePublicUrl(value) {
  const candidate = String(value || "").trim();
  if (!candidate || [...candidate].some((character) => {
    const code = character.charCodeAt(0);
    return code <= 0x1f || code === 0x7f || character === "\\\\";
  })) return "";
  if (candidate.startsWith("/") && !candidate.startsWith("//")) return candidate;
  try {
    const parsed = new URL(candidate);
    return parsed.protocol === "https:" && !parsed.username && !parsed.password
      ? parsed.toString() : "";
  } catch {
    return "";
  }
}

function mapPromotion({ id, data = {} }) {
  return {
    id,
    label: String(data.label || "KIZZPAY OFFER"),
    title: String(data.title || ""),
    description: String(data.description || ""),
    action: String(data.action || "Explore offer"),
    imageUrl: safePublicUrl(data.imageUrl),
    linkUrl: safePublicUrl(data.linkUrl),
    placement: String(data.placement || "dashboard"),
    order: Number(data.order ?? 0),
    active: data.active === true,
  };
}

export function createPromotionPaginationRouter({
  readCollectionPage, requireFirebaseAuth, requireAdmin, cursorSecret,
  customerPageSize = CUSTOMER_PAGE_SIZE, adminPageSize = ADMIN_PAGE_SIZE,
}) {
  if (typeof readCollectionPage !== "function" || !requireFirebaseAuth || !requireAdmin) {
    throw new TypeError("Paginated promotion readers and administrator middleware are required.");
  }
  if (![customerPageSize, adminPageSize].every((n) => Number.isInteger(n) && n >= 1 && n <= 100)) {
    throw new TypeError("Promotion page sizes must be between 1 and 100.");
  }
  const codec = typeof cursorSecret === "string" && Buffer.byteLength(cursorSecret, "utf8") >= 32
    ? createDataPlanCursorCodec({ secret: cursorSecret }) : null;
  const router = express.Router();

  async function readPage(req, res, { admin, placement }) {
    if (!codec) return res.status(503).json({ error: "Promotion pagination is not configured." });
    const scope = admin ? ADMIN_SCOPE : { networkId: placement, category: "active_promotions" };
    const token = req.query.cursor === undefined ? "" : String(req.query.cursor);
    let startAfter = [];
    if (token) {
      const decoded = codec.decode(token, scope);
      if (!decoded.ok) return res.status(400).json({ error: "The promotion page cursor is invalid, expired or belongs to another list. Reload the list." });
      startAfter = decoded.values;
    }
    try {
      const filters = admin
        ? []
        : [["active", "==", true], ["placement", "in", customerPlacements(placement)]];
      const result = await readCollectionPage("promotions", {
        filters,
        // Document-ID ordering lets admins locate legacy records missing
        // display fields so they can repair them.
        orderBy: admin ? [
          { field: "__name__", direction: "asc" },
        ] : [
          { field: "order", direction: "asc" },
          { field: "title", direction: "asc" },
          { field: "__name__", direction: "asc" },
        ],
        limit: admin ? adminPageSize : customerPageSize,
        startAfter,
      });
      const promotions = result.documents.map(mapPromotion).filter((item) => admin || (
        item.title && Number.isFinite(item.order) && item.order >= 0
        && item.active && customerPlacements(placement).includes(item.placement)
      ));
      const nextCursor = result.hasMore && result.nextCursor
        ? codec.encode({ ...scope, values: result.nextCursor }) : null;
      return res.set("Cache-Control", "no-store").json({
        promotions, hasMore: result.hasMore === true, nextCursor,
        pageSize: admin ? adminPageSize : customerPageSize,
      });
    } catch (error) {
      console.error("Promotion page read failed:", error?.message || error);
      return res.status(503).json({ error: "Promotions are temporarily unavailable." });
    }
  }

  router.get("/promotions/page", (req, res) => {
    const placement = String(req.query.placement || "dashboard").trim();
    if (!VALID_PLACEMENTS.has(placement)) return res.status(400).json({ error: "A valid promotion placement is required." });
    return readPage(req, res, { admin: false, placement });
  });
  router.get("/admin/promotions/page", requireFirebaseAuth, requireAdmin,
    (req, res) => readPage(req, res, { admin: true, placement: "" }));
  return router;
}

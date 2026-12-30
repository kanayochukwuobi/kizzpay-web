import express from "express";
import { createDataPlanCursorCodec } from "./dataPlanCursor.js";
import { normalizeDataPlanCategoryKey } from "./dataPlanCategoryModel.js";
import { inspectServiceAvailability } from "./catalogueAvailability.js";

const PAGE_SIZE = 24;
const MIGRATION_STATE_PATH = "catalogueMigrationState/dataPlanCategories";

function validDocumentId(value) {
  return typeof value === "string" && value.length > 0
    && value !== "." && value !== ".." && !value.includes("/")
    && !/^__.*__$/.test(value) && Buffer.byteLength(value, "utf8") <= 1500;
}

function mapPlan(document) {
  const data = document.data || {};
  return {
    id: document.id,
    networkId: String(data.networkId || ""),
    networkCode: String(data.networkCode || ""),
    networkName: String(data.networkName || ""),
    name: String(data.name || ""),
    dataAmount: String(data.dataAmount || data.volume || ""),
    validity: String(data.validity || ""),
    price: Number(data.price),
    category: String(data.category || ""),
    categoryLabel: String(data.categoryLabel || ""),
    description: String(data.description || ""),
    featured: data.featured === true,
    sortOrder: Number(data.sortOrder),
  };
}

export function createDataPlanPaginationRouter({
  readCollectionPage,
  readServiceCataloguePage = readCollectionPage,
  readDocument,
  cursorSecret,
  pageSize = PAGE_SIZE,
}) {
  if (typeof readCollectionPage !== "function" || typeof readDocument !== "function") {
    throw new TypeError("Catalogue readers are required for data-plan pagination.");
  }
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw new TypeError("Data-plan page size must be between 1 and 100.");
  }

  const cursorCodec = typeof cursorSecret === "string" && Buffer.byteLength(cursorSecret, "utf8") >= 32
    ? createDataPlanCursorCodec({ secret: cursorSecret })
    : null;
  const router = express.Router();

  async function requireMigrationReady(res) {
    const state = await readDocument(MIGRATION_STATE_PATH);
    const data = state?.data || {};
    if (data.status !== "ready" || data.version !== 1) {
      console.warn("Data-plan catalogue migration is not ready:", {
        status: data.status || "missing",
        version: Number.isInteger(data.version) ? data.version : null,
      });
      res.status(503).json({ error: "The data catalogue is being prepared. Please try again later." });
      return false;
    }
    return true;
  }

  async function requireActiveNetwork(networkId, res) {
    const network = await readDocument("airtimeNetworks/" + networkId);
    const data = network?.data || {};
    const status = data.status || (data.active === true ? "active" : "disabled");
    if (!network || status !== "active") {
      res.status(404).json({ error: "The selected network is unavailable." });
      return false;
    }
    return true;
  }

  router.get("/data-plan-categories", async (req, res) => {
    const networkId = String(req.query.networkId || "").trim();
    if (!networkId || networkId.length > 128 || !validDocumentId(networkId)) {
      return res.status(400).json({ error: "A valid networkId is required." });
    }
    if (!cursorCodec) {
      return res.status(503).json({ error: "Data-plan pagination is not configured." });
    }
    try {
      if (!await requireMigrationReady(res)) return;
      const service = await inspectServiceAvailability(readServiceCataloguePage, "Mobile Data");
      if (service.inconsistent) return res.status(503).json({ error: "Mobile Data availability is temporarily unavailable." });
      if (!service.active) return res.status(404).json({ error: "Mobile Data is currently unavailable." });
      if (!await requireActiveNetwork(networkId, res)) return;
      const categoryPage = await readCollectionPage("dataPlanCategories", {
        filters: [["networkId", "==", networkId]],
        orderBy: [{ field: "__name__", direction: "asc" }],
        limit: 100,
        startAfter: [],
      });
      if (categoryPage.hasMore) {
        return res.status(503).json({ error: "This network has too many data categories to display safely. Contact an administrator." });
      }
      const categories = categoryPage.documents.map(({ id, data }) => ({
        id: String(data.categoryKey || ""),
        label: String(data.label || ""),
        sortOrder: Number(data.sortOrder),
        activePlanCount: Number(data.activePlanCount || 0),
        documentId: id,
      })).filter((item) =>
        item.id && item.label && Number.isFinite(item.sortOrder)
        && item.sortOrder >= 0 && Number.isInteger(item.activePlanCount)
        && item.activePlanCount > 0
      ).sort((a, b) => a.sortOrder - b.sortOrder || a.label.localeCompare(b.label) || a.id.localeCompare(b.id))
        .map(({ documentId, ...item }) => item);
      return res.set("Cache-Control", "no-store").json({ categories });
    } catch (error) {
      console.error("Data-plan category endpoint error:", error?.message || error);
      return res.status(503).json({ error: "Data-plan categories are temporarily unavailable." });
    }
  });

  router.get("/data-plans/page", async (req, res) => {
    const networkId = String(req.query.networkId || "").trim();
    const category = normalizeDataPlanCategoryKey(req.query.category);
    const token = req.query.cursor === undefined ? "" : String(req.query.cursor);
    if (!networkId || networkId.length > 128 || !validDocumentId(networkId) || !category) {
      return res.status(400).json({ error: "A valid networkId and category are required." });
    }
    if (!cursorCodec) {
      return res.status(503).json({ error: "Data-plan pagination is not configured." });
    }

    let startAfter = [];
    if (token) {
      const decoded = cursorCodec.decode(token, { networkId, category });
      if (!decoded.ok) {
        return res.status(400).json({
          error: decoded.error === "cursor_scope_mismatch"
            ? "This page cursor does not match the selected network and category."
            : "The page cursor is invalid or expired. Reload the category to continue.",
        });
      }
      startAfter = decoded.values;
    }

    try {
      if (!await requireMigrationReady(res)) return;
      const service = await inspectServiceAvailability(readCollectionPage, "Mobile Data");
      if (service.inconsistent) return res.status(503).json({ error: "Mobile Data availability is temporarily unavailable." });
      if (!service.active) return res.status(404).json({ error: "Mobile Data is currently unavailable." });
      if (!await requireActiveNetwork(networkId, res)) return;
      const page = await readCollectionPage("dataPlans", {
        filters: [
          ["networkId", "==", networkId],
          ["category", "==", category],
          ["status", "==", "active"],
        ],
        orderBy: [
          { field: "featured", direction: "desc" },
          { field: "sortOrder", direction: "asc" },
          { field: "price", direction: "asc" },
          { field: "__name__", direction: "asc" },
        ],
        limit: pageSize,
        startAfter,
      });
      const plans = page.documents.map(mapPlan).filter((plan) =>
        plan.name && plan.category === category && plan.categoryLabel
        && plan.dataAmount && Number.isFinite(plan.price) && plan.price > 0
      );
      const nextCursor = page.hasMore && page.nextCursor
        ? cursorCodec.encode({ networkId, category, values: page.nextCursor })
        : null;
      return res.set("Cache-Control", "no-store").json({
        plans,
        hasMore: page.hasMore === true,
        nextCursor,
        pageSize,
      });
    } catch (error) {
      console.error("Paginated data-plans endpoint error:", error?.message || error);
      return res.status(503).json({ error: "Data plans are temporarily unavailable." });
    }
  });

  return router;
}

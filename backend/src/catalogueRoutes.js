import express from "express";

const SERVICE_PRODUCT_TYPES = new Set(["gift_cards", "foreign_numbers", "cable_tv", "electricity"]);

function readFirestoreValue(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) return value;
  if ("stringValue" in value) return value.stringValue;
  if ("integerValue" in value) return Number(value.integerValue);
  if ("doubleValue" in value) return value.doubleValue;
  if ("booleanValue" in value) return value.booleanValue;
  if ("timestampValue" in value) return value.timestampValue;
  return value;
}

function mapFirestoreDocument(document) {
  const fields = document.data || {};
  const value = (key) => readFirestoreValue(fields[key]);
  return { id: document.id, value };
}

export function createCatalogueRouter({ readCollection, projectId }) {
  if (typeof readCollection !== "function") {
    throw new TypeError("A catalogue collection reader is required.");
  }
  const router = express.Router();

  router.get("/promotions", async (req, res) => {
    if (!projectId) return res.status(503).json({ error: "Promotions are not configured." });
    try {
      const placement = String(req.query.placement || "dashboard");
      const documents = await readCollection("promotions", [["active", "==", true]]);
      const promotions = documents.map((document) => {
        const data = document.data;
        return {
          id: document.id,
          label: data.label || "KIZZPAY OFFER",
          title: data.title || "",
          description: data.description || "",
          action: data.action || "Explore offer",
          imageUrl: data.imageUrl || "",
          linkUrl: data.linkUrl || "",
          placement: data.placement || "dashboard",
          order: Number(data.order ?? 0),
        };
      }).filter((promotion) => {
        const placements = promotion.placement === "both"
          ? ["dashboard", "more_services", "airtime"]
          : [promotion.placement];
        return promotion.title && placements.includes(placement);
      }).sort((a, b) => a.order - b.order);
      return res.set("Cache-Control", "no-store").json({ promotions });
    } catch (error) {
      console.error("Promotions endpoint error:", error?.message);
      return res.status(503).json({ error: "Promotions are temporarily unavailable." });
    }
  });

  router.get("/services/status", async (req, res) => {
    if (!projectId) return res.status(503).json({ error: "Service catalogue is not configured." });
    const requestedName = String(req.query.name || "").trim();
    if (!["Airtime", "Mobile Data"].includes(requestedName)) {
      return res.status(400).json({ error: "A supported service name is required." });
    }
    try {
      const documents = await readCollection("serviceCatalog", [["name", "==", requestedName]]);
      const matches = documents.filter(({ data = {} }) => String(data.name || "") === requestedName);
      if (matches.length > 1) return res.status(409).json({ error: "The service catalogue contains duplicate entries for this service." });
      const document = matches[0];
      const status = document ? String(document.data.status || "coming_soon") : "disabled";
      if (!["active", "coming_soon", "disabled"].includes(status)) {
        return res.status(503).json({ error: "The service status is invalid. Contact an administrator." });
      }
      return res.set("Cache-Control", "no-store").json({
        service: document ? { id: document.id, name: requestedName, status } : null,
      });
    } catch (error) {
      console.error("Service status endpoint error:", error?.message || error);
      return res.status(503).json({ error: "Service availability is temporarily unavailable." });
    }
  });

  router.get("/services", async (_req, res) => {
    if (!projectId) return res.status(503).json({ error: "Service catalogue is not configured." });
    try {
      const documents = await readCollection("serviceCatalog");
      const categoryOrder = ["Airtime & Data", "Bills & Utilities", "Digital & Fun", "More"];
      const services = documents.map(({ id, data }) => ({
        id,
        name: data.name || "",
        category: data.category || "",
        description: data.description || "",
        icon: data.icon || "Smartphone",
        keywords: data.keywords || "",
        status: data.status || "coming_soon",
        sortOrder: Number(data.sortOrder ?? 0),
      })).filter((service) =>
        service.name && categoryOrder.includes(service.category)
        && ["active", "coming_soon"].includes(service.status)
      ).sort((a, b) =>
        categoryOrder.indexOf(a.category) - categoryOrder.indexOf(b.category)
        || a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)
      );
      return res.set("Cache-Control", "no-store").json({ services });
    } catch (error) {
      console.error("Service catalogue endpoint error:", error?.message);
      return res.status(503).json({ error: "Service catalogue is temporarily unavailable." });
    }
  });

  router.get("/service-products", async (req, res) => {
    const service = String(req.query.service || "").trim();
    if (!SERVICE_PRODUCT_TYPES.has(service)) return res.status(400).json({ error: "A valid service is required." });
    if (!projectId) return res.status(503).json({ error: "Service catalogue is not configured." });
    try {
      const products = (await readCollection("serviceProducts", [["service", "==", service]])).map((document) => {
        const { id, value } = mapFirestoreDocument(document);
        return { id, service: value("service") || "", name: value("name") || "", description: value("description") || "", imageUrl: value("imageUrl") || "", category: value("category") || "", price: Number(value("price") || 0), currency: value("currency") || "NGN", sortOrder: Number(value("sortOrder") ?? 0), active: value("active") === true };
      }).filter((item) => item.service === service && item.name && item.active)
        .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
      return res.set("Cache-Control", "no-store").json({ products });
    } catch (error) {
      console.error(`Service products endpoint error (${service}):`, error);
      return res.status(500).json({ error: "Unable to load service products." });
    }
  });

  router.get("/games", async (_req, res) => {
    if (!projectId) return res.status(503).json({ error: "Games are not configured." });
    try {
      const games = (await readCollection("games", [["active", "==", true]])).map((document) => {
        const { id, value } = mapFirestoreDocument(document);
        return { id, name: value("name") || "", description: value("description") || "", imageUrl: value("imageUrl") || "", playerIdLabel: value("playerIdLabel") || "Player ID", playerIdHint: value("playerIdHint") || "", instructions: value("instructions") || "", active: value("active") === true, sortOrder: Number(value("sortOrder") ?? 0) };
      }).filter((game) => game.name && game.active).sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
      return res.set("Cache-Control", "no-store").json({ games });
    } catch (error) {
      console.error("Games catalogue endpoint error:", error);
      return res.status(500).json({ error: "Unable to load games." });
    }
  });

  router.get("/game-packs", async (req, res) => {
    if (!projectId) return res.status(503).json({ error: "Game packs are not configured." });
    const gameId = String(req.query.gameId || "").trim();
    if (!gameId) return res.status(400).json({ error: "A gameId is required." });
    try {
      const packs = (await readCollection("gamePacks", [["gameId", "==", gameId]])).map((document) => {
        const { id, value } = mapFirestoreDocument(document);
        return { id, gameId: String(value("gameId") || ""), name: value("name") || "", description: value("description") || "", price: Number(value("price") || 0), currency: value("currency") || "NGN", sortOrder: Number(value("sortOrder") ?? 0), active: value("active") === true };
      }).filter((pack) => pack.gameId === gameId && pack.name && pack.price > 0 && pack.active)
        .sort((a, b) => a.sortOrder - b.sortOrder || a.price - b.price);
      return res.set("Cache-Control", "no-store").json({ packs });
    } catch (error) {
      console.error("Game packs catalogue endpoint error:", error);
      return res.status(500).json({ error: "Unable to load game packs." });
    }
  });

  router.get("/airtime-networks", async (_req, res) => {
    if (!projectId) return res.status(503).json({ error: "Airtime networks are not configured." });
    try {
      const documents = await readCollection("airtimeNetworks");
      const networks = documents.map(({ id, data }) => {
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
      }).filter((network) => network.name && ["active", "coming_soon", "disabled"].includes(network.status))
        .sort((a, b) => a.sortOrder - b.sortOrder);
      return res.set("Cache-Control", "no-store").json({ networks });
    } catch (error) {
      console.error("Airtime networks endpoint error:", error?.message);
      return res.status(503).json({ error: "Airtime networks are temporarily unavailable." });
    }
  });

  router.get("/data-plans", async (req, res) => {
    if (!projectId) return res.status(503).json({ error: "Data plans are not configured." });
    try {
      const requestedNetworkId = String(req.query.networkId || "").trim();
      const requestedNetworkCode = String(req.query.networkCode || "").trim().toUpperCase();
      const requestedCategory = String(req.query.category || "").trim().toLowerCase();
      if (!requestedNetworkId && !requestedNetworkCode) {
        return res.status(400).json({ error: "A networkId or networkCode is required." });
      }
      let documents;
      if (requestedNetworkId && requestedNetworkCode) {
        const [byId, byNetworkCode, byLegacyCode] = await Promise.all([
          readCollection("dataPlans", [["networkId", "==", requestedNetworkId]]),
          readCollection("dataPlans", [["networkCode", "==", requestedNetworkCode]]),
          readCollection("dataPlans", [["code", "==", requestedNetworkCode]]),
        ]);
        documents = [...new Map([...byId, ...byNetworkCode, ...byLegacyCode].map((item) => [item.id, item])).values()];
      } else if (requestedNetworkId) {
        documents = await readCollection("dataPlans", [["networkId", "==", requestedNetworkId]]);
      } else {
        const [byNetworkCode, byLegacyCode] = await Promise.all([
          readCollection("dataPlans", [["networkCode", "==", requestedNetworkCode]]),
          readCollection("dataPlans", [["code", "==", requestedNetworkCode]]),
        ]);
        documents = [...new Map([...byNetworkCode, ...byLegacyCode].map((item) => [item.id, item])).values()];
      }
      const plans = documents.map((document) => {
        const fields = document.data || {};
        const value = (key) => readFirestoreValue(fields[key]);
        const networkCode = String(value("networkCode") || value("code") || "").toUpperCase();
        return {
          id: document.id,
          networkId: String(value("networkId") || ""),
          networkCode,
          networkName: String(value("networkName") || ""),
          name: String(value("name") || ""),
          dataAmount: String(value("dataAmount") || value("volume") || ""),
          validity: String(value("validity") || ""),
          price: Number(value("price") || 0),
          category: String(value("category") || "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, ""),
          categoryLabel: String(value("categoryLabel") || value("category") || "").replace(/[_-]+/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase()),
          categoryOrder: Number(value("categoryOrder") ?? 0),
          description: String(value("description") || ""),
          featured: value("featured") === true,
          sortOrder: Number(value("sortOrder") ?? 0),
          status: String(value("status") || "disabled"),
        };
      }).filter((plan) => {
        const networkMatches = (!requestedNetworkId && !requestedNetworkCode)
          || (requestedNetworkId && plan.networkId === requestedNetworkId)
          || (requestedNetworkCode && plan.networkCode === requestedNetworkCode);
        return plan.name && plan.category && plan.categoryLabel && plan.price > 0 && plan.dataAmount && plan.status === "active"
          && networkMatches && (!requestedCategory || plan.category === requestedCategory);
      }).sort((a, b) => Number(b.featured) - Number(a.featured) || a.sortOrder - b.sortOrder || a.price - b.price || a.id.localeCompare(b.id));

      // Category metadata currently lives on individual plan documents. Aggregate
      // every matching plan so featured-plan ordering cannot accidentally decide
      // a category's display order or label.
      const categoryMap = new Map();
      for (const plan of plans) {
        const existing = categoryMap.get(plan.category);
        if (!existing) {
          categoryMap.set(plan.category, { id: plan.category, label: plan.categoryLabel, sortOrder: plan.categoryOrder });
          continue;
        }
        if (plan.categoryOrder < existing.sortOrder
          || (plan.categoryOrder === existing.sortOrder && plan.categoryLabel.localeCompare(existing.label) < 0)) {
          existing.label = plan.categoryLabel;
          existing.sortOrder = plan.categoryOrder;
        }
      }
      const categories = [...categoryMap.values()].sort((a, b) => a.sortOrder - b.sortOrder || a.label.localeCompare(b.label));
      const customerPlans = plans.map(({ status, categoryOrder, ...plan }) => plan);
      return res.set("Cache-Control", "no-store").json({ plans: customerPlans, categories });
    } catch (error) {
      console.error("Data plans endpoint error:", error);
      return res.status(500).json({ error: "Unable to load data plans." });
    }
  });

  return router;
}

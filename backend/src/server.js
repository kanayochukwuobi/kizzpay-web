import "dotenv/config";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import { requireAdmin, requireFirebaseAuth } from "./authMiddleware.js";
import { getFirestore } from "firebase-admin/firestore";
import { getFirebaseAdminApp } from "./firebaseAdmin.js";
import { readFirestoreCollection } from "./firestoreCollectionReader.js";
import { createFirestoreWalletReadStore } from "./wallet/firestoreWalletReadStore.js";
import { createWalletRouter } from "./wallet/walletRoutes.js";
import { createConfiguredPaymentProvider } from "./payments/paymentProviderConfig.js";
import {
  createFirebaseWalletFundingComponents,
} from "./payments/firebaseWalletFunding.js";
import { createWalletFundingRouter } from "./payments/walletFundingRoutes.js";
import {
  createPaystackWebhookRouter,
  getPaystackWebhookSecret,
} from "./payments/paystackWebhook.js";

const app = express();
const PORT = process.env.PORT || 5000;
const FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID;

app.use(helmet());
app.use(cors({ origin: process.env.FRONTEND_URL || "http://localhost:3000" }));
app.use(express.json({
  limit: "256kb",
  verify(req, _res, buffer) {
    // Preserve exact bytes for Paystack-Signature verification before JSON parsing.
    req.rawBody = Buffer.from(buffer);
  },
}));
app.disable("x-powered-by");

// Per-IP API throttling for this single backend instance.
// Use a shared store such as Redis when running multiple instances.
const apiRequestCounts = new Map();
const API_WINDOW_MS = 60_000;
const API_MAX_REQUESTS = 120;
app.use("/api", (req, res, next) => {
  const now = Date.now();
  const key = req.ip || req.socket.remoteAddress || "unknown";
  let entry = apiRequestCounts.get(key);
  if (!entry || now - entry.startedAt >= API_WINDOW_MS) {
    entry = { startedAt: now, count: 0 };
    apiRequestCounts.set(key, entry);
  }
  entry.count += 1;
  if (apiRequestCounts.size > 10_000) {
    for (const [ip, item] of apiRequestCounts) {
      if (now - item.startedAt >= API_WINDOW_MS) apiRequestCounts.delete(ip);
    }
  }
  res.set("RateLimit-Limit", String(API_MAX_REQUESTS));
  res.set("RateLimit-Remaining", String(Math.max(0, API_MAX_REQUESTS - entry.count)));
  if (entry.count > API_MAX_REQUESTS) {
    res.set("Retry-After", String(Math.max(1, Math.ceil((entry.startedAt + API_WINDOW_MS - now) / 1000))));
    return res.status(429).json({ error: "Too many requests. Please try again shortly." });
  }
  next();
});

// Authenticated diagnostic endpoint: verifies Firebase ID tokens server-side.
app.get("/api/auth/me", requireFirebaseAuth, (req, res) => {
  res.set("Cache-Control", "no-store").json({
    uid: req.firebaseUser.uid,
    email: req.firebaseUser.email || null,
    emailVerified: req.firebaseUser.email_verified === true,
  });
});

// Admin diagnostic endpoint: also checks the trusted users/{uid}.role record.
app.get("/api/admin/auth-check", requireFirebaseAuth, requireAdmin, (_req, res) => {
  res.set("Cache-Control", "no-store").json({ authorized: true, role: "admin" });
});

// Wallet availability is controlled by administrators. Missing settings default
// to locked so unfinished wallet functionality is never exposed accidentally.
app.get("/api/platform/features", async (_req, res) => {
  try {
    const db = getFirestore(getFirebaseAdminApp());
    const snapshot = await db.collection("platformSettings").doc("features").get();
    const available = snapshot.exists && snapshot.data()?.walletAvailable === true;
    return res.set("Cache-Control", "no-store").json({ walletAvailable: available, walletStatus: available ? "available" : "coming_soon" });
  } catch (error) {
    console.error("Platform feature settings read failed:", error?.message);
    return res.status(503).json({ error: "Platform settings are temporarily unavailable." });
  }
});

app.put("/api/admin/platform/features", requireFirebaseAuth, requireAdmin, async (req, res) => {
  if (typeof req.body?.walletAvailable !== "boolean") {
    return res.status(400).json({ error: "walletAvailable must be a boolean." });
  }
  try {
    const db = getFirestore(getFirebaseAdminApp());
    await db.collection("platformSettings").doc("features").set({
      walletAvailable: req.body.walletAvailable,
      updatedAt: new Date().toISOString(),
      updatedBy: req.firebaseUser.uid,
    }, { merge: true });
    return res.set("Cache-Control", "no-store").json({
      walletAvailable: req.body.walletAvailable,
      walletStatus: req.body.walletAvailable ? "available" : "coming_soon",
    });
  } catch (error) {
    console.error("Platform feature settings update failed:", error?.message);
    return res.status(500).json({ error: "Unable to update platform settings." });
  }
});

app.get("/api/health", (_req, res) => {
  res.json({ status: "ok", service: "KizzPay API", timestamp: new Date().toISOString() });
});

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

app.get("/api/promotions", async (req, res) => {
  if (!FIREBASE_PROJECT_ID) return res.status(503).json({ error: "Promotions are not configured." });
  try {
    const placement = String(req.query.placement || "dashboard");
    const documents = await readCatalogueCollection("promotions", [["active", "==", true]]);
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


app.get("/api/services", async (_req, res) => {
  if (!FIREBASE_PROJECT_ID) return res.status(503).json({ error: "Service catalogue is not configured." });
  try {
    const documents = await readCatalogueCollection("serviceCatalog");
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


async function readCatalogueCollection(collectionName, filters = []) {
  const db = getFirestore(getFirebaseAdminApp());
  return readFirestoreCollection(db, collectionName, filters);
}

function mapFirestoreDocument(document) {
  const fields = document.data || {};
  const value = (key) => readFirestoreValue(fields[key]);
  return { id: document.id, value };
}

const SERVICE_PRODUCT_TYPES = new Set(["gift_cards", "foreign_numbers", "cable_tv", "electricity"]);

app.get("/api/service-products", async (req, res) => {
  const service = String(req.query.service || "").trim();
  if (!SERVICE_PRODUCT_TYPES.has(service)) return res.status(400).json({ error: "A valid service is required." });
  if (!FIREBASE_PROJECT_ID) return res.status(503).json({ error: "Service catalogue is not configured." });
  try {
    const products = (await readCatalogueCollection("serviceProducts", [["service", "==", service]])).map((document) => {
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

app.get("/api/games", async (_req, res) => {
  if (!FIREBASE_PROJECT_ID) return res.status(503).json({ error: "Games are not configured." });
  try {
    const games = (await readCatalogueCollection("games", [["active", "==", true]])).map((document) => {
      const { id, value } = mapFirestoreDocument(document);
      return { id, name: value("name") || "", description: value("description") || "", imageUrl: value("imageUrl") || "", playerIdLabel: value("playerIdLabel") || "Player ID", playerIdHint: value("playerIdHint") || "", instructions: value("instructions") || "", active: value("active") === true, sortOrder: Number(value("sortOrder") ?? 0) };
    }).filter((game) => game.name && game.active).sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
    return res.set("Cache-Control", "no-store").json({ games });
  } catch (error) {
    console.error("Games catalogue endpoint error:", error);
    return res.status(500).json({ error: "Unable to load games." });
  }
});

app.get("/api/game-packs", async (req, res) => {
  if (!FIREBASE_PROJECT_ID) return res.status(503).json({ error: "Game packs are not configured." });
  const gameId = String(req.query.gameId || "").trim();
  if (!gameId) return res.status(400).json({ error: "A gameId is required." });
  try {
    const packs = (await readCatalogueCollection("gamePacks", [["gameId", "==", gameId]])).map((document) => {
      const { id, value } = mapFirestoreDocument(document);
      return { id, gameId: String(value("gameId") || ""), name: value("name") || "", description: value("description") || "", price: Number(value("price") || 0), currency: value("currency") || "NGN", sortOrder: Number(value("sortOrder") ?? 0), active: value("active") === true };
    }).filter((pack) => pack.gameId === gameId && pack.name && pack.price > 0 && pack.active).sort((a, b) => a.sortOrder - b.sortOrder || a.price - b.price);
    return res.set("Cache-Control", "no-store").json({ packs });
  } catch (error) {
    console.error("Game packs endpoint error:", error);
    return res.status(500).json({ error: "Unable to load game packs." });
  }
});

app.get("/api/airtime-networks", async (_req, res) => {
  if (!FIREBASE_PROJECT_ID) return res.status(503).json({ error: "Airtime networks are not configured." });
  try {
    const documents = await readCatalogueCollection("airtimeNetworks");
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


app.get("/api/data-plans", async (req, res) => {
  if (!FIREBASE_PROJECT_ID) return res.status(503).json({ error: "Data plans are not configured." });
  try {
    const requestedNetworkId = String(req.query.networkId || "").trim();
    const requestedNetworkCode = String(req.query.networkCode || "").trim().toUpperCase();
    const requestedCategory = String(req.query.category || "").trim().toLowerCase();
    if (!requestedNetworkId && !requestedNetworkCode) {
      return res.status(400).json({ error: "A networkId or networkCode is required." });
    }
    // Keep each Firestore query to one equality field so it uses the built-in
    // single-field index; status/category are safely filtered after retrieval.
    let documents;
    if (requestedNetworkId && requestedNetworkCode) {
      // Support both current networkId records and older networkCode-only records.
      const [byId, byCode] = await Promise.all([
        readCatalogueCollection("dataPlans", [["networkId", "==", requestedNetworkId]]),
        readCatalogueCollection("dataPlans", [["networkCode", "==", requestedNetworkCode]]),
      ]);
      documents = [...new Map([...byId, ...byCode].map((item) => [item.id, item])).values()];
    } else if (requestedNetworkId) {
      documents = await readCatalogueCollection("dataPlans", [["networkId", "==", requestedNetworkId]]);
    } else if (requestedNetworkCode) {
      documents = await readCatalogueCollection("dataPlans", [["networkCode", "==", requestedNetworkCode]]);
    } else {
      documents = await readCatalogueCollection("dataPlans");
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
    }).sort((a, b) => Number(b.featured) - Number(a.featured) || a.sortOrder - b.sortOrder || a.price - b.price);

    const categoryMap = new Map();
    for (const plan of plans) {
      if (!categoryMap.has(plan.category)) {
        categoryMap.set(plan.category, {
          id: plan.category,
          label: plan.categoryLabel,
          sortOrder: plan.categoryOrder,
        });
      }
    }
    const categories = [...categoryMap.values()].sort((a, b) =>
      a.sortOrder - b.sortOrder || a.label.localeCompare(b.label)
    );
    const customerPlans = plans.map(({ status, categoryOrder, ...plan }) => plan);
    return res.set("Cache-Control", "no-store").json({ plans: customerPlans, categories });
  } catch (error) {
    console.error("Data plans endpoint error:", error);
    return res.status(500).json({ error: "Unable to load data plans." });
  }
});


// Read-only customer wallet APIs. Authentication supplies the UID; clients
// cannot choose another owner or write wallet balances through these routes.
const walletReadStore = {
  async listOwnerTransactions(ownerUid) {
    const db = getFirestore(getFirebaseAdminApp());
    return createFirestoreWalletReadStore({ db }).listOwnerTransactions(ownerUid);
  },
};
app.use("/api/wallets", createWalletRouter({
  requireFirebaseAuth,
  walletReadStore,
}));

// Payment processing remains disabled unless PAYMENT_PROVIDER=paystack_test.
// The webhook endpoint is mounted only when a separate Test Mode signing
// secret is configured. Live provider modes are deliberately unsupported.
const paymentProvider = createConfiguredPaymentProvider();
if (paymentProvider) {
  const { fundingService, paymentStore } = createFirebaseWalletFundingComponents({
    provider: paymentProvider,
  });
  app.use("/api/wallet-funding", createWalletFundingRouter({
    requireFirebaseAuth,
    fundingService,
  }));

  const webhookSecret = getPaystackWebhookSecret();
  if (webhookSecret) {
    app.use("/api/webhooks/paystack", createPaystackWebhookRouter({
      webhookSecret,
      paymentStore,
      fundingService,
    }));
  } else {
    console.warn("Paystack Test Mode webhook endpoint is disabled until PAYSTACK_WEBHOOK_SECRET is configured.");
  }
}

app.use((req, res) => res.status(404).json({ error: "Route not found" }));
app.listen(PORT, () => console.log(`KizzPay API running at http://localhost:${PORT}`));

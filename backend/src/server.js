import "dotenv/config";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import { requireAdmin, requireFirebaseAuth, requireSuperAdmin } from "./authMiddleware.js";
import { getFirestore } from "firebase-admin/firestore";
import { getFirebaseAdminApp } from "./firebaseAdmin.js";
import { readFirestoreCollection, readFirestoreCollectionPage, readFirestoreDocument } from "./firestoreCollectionReader.js";
import { createCachedCollectionReader } from "./catalogueReadCache.js";
import { createDataPlanPaginationRouter } from "./dataPlanPaginationRoutes.js";
import { createCatalogueRouter } from "./catalogueRoutes.js";
import { createAirtimeNetworkPaginationRouter } from "./airtimeNetworkPaginationRoutes.js";
import { createDataPlanAdminRouter } from "./dataPlanAdminRoutes.js";
import { createServiceProductPaginationRouter } from "./serviceProductPaginationRoutes.js";
import { createGamePaginationRouter } from "./gamePaginationRoutes.js";
import { createPromotionPaginationRouter } from "./promotionPaginationRoutes.js";
import { createServiceCataloguePaginationRouter } from "./serviceCataloguePaginationRoutes.js";
import { createAirtimeNetworkAdminPaginationRouter } from "./airtimeNetworkAdminPaginationRoutes.js";
import { createAdminOverviewRouter } from "./adminOverviewRoutes.js";
import { createSecurityEventRecorder } from "./securityEventRecorder.js";
import { createSecurityEventRouter } from "./securityEventRoutes.js";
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
app.disable("x-powered-by");

// Persist one security event per source/category/window for authentication,
// authorization, rate-limit and server-error responses. Raw IPs and credentials
// are never stored. Configure SECURITY_LOG_HMAC_SECRET to enable pseudonymous
// network correlation in the protected super-admin log.
const recordSecurityEvent = createSecurityEventRecorder({
  hashSecret: process.env.SECURITY_LOG_HMAC_SECRET || "",
  writeEvent: async (event) => {
    const db = getFirestore(getFirebaseAdminApp());
    await db.collection("securityEvents").add(event);
  },
});
app.use("/api", (req, res, next) => {
  res.once("finish", () => recordSecurityEvent(req, res));
  next();
});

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

// Apply request throttling before parsing JSON bodies, so oversized or malformed
// request traffic is counted before it consumes JSON parsing work.
app.use(express.json({
  limit: "256kb",
  verify(req, _res, buffer) {
    // Preserve exact bytes for Paystack-Signature verification before JSON parsing.
    req.rawBody = Buffer.from(buffer);
  },
}));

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

async function readCatalogueCollectionUncached(collectionName, filters = []) {
  const db = getFirestore(getFirebaseAdminApp());
  return readFirestoreCollection(db, collectionName, filters);
}

// Public catalogue data changes infrequently. A short bounded cache reduces
// repeated Firestore reads and coalesces simultaneous identical requests.
const readCatalogueCollection = createCachedCollectionReader({
  readCollection: readCatalogueCollectionUncached,
  ttlMs: 10_000,
  maxEntries: 250,
});

async function readCatalogueCollectionPage(collectionName, options) {
  const db = getFirestore(getFirebaseAdminApp());
  return readFirestoreCollectionPage(db, collectionName, options);
}

async function countCatalogueDocuments(collectionName, filters = []) {
  const db = getFirestore(getFirebaseAdminApp());
  let query = db.collection(collectionName);
  for (const [field, operator, value] of filters) query = query.where(field, operator, value);
  const snapshot = await query.count().get();
  return snapshot.data().count;
}

async function readCatalogueDocument(documentPath) {
  const db = getFirestore(getFirebaseAdminApp());
  return readFirestoreDocument(db, documentPath);
}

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

app.use("/api", createCatalogueRouter({
  projectId: FIREBASE_PROJECT_ID,
  readCollectionPage: readCatalogueCollectionPage,
}));

app.use("/api", createAirtimeNetworkPaginationRouter({
  readCollectionPage: readCatalogueCollectionPage,
  cursorSecret: process.env.CATALOGUE_CURSOR_SECRET,
}));

app.use("/api", createDataPlanPaginationRouter({
  readCollection: readCatalogueCollection,
  readCollectionPage: readCatalogueCollectionPage,
  readDocument: readCatalogueDocument,
  cursorSecret: process.env.CATALOGUE_CURSOR_SECRET,
}));

app.use("/api/admin/data-plans", createDataPlanAdminRouter({
  getDb: () => getFirestore(getFirebaseAdminApp()),
  requireFirebaseAuth,
  requireAdmin,
  readCollectionPage: readCatalogueCollectionPage,
  readDocument: readCatalogueDocument,
  cursorSecret: process.env.CATALOGUE_CURSOR_SECRET,
}));

app.use("/api", createServiceProductPaginationRouter({
  readCollectionPage: readCatalogueCollectionPage,
  getDb: () => getFirestore(getFirebaseAdminApp()),
  requireFirebaseAuth,
  requireAdmin,
  cursorSecret: process.env.CATALOGUE_CURSOR_SECRET,
}));

app.use("/api", createGamePaginationRouter({
  readCollectionPage: readCatalogueCollectionPage,
  requireFirebaseAuth,
  requireAdmin,
  cursorSecret: process.env.CATALOGUE_CURSOR_SECRET,
}));

app.use("/api", createPromotionPaginationRouter({
  readCollectionPage: readCatalogueCollectionPage,
  requireFirebaseAuth,
  requireAdmin,
  cursorSecret: process.env.CATALOGUE_CURSOR_SECRET,
}));

app.use("/api", createServiceCataloguePaginationRouter({
  readCollectionPage: readCatalogueCollectionPage,
  requireFirebaseAuth,
  requireAdmin,
  cursorSecret: process.env.CATALOGUE_CURSOR_SECRET,
}));

app.use("/api", createAdminOverviewRouter({
  countDocuments: countCatalogueDocuments,
  requireFirebaseAuth,
  requireAdmin,
}));

app.use("/api", createSecurityEventRouter({
  readCollectionPage: readCatalogueCollectionPage,
  requireFirebaseAuth,
  requireSuperAdmin,
  cursorSecret: process.env.CATALOGUE_CURSOR_SECRET,
}));

app.use("/api", createAirtimeNetworkAdminPaginationRouter({
  readCollectionPage: readCatalogueCollectionPage,
  requireFirebaseAuth,
  requireAdmin,
  cursorSecret: process.env.CATALOGUE_CURSOR_SECRET,
}));


// Read-only customer wallet APIs. Authentication supplies the UID; clients
// cannot choose another owner or write wallet balances through these routes.
const walletReadStore = {
  async getOwnerWalletBalances(ownerUid) {
    const db = getFirestore(getFirebaseAdminApp());
    return createFirestoreWalletReadStore({ db }).getOwnerWalletBalances(ownerUid);
  },
  async listOwnerTransactionsPage(ownerUid, options) {
    const db = getFirestore(getFirebaseAdminApp());
    return createFirestoreWalletReadStore({ db }).listOwnerTransactionsPage(ownerUid, options);
  },
  async getOwnerTransaction(ownerUid, ledgerId) {
    const db = getFirestore(getFirebaseAdminApp());
    return createFirestoreWalletReadStore({ db }).getOwnerTransaction(ownerUid, ledgerId);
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

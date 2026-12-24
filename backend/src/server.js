import "dotenv/config";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import { createIpRateLimiter } from "./apiRateLimiter.js";
import { requireAdmin, requireFirebaseAuth, requireSuperAdmin } from "./authMiddleware.js";
import { getFirestore } from "firebase-admin/firestore";
import { getFirebaseAdminApp } from "./firebaseAdmin.js";
import { readFirestoreCollectionPage, readFirestoreDocument } from "./firestoreCollectionReader.js";
import { createCachedCollectionPageReader } from "./catalogueReadCache.js";
import { createDataPlanPaginationRouter } from "./dataPlanPaginationRoutes.js";
import { createCatalogueRouter } from "./catalogueRoutes.js";
import { createAirtimeNetworkPaginationRouter } from "./airtimeNetworkPaginationRoutes.js";
import { createDataPlanAdminRouter } from "./dataPlanAdminRoutes.js";
import { createServiceProductPaginationRouter } from "./serviceProductPaginationRoutes.js";
import { createServiceProductAdminRouter } from "./serviceProductAdminRoutes.js";
import { createGamePaginationRouter } from "./gamePaginationRoutes.js";
import { createGameAdminRouter } from "./gameAdminRoutes.js";
import { createPromotionPaginationRouter } from "./promotionPaginationRoutes.js";
import { createPromotionAdminRouter } from "./promotionAdminRoutes.js";
import { createServiceCataloguePaginationRouter } from "./serviceCataloguePaginationRoutes.js";
import { createServiceCatalogueAdminRouter } from "./serviceCatalogueAdminRoutes.js";
import { createAirtimeNetworkAdminPaginationRouter } from "./airtimeNetworkAdminPaginationRoutes.js";
import { createAirtimeNetworkAdminRouter } from "./airtimeNetworkAdminRoutes.js";
import { createAdminOverviewRouter } from "./adminOverviewRoutes.js";
import { createAdminAuditRecorder } from "./adminAuditRecorder.js";
import { createSecurityEventRecorder } from "./securityEventRecorder.js";
import { createSecurityEventRouter } from "./securityEventRoutes.js";
import { createSessionAuditRouter } from "./sessionAuditRoutes.js";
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
import { createPaymentReconciliationRouter } from "./paymentReconciliationRoutes.js";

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
  maxEventsPerWindow: 60,
  writeEvent: async (event) => {
    const db = getFirestore(getFirebaseAdminApp());
    await db.collection("securityEvents").add(event);
  },
});
app.use("/api", (req, res, next) => {
  res.once("finish", () => recordSecurityEvent(req, res));
  next();
});

// Per-IP throttling is a single-instance fallback. Its in-memory map is
// capped; use a shared store and edge controls when the service is hosted across
// multiple backend instances.
app.use("/api", createIpRateLimiter({
  windowMs: 60_000,
  maxRequests: 120,
  burstCapacity: 30,
  maxTrackedIps: 10_000,
}));

// Apply request throttling before parsing JSON bodies, so oversized or malformed
// request traffic is counted before it consumes JSON parsing work.
app.use(express.json({
  limit: "256kb",
  verify(req, _res, buffer) {
    // Preserve exact bytes for Paystack-Signature verification before JSON parsing.
    req.rawBody = Buffer.from(buffer);
  },
}));

// Capture successful administrator mutations without storing submitted values.
// Only safe field names, actor UID, resource metadata and a pseudonymous IP hash are retained.
app.use("/api", createAdminAuditRecorder({
  hashSecret: process.env.SECURITY_LOG_HMAC_SECRET || "",
  maxEventsPerWindow: 60,
  writeEvent: async (event) => {
    const db = getFirestore(getFirebaseAdminApp());
    await db.collection("securityEvents").add(event);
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

async function readCatalogueCollectionPageUncached(collectionName, options) {
  const db = getFirestore(getFirebaseAdminApp());
  return readFirestoreCollectionPage(db, collectionName, options);
}

// Cache bounded page reads for ten seconds. Query filters and cursors are part
// of the cache key, so one customer's page cannot be substituted for another.
const readCatalogueCollectionPage = createCachedCollectionPageReader({
  readCollectionPage: readCatalogueCollectionPageUncached,
  ttlMs: 10_000,
  maxEntries: 250,
});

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
    const comingSoon = !snapshot.exists || snapshot.data()?.walletComingSoon !== false;
    return res.set("Cache-Control", "no-store").json({ walletComingSoon: comingSoon, walletStatus: comingSoon ? "coming_soon" : "temporarily_unavailable" });
  } catch (error) {
    console.error("Platform feature settings read failed:", error?.message);
    return res.status(503).json({ error: "Platform settings are temporarily unavailable." });
  }
});

app.put("/api/admin/platform/features", requireFirebaseAuth, requireAdmin, async (req, res) => {
  if (typeof req.body?.walletComingSoon !== "boolean") {
    return res.status(400).json({ error: "walletComingSoon must be a boolean." });
  }
  try {
    const db = getFirestore(getFirebaseAdminApp());
    await db.collection("platformSettings").doc("features").set({
      walletComingSoon: req.body.walletComingSoon,
      updatedAt: new Date().toISOString(),
      updatedBy: req.firebaseUser.uid,
    }, { merge: true });
    return res.set("Cache-Control", "no-store").json({
      walletComingSoon: req.body.walletComingSoon,
      walletStatus: req.body.walletComingSoon ? "coming_soon" : "temporarily_unavailable",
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

app.use("/api/admin/service-products", createServiceProductAdminRouter({
  getDb: () => getFirestore(getFirebaseAdminApp()),
  requireFirebaseAuth,
  requireAdmin,
}));

app.use("/api", createGamePaginationRouter({
  readCollectionPage: readCatalogueCollectionPage,
  requireFirebaseAuth,
  requireAdmin,
  cursorSecret: process.env.CATALOGUE_CURSOR_SECRET,
}));

app.use("/api/admin", createGameAdminRouter({
  getDb: () => getFirestore(getFirebaseAdminApp()),
  requireFirebaseAuth,
  requireAdmin,
}));

app.use("/api", createPromotionPaginationRouter({
  readCollectionPage: readCatalogueCollectionPage,
  requireFirebaseAuth,
  requireAdmin,
  cursorSecret: process.env.CATALOGUE_CURSOR_SECRET,
}));

app.use("/api/admin/promotions", createPromotionAdminRouter({
  getDb: () => getFirestore(getFirebaseAdminApp()),
  requireFirebaseAuth,
  requireAdmin,
}));

app.use("/api", createServiceCataloguePaginationRouter({
  readCollectionPage: readCatalogueCollectionPage,
  requireFirebaseAuth,
  requireAdmin,
  cursorSecret: process.env.CATALOGUE_CURSOR_SECRET,
}));

app.use("/api/admin/services", createServiceCatalogueAdminRouter({
  getDb: () => getFirestore(getFirebaseAdminApp()),
  requireFirebaseAuth,
  requireAdmin,
}));

app.use("/api", createAdminOverviewRouter({
  countDocuments: countCatalogueDocuments,
  requireFirebaseAuth,
  requireAdmin,
}));

app.use("/api", createSessionAuditRouter({
  requireFirebaseAuth,
  hashSecret: process.env.SECURITY_LOG_HMAC_SECRET || "",
  writeEvent: async (event) => {
    const db = getFirestore(getFirebaseAdminApp());
    await db.collection("securityEvents").add(event);
  },
}));

app.use("/api", createPaymentReconciliationRouter({
  getDb: () => getFirestore(getFirebaseAdminApp()),
  readCollectionPage: readCatalogueCollectionPageUncached,
  requireFirebaseAuth,
  requireSuperAdmin,
  cursorSecret: process.env.SECURITY_LOG_CURSOR_SECRET,
}));

app.use("/api", createSecurityEventRouter({
  // Security logs should not inherit the short public-catalogue cache.
  readCollectionPage: readCatalogueCollectionPageUncached,
  requireFirebaseAuth,
  requireSuperAdmin,
  cursorSecret: process.env.SECURITY_LOG_CURSOR_SECRET,
}));

app.use("/api", createAirtimeNetworkAdminPaginationRouter({
  readCollectionPage: readCatalogueCollectionPage,
  requireFirebaseAuth,
  requireAdmin,
  cursorSecret: process.env.CATALOGUE_CURSOR_SECRET,
}));

app.use("/api/admin/airtime-networks", createAirtimeNetworkAdminRouter({
  getDb: () => getFirestore(getFirebaseAdminApp()),
  requireFirebaseAuth,
  requireAdmin,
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
    paymentStore,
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

import "dotenv/config";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import { createIpRateLimiter } from "./apiRateLimiter.js";
import { createProviderIngressRateLimiter } from "./providerIngressRateLimiter.js";
import { requireAdmin, requireFirebaseAuth, requireSuperAdmin } from "./authMiddleware.js";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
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
import { createAdminAuditOutboxRouter } from "./adminAuditOutboxRoutes.js";
import { createAdminReadAccessRecorder } from "./adminReadAccessAudit.js";
import { createAdminReadAccessAuditRouter } from "./adminReadAccessAuditRoutes.js";
import { createSessionAuditRouter } from "./sessionAuditRoutes.js";
import { createFirestoreWalletReadStore } from "./wallet/firestoreWalletReadStore.js";
import { createWalletRouter } from "./wallet/walletRoutes.js";
import { createConfiguredPaymentProvider } from "./payments/paymentProviderConfig.js";
import {
  createFirebaseWalletFundingComponents,
} from "./payments/firebaseWalletFunding.js";
import { createWalletFundingRouter } from "./payments/walletFundingRoutes.js";
import { createWalletFundingAttemptsRouter } from "./payments/walletFundingAttemptsRoutes.js";
import { createFirestorePaymentAttemptReadStore } from "./payments/firestorePaymentAttemptReadStore.js";
import {
  createPaystackWebhookRouter,
  getPaystackWebhookSecret,
} from "./payments/paystackWebhook.js";
import { createFirestorePaystackWebhookEventStore } from "./payments/firestoreWebhookEventStore.js";
import { createPaystackWebhookWorker } from "./payments/paystackWebhookWorker.js";
import { createPaymentReconciliationRouter } from "./paymentReconciliationRoutes.js";
import { createPlatformFeatureRouter } from "./platformFeatureRoutes.js";
import { createFirestoreWithdrawalStore } from "./payments/firestoreWithdrawalStore.js";
import { createWithdrawalService } from "./payments/withdrawalService.js";
import { createWithdrawalRouter } from "./payments/withdrawalRoutes.js";
import { createPaystackTransferApprovalRouter } from "./payments/paystackTransferApprovalRoutes.js";
import { createAdminWithdrawalRouter } from "./payments/adminWithdrawalRoutes.js";
import { createWithdrawalReversalCaseRouter } from "./withdrawalReversalCaseRoutes.js";
import { createRefundHistoryRouter } from "./refundHistoryRoutes.js";
import { createRefundHistoryAccessRecorder } from "./refundHistoryAccessAudit.js";
import { createRefundHistoryAccessAuditRouter } from "./refundHistoryAccessRoutes.js";
import { createPaystackTransferAttemptRouter } from "./paystackTransferAttemptRoutes.js";
import { createTransactionPinService } from "./security/transactionPinService.js";
import { createTransactionPinRouter } from "./security/transactionPinRoutes.js";
import { createCustomerSettingsRouter } from "./customerSettingsRoutes.js";
import { createPaystackTransferApprovalCallbackRouter } from "./payments/paystackTransferApprovalCallbackRoutes.js";

const app = express();
const PORT = process.env.PORT || 5000;
const FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID;

app.use(helmet());
app.use(cors({ origin: process.env.FRONTEND_URL || "http://localhost:3000" }));
app.disable("x-powered-by");

// Persist bounded security events per source/category/method/route/window for
// authentication, authorization, rate-limit and server-error responses. Raw IPs
// are never stored. Configure SECURITY_LOG_HMAC_SECRET for pseudonymous
// network correlation in the protected super-admin log.
const recordSecurityEvent = createSecurityEventRecorder({
  hashSecret: process.env.SECURITY_LOG_HMAC_SECRET || "",
  maxEventsPerWindow: 60,
  writeEvent: async (event) => {
    const db = getFirestore(getFirebaseAdminApp());
    const eventRef = db.collection("securityEvents").doc(event.eventId);
    try {
      await eventRef.create(event);
    } catch (error) {
      // A retry may follow a successful Firestore create whose response was lost.
      if (error?.code === 6 || error?.code === "6" || error?.code === "already-exists") return;
      throw error;
    }
  },
});
app.use("/api", (req, res, next) => {
  res.once("finish", () => recordSecurityEvent(req, res));
  next();
});

// Per-IP throttling is a single-instance fallback. Its in-memory map is
// capped; use a shared store and edge controls when the service is hosted across
// multiple backend instances.
const apiRateLimiter = createIpRateLimiter({
  windowMs: 60_000,
  maxRequests: 120,
  burstCapacity: 30,
  maxTrackedIps: 10_000,
});
const paystackWebhookIngressRateLimiter = createIpRateLimiter({
  windowMs: 60_000,
  maxRequests: 600,
  burstCapacity: 200,
  maxTrackedIps: 2_000,
});
const transferApprovalIngressRateLimiter = createIpRateLimiter({
  windowMs: 60_000,
  maxRequests: 1_200,
  burstCapacity: 400,
  maxTrackedIps: 2_000,
});
app.use("/api", createProviderIngressRateLimiter({
  customerLimiter: apiRateLimiter,
  webhookLimiter: paystackWebhookIngressRateLimiter,
  transferCallbackLimiter: transferApprovalIngressRateLimiter,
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

// Capture successful and rejected authenticated administrator mutations without
// storing submitted values. Only safe field names, actor UID, resource metadata
// and a pseudonymous IP hash are retained.
app.use("/api", createAdminAuditRecorder({
  hashSecret: process.env.SECURITY_LOG_HMAC_SECRET || "",
  writeEvent: async (event) => {
    const db = getFirestore(getFirebaseAdminApp());
    const eventRef = db.collection("securityEvents").doc(event.eventId);
    try {
      await eventRef.create(event);
    } catch (error) {
      // A retry may follow a successful Firestore create whose response was lost.
      // Treat an existing deterministic document ID as an already-persisted event.
      if (error?.code === 6 || error?.code === "6" || error?.code === "already-exists") return;
      throw error;
    }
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

const adminReadAccessRecorder = createAdminReadAccessRecorder({
  writeEvent: async (event) => {
    const db = getFirestore(getFirebaseAdminApp());
    const eventRef = db.collection("adminReadAccessEvents").doc(event.eventId);
    try { await eventRef.create(event); }
    catch (error) {
      if (error?.code === 6 || error?.code === "6" || error?.code === "already-exists") return;
      throw error;
    }
  },
});

// Wallet availability is a public read but an owner-only administrative write.
app.use("/api", createPlatformFeatureRouter({
  recordReadAccess: adminReadAccessRecorder,
  getDb: () => getFirestore(getFirebaseAdminApp()),
  requireFirebaseAuth,
  requireSuperAdmin,
}));

const transactionPinDb = getFirestore(getFirebaseAdminApp());
const transactionPinService = createTransactionPinService({
  db: transactionPinDb,
  pepper: process.env.TRANSACTION_PIN_PEPPER || "",
});
app.use("/api/security", createTransactionPinRouter({
  requireFirebaseAuth,
  transactionPinService,
}));

app.use("/api", createCustomerSettingsRouter({
  requireFirebaseAuth,
  getDb: () => getFirestore(getFirebaseAdminApp()),
  serverTimestamp: () => FieldValue.serverTimestamp(),
}));

app.get("/api/health", (_req, res) => {
  res.json({ status: "ok", service: "KizzPay API", timestamp: new Date().toISOString() });
});

app.use("/api", createCatalogueRouter({
  projectId: FIREBASE_PROJECT_ID,
  // Service availability is control-plane state; bypass the public page cache
  // so administrative disable actions take effect immediately.
  readCollectionPage: readCatalogueCollectionPageUncached,
}));

app.use("/api", createAirtimeNetworkPaginationRouter({
  readCollectionPage: readCatalogueCollectionPage,
  readServiceCataloguePage: readCatalogueCollectionPageUncached,
  cursorSecret: process.env.CATALOGUE_CURSOR_SECRET,
}));

app.use("/api", createDataPlanPaginationRouter({
  readCollectionPage: readCatalogueCollectionPage,
  readServiceCataloguePage: readCatalogueCollectionPageUncached,
  readDocument: readCatalogueDocument,
  cursorSecret: process.env.CATALOGUE_CURSOR_SECRET,
}));

app.use("/api/admin/data-plans", createDataPlanAdminRouter({
  recordReadAccess: adminReadAccessRecorder,
  getDb: () => getFirestore(getFirebaseAdminApp()),
  requireFirebaseAuth,
  requireAdmin,
  readCollectionPage: readCatalogueCollectionPage,
  readDocument: readCatalogueDocument,
  cursorSecret: process.env.CATALOGUE_CURSOR_SECRET,
}));

app.use("/api", createServiceProductPaginationRouter({
  recordReadAccess: adminReadAccessRecorder,
  readCollectionPage: readCatalogueCollectionPage,
  readServiceCataloguePage: readCatalogueCollectionPageUncached,
  getDb: () => getFirestore(getFirebaseAdminApp()),
  requireFirebaseAuth,
  requireSuperAdmin,
  cursorSecret: process.env.CATALOGUE_CURSOR_SECRET,
}));

app.use("/api/admin/service-products", createServiceProductAdminRouter({
  getDb: () => getFirestore(getFirebaseAdminApp()),
  requireFirebaseAuth,
  requireSuperAdmin,
}));

app.use("/api", createGamePaginationRouter({
  recordReadAccess: adminReadAccessRecorder,
  readCollectionPage: readCatalogueCollectionPage,
  readServiceCataloguePage: readCatalogueCollectionPageUncached,
  readDocument: readCatalogueDocument,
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
  recordReadAccess: adminReadAccessRecorder,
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
  recordReadAccess: adminReadAccessRecorder,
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
    const eventRef = db.collection("securityEvents").doc(event.eventId);
    try {
      await eventRef.create(event);
    } catch (error) {
      // A retried create may follow a successful write whose response was lost.
      if (error?.code === 6 || error?.code === "6" || error?.code === "already-exists") return;
      throw error;
    }
  },
}));

app.use("/api", createPaymentReconciliationRouter({
  recordReadAccess: adminReadAccessRecorder,
  getDb: () => getFirestore(getFirebaseAdminApp()),
  readCollectionPage: readCatalogueCollectionPageUncached,
  requireFirebaseAuth,
  requireSuperAdmin,
  cursorSecret: process.env.SECURITY_LOG_CURSOR_SECRET,
}));

app.use("/api", createSecurityEventRouter({
  recordReadAccess: adminReadAccessRecorder,
  // Security logs should not inherit the short public-catalogue cache.
  readCollectionPage: readCatalogueCollectionPageUncached,
  requireFirebaseAuth,
  requireSuperAdmin,
  cursorSecret: process.env.SECURITY_LOG_CURSOR_SECRET,
}));

app.use("/api", createAdminAuditOutboxRouter({
  recordReadAccess: adminReadAccessRecorder,
  // Audit records are private and must not inherit the public catalogue cache.
  readCollectionPage: readCatalogueCollectionPageUncached,
  requireFirebaseAuth,
  requireSuperAdmin,
  cursorSecret: process.env.SECURITY_LOG_CURSOR_SECRET,
}));

app.use("/api", createAirtimeNetworkAdminPaginationRouter({
  recordReadAccess: adminReadAccessRecorder,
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

// Resolve provider availability once so read-only customer history can
// tell the frontend whether provider reconciliation is currently available.
const paymentProvider = createConfiguredPaymentProvider();

// The reversal review queue is read-only and remains available to super-admins
// even when the Test Mode provider is disabled. It never performs compensation.
const withdrawalDb = transactionPinDb;
const withdrawalStore = createFirestoreWithdrawalStore({
  db: withdrawalDb,
  serverTimestamp: () => FieldValue.serverTimestamp(),
});
app.use("/api", createWithdrawalReversalCaseRouter({
  recordReadAccess: adminReadAccessRecorder,
  readCollectionPage: readCatalogueCollectionPageUncached,
  requireFirebaseAuth,
  requireSuperAdmin,
  cursorSecret: process.env.SECURITY_LOG_CURSOR_SECRET,
}));

const refundHistoryAccessRecorder = createRefundHistoryAccessRecorder({
  writeEvent: async (event) => {
    const db = getFirestore(getFirebaseAdminApp());
    const eventRef = db.collection("refundHistoryAccessEvents").doc(event.eventId);
    try {
      await eventRef.create(event);
    } catch (error) {
      if (error?.code === 6 || error?.code === "6" || error?.code === "already-exists") return;
      throw error;
    }
  },
});

app.use("/api", createRefundHistoryRouter({
  readCollectionPage: readCatalogueCollectionPageUncached,
  readDocument: async (collectionName, documentId) => {
    const db = getFirestore(getFirebaseAdminApp());
    return readFirestoreDocument(db, collectionName + "/" + documentId);
  },
  requireFirebaseAuth,
  requireSuperAdmin,
  recordAccessAttempt: refundHistoryAccessRecorder,
  cursorSecret: process.env.SECURITY_LOG_CURSOR_SECRET,
}));

app.use("/api", createRefundHistoryAccessAuditRouter({
  readCollectionPage: readCatalogueCollectionPageUncached,
  requireFirebaseAuth,
  requireSuperAdmin,
  cursorSecret: process.env.SECURITY_LOG_CURSOR_SECRET,
}));

// Read-only super-admin view of append-only Paystack OTP resend attempts.
// These records remain backend-only and are available even when payments are disabled.
app.use("/api", createAdminReadAccessAuditRouter({
  readCollectionPage: readCatalogueCollectionPageUncached,
  requireFirebaseAuth,
  requireSuperAdmin,
  cursorSecret: process.env.SECURITY_LOG_CURSOR_SECRET,
}));

app.use("/api", createPaystackTransferAttemptRouter({
  recordReadAccess: adminReadAccessRecorder,
  readCollectionPage: readCatalogueCollectionPageUncached,
  readDocument: async (collectionName, documentId) => {
    const db = getFirestore(getFirebaseAdminApp());
    return readFirestoreDocument(db, collectionName + "/" + documentId);
  },
  requireFirebaseAuth,
  requireSuperAdmin,
  cursorSecret: process.env.SECURITY_LOG_CURSOR_SECRET,
}));

// This authenticated, owner-scoped read-only endpoint remains available even
// when payment processing is disabled. It cannot initialize or verify payments.
const paymentAttemptReadStore = createFirestorePaymentAttemptReadStore({ db: transactionPinDb });
app.use("/api/wallet-funding", createWalletFundingAttemptsRouter({
  requireFirebaseAuth,
  paymentStore: paymentAttemptReadStore,
  reconciliationEnabled: Boolean(paymentProvider),
}));

// Payment processing remains disabled unless PAYMENT_PROVIDER=paystack_test.
// The webhook endpoint is mounted only when a separate Test Mode signing
// secret is configured. Live provider modes are deliberately unsupported.
if (paymentProvider) {
  const { fundingService, paymentStore } = createFirebaseWalletFundingComponents({
    provider: paymentProvider,
  });
  app.use("/api/wallet-funding", createWalletFundingRouter({
    requireFirebaseAuth,
    fundingService,
    ...(paymentProvider.name === "local_mock"
      ? { localMockPaymentProvider: paymentProvider, paymentStore }
      : {}),
  }));

  // Bank payout and Paystack webhook APIs require the validated Paystack
  // Test Mode transfer provider. The local mock adapter is funding-only.
  if (paymentProvider.name === "paystack_test") {
  // Bank payout APIs are mounted only when the validated Test Mode provider
  // is active. The store retains only verified recipient codes and masked
  // account details; all wallet reservations and settlements are backend-only.
  const withdrawalService = createWithdrawalService({
    provider: paymentProvider,
    withdrawalStore,
    getFeatureSnapshot: () => withdrawalDb.collection("platformSettings").doc("features").get(),
    getCustomerProfile: async (uid) => {
      const snapshot = await withdrawalDb.collection("users").doc(uid).get();
      return snapshot.exists ? snapshot.data() : null;
    },
  });
  app.use("/api/withdrawals", createWithdrawalRouter({
    requireFirebaseAuth,
    withdrawalService,
    verifyTransactionPin: transactionPinService.verifyPin,
  }));
  const transferApprovalToken = process.env.PAYSTACK_TRANSFER_APPROVAL_TOKEN || "";
  if (Buffer.byteLength(transferApprovalToken, "utf8") >= 32) {
    app.use("/api/paystack/transfer-approval", createPaystackTransferApprovalCallbackRouter({
      withdrawalService,
      approvalToken: transferApprovalToken,
    }));
  } else {
    console.warn("Paystack Test Mode automated transfer approval is disabled until PAYSTACK_TRANSFER_APPROVAL_TOKEN is configured.");
  }
  app.use("/api", createPaystackTransferApprovalRouter({
  recordReadAccess: adminReadAccessRecorder,
    requireFirebaseAuth,
    requireSuperAdmin,
    withdrawalService,
  }));
  app.use("/api", createAdminWithdrawalRouter({
  recordReadAccess: adminReadAccessRecorder,
    requireFirebaseAuth,
    requireAdmin,
    requireSuperAdmin,
    withdrawalService,
  }));

  const webhookSecret = getPaystackWebhookSecret();
  if (webhookSecret) {
    const webhookEventStore = createFirestorePaystackWebhookEventStore({
      db: getFirestore(getFirebaseAdminApp()),
      serverTimestamp: () => FieldValue.serverTimestamp(),
    });
    const webhookWorker = createPaystackWebhookWorker({
      eventStore: webhookEventStore,
      paymentStore,
      fundingService,
      withdrawalService,
    });
    webhookWorker.start();
    app.use("/api/webhooks/paystack", createPaystackWebhookRouter({
      webhookSecret,
      eventStore: webhookEventStore,
    }));
  } else {
    console.warn("Paystack Test Mode webhook endpoint is disabled until PAYSTACK_WEBHOOK_SECRET is configured.");
  }
  }
}

app.use((req, res) => res.status(404).json({ error: "Route not found" }));
const HOST = process.env.HOST || (process.env.NODE_ENV === "development" ? "127.0.0.1" : "0.0.0.0");
app.listen(PORT, HOST, () => {
  const displayHost = HOST || "0.0.0.0";
  console.log(`KizzPay API running at http://${displayHost}:${PORT}`);
});

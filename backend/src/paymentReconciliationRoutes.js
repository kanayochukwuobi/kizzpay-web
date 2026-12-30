import { createHash } from "node:crypto";
import express from "express";
import { createAdminReadAccessMiddleware } from "./adminReadAccessAudit.js";
import { buildLedgerDocumentId } from "./wallet/firestoreLedgerStore.js";
import { createDataPlanCursorCodec } from "./dataPlanCursor.js";

const PAGE_SIZE = 50;
const CURSOR_SCOPE = { networkId: "wallet_payments", category: "payment_reconciliation" };
const FUNDING_REQUEST_CURSOR_SCOPE = {
  networkId: "wallet_funding_requests",
  category: "payment_reconciliation",
};
const WEBHOOK_EVENT_CURSOR_SCOPE = {
  networkId: "paystack_webhook_events",
  category: "payment_reconciliation",
};

const REFUND_STATUSES = new Set([
  "pending", "processing", "needs_attention", "failed", "processed", "partially_refunded",
]);
const WEBHOOK_OUTCOMES = new Set([
  "credited", "ignored_missing_payment", "refund_status_recorded",
  "withdrawal_successful", "withdrawal_failed", "withdrawal_reversed", "ignored_missing_withdrawal",
]);

function maskReference(reference) {
  return typeof reference === "string" && reference.length > 18
    ? `${reference.slice(0, 15)}…${reference.slice(-4)}`
    : "unavailable";
}

function maskOwnerUid(uid) {
  return typeof uid === "string" && uid.length > 10
    ? `${uid.slice(0, 4)}…${uid.slice(-4)}`
    : "unavailable";
}

function isMatchingFundingLedger(payment, ledger) {
  const transaction = ledger?.transaction;
  const entries = transaction?.entries;
  if (!transaction || ledger.ownerUid !== payment.ownerUid
    || ledger.idempotencyKey !== `payment:${payment.reference}`
    || transaction.ownerUid !== payment.ownerUid
    || transaction.idempotencyKey !== `payment:${payment.reference}`
    || transaction.transactionType !== "wallet_funding"
    || transaction.currency !== "NGN"
    || transaction.totalMinor !== payment.amountMinor
    || !Array.isArray(entries) || entries.length !== 2) return false;

  const walletCredits = entries.filter((entry) =>
    entry.accountKind === "wallet" && entry.accountId === "spend_NGN"
    && entry.walletType === "spend" && entry.currency === "NGN"
    && entry.direction === "credit" && entry.amountMinor === payment.amountMinor
    && entry.ownerUid === payment.ownerUid
  );
  const clearingDebits = entries.filter((entry) =>
    entry.accountKind === "system" && entry.accountId === "system:payment_clearing:NGN"
    && entry.systemAccount === "payment_clearing" && entry.currency === "NGN"
    && entry.direction === "debit" && entry.amountMinor === payment.amountMinor
  );
  return walletCredits.length === 1 && clearingDebits.length === 1;
}

function paymentLedgerLinkStatus(payment, ledger, expectedLedgerId) {
  const savedLedgerId = typeof payment.ledgerId === "string" && payment.ledgerId
    ? payment.ledgerId : null;
  if (ledger) {
    if (!savedLedgerId) return "missing";
    return savedLedgerId === expectedLedgerId ? "matching" : "mismatch";
  }
  if (savedLedgerId) {
    return savedLedgerId === expectedLedgerId ? "orphaned" : "mismatch";
  }
  return payment.status === "credited" ? "missing" : "not_applicable";
}

function paymentDocumentIdentityStatus(documentId, reference) {
  if (typeof reference !== "string" || !/^kizzpay_[a-f0-9]{32}$/.test(reference)) {
    return "invalid_reference";
  }
  const expectedId = createHash("sha256").update(reference).digest("hex");
  return documentId === expectedId ? "matching" : "mismatch";
}

async function paymentReferenceUniquenessStatus(db, reference) {
  if (typeof reference !== "string" || !/^kizzpay_[a-f0-9]{32}$/.test(reference)) {
    return "invalid_reference";
  }
  try {
    const snapshot = await db.collection("walletPayments")
      .where("reference", "==", reference)
      .limit(2)
      .get();
    if (snapshot.docs.length > 1) return "duplicate";
    return snapshot.docs.length === 1 ? "unique" : "not_found";
  } catch {
    return "verification_unavailable";
  }
}

function fundingRequestLinkStatus(payment, request) {
  const requestId = payment.idempotencyRequestId;
  if (typeof requestId !== "string" || !/^[a-f0-9]{64}$/.test(requestId)) {
    return payment.initializationStatus ? "missing_pointer" : "not_recorded";
  }
  if (!request) return "orphaned";

  if (request.ownerUid !== payment.ownerUid
    || request.reference !== payment.reference
    || request.amountMinor !== payment.amountMinor
    || request.currency !== payment.currency
    || request.createdAt !== payment.createdAt) {
    return "mismatch";
  }

  if (!["initializing", "ready", "uncertain"].includes(request.status)) {
    return "invalid_status";
  }
  if (payment.initializationStatus
    && payment.initializationStatus !== request.status) {
    return "status_mismatch";
  }
  return "matching";
}

function timestampIso(value) {
  if (typeof value === "string" && Number.isFinite(Date.parse(value))) return value;
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString();
  if (typeof value?.toDate === "function") {
    const date = value.toDate();
    return date instanceof Date && Number.isFinite(date.getTime()) ? date.toISOString() : null;
  }
  if (Number.isSafeInteger(value) && value >= 0) return new Date(value).toISOString();
  return null;
}

function maskEventId(eventId) {
  return typeof eventId === "string" && eventId.length === 64
    ? eventId.slice(0, 10) + "…" + eventId.slice(-6)
    : "unavailable";
}

function classifyWebhookQueueState(id, event, nowMs) {
  if (!event || event.eventId !== id
    || !["charge.success", "refund.pending", "refund.processing", "refund.needs-attention",
      "refund.failed", "refund.processed", "transfer.success", "transfer.failed", "transfer.reversed"].includes(event.eventType)
    || !Number.isSafeInteger(event.attemptCount) || event.attemptCount < 0) {
    return "invalid_event_record";
  }
  if (event.status === "failed") return "dead_letter";
  if (event.status === "completed") {
    if (!WEBHOOK_OUTCOMES.has(event.outcome)) return "invalid_event_state";
    return ["ignored_missing_payment", "ignored_missing_withdrawal"].includes(event.outcome)
      ? "completed_missing_parent" : "completed";
  }
  if (event.status !== "pending" || !Number.isSafeInteger(event.nextAttemptAt)
    || event.nextAttemptAt < 0) return "invalid_event_state";

  const hasLease = typeof event.leaseToken === "string" && event.leaseToken.length > 0;
  if (hasLease && event.nextAttemptAt > nowMs) return "leased";
  if (hasLease) return "lease_expired";
  return event.nextAttemptAt > nowMs ? "retry_scheduled" : "due";
}

async function inspectWebhookParent(db, event) {
  const reference = event?.reference;
  const isTransfer = typeof event?.eventType === "string" && event.eventType.startsWith("transfer.");
  const validReference = isTransfer
    ? typeof reference === "string" && /^kizzpay_wd_[a-f0-9]{32}$/.test(reference)
    : typeof reference === "string" && /^kizzpay_[a-f0-9]{32}$/.test(reference);
  if (!validReference) return "invalid_reference";

  try {
    if (isTransfer) {
      const snapshot = await db.collection("withdrawalRequests")
        .where("reference", "==", reference)
        .limit(2)
        .get();
      if (snapshot.docs.length === 0) return "missing";
      if (snapshot.docs.length > 1) return "duplicate";
      const parent = snapshot.docs[0].data() || {};
      return parent.reference === reference && typeof parent.ownerUid === "string" && parent.ownerUid.trim()
        ? "matching" : "mismatch";
    }

    const expectedId = createHash("sha256").update(reference).digest("hex");
    const paymentSnapshot = await db.collection("walletPayments").doc(expectedId).get();
    const duplicateSnapshot = await db.collection("walletPayments")
      .where("reference", "==", reference)
      .limit(2)
      .get();
    if (duplicateSnapshot.docs.length > 1) return "duplicate";
    if (!paymentSnapshot.exists) {
      return duplicateSnapshot.docs.length === 1 ? "misplaced_document" : "missing";
    }
    if (duplicateSnapshot.docs.length !== 1) return "reference_query_mismatch";
    const payment = paymentSnapshot.data() || {};
    return payment.reference === reference
      && typeof payment.ownerUid === "string" && payment.ownerUid.trim()
      ? "matching" : "mismatch";
  } catch {
    return "verification_unavailable";
  }
}

async function webhookDeliveryUniquenessStatus(db, event) {
  if (!event || typeof event.eventType !== "string"
    || typeof event.reference !== "string") return "invalid_event";
  try {
    const snapshot = await db.collection("paystackWebhookEvents")
      .where("eventType", "==", event.eventType)
      .where("reference", "==", event.reference)
      .limit(2)
      .get();
    if (snapshot.docs.length > 1) return "multiple_deliveries";
    return snapshot.docs.length === 1 ? "unique" : "not_found";
  } catch {
    return "verification_unavailable";
  }
}

function classifyPayment(payment, ledger, expectedLedgerId) {
  const hasLedger = Boolean(ledger);
  const ledgerMatches = hasLedger && isMatchingFundingLedger(payment, ledger);
  const linkStatus = paymentLedgerLinkStatus(payment, ledger, expectedLedgerId);

  if (hasLedger && !ledgerMatches) return "ledger_mismatch";
  if (linkStatus === "mismatch") return "payment_ledger_link_mismatch";
  if (linkStatus === "orphaned") return "payment_ledger_orphaned";
  if (linkStatus === "missing" && hasLedger) return "payment_ledger_link_missing";
  if (payment.refundStatus !== null && !REFUND_STATUSES.has(payment.refundStatus)) {
    return "refund_state_invalid";
  }
  if (payment.refundStatus !== null
    && (payment.refundAmountMinor === null
      || (payment.refundStatus !== "failed" && payment.refundAmountMinor === 0))) {
    return "refund_amount_invalid";
  }
  if (payment.refundAmountMinor !== null && payment.refundAmountMinor > payment.amountMinor) {
    return "refund_amount_exceeds_payment";
  }
  if (["processed", "partially_refunded"].includes(payment.refundStatus)
    && payment.status === "credited" && payment.refundSettlementRequired !== true) {
    return "refund_wallet_reconciliation_flag_missing";
  }
  if (payment.refundSettlementRequired === true) return "refund_wallet_reconciliation_required";
  if (payment.refundStatus === "failed") return "refund_failed";
  if (payment.refundStatus === "needs_attention") return "refund_needs_attention";
  if (["pending", "processing"].includes(payment.refundStatus)) return "refund_pending";
  if (payment.customerCheckoutState === "abandoned" && payment.status !== "credited") {
    return hasLedger ? "abandoned_checkout_with_ledger" : "abandoned_checkout_unresolved";
  }
  if (payment.status === "abandoned") {
    return hasLedger ? "abandoned_payment_has_ledger" : "abandoned";
  }
  if (["refunded", "partially_refunded"].includes(payment.status)) return "refund_status_recorded";
  if (payment.status === "credited") return hasLedger ? "reconciled" : "credited_without_ledger";
  if (payment.status === "pending") return hasLedger ? "ledger_posted_payment_pending" : "pending";
  if (payment.status === "initialization_failed") return hasLedger ? "failed_payment_has_ledger" : "initialization_failed";
  return "unknown_payment_state";
}

/**
 * Read-only, owner-only payment reconciliation. It never calls the provider,
 * changes payment records, posts ledger entries, or adjusts wallet balances.
 */
export function createPaymentReconciliationRouter({
  getDb,
  readCollectionPage,
  requireFirebaseAuth,
  requireSuperAdmin,
  recordReadAccess,
  cursorSecret,
  pageSize = PAGE_SIZE,
  now = () => Date.now(),
}) {
  if (typeof getDb !== "function" || typeof readCollectionPage !== "function"
    || typeof requireFirebaseAuth !== "function" || typeof requireSuperAdmin !== "function"
    || typeof recordReadAccess !== "function") {
    throw new TypeError("Payment reconciliation requires Firestore, pagination and owner authorization.");
  }
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw new TypeError("Payment reconciliation page size must be between 1 and 100.");
  }
  if (typeof now !== "function") {
    throw new TypeError("A webhook event clock is required.");
  }

  const codec = typeof cursorSecret === "string" && Buffer.byteLength(cursorSecret, "utf8") >= 32
    ? createDataPlanCursorCodec({ secret: cursorSecret }) : null;
  const router = express.Router();

  router.get("/admin/payment-reconciliation/page", requireFirebaseAuth, requireSuperAdmin, createAdminReadAccessMiddleware({ recordReadAccess, action: "payment_reconciliation_page" }), async (req, res) => {
    if (!codec) return res.status(503).json({ error: "Payment reconciliation pagination is not configured." });
    const token = req.query.cursor === undefined ? "" : String(req.query.cursor);
    let startAfter = [];
    if (token) {
      const decoded = codec.decode(token, CURSOR_SCOPE);
      if (!decoded.ok) return res.status(400).json({ error: "The reconciliation cursor is invalid or expired. Reload the page." });
      startAfter = decoded.values;
    }

    try {
      const page = await readCollectionPage("walletPayments", {
        filters: [],
        orderBy: [
          { field: "createdAt", direction: "desc" },
          { field: "__name__", direction: "desc" },
        ],
        limit: pageSize,
        startAfter,
      });
      const db = getDb();
      const records = await Promise.all(page.documents.map(async ({ id, data = {} }) => {
        const payment = {
          reference: typeof data.reference === "string" ? data.reference : "",
          ownerUid: typeof data.ownerUid === "string" ? data.ownerUid : "",
          amountMinor: Number.isSafeInteger(data.amountMinor) && data.amountMinor > 0 ? data.amountMinor : null,
          currency: data.currency === "NGN" ? "NGN" : "unknown",
          status: typeof data.status === "string" ? data.status : "unknown",
          createdAt: typeof data.createdAt === "string" ? data.createdAt : null,
          customerCheckoutState: typeof data.customerCheckoutState === "string" ? data.customerCheckoutState : null,
          refundStatus: typeof data.refundStatus === "string" ? data.refundStatus : null,
          refundAmountMinor: Number.isSafeInteger(data.refundAmountMinor) && data.refundAmountMinor >= 0
            ? data.refundAmountMinor : null,
          refundSettlementRequired: data.refundSettlementRequired === true,
          ledgerId: typeof data.ledgerId === "string" ? data.ledgerId : null,
          idempotencyRequestId: typeof data.idempotencyRequestId === "string" ? data.idempotencyRequestId : null,
          initializationStatus: typeof data.initializationStatus === "string" ? data.initializationStatus : null,
        };
        let ledger = null;
        let fundingRequest = null;
        let ledgerId = null;
        let ledgerReadStatus = "not_checked";
        let fundingRequestReadStatus = "not_recorded";
        if (payment.reference && payment.ownerUid) {
          ledgerId = buildLedgerDocumentId(payment.ownerUid, `payment:${payment.reference}`);
          try {
            const snapshot = await db.collection("walletLedger").doc(ledgerId).get();
            if (snapshot.exists) {
              ledger = snapshot.data();
              ledgerReadStatus = "available";
            } else {
              ledgerReadStatus = "not_found";
            }
          } catch {
            ledgerReadStatus = "verification_unavailable";
          }
        }
        if (payment.idempotencyRequestId && /^[a-f0-9]{64}$/.test(payment.idempotencyRequestId)) {
          try {
            const requestSnapshot = await db.collection("walletFundingRequests")
              .doc(payment.idempotencyRequestId).get();
            if (requestSnapshot.exists) fundingRequest = requestSnapshot.data();
            fundingRequestReadStatus = fundingRequest
              ? fundingRequestLinkStatus(payment, fundingRequest)
              : "orphaned";
          } catch {
            fundingRequestReadStatus = "verification_unavailable";
          }
        } else {
          fundingRequestReadStatus = fundingRequestLinkStatus(payment, null);
        }
        const documentIdentityStatus = paymentDocumentIdentityStatus(id, payment.reference);
        const referenceUniquenessStatus = await paymentReferenceUniquenessStatus(db, payment.reference);
        const ledgerLinkStatus = ledgerReadStatus === "verification_unavailable"
          ? "verification_unavailable" : paymentLedgerLinkStatus(payment, ledger, ledgerId);
        const classification = payment.amountMinor === null || payment.currency !== "NGN"
          ? "payment_record_invalid"
          : ledgerReadStatus === "verification_unavailable"
            ? "ledger_verification_unavailable"
            : classifyPayment(payment, ledger, ledgerId);
        return {
          id,
          reference: maskReference(payment.reference),
          ownerUid: maskOwnerUid(payment.ownerUid),
          amountMinor: payment.amountMinor,
          currency: payment.currency,
          paymentStatus: payment.status,
          checkoutState: payment.customerCheckoutState,
          refundStatus: payment.refundStatus,
          refundAmountMinor: payment.refundAmountMinor,
          refundSettlementRequired: payment.refundSettlementRequired,
          ledgerStatus: ledgerReadStatus === "verification_unavailable"
            ? "verification_unavailable"
            : ledger ? (isMatchingFundingLedger(payment, ledger) ? "matching" : "mismatch") : "not_found",
          paymentLedgerLinkStatus: ledgerLinkStatus,
          fundingRequestLinkStatus: fundingRequestReadStatus,
          paymentDocumentIdentityStatus: documentIdentityStatus,
          paymentReferenceUniquenessStatus: referenceUniquenessStatus,
          ledgerId: ledger ? ledgerId : null,
          classification,
          createdAt: typeof data.createdAt === "string" ? data.createdAt : null,
          updatedAt: data.updatedAt?.toDate instanceof Function
            ? data.updatedAt.toDate().toISOString()
            : (typeof data.updatedAt === "string" ? data.updatedAt : null),
        };
      }));
      const nextCursor = page.hasMore && page.nextCursor
        ? codec.encode({ ...CURSOR_SCOPE, values: page.nextCursor }) : null;
      return res.set("Cache-Control", "no-store").json({
        records,
        hasMore: page.hasMore === true,
        nextCursor,
        pageSize,
        readOnly: true,
      });
    } catch (error) {
      console.error("Payment reconciliation page read failed:", error?.code || "read_failed");
      return res.status(503).json({ error: "Payment reconciliation data is temporarily unavailable." });
    }
  });


  router.get("/admin/payment-reconciliation/funding-requests/page", requireFirebaseAuth, requireSuperAdmin, createAdminReadAccessMiddleware({ recordReadAccess, action: "funding_requests_reconciliation_page" }), async (req, res) => {
    if (!codec) return res.status(503).json({ error: "Funding-request reconciliation pagination is not configured." });
    const token = req.query.cursor === undefined ? "" : String(req.query.cursor);
    let startAfter = [];
    if (token) {
      const decoded = codec.decode(token, FUNDING_REQUEST_CURSOR_SCOPE);
      if (!decoded.ok) return res.status(400).json({ error: "The funding-request cursor is invalid or expired. Reload the page." });
      startAfter = decoded.values;
    }

    try {
      const page = await readCollectionPage("walletFundingRequests", {
        filters: [],
        orderBy: [
          { field: "createdAt", direction: "desc" },
          { field: "__name__", direction: "desc" },
        ],
        limit: pageSize,
        startAfter,
      });
      const db = getDb();
      const records = await Promise.all(page.documents.map(async ({ id, data = {} }) => {
        const reference = typeof data.reference === "string" ? data.reference : "";
        const ownerUid = typeof data.ownerUid === "string" ? data.ownerUid : "";
        const amountMinor = Number.isSafeInteger(data.amountMinor) && data.amountMinor > 0
          ? data.amountMinor : null;
        const currency = data.currency === "NGN" ? "NGN" : "unknown";
        let integrity = "invalid_request_record";
        let duplicateReferenceStatus = "not_checked";

        if (/^kizzpay_[a-f0-9]{32}$/.test(reference)
          && ownerUid.trim() && amountMinor !== null && currency === "NGN") {
          const paymentId = createHash("sha256").update(reference).digest("hex");
          try {
            const paymentSnapshot = await db.collection("walletPayments").doc(paymentId).get();
            if (!paymentSnapshot.exists) {
              integrity = "orphaned_request";
            } else {
              const payment = paymentSnapshot.data() || {};
              if (payment.ownerUid !== ownerUid || payment.reference !== reference
                || payment.amountMinor !== amountMinor || payment.currency !== currency
                || payment.createdAt !== data.createdAt
                || payment.idempotencyRequestId !== id) {
                integrity = "payment_request_mismatch";
              } else if (payment.initializationStatus
                && payment.initializationStatus !== data.status) {
                integrity = "initialization_status_mismatch";
              } else if (!["initializing", "ready", "uncertain"].includes(data.status)) {
                integrity = "invalid_request_status";
              } else {
                integrity = "matching";
              }
            }
          } catch {
            integrity = "verification_unavailable";
          }

          try {
            const duplicateSnapshot = await db.collection("walletFundingRequests")
              .where("reference", "==", reference)
              .limit(2)
              .get();
            duplicateReferenceStatus = duplicateSnapshot.docs.length > 1 ? "duplicate"
              : duplicateSnapshot.docs.length === 1 ? "unique" : "not_found";
          } catch {
            duplicateReferenceStatus = "verification_unavailable";
          }
        }

        return {
          id,
          reference: maskReference(reference),
          ownerUid: maskOwnerUid(ownerUid),
          amountMinor,
          currency,
          requestStatus: typeof data.status === "string" ? data.status : "unknown",
          integrity,
          duplicateReferenceStatus,
          createdAt: typeof data.createdAt === "string" ? data.createdAt : null,
        };
      }));
      const nextCursor = page.hasMore && page.nextCursor
        ? codec.encode({ ...FUNDING_REQUEST_CURSOR_SCOPE, values: page.nextCursor }) : null;
      return res.set("Cache-Control", "no-store").json({
        records,
        hasMore: page.hasMore === true,
        nextCursor,
        pageSize,
        readOnly: true,
      });
    } catch (error) {
      console.error("Funding-request reconciliation page read failed:", error?.code || "read_failed");
      return res.status(503).json({ error: "Funding-request reconciliation data is temporarily unavailable." });
    }
  });


  router.get("/admin/payment-reconciliation/webhook-events/page", requireFirebaseAuth, requireSuperAdmin, createAdminReadAccessMiddleware({ recordReadAccess, action: "webhook_events_reconciliation_page" }), async (req, res) => {
    if (!codec) return res.status(503).json({ error: "Webhook event reconciliation pagination is not configured." });
    const token = req.query.cursor === undefined ? "" : String(req.query.cursor);
    let startAfter = [];
    if (token) {
      const decoded = codec.decode(token, WEBHOOK_EVENT_CURSOR_SCOPE);
      if (!decoded.ok) return res.status(400).json({ error: "The webhook event cursor is invalid or expired. Reload the page." });
      startAfter = [new Date(decoded.values[0]), decoded.values[1]];
    }

    try {
      const currentTime = now();
      if (!Number.isSafeInteger(currentTime) || currentTime < 0) {
        throw new TypeError("The webhook event clock returned an invalid timestamp.");
      }
      const webhookPageSize = Math.min(pageSize, 25);
      const page = await readCollectionPage("paystackWebhookEvents", {
        filters: [],
        orderBy: [
          { field: "receivedAt", direction: "desc" },
          { field: "__name__", direction: "desc" },
        ],
        limit: webhookPageSize,
        startAfter,
      });
      const db = getDb();
      const records = await Promise.all(page.documents.map(async ({ id, data = {} }) => {
        const queueState = classifyWebhookQueueState(id, data, currentTime);
        const [parentIntegrity, deliveryUniquenessStatus] = await Promise.all([
          inspectWebhookParent(db, data),
          webhookDeliveryUniquenessStatus(db, data),
        ]);
        const allowedEventTypes = new Set([
          "charge.success", "refund.pending", "refund.processing", "refund.needs-attention",
          "refund.failed", "refund.processed", "transfer.success", "transfer.failed", "transfer.reversed",
        ]);
        const eventType = allowedEventTypes.has(data.eventType) ? data.eventType : "unknown";
        const isMissingParentOutcome = ["ignored_missing_payment", "ignored_missing_withdrawal"].includes(data.outcome);
        const needsReview = queueState === "dead_letter" || queueState === "completed_missing_parent"
          || queueState === "invalid_event_record" || queueState === "invalid_event_state"
          || (parentIntegrity !== "matching" && queueState !== "invalid_event_record")
          || deliveryUniquenessStatus !== "unique";

        return {
          id: maskEventId(id),
          eventType,
          reference: maskReference(typeof data.reference === "string" ? data.reference : ""),
          status: ["pending", "completed", "failed"].includes(data.status) ? data.status : "unknown",
          queueState,
          outcome: WEBHOOK_OUTCOMES.has(data.outcome) ? data.outcome : null,
          parentIntegrity,
          deliveryUniquenessStatus,
          parentKind: eventType.startsWith("transfer.") ? "withdrawal" : "payment",
          attemptCount: Number.isSafeInteger(data.attemptCount) && data.attemptCount >= 0
            ? data.attemptCount : null,
          lastErrorCode: typeof data.lastErrorCode === "string" && /^[A-Z0-9_]{1,80}$/.test(data.lastErrorCode)
            ? data.lastErrorCode : null,
          receivedAt: timestampIso(data.receivedAt),
          lastAttemptAt: timestampIso(data.lastAttemptAt),
          completedAt: timestampIso(data.completedAt),
          failedAt: timestampIso(data.failedAt),
          nextAttemptAt: Number.isSafeInteger(data.nextAttemptAt) ? data.nextAttemptAt : null,
          needsReview: needsReview || isMissingParentOutcome,
        };
      }));
      let nextCursor = null;
      if (page.hasMore) {
        const receivedAtCursor = timestampIso(page.nextCursor?.[0]);
        const documentIdCursor = page.nextCursor?.[1];
        if (!receivedAtCursor || typeof documentIdCursor !== "string" || !documentIdCursor) {
          throw new Error("The webhook event page returned an invalid cursor.");
        }
        nextCursor = codec.encode({
          ...WEBHOOK_EVENT_CURSOR_SCOPE,
          values: [receivedAtCursor, documentIdCursor],
        });
      }
      return res.set("Cache-Control", "no-store").json({
        records,
        hasMore: page.hasMore === true,
        nextCursor,
        pageSize: webhookPageSize,
        readOnly: true,
      });
    } catch (error) {
      console.error("Webhook event reconciliation page read failed:", error?.code || "read_failed");
      return res.status(503).json({ error: "Webhook event reconciliation data is temporarily unavailable." });
    }
  });

  return router;
}

import { createHash } from "node:crypto";
import express from "express";
import { createDataPlanCursorCodec } from "./dataPlanCursor.js";

const PAGE_SIZE = 50;
const PAYMENT_REFERENCE = /^kizzpay_[a-f0-9]{32}$/;
const PAYMENT_ID = /^[a-f0-9]{64}$/;
const REFUND_STATUSES = new Set(["pending", "processing", "needs_attention", "failed", "processed"]);
const PAYMENT_STATUSES = new Set([
  "pending", "credited", "failed", "abandoned", "refunded", "partially_refunded", "initialization_failed",
]);
const REFUND_FIELDS = new Set([
  "schemaVersion", "paymentId", "providerRefundId", "transactionId", "status",
  "amountMinor", "currency", "domain", "refundReference", "providerUpdatedAt", "observedAt",
]);

function canonicalIso(value) {
  if (typeof value !== "string") return null;
  const milliseconds = Date.parse(value);
  if (!Number.isFinite(milliseconds)) return null;
  try {
    return new Date(milliseconds).toISOString() === value ? value : null;
  } catch {
    return null;
  }
}

function makeRefundDocumentId(paymentId, providerRefundId) {
  return createHash("sha256").update(paymentId + "\0" + providerRefundId).digest("hex");
}

function safePayment(document, reference, paymentId) {
  const data = document?.data && typeof document.data === "object" ? document.data : {};
  if (document?.id !== paymentId || data.reference !== reference
    || typeof data.ownerUid !== "string" || !data.ownerUid.trim()
    || !Number.isSafeInteger(data.amountMinor) || data.amountMinor <= 0
    || data.currency !== "NGN" || !PAYMENT_STATUSES.has(data.status)) return null;

  const createdAt = canonicalIso(data.createdAt);
  if (!createdAt) return null;
  const hasJournalMetadata = Object.hasOwn(data, "refundRecordCount")
    || Object.hasOwn(data, "refundProviderIds");
  const hasJournalCount = Number.isSafeInteger(data.refundRecordCount)
    && data.refundRecordCount >= 0 && data.refundRecordCount <= 200;
  if (hasJournalMetadata && !hasJournalCount) return null;

  const hasRefundAmount = Object.hasOwn(data, "refundAmountMinor");
  const hasProcessedAmount = Object.hasOwn(data, "refundProcessedAmountMinor");
  const hasTransactionAmount = Object.hasOwn(data, "refundTransactionAmountMinor");
  if ((hasRefundAmount && (!Number.isSafeInteger(data.refundAmountMinor) || data.refundAmountMinor < 0))
    || (hasProcessedAmount && (!Number.isSafeInteger(data.refundProcessedAmountMinor) || data.refundProcessedAmountMinor < 0))
    || (hasTransactionAmount && (!Number.isSafeInteger(data.refundTransactionAmountMinor) || data.refundTransactionAmountMinor <= 0))) {
    return null;
  }
  const refundAmountMinor = hasRefundAmount ? data.refundAmountMinor : null;
  const processedAmountMinor = hasProcessedAmount ? data.refundProcessedAmountMinor : 0;
  const transactionAmountMinor = hasTransactionAmount ? data.refundTransactionAmountMinor : data.amountMinor;
  if ((refundAmountMinor !== null && refundAmountMinor > transactionAmountMinor)
    || processedAmountMinor > transactionAmountMinor
    || processedAmountMinor > (refundAmountMinor ?? transactionAmountMinor)
    || (data.refundStatus != null && !REFUND_STATUSES.has(data.refundStatus))) return null;

  let providerRefundIds = null;
  if (hasJournalCount) {
    if (!Array.isArray(data.refundProviderIds)
      || data.refundProviderIds.length !== data.refundRecordCount
      || data.refundProviderIds.some((id) => !Number.isSafeInteger(id) || id <= 0)
      || new Set(data.refundProviderIds).size !== data.refundProviderIds.length) return null;
    providerRefundIds = new Set(data.refundProviderIds);
  }

  return {
    reference, amountMinor: data.amountMinor, currency: "NGN",
    paymentStatus: data.status, createdAt, refundStatus: data.refundStatus || null,
    refundAmountMinor, refundProcessedAmountMinor: processedAmountMinor,
    refundRecordCount: hasJournalCount ? data.refundRecordCount : null,
    refundSettlementRequired: data.refundSettlementRequired === true,
    journalStatus: hasJournalCount
      ? (data.refundRecordCount > 0 ? "available" : "no_refund_records")
      : (data.refundStatus ? "legacy_summary_only" : "not_started"),
    transactionAmountMinor, providerRefundIds,
  };
}

function safeRefund(document, paymentId, allowedProviderIds) {
  const data = document?.data && typeof document.data === "object" ? document.data : {};
  if (!PAYMENT_ID.test(document?.id || "")
    || Object.keys(data).some((key) => !REFUND_FIELDS.has(key))
    || data.schemaVersion !== 1 || data.paymentId !== paymentId
    || !Number.isSafeInteger(data.providerRefundId) || data.providerRefundId <= 0
    || makeRefundDocumentId(paymentId, data.providerRefundId) !== document.id
    || !allowedProviderIds.has(data.providerRefundId)
    || !Number.isSafeInteger(data.transactionId) || data.transactionId <= 0
    || !REFUND_STATUSES.has(data.status)
    || !Number.isSafeInteger(data.amountMinor) || data.amountMinor <= 0
    || data.currency !== "NGN" || data.domain !== "test"
    || (data.refundReference !== null && data.refundReference !== undefined
      && (typeof data.refundReference !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(data.refundReference)))) return null;
  const providerUpdatedAt = canonicalIso(data.providerUpdatedAt);
  if (!providerUpdatedAt) return null;
  return Object.freeze({
    providerRefundId: data.providerRefundId,
    transactionId: data.transactionId,
    status: data.status,
    amountMinor: data.amountMinor,
    currency: "NGN",
    domain: "test",
    refundReference: data.refundReference || null,
    providerUpdatedAt,
  });
}

export function createRefundHistoryRouter({
  readDocument, readCollectionPage, requireFirebaseAuth, requireSuperAdmin,
  recordAccessAttempt, cursorSecret, pageSize = PAGE_SIZE,
}) {
  if (typeof readDocument !== "function" || typeof readCollectionPage !== "function"
    || typeof requireFirebaseAuth !== "function" || typeof requireSuperAdmin !== "function"
    || typeof recordAccessAttempt !== "function") {
    throw new TypeError("Refund history requires document/page readers and super-administrator authorization.");
  }
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw new TypeError("Refund history page size must be between 1 and 100.");
  }
  const codec = typeof cursorSecret === "string" && Buffer.byteLength(cursorSecret, "utf8") >= 32
    ? createDataPlanCursorCodec({ secret: cursorSecret }) : null;
  const router = express.Router();

  router.get("/admin/refund-history/page", requireFirebaseAuth, requireSuperAdmin, async (req, res, next) => {
    try {
      await recordAccessAttempt(req);
      return next();
    } catch (error) {
      console.error("Refund history access audit could not be persisted:", error?.code || "write_failed");
      return res.status(503).set("Cache-Control", "no-store").json({
        error: "Refund history is temporarily unavailable because the access audit could not be recorded.",
      });
    }
  }, async (req, res) => {
    if (!codec) return res.status(503).set("Cache-Control", "no-store").json({
      error: "Refund history pagination is not configured.",
    });
    const reference = typeof req.query.reference === "string" ? req.query.reference.trim() : "";
    if (!PAYMENT_REFERENCE.test(reference)) return res.status(400).set("Cache-Control", "no-store").json({
      error: "Enter a valid KizzPay payment reference.",
    });

    const paymentId = createHash("sha256").update(reference).digest("hex");
    const cursorScope = { networkId: "wallet_refunds_" + paymentId, category: "refund_history" };
    const token = req.query.cursor === undefined ? "" : String(req.query.cursor);
    let startAfter = [];
    if (token) {
      const decoded = codec.decode(token, cursorScope);
      if (!decoded.ok) return res.status(400).set("Cache-Control", "no-store").json({
        error: "The refund history cursor is invalid or expired. Search again.",
      });
      const timestamp = canonicalIso(decoded.values[0]);
      const documentId = decoded.values[1];
      if (!timestamp || !PAYMENT_ID.test(documentId || "")) return res.status(400).set("Cache-Control", "no-store").json({
        error: "The refund history cursor is invalid or expired. Search again.",
      });
      startAfter = [timestamp, documentId];
    }

    try {
      const paymentDocument = await readDocument("walletPayments", paymentId);
      const payment = safePayment(paymentDocument, reference, paymentId);
      if (!payment) return res.status(404).set("Cache-Control", "no-store").json({
        error: "The payment reference was not found.",
      });

      const summary = {
        reference: payment.reference,
        amountMinor: payment.amountMinor,
        currency: payment.currency,
        paymentStatus: payment.paymentStatus,
        createdAt: payment.createdAt,
        refundStatus: payment.refundStatus,
        refundAmountMinor: payment.refundAmountMinor,
        refundProcessedAmountMinor: payment.refundProcessedAmountMinor,
        refundRecordCount: payment.refundRecordCount,
        refundSettlementRequired: payment.refundSettlementRequired,
        journalStatus: payment.journalStatus,
        transactionAmountMinor: payment.transactionAmountMinor,
      };
      if (payment.journalStatus !== "available") {
        return res.set("Cache-Control", "no-store").json({
          payment: summary, refunds: [], hasMore: false, nextCursor: null, pageSize,
        });
      }

      const page = await readCollectionPage("walletPaymentRefunds", {
        filters: [["paymentId", "==", paymentId]],
        orderBy: [
          { field: "providerUpdatedAt", direction: "desc" },
          { field: "__name__", direction: "desc" },
        ],
        limit: pageSize,
        startAfter,
      });
      const documents = Array.isArray(page.documents) ? page.documents : [];
      const refunds = documents.map((document) =>
        safeRefund(document, paymentId, payment.providerRefundIds));
      if (refunds.some((refund) => refund === null)) throw new TypeError("The refund journal contains an invalid record.");

      let nextCursor = null;
      if (page.hasMore === true) {
        const timestamp = Array.isArray(page.nextCursor) ? canonicalIso(page.nextCursor[0]) : null;
        const documentId = Array.isArray(page.nextCursor) ? page.nextCursor[1] : null;
        if (!timestamp || !PAYMENT_ID.test(documentId || "")) {
          throw new TypeError("The refund history page returned an invalid Firestore cursor.");
        }
        nextCursor = codec.encode({ ...cursorScope, values: [timestamp, documentId] });
      }
      return res.set("Cache-Control", "no-store").json({
        payment: summary, refunds, hasMore: page.hasMore === true, nextCursor, pageSize,
      });
    } catch (error) {
      console.error("Refund history page read failed:", error?.code || "read_failed");
      return res.status(503).set("Cache-Control", "no-store").json({
        error: "Refund history is temporarily unavailable. Check the journal before taking any action.",
      });
    }
  });
  return router;
}

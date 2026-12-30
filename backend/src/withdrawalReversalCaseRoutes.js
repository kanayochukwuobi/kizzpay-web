import express from "express";
import { createDataPlanCursorCodec } from "./dataPlanCursor.js";

const PAGE_SIZE = 50;
const CURSOR_SCOPE = { networkId: "withdrawal_reversal_cases", category: "withdrawal_reversal_review" };
const REQUEST_ID = /^[a-f0-9]{64}$/;

function isoTimestamp(value) {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString();
  if (typeof value?.toDate === "function") {
    const date = value.toDate();
    return date instanceof Date && Number.isFinite(date.getTime()) ? date.toISOString() : null;
  }
  if (typeof value?.toMillis === "function") {
    const milliseconds = value.toMillis();
    return Number.isFinite(milliseconds) ? new Date(milliseconds).toISOString() : null;
  }
  if (typeof value === "string" && Number.isFinite(Date.parse(value))) {
    return new Date(value).toISOString();
  }
  return null;
}

function safeCase(document) {
  const data = document?.data && typeof document.data === "object" ? document.data : {};
  if (!REQUEST_ID.test(document?.id || "")
    || data.requestId !== document.id
    || data.status !== "review_required"
    || data.source !== "paystack_webhook"
    || data.providerEventType !== "transfer.reversed"
    || !Number.isSafeInteger(data.signalCount) || data.signalCount < 1 || data.signalCount > 1_000_000) {
    return null;
  }
  const createdAt = isoTimestamp(data.createdAt);
  const firstSignalAt = isoTimestamp(data.firstSignalAt);
  const lastSignalAt = isoTimestamp(data.lastSignalAt);
  const updatedAt = isoTimestamp(data.updatedAt);
  if (!createdAt || !firstSignalAt || !lastSignalAt || !updatedAt) return null;

  return Object.freeze({
    id: document.id,
    requestId: document.id,
    status: "review_required",
    signalCount: data.signalCount,
    source: "paystack_webhook",
    firstSignalAt,
    lastSignalAt,
    createdAt,
    updatedAt,
    originalSettlementLedgerPresent: data.originalSettlementLedgerPresent === true,
  });
}

export function createWithdrawalReversalCaseRouter({
  readCollectionPage,
  requireFirebaseAuth,
  requireSuperAdmin,
  cursorSecret,
  pageSize = PAGE_SIZE,
}) {
  if (typeof readCollectionPage !== "function"
    || typeof requireFirebaseAuth !== "function"
    || typeof requireSuperAdmin !== "function") {
    throw new TypeError("Withdrawal reversal case reader and super-administrator middleware are required.");
  }
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw new TypeError("Withdrawal reversal case page size must be between 1 and 100.");
  }
  const codec = typeof cursorSecret === "string" && Buffer.byteLength(cursorSecret, "utf8") >= 32
    ? createDataPlanCursorCodec({ secret: cursorSecret }) : null;
  const router = express.Router();

  router.get("/admin/withdrawal-reversal-cases/page", requireFirebaseAuth, requireSuperAdmin, async (req, res) => {
    if (!codec) {
      return res.status(503).set("Cache-Control", "no-store").json({
        error: "Withdrawal reversal case pagination is not configured.",
      });
    }
    const token = req.query.cursor === undefined ? "" : String(req.query.cursor);
    let startAfter = [];
    if (token) {
      const decoded = codec.decode(token, CURSOR_SCOPE);
      if (!decoded.ok) {
        return res.status(400).set("Cache-Control", "no-store").json({
          error: "The reversal review cursor is invalid or expired. Reload the review queue.",
        });
      }
      startAfter = decoded.values;
    }

    try {
      const page = await readCollectionPage("withdrawalReversalCases", {
        filters: [["status", "==", "review_required"]],
        orderBy: [
          { field: "createdAt", direction: "desc" },
          { field: "__name__", direction: "desc" },
        ],
        limit: pageSize,
        startAfter,
      });
      const cases = (Array.isArray(page.documents) ? page.documents : [])
        .map(safeCase).filter(Boolean);
      const nextCursor = page.hasMore === true && Array.isArray(page.nextCursor)
        ? codec.encode({ ...CURSOR_SCOPE, values: page.nextCursor }) : null;
      return res.set("Cache-Control", "no-store").json({
        cases,
        hasMore: page.hasMore === true,
        nextCursor,
        pageSize,
        compensationEnabled: false,
      });
    } catch (error) {
      console.error("Withdrawal reversal review page read failed:", error?.code || "read_failed");
      return res.status(503).set("Cache-Control", "no-store").json({
        error: "Withdrawal reversal review cases are temporarily unavailable.",
      });
    }
  });

  return router;
}

import express from "express";
import { createDataPlanCursorCodec } from "./dataPlanCursor.js";
import {
  REFUND_HISTORY_ACCESS_RETENTION_MS,
  refundHistoryAccessOutcome,
} from "./refundHistoryAccessAudit.js";

const PAGE_SIZE = 50;
const CURSOR_SCOPE = {
  networkId: "refund_history_access_events",
  category: "refund_history_access_audit",
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH = /^[a-f0-9]{64}$/;
const ALLOWED_KEYS = new Set([
  "schemaVersion", "eventId", "action", "outcome", "statusCode",
  "method", "path", "actorUid", "paymentId", "occurredAt", "expiresAt",
]);

function canonicalIso(value) {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) return null;
  try {
    return new Date(value).toISOString() === value ? value : null;
  } catch {
    return null;
  }
}

function timestampMillis(value) {
  try {
    if (value instanceof Date) return value.getTime();
    if (typeof value?.toDate === "function") return value.toDate().getTime();
    if (typeof value?.toMillis === "function") return value.toMillis();
    return Number.NaN;
  } catch {
    return Number.NaN;
  }
}

function safeEvent(document) {
  const data = document?.data && typeof document.data === "object" ? document.data : {};
  const occurredAt = canonicalIso(data.occurredAt);
  const expiresAt = timestampMillis(data.expiresAt);
  if (!UUID.test(document?.id || "")
    || Object.keys(data).some((key) => !ALLOWED_KEYS.has(key))
    || data.schemaVersion !== 1
    || data.eventId !== document.id
    || data.action !== "refund_history_read_attempt"
    || !Number.isInteger(data.statusCode) || data.statusCode < 100 || data.statusCode > 599
    || data.outcome !== refundHistoryAccessOutcome(data.statusCode)
    || data.method !== "GET"
    || data.path !== "/api/admin/refund-history/page"
    || (data.actorUid !== null && (typeof data.actorUid !== "string"
      || !data.actorUid.trim() || data.actorUid.length > 128))
    || (data.paymentId !== null && (typeof data.paymentId !== "string" || !HASH.test(data.paymentId)))
    || !occurredAt
    || !Number.isFinite(expiresAt)
    || expiresAt !== Date.parse(occurredAt) + REFUND_HISTORY_ACCESS_RETENTION_MS) {
    return null;
  }

  return Object.freeze({
    id: document.id,
    action: data.action,
    outcome: data.outcome,
    statusCode: data.statusCode,
    actorUid: data.actorUid,
    paymentId: data.paymentId,
    occurredAt,
  });
}

export function createRefundHistoryAccessAuditRouter({
  readCollectionPage,
  requireFirebaseAuth,
  requireSuperAdmin,
  cursorSecret,
  pageSize = PAGE_SIZE,
}) {
  if (typeof readCollectionPage !== "function"
    || typeof requireFirebaseAuth !== "function"
    || typeof requireSuperAdmin !== "function") {
    throw new TypeError("Refund-history access audit requires a page reader and super-administrator authorization.");
  }
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw new TypeError("Refund-history access audit page size must be between 1 and 100.");
  }
  const codec = typeof cursorSecret === "string" && Buffer.byteLength(cursorSecret, "utf8") >= 32
    ? createDataPlanCursorCodec({ secret: cursorSecret }) : null;
  const router = express.Router();

  router.get("/admin/refund-history-access/page", requireFirebaseAuth, requireSuperAdmin, async (req, res) => {
    if (!codec) return res.status(503).set("Cache-Control", "no-store").json({
      error: "Refund-history access audit pagination is not configured.",
    });
    const token = req.query.cursor === undefined ? "" : String(req.query.cursor);
    let startAfter = [];
    if (token) {
      const decoded = codec.decode(token, CURSOR_SCOPE);
      if (!decoded.ok) return res.status(400).set("Cache-Control", "no-store").json({
        error: "The access audit cursor is invalid or expired. Reload the log.",
      });
      const timestamp = canonicalIso(decoded.values[0]);
      const documentId = decoded.values[1];
      if (!timestamp || !UUID.test(documentId || "")) return res.status(400).set("Cache-Control", "no-store").json({
        error: "The access audit cursor is invalid or expired. Reload the log.",
      });
      startAfter = [timestamp, documentId];
    }

    try {
      const page = await readCollectionPage("refundHistoryAccessEvents", {
        filters: [],
        orderBy: [
          { field: "occurredAt", direction: "desc" },
          { field: "__name__", direction: "desc" },
        ],
        limit: pageSize,
        startAfter,
      });
      const events = (Array.isArray(page.documents) ? page.documents : [])
        .map(safeEvent).filter(Boolean);
      let nextCursor = null;
      if (page.hasMore === true) {
        const timestamp = Array.isArray(page.nextCursor) ? canonicalIso(page.nextCursor[0]) : null;
        const documentId = Array.isArray(page.nextCursor) ? page.nextCursor[1] : null;
        if (!timestamp || !UUID.test(documentId || "")) {
          throw new TypeError("The refund-history access page returned an invalid cursor.");
        }
        nextCursor = codec.encode({ ...CURSOR_SCOPE, values: [timestamp, documentId] });
      }
      return res.set("Cache-Control", "no-store").json({
        events,
        hasMore: page.hasMore === true,
        nextCursor,
        pageSize,
        retentionDays: 90,
      });
    } catch (error) {
      console.error("Refund-history access audit page read failed:", error?.code || "read_failed");
      return res.status(503).set("Cache-Control", "no-store").json({
        error: "Refund-history access audit is temporarily unavailable.",
      });
    }
  });

  return router;
}

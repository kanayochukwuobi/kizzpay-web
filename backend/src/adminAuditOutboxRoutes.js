import express from "express";
import { createDataPlanCursorCodec } from "./dataPlanCursor.js";

const PAGE_SIZE = 50;
const CURSOR_SCOPE = { networkId: "admin_audit_outbox", category: "admin_audit_outbox" };
const SAFE_FIELD = /^[a-zA-Z][a-zA-Z0-9_]{0,49}$/;
const SENSITIVE_FIELD = /password|token|secret|otp|email|phone|nin|bvn|identity|account|card|payment|pin|credential|authorization/i;

function safeEvent(document) {
  const data = document?.data && typeof document.data === "object" ? document.data : {};
  const occurredAt = typeof data.occurredAt === "string" && Number.isFinite(Date.parse(data.occurredAt))
    ? data.occurredAt : null;
  if (data.category !== "admin_audit" || data.outcome !== "succeeded"
    || typeof data.eventId !== "string" || data.eventId !== document.id
    || typeof data.action !== "string" || !/^[a-z][a-z0-9_]{2,79}$/.test(data.action)
    || typeof data.actorUid !== "string" || !data.actorUid
    || typeof data.resourceType !== "string" || !data.resourceType
    || typeof data.resourceId !== "string" || !data.resourceId || !occurredAt) return null;

  const changedFields = Array.isArray(data.changedFields)
    ? data.changedFields.filter((field) => typeof field === "string"
      && SAFE_FIELD.test(field) && !SENSITIVE_FIELD.test(field)).slice(0, 30) : [];
  return {
    id: document.id,
    action: data.action,
    outcome: "succeeded",
    actorUid: data.actorUid,
    resourceType: data.resourceType,
    resourceId: data.resourceId,
    changedFields,
    method: ["POST", "PUT", "PATCH", "DELETE"].includes(data.method) ? data.method : null,
    occurredAt,
  };
}

export function createAdminAuditOutboxRouter({
  readCollectionPage,
  requireFirebaseAuth,
  requireSuperAdmin,
  cursorSecret,
  pageSize = PAGE_SIZE,
}) {
  if (typeof readCollectionPage !== "function"
    || typeof requireFirebaseAuth !== "function"
    || typeof requireSuperAdmin !== "function") {
    throw new TypeError("Audit outbox reader and super-administrator middleware are required.");
  }
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw new TypeError("Audit outbox page size must be between 1 and 100.");
  }
  const codec = typeof cursorSecret === "string" && Buffer.byteLength(cursorSecret, "utf8") >= 32
    ? createDataPlanCursorCodec({ secret: cursorSecret }) : null;
  const router = express.Router();

  router.get("/admin/audit-outbox/page", requireFirebaseAuth, requireSuperAdmin, async (req, res) => {
    if (!codec) return res.status(503).json({ error: "Audit outbox pagination is not configured." });
    const token = req.query.cursor === undefined ? "" : String(req.query.cursor);
    let startAfter = [];
    if (token) {
      const decoded = codec.decode(token, CURSOR_SCOPE);
      if (!decoded.ok) return res.status(400).json({ error: "The audit cursor is invalid or expired. Reload the log." });
      startAfter = decoded.values;
    }
    try {
      const page = await readCollectionPage("adminAuditOutbox", {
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
      const nextCursor = page.hasMore && Array.isArray(page.nextCursor)
        ? codec.encode({ ...CURSOR_SCOPE, values: page.nextCursor }) : null;
      return res.set("Cache-Control", "no-store").json({
        events,
        hasMore: page.hasMore === true,
        nextCursor,
        pageSize,
      });
    } catch (error) {
      console.error("Admin audit outbox page read failed:", error?.code || "read_failed");
      return res.status(503).json({ error: "Admin audit records are temporarily unavailable." });
    }
  });
  return router;
}

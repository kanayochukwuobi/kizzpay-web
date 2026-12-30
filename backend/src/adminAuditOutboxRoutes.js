import express from "express";
import { createAdminReadAccessMiddleware } from "./adminReadAccessAudit.js";
import { createDataPlanCursorCodec } from "./dataPlanCursor.js";
import { isValidAdminAuditOutboxEvent } from "./adminAuditOutbox.js";

const PAGE_SIZE = 50;
const CURSOR_SCOPE = { networkId: "admin_audit_outbox", category: "admin_audit_outbox" };
function safeEvent(document) {
  const data = document?.data && typeof document.data === "object" ? document.data : {};
  if (!isValidAdminAuditOutboxEvent(data, { documentId: document?.id })) return null;
  const actor = data.schemaVersion === 2
    ? { actorType: data.actorType, actorSystem: data.actorSystem }
    : { actorUid: data.actorUid };
  return {
    id: document.id,
    action: data.action,
    outcome: data.outcome,
    severity: data.severity,
    ...actor,
    resourceType: data.resourceType,
    resourceId: data.resourceId,
    changedFields: data.changedFields,
    method: data.method ?? null,
    occurredAt: data.occurredAt,
  };
}

export function createAdminAuditOutboxRouter({
  readCollectionPage,
  requireFirebaseAuth,
  requireSuperAdmin,
  recordReadAccess,
  cursorSecret,
  pageSize = PAGE_SIZE,
}) {
  if (typeof readCollectionPage !== "function"
    || typeof requireFirebaseAuth !== "function"
    || typeof requireSuperAdmin !== "function" || typeof recordReadAccess !== "function") {
    throw new TypeError("Audit outbox reader and super-administrator middleware are required.");
  }
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw new TypeError("Audit outbox page size must be between 1 and 100.");
  }
  const codec = typeof cursorSecret === "string" && Buffer.byteLength(cursorSecret, "utf8") >= 32
    ? createDataPlanCursorCodec({ secret: cursorSecret }) : null;
  const router = express.Router();

  router.get("/admin/audit-outbox/page", requireFirebaseAuth, requireSuperAdmin, createAdminReadAccessMiddleware({ recordReadAccess, action: "admin_audit_outbox_page" }), async (req, res) => {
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

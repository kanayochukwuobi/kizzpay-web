import express from "express";
import { createAdminReadAccessMiddleware } from "./adminReadAccessAudit.js";
import { createDataPlanCursorCodec } from "./dataPlanCursor.js";

const PAGE_SIZE = 50;
const CURSOR_SCOPE = { networkId: "security_events", category: "admin_security_events" };

export function createSecurityEventRouter({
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
    throw new TypeError("Security event reader and super-administrator middleware are required.");
  }
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw new TypeError("Security event page size must be between 1 and 100.");
  }
  const codec = typeof cursorSecret === "string" && Buffer.byteLength(cursorSecret, "utf8") >= 32
    ? createDataPlanCursorCodec({ secret: cursorSecret }) : null;
  const router = express.Router();

  router.get("/admin/security-events/page", requireFirebaseAuth, requireSuperAdmin, createAdminReadAccessMiddleware({ recordReadAccess, action: "security_events_page" }), async (req, res) => {
    if (!codec) return res.status(503).json({ error: "Security event pagination is not configured." });
    const token = req.query.cursor === undefined ? "" : String(req.query.cursor);
    let startAfter = [];
    if (token) {
      const decoded = codec.decode(token, CURSOR_SCOPE);
      if (!decoded.ok) return res.status(400).json({ error: "The security event cursor is invalid or expired. Reload the log." });
      startAfter = decoded.values;
    }

    try {
      const page = await readCollectionPage("securityEvents", {
        filters: [],
        orderBy: [
          { field: "occurredAt", direction: "desc" },
          { field: "__name__", direction: "desc" },
        ],
        limit: pageSize,
        startAfter,
      });
      const events = page.documents.map(({ id, data = {} }) => ({
        id,
        category: String(data.category || "unknown"),
        action: typeof data.action === "string" ? data.action : null,
        attemptedAction: typeof data.attemptedAction === "string" ? data.attemptedAction : null,
        outcome: typeof data.outcome === "string" ? data.outcome : null,
        severity: String(data.severity || "info"),
        statusCode: Number(data.statusCode || 0),
        method: String(data.method || ""),
        path: String(data.path || ""),
        actorUid: typeof data.actorUid === "string" ? data.actorUid : null,
        resourceType: typeof data.resourceType === "string" ? data.resourceType : null,
        resourceId: typeof data.resourceId === "string" ? data.resourceId : null,
        changedFields: Array.isArray(data.changedFields)
          ? data.changedFields.filter((field) => typeof field === "string").slice(0, 30) : [],
        ipHash: typeof data.ipHash === "string" ? data.ipHash : null,
        userAgent: String(data.userAgent || ""),
        occurredAt: String(data.occurredAt || ""),
        droppedPreviousWindow: Number.isInteger(data.droppedPreviousWindow) && data.droppedPreviousWindow > 0
          ? data.droppedPreviousWindow : 0,
      }));
      const nextCursor = page.hasMore && page.nextCursor
        ? codec.encode({ ...CURSOR_SCOPE, values: page.nextCursor }) : null;
      return res.set("Cache-Control", "no-store").json({
        events,
        hasMore: page.hasMore === true,
        nextCursor,
        pageSize,
      });
    } catch (error) {
      console.error("Security event page read failed:", error?.code || "read_failed");
      return res.status(503).json({ error: "Security events are temporarily unavailable." });
    }
  });

  return router;
}

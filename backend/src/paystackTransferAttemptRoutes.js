import express from "express";
import { createAdminReadAccessMiddleware } from "./adminReadAccessAudit.js";
import { createDataPlanCursorCodec } from "./dataPlanCursor.js";

const PAGE_SIZE = 50;
const CURSOR_SCOPE = {
  networkId: "paystack_transfer_attempts",
  category: "paystack_otp_resend_attempts",
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const REQUEST_ID = /^[a-f0-9]{64}$/;
const OUTCOMES = new Set(["provider_acknowledged", "provider_outcome_unknown"]);

function isoTimestamp(value) {
  try {
    let date;
    if (value instanceof Date) {
      date = value;
    } else if (typeof value?.toDate === "function") {
      date = value.toDate();
    } else if (typeof value?.toMillis === "function") {
      date = new Date(value.toMillis());
    } else if (typeof value === "string") {
      date = new Date(value);
    } else {
      return null;
    }
    return date instanceof Date && Number.isFinite(date.getTime()) ? date.toISOString() : null;
  } catch {
    return null;
  }
}

function safeAttempt(document, resultDocument) {
  const data = document?.data && typeof document.data === "object" ? document.data : {};
  if (!UUID.test(document?.id || "")
    || data.schemaVersion !== 1
    || data.attemptId !== document.id
    || !REQUEST_ID.test(data.requestId || "")
    || typeof data.actorUid !== "string"
    || !data.actorUid.trim()
    || data.actorUid.length > 128
    || data.operation !== "otp_resend"
    || data.status !== "started") {
    return null;
  }
  const startedAt = isoTimestamp(data.startedAt);
  if (!startedAt) return null;

  let receiptStatus = "missing";
  let providerOutcome = "unknown";
  let completedAt = null;

  if (resultDocument) {
    const receipt = resultDocument.data && typeof resultDocument.data === "object"
      ? resultDocument.data : {};
    const timestamp = isoTimestamp(receipt.completedAt);
    const validReceipt = resultDocument.id === document.id
      && receipt.schemaVersion === 1
      && receipt.attemptId === document.id
      && receipt.requestId === data.requestId
      && receipt.actorUid === data.actorUid
      && receipt.operation === "otp_resend"
      && OUTCOMES.has(receipt.outcome)
      && Boolean(timestamp);
    if (validReceipt) {
      receiptStatus = "recorded";
      providerOutcome = receipt.outcome;
      completedAt = timestamp;
    } else {
      receiptStatus = "invalid";
    }
  }

  return Object.freeze({
    id: document.id,
    requestId: data.requestId,
    actorUid: data.actorUid.trim(),
    operation: "otp_resend",
    startedAt,
    receiptStatus,
    providerOutcome,
    completedAt,
  });
}

export function createPaystackTransferAttemptRouter({
  readCollectionPage,
  readDocument,
  requireFirebaseAuth,
  requireSuperAdmin,
  recordReadAccess,
  cursorSecret,
  pageSize = PAGE_SIZE,
}) {
  if (typeof readCollectionPage !== "function"
    || typeof readDocument !== "function"
    || typeof requireFirebaseAuth !== "function"
    || typeof requireSuperAdmin !== "function" || typeof recordReadAccess !== "function") {
    throw new TypeError("Transfer attempt reader and super-administrator middleware are required.");
  }
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw new TypeError("Transfer attempt page size must be between 1 and 100.");
  }
  const codec = typeof cursorSecret === "string" && Buffer.byteLength(cursorSecret, "utf8") >= 32
    ? createDataPlanCursorCodec({ secret: cursorSecret }) : null;
  const router = express.Router();

  router.get("/admin/paystack-transfer-attempts/page", requireFirebaseAuth, requireSuperAdmin, createAdminReadAccessMiddleware({ recordReadAccess, action: "paystack_transfer_attempts_page" }), async (req, res) => {
    if (!codec) {
      return res.status(503).set("Cache-Control", "no-store").json({
        error: "Transfer attempt pagination is not configured.",
      });
    }
    const token = req.query.cursor === undefined ? "" : String(req.query.cursor);
    let startAfter = [];
    if (token) {
      const decoded = codec.decode(token, CURSOR_SCOPE);
      if (!decoded.ok) {
        return res.status(400).set("Cache-Control", "no-store").json({
          error: "The transfer attempt cursor is invalid or expired. Reload the journal.",
        });
      }
      const startedAt = isoTimestamp(decoded.values[0]);
      if (!startedAt || !UUID.test(decoded.values[1] || "")) {
        return res.status(400).set("Cache-Control", "no-store").json({
          error: "The transfer attempt cursor is invalid or expired. Reload the journal.",
        });
      }
      // Firestore stores this field as a Timestamp. The signed cursor carries
      // its canonical ISO representation, then restores a Date for startAfter.
      startAfter = [new Date(startedAt), decoded.values[1]];
    }

    try {
      const page = await readCollectionPage("paystackTransferAttempts", {
        filters: [],
        orderBy: [
          { field: "startedAt", direction: "desc" },
          { field: "__name__", direction: "desc" },
        ],
        limit: pageSize,
        startAfter,
      });
      const sourceAttempts = Array.isArray(page.documents) ? page.documents : [];
      const attempts = await Promise.all(sourceAttempts.map(async (document) => {
        if (!UUID.test(document?.id || "")) return null;
        const resultDocument = await readDocument("paystackTransferAttemptResults", document.id);
        return safeAttempt(document, resultDocument);
      }));
      let nextCursor = null;
      if (page.hasMore === true) {
        const cursorTimestamp = Array.isArray(page.nextCursor)
          ? isoTimestamp(page.nextCursor[0]) : null;
        const cursorDocumentId = Array.isArray(page.nextCursor) ? page.nextCursor[1] : null;
        if (!cursorTimestamp || !UUID.test(cursorDocumentId || "")) {
          throw new TypeError("The transfer attempt page returned an invalid Firestore cursor.");
        }
        // Timestamp objects are not JSON cursor values. Store a canonical ISO
        // string in the signed token and restore a Date when reading the page.
        nextCursor = codec.encode({
          ...CURSOR_SCOPE,
          values: [cursorTimestamp, cursorDocumentId],
        });
      }
      return res.set("Cache-Control", "no-store").json({
        attempts: attempts.filter(Boolean),
        hasMore: nextCursor !== null,
        nextCursor,
        pageSize,
      });
    } catch (error) {
      console.error("Paystack transfer attempt page read failed:", error?.code || "read_failed");
      return res.status(503).set("Cache-Control", "no-store").json({
        error: "Transfer attempt history is temporarily unavailable.",
      });
    }
  });

  return router;
}

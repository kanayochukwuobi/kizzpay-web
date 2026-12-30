import express from "express";
import { randomUUID } from "node:crypto";
import { safePublicUrl } from "./safePublicUrl.js";

const PLACEMENTS = new Set(["dashboard", "more_services", "airtime", "games", "gift_cards", "foreign_numbers", "cable_tv", "electricity", "fund_wallet", "both"]);
const AUDIT_FIELDS = new Set(["label", "title", "description", "action", "imageUrl", "linkUrl", "placement", "order", "active"]);

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function validatePromotion(input) {
  const label = String(input?.label || "KIZZPAY OFFER").trim();
  const title = String(input?.title || "").trim();
  const description = String(input?.description || "").trim();
  const action = String(input?.action || "Explore offer").trim();
  const imageUrl = String(input?.imageUrl || "").trim();
  const linkUrl = String(input?.linkUrl || "").trim();
  const placement = String(input?.placement || "dashboard").trim();
  const order = Number(input?.order ?? 0);
  if (!title || title.length > 75 || label.length > 35 || description.length > 180
    || action.length > 28 || !PLACEMENTS.has(placement)
    || !Number.isInteger(order) || order < 0 || order > 100000
    || typeof input?.active !== "boolean"
    || (imageUrl && !safePublicUrl(imageUrl)) || (linkUrl && !safePublicUrl(linkUrl))) {
    throw httpError(400, "The promotion details are invalid or incomplete.");
  }
  return { label, title, description, action, imageUrl: safePublicUrl(imageUrl), linkUrl: safePublicUrl(linkUrl), placement, order, active: input.active };
}

function validDocumentId(value) {
  return typeof value === "string" && value.length > 0 && value !== "." && value !== ".."
    && !value.includes("/") && !/^__.*__$/.test(value)
    && Buffer.byteLength(value, "utf8") <= 1500;
}

export function createPromotionAdminRouter({ getDb, requireFirebaseAuth, requireAdmin }) {
  if (typeof getDb !== "function" || !requireFirebaseAuth || !requireAdmin) {
    throw new TypeError("Firestore and administrator middleware are required.");
  }
  const router = express.Router();
  router.use(requireFirebaseAuth, requireAdmin);

  async function mutate(req, res, operation) {
    try {
      const db = getDb();
      const actorUid = typeof req.firebaseUser?.uid === "string" ? req.firebaseUser.uid : "";
      if (!actorUid) throw httpError(401, "A verified administrator identity is required.");

      let promotion = null;
      if (operation === "create" || operation === "update") promotion = validatePromotion(req.body);
      if (operation === "active" && typeof req.body?.active !== "boolean") {
        throw httpError(400, "Promotion active must be a boolean.");
      }

      const suppliedId = String(req.params.id || "").trim();
      if (operation !== "create" && !validDocumentId(suppliedId)) {
        throw httpError(400, "The promotion identifier is invalid.");
      }
      const ref = operation === "create"
        ? db.collection("promotions").doc()
        : db.collection("promotions").doc(suppliedId);
      const auditEventId = randomUUID();
      const auditRef = db.collection("adminAuditOutbox").doc(auditEventId);
      const timestamp = new Date().toISOString();

      const result = await db.runTransaction(async (transaction) => {
        if (operation !== "create") {
          const snapshot = await transaction.get(ref);
          if (!snapshot.exists) throw httpError(404, "The promotion was not found.");
        }

        let response;
        if (operation === "create") {
          transaction.create(ref, { ...promotion, createdAt: timestamp, updatedAt: timestamp });
          response = { id: ref.id, promotion };
        } else if (operation === "update") {
          transaction.set(ref, { ...promotion, updatedAt: timestamp }, { merge: true });
          response = { id: ref.id, promotion };
        } else if (operation === "active") {
          transaction.set(ref, { active: req.body.active, updatedAt: timestamp }, { merge: true });
          response = { id: ref.id, active: req.body.active };
        } else {
          transaction.delete(ref);
          response = { id: ref.id, deleted: true };
        }

        const event = {
          eventId: auditEventId,
          category: "admin_audit",
          action: operation === "create" ? "promotion_created"
            : operation === "delete" ? "promotion_deleted"
              : operation === "active" ? "promotion_active_changed" : "promotion_updated",
          outcome: "succeeded",
          severity: "info",
          actorUid,
          resourceType: "promotions",
          resourceId: ref.id,
          changedFields: operation === "delete" ? []
            : operation === "active" ? ["active"]
              : Object.keys(promotion).filter((field) => AUDIT_FIELDS.has(field)).sort(),
          method: operation === "create" ? "POST"
            : operation === "delete" ? "DELETE"
              : operation === "active" ? "PATCH" : "PUT",
          occurredAt: timestamp,
          expiresAt: new Date(Date.parse(timestamp) + 90 * 24 * 60 * 60 * 1000),
        };
        transaction.create(auditRef, event);
        return response;
      });

      req.adminAuditDurable = true;
      return res.set("Cache-Control", "no-store")
        .status(operation === "create" ? 201 : 200).json(result);
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 500;
      if (status === 500) console.error("Admin promotion mutation failed:", error?.code || "write_failed");
      const messages = {
        create: "Unable to save the promotion.",
        update: "Unable to update the promotion.",
        active: "Unable to update the promotion status.",
        delete: "Unable to delete the promotion.",
      };
      return res.status(status).json({ error: status === 500 ? messages[operation] : error.message });
    }
  }

  router.post("/", (req, res) => mutate(req, res, "create"));
  router.put("/:id", (req, res) => mutate(req, res, "update"));
  router.patch("/:id/active", (req, res) => mutate(req, res, "active"));
  router.delete("/:id", (req, res) => mutate(req, res, "delete"));

  return router;
}

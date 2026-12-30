import express from "express";
import { randomUUID } from "node:crypto";
import { createAdminAuditOutboxEvent } from "./adminAuditOutbox.js";
import { safePublicUrl } from "./safePublicUrl.js";
import { isSafeServiceProductMetadata } from "./serviceProductMetadata.js";

const SERVICE_TYPES = new Set(["gift_cards", "foreign_numbers", "cable_tv", "electricity"]);
const AUDIT_PUBLIC_FIELDS = new Set([
  "service", "name", "description", "imageUrl", "category", "price", "currency", "sortOrder", "active",
]);

function isValidDocumentId(value) {
  return typeof value === "string" && value.length > 0
    && value !== "." && value !== ".."
    && !value.includes("/")
    && !/^__.*__$/.test(value)
    && Buffer.byteLength(value, "utf8") <= 1500;
}

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function validateProduct(input) {
  const service = String(input?.service || "").trim();
  const name = String(input?.name || "").trim();
  const description = String(input?.description || "").trim();
  const imageUrl = String(input?.imageUrl || "").trim();
  const category = String(input?.category || "").trim();
  const currency = String(input?.currency || "NGN").trim().toUpperCase();
  const metadata = input?.metadata === undefined || input?.metadata === null
    ? "" : typeof input.metadata === "string" ? input.metadata.trim() : null;
  const price = Number(input?.price);
  const sortOrder = Number(input?.sortOrder ?? 0);
  if (!SERVICE_TYPES.has(service) || !name || name.length > 100 || description.length > 500
    || category.length > 100 || !/^[A-Z]{3}$/.test(currency)
    || !Number.isFinite(price) || price < 0 || price > 100000000
    || !Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 100000
    || typeof input?.active !== "boolean" || metadata === null || metadata.length > 2000
    || !isSafeServiceProductMetadata(metadata)
    || (imageUrl && !safePublicUrl(imageUrl))) throw httpError(400, "The service-product details or non-secret notes are invalid or incomplete.");
  return {
    publicData: {
      service, name, description, imageUrl: safePublicUrl(imageUrl),
      category, price, currency, sortOrder, active: input.active,
    },
    metadata,
  };
}

function safeChangedFields(publicData, operation) {
  if (operation === "delete") return [];
  return [
    ...Object.keys(publicData).filter((field) => AUDIT_PUBLIC_FIELDS.has(field)),
    "privateConfiguration",
  ].sort();
}

function methodFor(operation) {
  return operation === "create" ? "POST" : operation === "delete" ? "DELETE" : "PUT";
}

export function createServiceProductAdminRouter({ getDb, requireFirebaseAuth, requireSuperAdmin }) {
  if (typeof getDb !== "function" || !requireFirebaseAuth || !requireSuperAdmin) {
    throw new TypeError("Firestore and super-administrator middleware are required.");
  }
  const router = express.Router();
  router.use(requireFirebaseAuth, requireSuperAdmin);

  async function save(req, res, isCreate) {
    try {
      const { publicData, metadata } = validateProduct(req.body);
      const db = getDb();
      const actorUid = typeof req.firebaseUser?.uid === "string" ? req.firebaseUser.uid : "";
      if (!actorUid) throw httpError(401, "A verified super-administrator identity is required.");

      const suppliedId = String(req.params.id || "").trim();
      if (!isCreate && !isValidDocumentId(suppliedId)) {
        throw httpError(400, "The service-product identifier is invalid.");
      }

      const productRef = isCreate
        ? db.collection("serviceProducts").doc()
        : db.collection("serviceProducts").doc(suppliedId);
      const privateRef = db.collection("privateServiceProductConfig").doc(productRef.id);
      const auditEventId = randomUUID();
      const auditRef = db.collection("adminAuditOutbox").doc(auditEventId);
      const timestamp = new Date().toISOString();

      await db.runTransaction(async (transaction) => {
        if (!isCreate) {
          const snapshot = await transaction.get(productRef);
          if (!snapshot.exists) throw httpError(404, "The service product was not found.");
        }

        const productData = {
          ...publicData,
          ...(isCreate ? { createdAt: timestamp } : {}),
          updatedAt: timestamp,
          metadata: null,
        };
        if (isCreate) transaction.create(productRef, productData);
        else transaction.set(productRef, productData, { merge: true });

        if (metadata) transaction.set(privateRef, { metadata, updatedAt: timestamp }, { merge: true });
        else transaction.delete(privateRef);

        transaction.create(auditRef, createAdminAuditOutboxEvent({
          eventId: auditEventId,
          action: isCreate ? "service_product_created" : "service_product_updated",
          actorUid,
          resourceType: "serviceProducts",
          resourceId: productRef.id,
          changedFields: safeChangedFields(publicData, isCreate ? "create" : "update"),
          method: methodFor(isCreate ? "create" : "update"),
          occurredAt: timestamp,
        }));
      });

      // The public product, private configuration and audit event have committed.
      req.adminAuditDurable = true;
      return res.set("Cache-Control", "no-store")
        .status(isCreate ? 201 : 200)
        .json({ id: productRef.id, product: publicData });
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 500;
      if (status === 500) console.error("Admin service-product save failed:", error?.code || "write_failed");
      return res.status(status).json({
        error: status === 500 ? "Unable to save the service product." : error.message,
      });
    }
  }

  router.post("/", (req, res) => save(req, res, true));
  router.put("/:id", (req, res) => save(req, res, false));
  router.delete("/:id", async (req, res) => {
    try {
      const db = getDb();
      const actorUid = typeof req.firebaseUser?.uid === "string" ? req.firebaseUser.uid : "";
      if (!actorUid) throw httpError(401, "A verified super-administrator identity is required.");

      const id = String(req.params.id || "").trim();
      if (!isValidDocumentId(id)) {
        throw httpError(400, "The service-product identifier is invalid.");
      }

      const productRef = db.collection("serviceProducts").doc(id);
      const privateRef = db.collection("privateServiceProductConfig").doc(id);
      const auditEventId = randomUUID();
      const auditRef = db.collection("adminAuditOutbox").doc(auditEventId);
      const timestamp = new Date().toISOString();

      await db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(productRef);
        if (!snapshot.exists) throw httpError(404, "The service product was not found.");

        transaction.delete(productRef);
        transaction.delete(privateRef);
        transaction.create(auditRef, createAdminAuditOutboxEvent({
          eventId: auditEventId,
          action: "service_product_deleted",
          actorUid,
          resourceType: "serviceProducts",
          resourceId: productRef.id,
          changedFields: [],
          method: "DELETE",
          occurredAt: timestamp,
        }));
      });

      req.adminAuditDurable = true;
      return res.set("Cache-Control", "no-store").json({ id, deleted: true });
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 500;
      if (status === 500) console.error("Admin service-product delete failed:", error?.code || "write_failed");
      return res.status(status).json({
        error: status === 500 ? "Unable to delete the service product." : error.message,
      });
    }
  });

  return router;
}

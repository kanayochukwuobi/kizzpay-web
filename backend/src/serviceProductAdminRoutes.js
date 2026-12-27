import express from "express";
import { safePublicUrl } from "./safePublicUrl.js";

const SERVICE_TYPES = new Set(["gift_cards", "foreign_numbers", "cable_tv", "electricity"]);

function invalid() {
  const error = new Error("The service-product details are invalid or incomplete.");
  error.status = 400;
  return error;
}

function validateProduct(input) {
  const service = String(input?.service || "").trim();
  const name = String(input?.name || "").trim();
  const description = String(input?.description || "").trim();
  const imageUrl = String(input?.imageUrl || "").trim();
  const category = String(input?.category || "").trim();
  const currency = String(input?.currency || "NGN").trim().toUpperCase();
  const metadata = String(input?.metadata || "").trim();
  const price = Number(input?.price);
  const sortOrder = Number(input?.sortOrder ?? 0);
  if (!SERVICE_TYPES.has(service) || !name || name.length > 100 || description.length > 500
    || category.length > 100 || !/^[A-Z]{3}$/.test(currency)
    || !Number.isFinite(price) || price < 0 || price > 100000000
    || !Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 100000
    || typeof input?.active !== "boolean" || metadata.length > 2000
    || (imageUrl && !safePublicUrl(imageUrl))) throw invalid();
  return {
    publicData: { service, name, description, imageUrl: safePublicUrl(imageUrl), category, price, currency, sortOrder, active: input.active },
    metadata,
  };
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
      const productRef = isCreate ? db.collection("serviceProducts").doc() : db.collection("serviceProducts").doc(req.params.id);
      const privateRef = db.collection("privateServiceProductConfig").doc(productRef.id);
      if (!isCreate && !(await productRef.get()).exists) return res.status(404).json({ error: "The service product was not found." });
      const timestamp = new Date().toISOString();
      const batch = db.batch();
      batch.set(productRef, {
        ...publicData,
        ...(isCreate ? { createdAt: timestamp } : {}),
        updatedAt: timestamp,
        metadata: null,
      }, { merge: true });
      if (metadata) batch.set(privateRef, { metadata, updatedAt: timestamp }, { merge: true });
      else batch.delete(privateRef);
      await batch.commit();
      if (isCreate) req.adminAuditResourceId = productRef.id;
      return res.set("Cache-Control", "no-store").status(isCreate ? 201 : 200).json({ id: productRef.id, product: publicData });
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 500;
      if (status === 500) console.error("Admin service-product save failed:", error?.message);
      return res.status(status).json({ error: status === 500 ? "Unable to save the service product." : error.message });
    }
  }

  router.post("/", (req, res) => save(req, res, true));
  router.put("/:id", (req, res) => save(req, res, false));
  router.delete("/:id", async (req, res) => {
    try {
      const db = getDb();
      const productRef = db.collection("serviceProducts").doc(req.params.id);
      if (!(await productRef.get()).exists) return res.status(404).json({ error: "The service product was not found." });
      const batch = db.batch();
      batch.delete(productRef);
      batch.delete(db.collection("privateServiceProductConfig").doc(req.params.id));
      await batch.commit();
      return res.set("Cache-Control", "no-store").json({ id: req.params.id, deleted: true });
    } catch (error) {
      console.error("Admin service-product delete failed:", error?.message);
      return res.status(500).json({ error: "Unable to delete the service product." });
    }
  });

  return router;
}

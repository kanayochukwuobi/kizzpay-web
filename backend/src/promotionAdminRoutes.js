import express from "express";
import { safePublicUrl } from "./safePublicUrl.js";

const PLACEMENTS = new Set(["dashboard", "more_services", "airtime", "games", "gift_cards", "foreign_numbers", "cable_tv", "electricity", "fund_wallet", "both"]);

function badRequest(message) {
  const error = new Error(message);
  error.status = 400;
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
    throw badRequest("The promotion details are invalid or incomplete.");
  }
  return { label, title, description, action, imageUrl: safePublicUrl(imageUrl), linkUrl: safePublicUrl(linkUrl), placement, order, active: input.active };
}

export function createPromotionAdminRouter({ getDb, requireFirebaseAuth, requireAdmin }) {
  if (typeof getDb !== "function" || !requireFirebaseAuth || !requireAdmin) {
    throw new TypeError("Firestore and administrator middleware are required.");
  }
  const router = express.Router();
  router.use(requireFirebaseAuth, requireAdmin);

  router.post("/", async (req, res) => {
    try {
      const promotion = validatePromotion(req.body);
      const timestamp = new Date().toISOString();
      const ref = await getDb().collection("promotions").add({ ...promotion, createdAt: timestamp, updatedAt: timestamp });
      req.adminAuditResourceId = ref.id;
      return res.set("Cache-Control", "no-store").status(201).json({ id: ref.id, promotion });
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 500;
      if (status === 500) console.error("Admin promotion create failed:", error?.message);
      return res.status(status).json({ error: status === 500 ? "Unable to save the promotion." : error.message });
    }
  });

  router.put("/:id", async (req, res) => {
    try {
      const promotion = validatePromotion(req.body);
      const ref = getDb().collection("promotions").doc(req.params.id);
      if (!(await ref.get()).exists) return res.status(404).json({ error: "The promotion was not found." });
      await ref.set({ ...promotion, updatedAt: new Date().toISOString() }, { merge: true });
      return res.set("Cache-Control", "no-store").json({ id: ref.id, promotion });
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 500;
      if (status === 500) console.error("Admin promotion update failed:", error?.message);
      return res.status(status).json({ error: status === 500 ? "Unable to update the promotion." : error.message });
    }
  });

  router.patch("/:id/active", async (req, res) => {
    try {
      if (typeof req.body?.active !== "boolean") throw badRequest("Promotion active must be a boolean.");
      const ref = getDb().collection("promotions").doc(req.params.id);
      if (!(await ref.get()).exists) return res.status(404).json({ error: "The promotion was not found." });
      await ref.set({ active: req.body.active, updatedAt: new Date().toISOString() }, { merge: true });
      return res.set("Cache-Control", "no-store").json({ id: ref.id, active: req.body.active });
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 500;
      if (status === 500) console.error("Admin promotion status update failed:", error?.message);
      return res.status(status).json({ error: status === 500 ? "Unable to update the promotion status." : error.message });
    }
  });

  router.delete("/:id", async (req, res) => {
    try {
      const ref = getDb().collection("promotions").doc(req.params.id);
      if (!(await ref.get()).exists) return res.status(404).json({ error: "The promotion was not found." });
      await ref.delete();
      return res.set("Cache-Control", "no-store").json({ id: ref.id, deleted: true });
    } catch (error) {
      console.error("Admin promotion delete failed:", error?.message);
      return res.status(500).json({ error: "Unable to delete the promotion." });
    }
  });
  return router;
}

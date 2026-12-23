import express from "express";

const CATEGORIES = new Set(["Airtime & Data", "Bills & Utilities", "Digital & Fun", "More"]);
const STATUSES = new Set(["active", "coming_soon", "disabled"]);

function badRequest() {
  const error = new Error("The service catalogue details are invalid or incomplete.");
  error.status = 400;
  return error;
}

function validateService(input) {
  const name = String(input?.name || "").trim();
  const category = String(input?.category || "").trim();
  const icon = String(input?.icon || "Smartphone").trim();
  const description = String(input?.description || "").trim();
  const keywords = String(input?.keywords || "").trim();
  const status = input?.status || "coming_soon";
  const sortOrder = Number(input?.sortOrder ?? 0);
  if (!name || name.length > 60 || !CATEGORIES.has(category) || !icon || icon.length > 60
    || description.length > 140 || keywords.length > 220 || !STATUSES.has(status)
    || !Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 100000) throw badRequest();
  return { name, category, icon, description, keywords, status, sortOrder };
}

export function createServiceCatalogueAdminRouter({ getDb, requireFirebaseAuth, requireAdmin }) {
  if (typeof getDb !== "function" || !requireFirebaseAuth || !requireAdmin) {
    throw new TypeError("Firestore and administrator middleware are required.");
  }
  const router = express.Router();
  router.use(requireFirebaseAuth, requireAdmin);

  router.post("/", async (req, res) => {
    try {
      const service = validateService(req.body);
      const timestamp = new Date().toISOString();
      const ref = await getDb().collection("serviceCatalog").add({ ...service, createdAt: timestamp, updatedAt: timestamp });
      req.adminAuditResourceId = ref.id;
      return res.set("Cache-Control", "no-store").status(201).json({ id: ref.id, service });
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 500;
      if (status === 500) console.error("Admin service create failed:", error?.message);
      return res.status(status).json({ error: status === 500 ? "Unable to save the service." : error.message });
    }
  });

  router.put("/:id", async (req, res) => {
    try {
      const service = validateService(req.body);
      const ref = getDb().collection("serviceCatalog").doc(req.params.id);
      if (!(await ref.get()).exists) return res.status(404).json({ error: "The service was not found." });
      await ref.set({ ...service, updatedAt: new Date().toISOString() }, { merge: true });
      return res.set("Cache-Control", "no-store").json({ id: ref.id, service });
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 500;
      if (status === 500) console.error("Admin service update failed:", error?.message);
      return res.status(status).json({ error: status === 500 ? "Unable to update the service." : error.message });
    }
  });

  router.patch("/:id/status", async (req, res) => {
    try {
      if (!STATUSES.has(req.body?.status)) throw badRequest();
      const ref = getDb().collection("serviceCatalog").doc(req.params.id);
      if (!(await ref.get()).exists) return res.status(404).json({ error: "The service was not found." });
      await ref.set({ status: req.body.status, updatedAt: new Date().toISOString() }, { merge: true });
      return res.set("Cache-Control", "no-store").json({ id: ref.id, status: req.body.status });
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 500;
      if (status === 500) console.error("Admin service status update failed:", error?.message);
      return res.status(status).json({ error: status === 500 ? "Unable to update the service status." : error.message });
    }
  });

  router.delete("/:id", async (req, res) => {
    try {
      const ref = getDb().collection("serviceCatalog").doc(req.params.id);
      if (!(await ref.get()).exists) return res.status(404).json({ error: "The service was not found." });
      await ref.delete();
      return res.set("Cache-Control", "no-store").json({ id: ref.id, deleted: true });
    } catch (error) {
      console.error("Admin service delete failed:", error?.message);
      return res.status(500).json({ error: "Unable to delete the service." });
    }
  });

  router.post("/seed-starter", async (req, res) => {
    try {
      const input = req.body?.services;
      if (!Array.isArray(input) || input.length < 1 || input.length > 50) throw badRequest();
      const db = getDb();
      const batch = db.batch();
      const timestamp = new Date().toISOString();
      let created = 0;
      let updated = 0;
      for (const raw of input) {
        const service = validateService({ ...raw, status: "coming_soon" });
        const matches = await db.collection("serviceCatalog").where("name", "==", service.name).limit(1).get();
        const ref = matches.empty ? db.collection("serviceCatalog").doc() : matches.docs[0].ref;
        if (matches.empty) created += 1; else updated += 1;
        batch.set(ref, {
          ...service,
          ...(matches.empty ? { createdAt: timestamp } : {}),
          updatedAt: timestamp,
        }, { merge: true });
      }
      await batch.commit();
      req.adminAuditResourceId = "starter_seed";
      return res.set("Cache-Control", "no-store").json({ created, updated });
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 500;
      if (status === 500) console.error("Admin starter service seed failed:", error?.message);
      return res.status(status).json({ error: status === 500 ? "Unable to seed the starter catalogue." : error.message });
    }
  });

  return router;
}

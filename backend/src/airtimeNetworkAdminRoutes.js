import express from "express";

const STATUSES = new Set(["active", "coming_soon", "disabled"]);

function invalid(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

function validateNetwork(input) {
  const name = String(input?.name || "").trim();
  const code = String(input?.code || "").trim().toUpperCase();
  const logoUrl = String(input?.logoUrl || "").trim();
  const prefixes = input?.prefixes;
  const status = input?.status || "active";
  const sortOrder = Number(input?.sortOrder ?? 0);
  if (!name || name.length > 60 || !/^[A-Z0-9_-]{2,20}$/.test(code)
    || logoUrl.length > 2048 || (logoUrl && !/^https:\/\//i.test(logoUrl))
    || !Array.isArray(prefixes) || prefixes.length > 40
    || prefixes.some((prefix) => typeof prefix !== "string" || !/^\d{3,6}$/.test(prefix))
    || !STATUSES.has(status) || !Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 100000) {
    throw invalid("The airtime network details are invalid or incomplete.");
  }
  return { name, code, logoUrl, prefixes: [...new Set(prefixes)], status, active: status === "active", sortOrder };
}

export function createAirtimeNetworkAdminRouter({ getDb, requireFirebaseAuth, requireAdmin }) {
  if (typeof getDb !== "function" || !requireFirebaseAuth || !requireAdmin) {
    throw new TypeError("Firestore and administrator middleware are required.");
  }
  const router = express.Router();
  router.use(requireFirebaseAuth, requireAdmin);

  router.post("/", async (req, res) => {
    try {
      const network = validateNetwork(req.body);
      const timestamp = new Date().toISOString();
      const ref = await getDb().collection("airtimeNetworks").add({
        ...network, createdAt: timestamp, updatedAt: timestamp,
      });
      req.adminAuditResourceId = ref.id;
      return res.set("Cache-Control", "no-store").status(201).json({ id: ref.id, network });
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 500;
      if (status === 500) console.error("Admin airtime network create failed:", error?.message);
      return res.status(status).json({ error: status === 500 ? "Unable to save the airtime network." : error.message });
    }
  });

  router.put("/:networkId", async (req, res) => {
    try {
      const network = validateNetwork(req.body);
      const ref = getDb().collection("airtimeNetworks").doc(req.params.networkId);
      const snapshot = await ref.get();
      if (!snapshot.exists) return res.status(404).json({ error: "The airtime network was not found." });
      await ref.set({ ...network, updatedAt: new Date().toISOString() }, { merge: true });
      return res.set("Cache-Control", "no-store").json({ id: ref.id, network });
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 500;
      if (status === 500) console.error("Admin airtime network update failed:", error?.message);
      return res.status(status).json({ error: status === 500 ? "Unable to update the airtime network." : error.message });
    }
  });

  router.patch("/:networkId/status", async (req, res) => {
    try {
      const status = req.body?.status;
      if (!STATUSES.has(status)) throw invalid("Choose a valid network status.");
      const ref = getDb().collection("airtimeNetworks").doc(req.params.networkId);
      const snapshot = await ref.get();
      if (!snapshot.exists) return res.status(404).json({ error: "The airtime network was not found." });
      await ref.set({ status, active: status === "active", updatedAt: new Date().toISOString() }, { merge: true });
      return res.set("Cache-Control", "no-store").json({ id: ref.id, status });
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 500;
      if (status === 500) console.error("Admin airtime network status update failed:", error?.message);
      return res.status(status).json({ error: status === 500 ? "Unable to update the network status." : error.message });
    }
  });

  router.delete("/:networkId", async (req, res) => {
    try {
      const ref = getDb().collection("airtimeNetworks").doc(req.params.networkId);
      const snapshot = await ref.get();
      if (!snapshot.exists) return res.status(404).json({ error: "The airtime network was not found." });
      await ref.delete();
      return res.set("Cache-Control", "no-store").json({ id: ref.id, deleted: true });
    } catch (error) {
      console.error("Admin airtime network delete failed:", error?.message);
      return res.status(500).json({ error: "Unable to delete the airtime network." });
    }
  });

  return router;
}

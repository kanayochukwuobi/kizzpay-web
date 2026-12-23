import express from "express";

function badRequest(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

function cleanText(value, max, required = false) {
  const text = String(value ?? "").trim();
  if ((required && !text) || text.length > max) throw badRequest("The submitted catalogue details are invalid.");
  return text;
}

function validateGame(input) {
  const name = cleanText(input?.name, 80, true);
  const description = cleanText(input?.description, 500);
  const imageUrl = cleanText(input?.imageUrl, 2048);
  const playerIdLabel = cleanText(input?.playerIdLabel || "Player ID", 60, true);
  const playerIdHint = cleanText(input?.playerIdHint, 240);
  const instructions = cleanText(input?.instructions, 2000);
  const sortOrder = Number(input?.sortOrder ?? 0);
  if ((imageUrl && !/^https:\/\//i.test(imageUrl)) || !Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 100000
    || typeof input?.active !== "boolean") throw badRequest("The submitted game details are invalid.");
  return { name, description, imageUrl, playerIdLabel, playerIdHint, instructions, active: input.active, sortOrder };
}

function validatePack(input) {
  const gameId = cleanText(input?.gameId, 128, true);
  const name = cleanText(input?.name, 100, true);
  const description = cleanText(input?.description, 500);
  const price = Number(input?.price);
  const currency = cleanText(input?.currency || "NGN", 3, true).toUpperCase();
  const sortOrder = Number(input?.sortOrder ?? 0);
  if (!["NGN", "USD"].includes(currency) || !Number.isFinite(price) || price <= 0 || price > 100000000
    || !Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 100000 || typeof input?.active !== "boolean") {
    throw badRequest("The submitted game-pack details are invalid.");
  }
  return { gameId, name, description, price, currency, active: input.active, sortOrder };
}

export function createGameAdminRouter({ getDb, requireFirebaseAuth, requireAdmin }) {
  if (typeof getDb !== "function" || !requireFirebaseAuth || !requireAdmin) {
    throw new TypeError("Firestore and administrator middleware are required.");
  }
  const router = express.Router();
  router.use(requireFirebaseAuth, requireAdmin);

  async function create(collectionName, validator, req, res) {
    try {
      const data = validator(req.body);
      if (collectionName === "gamePacks") {
        const game = await getDb().collection("games").doc(data.gameId).get();
        if (!game.exists) return res.status(404).json({ error: "The selected game was not found." });
      }
      const timestamp = new Date().toISOString();
      const ref = await getDb().collection(collectionName).add({ ...data, createdAt: timestamp, updatedAt: timestamp });
      req.adminAuditResourceId = ref.id;
      return res.set("Cache-Control", "no-store").status(201).json({ id: ref.id, [collectionName === "games" ? "game" : "pack"]: data });
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 500;
      if (status === 500) console.error("Admin game catalogue create failed:", error?.message);
      return res.status(status).json({ error: status === 500 ? "Unable to save the catalogue record." : error.message });
    }
  }

  async function update(collectionName, validator, req, res) {
    try {
      const data = validator(req.body);
      if (collectionName === "gamePacks") {
        const game = await getDb().collection("games").doc(data.gameId).get();
        if (!game.exists) return res.status(404).json({ error: "The selected game was not found." });
      }
      const ref = getDb().collection(collectionName).doc(req.params.id);
      if (!(await ref.get()).exists) return res.status(404).json({ error: "The catalogue record was not found." });
      await ref.set({ ...data, updatedAt: new Date().toISOString() }, { merge: true });
      return res.set("Cache-Control", "no-store").json({ id: ref.id, [collectionName === "games" ? "game" : "pack"]: data });
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 500;
      if (status === 500) console.error("Admin game catalogue update failed:", error?.message);
      return res.status(status).json({ error: status === 500 ? "Unable to update the catalogue record." : error.message });
    }
  }

  async function remove(collectionName, req, res) {
    try {
      const ref = getDb().collection(collectionName).doc(req.params.id);
      if (!(await ref.get()).exists) return res.status(404).json({ error: "The catalogue record was not found." });
      await ref.delete();
      return res.set("Cache-Control", "no-store").json({ id: ref.id, deleted: true });
    } catch (error) {
      console.error("Admin game catalogue delete failed:", error?.message);
      return res.status(500).json({ error: "Unable to delete the catalogue record." });
    }
  }

  router.post("/games", (req, res) => create("games", validateGame, req, res));
  router.put("/games/:id", (req, res) => update("games", validateGame, req, res));
  router.delete("/games/:id", (req, res) => remove("games", req, res));
  router.post("/game-packs", (req, res) => create("gamePacks", validatePack, req, res));
  router.put("/game-packs/:id", (req, res) => update("gamePacks", validatePack, req, res));
  router.delete("/game-packs/:id", (req, res) => remove("gamePacks", req, res));
  return router;
}

import express from "express";
import { randomUUID } from "node:crypto";
import { createAdminAuditOutboxEvent } from "./adminAuditOutbox.js";
import { safePublicUrl } from "./safePublicUrl.js";

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function cleanText(value, max, required = false) {
  const text = String(value ?? "").trim();
  if ((required && !text) || text.length > max) throw httpError(400, "The submitted catalogue details are invalid.");
  return text;
}

function validDocumentId(value) {
  return typeof value === "string" && value.length > 0
    && value !== "." && value !== ".." && !value.includes("/")
    && !/^__.*__$/.test(value) && Buffer.byteLength(value, "utf8") <= 1500;
}

function validateGame(input) {
  const name = cleanText(input?.name, 80, true);
  const description = cleanText(input?.description, 500);
  const imageUrl = cleanText(input?.imageUrl, 2048);
  const playerIdLabel = cleanText(input?.playerIdLabel || "Player ID", 60, true);
  const playerIdHint = cleanText(input?.playerIdHint, 240);
  const instructions = cleanText(input?.instructions, 2000);
  const sortOrder = Number(input?.sortOrder ?? 0);
  const safeImageUrl = safePublicUrl(imageUrl);
  if ((imageUrl && !safeImageUrl) || !Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 100000
    || typeof input?.active !== "boolean") throw httpError(400, "The submitted game details are invalid.");
  return { name, description, imageUrl: safeImageUrl, playerIdLabel, playerIdHint, instructions, active: input.active, sortOrder };
}

function validatePack(input) {
  const gameId = cleanText(input?.gameId, 128, true);
  if (!validDocumentId(gameId)) {
    throw httpError(400, "The selected game identifier is invalid.");
  }
  const name = cleanText(input?.name, 100, true);
  const description = cleanText(input?.description, 500);
  const price = Number(input?.price);
  const currency = cleanText(input?.currency || "NGN", 3, true).toUpperCase();
  const sortOrder = Number(input?.sortOrder ?? 0);
  if (!["NGN", "USD"].includes(currency) || !Number.isFinite(price) || price <= 0 || price > 100000000
    || !Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 100000
    || typeof input?.active !== "boolean") {
    throw httpError(400, "The submitted game-pack details are invalid.");
  }
  return { gameId, name, description, price, currency, active: input.active, sortOrder };
}

function auditFields(data, type) {
  const allowed = type === "games"
    ? new Set(["name", "description", "imageUrl", "playerIdLabel", "playerIdHint", "instructions", "active", "sortOrder"])
    : new Set(["gameId", "name", "description", "price", "currency", "active", "sortOrder"]);
  return Object.keys(data).filter(field => allowed.has(field)).sort();
}

function createAuditEvent({ eventId, action, actorUid, resourceType, resourceId, changedFields, method, timestamp }) {
  return createAdminAuditOutboxEvent({
    eventId,
    action,
    actorUid,
    resourceType,
    resourceId,
    changedFields,
    method,
    occurredAt: timestamp,
  });
}

function actorFromRequest(req) {
  const uid = typeof req.firebaseUser?.uid === "string" ? req.firebaseUser.uid : "";
  if (!uid) throw httpError(401, "A verified administrator identity is required.");
  return uid;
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
      const actorUid = actorFromRequest(req);
      const db = getDb();
      const ref = db.collection(collectionName).doc();
      const auditEventId = randomUUID();
      const auditRef = db.collection("adminAuditOutbox").doc(auditEventId);
      const timestamp = new Date().toISOString();

      await db.runTransaction(async (transaction) => {
        if (collectionName === "gamePacks") {
          const gameRef = db.collection("games").doc(data.gameId);
          const gameSnapshot = await transaction.get(gameRef);
          if (!gameSnapshot.exists) throw httpError(404, "The selected game was not found.");
        }
        transaction.create(ref, { ...data, createdAt: timestamp, updatedAt: timestamp });
        transaction.create(auditRef, createAuditEvent({
          eventId: auditEventId,
          action: collectionName === "games" ? "game_created" : "game_pack_created",
          actorUid,
          resourceType: collectionName,
          resourceId: ref.id,
          changedFields: auditFields(data, collectionName),
          method: "POST",
          timestamp,
        }));
      });

      req.adminAuditDurable = true;
      return res.set("Cache-Control", "no-store").status(201)
        .json({ id: ref.id, [collectionName === "games" ? "game" : "pack"]: data });
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 500;
      if (status === 500) console.error("Admin game catalogue create failed:", error?.code || "write_failed");
      return res.status(status).json({ error: status === 500 ? "Unable to save the catalogue record." : error.message });
    }
  }

  async function update(collectionName, validator, req, res) {
    try {
      const data = validator(req.body);
      const actorUid = actorFromRequest(req);
      const id = String(req.params.id || "").trim();
      if (!validDocumentId(id)) throw httpError(400, "The catalogue record identifier is invalid.");
      const db = getDb();
      const ref = db.collection(collectionName).doc(id);
      const auditEventId = randomUUID();
      const auditRef = db.collection("adminAuditOutbox").doc(auditEventId);
      const timestamp = new Date().toISOString();

      await db.runTransaction(async (transaction) => {
        if (collectionName === "gamePacks") {
          const gameRef = db.collection("games").doc(data.gameId);
          const gameSnapshot = await transaction.get(gameRef);
          if (!gameSnapshot.exists) throw httpError(404, "The selected game was not found.");
        }
        const snapshot = await transaction.get(ref);
        if (!snapshot.exists) throw httpError(404, "The catalogue record was not found.");

        transaction.set(ref, { ...data, updatedAt: timestamp }, { merge: true });
        transaction.create(auditRef, createAuditEvent({
          eventId: auditEventId,
          action: collectionName === "games" ? "game_updated" : "game_pack_updated",
          actorUid,
          resourceType: collectionName,
          resourceId: id,
          changedFields: auditFields(data, collectionName),
          method: "PUT",
          timestamp,
        }));
      });

      req.adminAuditDurable = true;
      return res.set("Cache-Control", "no-store")
        .json({ id, [collectionName === "games" ? "game" : "pack"]: data });
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 500;
      if (status === 500) console.error("Admin game catalogue update failed:", error?.code || "write_failed");
      return res.status(status).json({ error: status === 500 ? "Unable to update the catalogue record." : error.message });
    }
  }

  async function remove(collectionName, req, res) {
    try {
      const actorUid = actorFromRequest(req);
      const id = String(req.params.id || "").trim();
      if (!validDocumentId(id)) throw httpError(400, "The catalogue record identifier is invalid.");
      const db = getDb();
      const ref = db.collection(collectionName).doc(id);
      const auditEventId = randomUUID();
      const auditRef = db.collection("adminAuditOutbox").doc(auditEventId);
      const timestamp = new Date().toISOString();

      await db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        if (!snapshot.exists) throw httpError(404, "The catalogue record was not found.");
        if (collectionName === "games") {
          const references = await transaction.get(
            db.collection("gamePacks").where("gameId", "==", id).limit(1),
          );
          if (references.docs?.length) {
            throw httpError(409, "This game cannot be deleted while game packs reference it.");
          }
        }
        transaction.delete(ref);
        transaction.create(auditRef, createAuditEvent({
          eventId: auditEventId,
          action: collectionName === "games" ? "game_deleted" : "game_pack_deleted",
          actorUid,
          resourceType: collectionName,
          resourceId: id,
          changedFields: [],
          method: "DELETE",
          timestamp,
        }));
      });

      req.adminAuditDurable = true;
      return res.set("Cache-Control", "no-store").json({ id, deleted: true });
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 500;
      if (status === 500) console.error("Admin game catalogue delete failed:", error?.code || "write_failed");
      return res.status(status).json({ error: status === 500 ? "Unable to delete the catalogue record." : error.message });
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

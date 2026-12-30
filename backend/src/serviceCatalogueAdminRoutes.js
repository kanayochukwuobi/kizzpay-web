import express from "express";
import { createHash, randomUUID } from "node:crypto";

const CATEGORIES = new Set(["Airtime & Data", "Bills & Utilities", "Digital & Fun", "More"]);
const STATUSES = new Set(["active", "coming_soon", "disabled"]);
const SERVICE_FIELDS = new Set(["name", "category", "icon", "description", "keywords", "status", "sortOrder"]);

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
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
    || !Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 100000) {
    throw httpError(400, "The service catalogue details are invalid or incomplete.");
  }
  return { name, category, icon, description, keywords, status, sortOrder };
}

function normalizedName(name) {
  return name.normalize("NFKC").trim().toLowerCase();
}

function nameClaimRef(db, name) {
  const key = createHash("sha256").update(normalizedName(name), "utf8").digest("hex");
  return db.collection("serviceCatalogNameClaims").doc(key);
}

function validDocumentId(value) {
  return typeof value === "string" && value.length > 0
    && value !== "." && value !== ".." && !value.includes("/")
    && !/^__.*__$/.test(value) && Buffer.byteLength(value, "utf8") <= 1500;
}

function auditFields(fields) {
  return fields.filter((field) => SERVICE_FIELDS.has(field)).sort();
}

function auditEvent({ eventId, action, actorUid, resourceId, changedFields, method, timestamp }) {
  return {
    eventId,
    category: "admin_audit",
    action,
    outcome: "succeeded",
    severity: "info",
    actorUid,
    resourceType: "serviceCatalog",
    resourceId,
    changedFields: auditFields(changedFields),
    method,
    occurredAt: timestamp,
    expiresAt: new Date(Date.parse(timestamp) + 90 * 24 * 60 * 60 * 1000),
  };
}

function actorFromRequest(req) {
  const uid = typeof req.firebaseUser?.uid === "string" ? req.firebaseUser.uid : "";
  if (!uid) throw httpError(401, "A verified administrator identity is required.");
  return uid;
}

function matchingNameQuery(db, name) {
  return db.collection("serviceCatalog").where("name", "==", name).limit(2);
}

function ensureAtMostOneMatch(snapshot, allowedId = "") {
  const documents = Array.isArray(snapshot?.docs) ? snapshot.docs : [];
  if (documents.length > 1 || (documents.length === 1 && documents[0].id !== allowedId)) {
    throw httpError(409, "A service with this name already exists. Resolve duplicate catalogue entries before continuing.");
  }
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
      const actorUid = actorFromRequest(req);
      const db = getDb();
      const ref = db.collection("serviceCatalog").doc();
      const claimRef = nameClaimRef(db, service.name);
      const auditEventId = randomUUID();
      const auditRef = db.collection("adminAuditOutbox").doc(auditEventId);
      const timestamp = new Date().toISOString();

      await db.runTransaction(async (transaction) => {
        const claimSnapshot = await transaction.get(claimRef);
        const matches = await transaction.get(matchingNameQuery(db, service.name));
        if (claimSnapshot.exists) {
          throw httpError(409, "A service with this name already exists.");
        }
        ensureAtMostOneMatch(matches);
        if (matches.docs?.length) throw httpError(409, "A service with this name already exists.");

        transaction.create(ref, { ...service, createdAt: timestamp, updatedAt: timestamp });
        transaction.create(claimRef, {
          normalizedName: normalizedName(service.name),
          serviceId: ref.id,
          createdAt: timestamp,
          updatedAt: timestamp,
        });
        transaction.create(auditRef, auditEvent({
          eventId: auditEventId,
          action: "service_catalogue_created",
          actorUid,
          resourceId: ref.id,
          changedFields: Object.keys(service),
          method: "POST",
          timestamp,
        }));
      });

      req.adminAuditDurable = true;
      return res.set("Cache-Control", "no-store").status(201).json({ id: ref.id, service });
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 500;
      if (status === 500) console.error("Admin service create failed:", error?.code || "write_failed");
      return res.status(status).json({
        error: status === 500 ? "Unable to save the service." : error.message,
      });
    }
  });

  router.put("/:id", async (req, res) => {
    try {
      const service = validateService(req.body);
      const actorUid = actorFromRequest(req);
      const id = String(req.params.id || "").trim();
      if (!validDocumentId(id)) throw httpError(400, "The service identifier is invalid.");

      const db = getDb();
      const ref = db.collection("serviceCatalog").doc(id);
      const nextClaimRef = nameClaimRef(db, service.name);
      const auditEventId = randomUUID();
      const auditRef = db.collection("adminAuditOutbox").doc(auditEventId);
      const timestamp = new Date().toISOString();

      await db.runTransaction(async (transaction) => {
        const serviceSnapshot = await transaction.get(ref);
        if (!serviceSnapshot.exists) throw httpError(404, "The service was not found.");
        const current = serviceSnapshot.data() || {};
        const previousName = String(current.name || "").trim();
        const previousClaimRef = previousName ? nameClaimRef(db, previousName) : null;

        const nextClaimSnapshot = await transaction.get(nextClaimRef);
        const previousClaimSnapshot = previousClaimRef
          && previousClaimRef.id !== nextClaimRef.id
          ? await transaction.get(previousClaimRef)
          : nextClaimSnapshot;
        const matches = normalizedName(previousName) === normalizedName(service.name)
          ? { docs: [] }
          : await transaction.get(matchingNameQuery(db, service.name));

        if (nextClaimSnapshot.exists) {
          const claim = nextClaimSnapshot.data() || {};
          if (claim.serviceId !== id || claim.normalizedName !== normalizedName(service.name)) {
            throw httpError(409, "A service with this name already exists or its name claim is inconsistent.");
          }
        }
        ensureAtMostOneMatch(matches);
        if (matches.docs?.length && matches.docs[0].id !== id) {
          throw httpError(409, "A service with this name already exists.");
        }

        transaction.set(ref, { ...service, updatedAt: timestamp }, { merge: true });
        if (!nextClaimSnapshot.exists) {
          transaction.create(nextClaimRef, {
            normalizedName: normalizedName(service.name),
            serviceId: id,
            createdAt: timestamp,
            updatedAt: timestamp,
          });
        } else {
          transaction.set(nextClaimRef, { updatedAt: timestamp }, { merge: true });
        }
        if (previousClaimRef && previousClaimRef.id !== nextClaimRef.id
          && previousClaimSnapshot?.exists
          && previousClaimSnapshot.data()?.serviceId === id) {
          transaction.delete(previousClaimRef);
        }

        transaction.create(auditRef, auditEvent({
          eventId: auditEventId,
          action: "service_catalogue_updated",
          actorUid,
          resourceId: id,
          changedFields: Object.keys(service),
          method: "PUT",
          timestamp,
        }));
      });

      req.adminAuditDurable = true;
      return res.set("Cache-Control", "no-store").json({ id, service });
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 500;
      if (status === 500) console.error("Admin service update failed:", error?.code || "write_failed");
      return res.status(status).json({
        error: status === 500 ? "Unable to update the service." : error.message,
      });
    }
  });

  router.patch("/:id/status", async (req, res) => {
    try {
      if (!STATUSES.has(req.body?.status)) throw httpError(400, "Choose a valid service status.");
      const actorUid = actorFromRequest(req);
      const id = String(req.params.id || "").trim();
      if (!validDocumentId(id)) throw httpError(400, "The service identifier is invalid.");

      const db = getDb();
      const ref = db.collection("serviceCatalog").doc(id);
      const auditEventId = randomUUID();
      const auditRef = db.collection("adminAuditOutbox").doc(auditEventId);
      const timestamp = new Date().toISOString();

      await db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        if (!snapshot.exists) throw httpError(404, "The service was not found.");
        transaction.set(ref, { status: req.body.status, updatedAt: timestamp }, { merge: true });
        transaction.create(auditRef, auditEvent({
          eventId: auditEventId,
          action: "service_catalogue_status_changed",
          actorUid,
          resourceId: id,
          changedFields: ["status"],
          method: "PATCH",
          timestamp,
        }));
      });

      req.adminAuditDurable = true;
      return res.set("Cache-Control", "no-store").json({ id, status: req.body.status });
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 500;
      if (status === 500) console.error("Admin service status update failed:", error?.code || "write_failed");
      return res.status(status).json({
        error: status === 500 ? "Unable to update the service status." : error.message,
      });
    }
  });

  router.delete("/:id", async (req, res) => {
    try {
      const actorUid = actorFromRequest(req);
      const id = String(req.params.id || "").trim();
      if (!validDocumentId(id)) throw httpError(400, "The service identifier is invalid.");

      const db = getDb();
      const ref = db.collection("serviceCatalog").doc(id);
      const auditEventId = randomUUID();
      const auditRef = db.collection("adminAuditOutbox").doc(auditEventId);
      const timestamp = new Date().toISOString();

      await db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        if (!snapshot.exists) throw httpError(404, "The service was not found.");
        const name = String(snapshot.data()?.name || "").trim();
        const claimRef = name ? nameClaimRef(db, name) : null;
        const claimSnapshot = claimRef ? await transaction.get(claimRef) : null;

        transaction.delete(ref);
        if (claimSnapshot?.exists && claimSnapshot.data()?.serviceId === id) {
          transaction.delete(claimRef);
        }
        transaction.create(auditRef, auditEvent({
          eventId: auditEventId,
          action: "service_catalogue_deleted",
          actorUid,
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
      if (status === 500) console.error("Admin service delete failed:", error?.code || "write_failed");
      return res.status(status).json({
        error: status === 500 ? "Unable to delete the service." : error.message,
      });
    }
  });

  router.post("/seed-starter", async (req, res) => {
    try {
      const input = req.body?.services;
      if (!Array.isArray(input) || input.length < 1 || input.length > 50) {
        throw httpError(400, "The service catalogue details are invalid or incomplete.");
      }
      const services = input.map((raw) => validateService({ ...raw, status: "coming_soon" }));
      const keys = services.map((service) => normalizedName(service.name));
      if (new Set(keys).size !== keys.length) {
        throw httpError(400, "Starter seed cannot contain duplicate service names.");
      }
      const actorUid = actorFromRequest(req);
      const db = getDb();
      const auditEvents = services.map(() => {
        const eventId = randomUUID();
        return { eventId, ref: db.collection("adminAuditOutbox").doc(eventId) };
      });
      const timestamp = new Date().toISOString();

      const result = await db.runTransaction(async (transaction) => {
        const plans = [];
        for (const service of services) {
          const claimRef = nameClaimRef(db, service.name);
          const claimSnapshot = await transaction.get(claimRef);
          if (claimSnapshot.exists) {
            const claimedId = String(claimSnapshot.data()?.serviceId || "");
            if (!validDocumentId(claimedId)) {
              throw httpError(409, "A starter service name claim is invalid and requires administrator review.");
            }
            const serviceRef = db.collection("serviceCatalog").doc(claimedId);
            const serviceSnapshot = await transaction.get(serviceRef);
            if (!serviceSnapshot.exists) {
              throw httpError(409, "A starter service name claim points to a missing service.");
            }
            if (normalizedName(String(serviceSnapshot.data()?.name || "")) !== normalizedName(service.name)
              || claimSnapshot.data()?.normalizedName !== normalizedName(service.name)) {
              throw httpError(409, "A starter service name claim does not match its catalogue record.");
            }
            plans.push({ service, claimRef, serviceRef, exists: true });
          } else {
            const matches = await transaction.get(matchingNameQuery(db, service.name));
            if (matches.docs?.length > 1) {
              throw httpError(409, "Multiple services with this name exist. Resolve duplicate catalogue entries before seeding.");
            }
            if (matches.docs?.length === 1) {
              const serviceRef = matches.docs[0].ref;
              const serviceSnapshot = await transaction.get(serviceRef);
              if (!serviceSnapshot.exists) {
                throw httpError(409, "A matching starter service disappeared during the seed.");
              }
              plans.push({ service, claimRef, serviceRef, exists: true, claimMissing: true });
            } else {
              const serviceRef = db.collection("serviceCatalog").doc();
              plans.push({ service, claimRef, serviceRef, exists: false, claimMissing: true });
            }
          }
        }

        let created = 0;
        let updated = 0;
        for (const [index, plan] of plans.entries()) {
          if (plan.exists) {
            transaction.set(plan.serviceRef, { ...plan.service, updatedAt: timestamp }, { merge: true });
            updated += 1;
          } else {
            transaction.create(plan.serviceRef, {
              ...plan.service,
              createdAt: timestamp,
              updatedAt: timestamp,
            });
            created += 1;
          }
          if (plan.claimMissing) {
            transaction.create(plan.claimRef, {
              normalizedName: normalizedName(plan.service.name),
              serviceId: plan.serviceRef.id,
              createdAt: timestamp,
              updatedAt: timestamp,
            });
          } else {
            transaction.set(plan.claimRef, { updatedAt: timestamp }, { merge: true });
          }
        }

          const audit = auditEvents[index];
          transaction.create(audit.ref, auditEvent({
            eventId: audit.eventId,
            action: "service_catalogue_seeded",
            actorUid,
            resourceId: plan.serviceRef.id,
            changedFields: ["starterSeed"],
            method: "POST",
            timestamp,
          }));
        }
        return { created, updated };
      });

      req.adminAuditDurable = true;
      return res.set("Cache-Control", "no-store").json(result);
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 500;
      if (status === 500) console.error("Admin starter service seed failed:", error?.code || "write_failed");
      return res.status(status).json({
        error: status === 500 ? "Unable to seed the starter catalogue." : error.message,
      });
    }
  });

  return router;
}

import express from "express";
import { randomUUID } from "node:crypto";
import { createAdminAuditOutboxEvent } from "./adminAuditOutbox.js";
import { safePublicUrl } from "./safePublicUrl.js";

const STATUSES = new Set(["active", "coming_soon", "disabled"]);
const AUDIT_SAFE_FIELDS = new Set(["name", "code", "logoUrl", "prefixes", "status", "sortOrder", "active"]);

function validDocumentId(value) {
  return typeof value === "string" && value.length > 0
    && value !== "." && value !== ".." && !value.includes("/")
    && !/^__.*__$/.test(value) && Buffer.byteLength(value, "utf8") <= 1500;
}

function invalid(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function validateNetwork(input) {
  const name = String(input?.name || "").trim();
  const code = String(input?.code || "").trim().toUpperCase();
  const logoUrl = String(input?.logoUrl || "").trim();
  const prefixes = input?.prefixes;
  const status = input?.status || "active";
  const sortOrder = Number(input?.sortOrder ?? 0);
  const safeLogoUrl = safePublicUrl(logoUrl);
  if (!name || name.length > 60 || !/^[A-Z0-9_-]{2,20}$/.test(code)
    || logoUrl.length > 2048 || (logoUrl && (!safeLogoUrl || !/^https:\/\//i.test(safeLogoUrl)))
    || !Array.isArray(prefixes) || prefixes.length > 40
    || prefixes.some((prefix) => typeof prefix !== "string" || !/^\d{3,6}$/.test(prefix))
    || !STATUSES.has(status) || !Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 100000) {
    throw invalid("The airtime network details are invalid or incomplete.");
  }
  return { name, code, logoUrl: safeLogoUrl, prefixes: [...new Set(prefixes)], status, active: status === "active", sortOrder };
}

function changedFieldsFor(operation, network) {
  if (operation === "delete") return [];
  if (operation === "status") return ["active", "status"];
  return Object.keys(network).filter((field) => AUDIT_SAFE_FIELDS.has(field)).sort();
}

function methodFor(operation) {
  return operation === "create" ? "POST"
    : operation === "delete" ? "DELETE"
      : operation === "status" ? "PATCH" : "PUT";
}

export function createAirtimeNetworkAdminRouter({ getDb, requireFirebaseAuth, requireAdmin }) {
  if (typeof getDb !== "function" || !requireFirebaseAuth || !requireAdmin) {
    throw new TypeError("Firestore and administrator middleware are required.");
  }
  const router = express.Router();
  router.use(requireFirebaseAuth, requireAdmin);

  async function mutate(req, res, operation) {
    try {
      const db = getDb();
      const actorUid = typeof req.firebaseUser?.uid === "string" ? req.firebaseUser.uid : "";
      if (!actorUid) throw invalid("A verified administrator identity is required.", 401);

      let network = null;
      if (operation === "create" || operation === "update") network = validateNetwork(req.body);
      if (operation === "status" && !STATUSES.has(req.body?.status)) {
        throw invalid("Choose a valid network status.");
      }

      const suppliedId = String(req.params.networkId || "").trim();
      if (operation !== "create" && !validDocumentId(suppliedId)) {
        throw invalid("The airtime network identifier is invalid.");
      }

      const networkRef = operation === "create"
        ? db.collection("airtimeNetworks").doc()
        : db.collection("airtimeNetworks").doc(suppliedId);
      const auditEventId = randomUUID();
      const auditRef = db.collection("adminAuditOutbox").doc(auditEventId);
      const timestamp = new Date().toISOString();

      const result = await db.runTransaction(async (transaction) => {
        if (operation !== "create") {
          const snapshot = await transaction.get(networkRef);
          if (!snapshot.exists) throw invalid("The airtime network was not found.", 404);

          if (operation === "delete") {
            // Data-plan create/update transactions also read this network
            // document before writing. Keeping this bounded reference query
            // in the same transaction prevents deleting a network that still
            // has plans, while a concurrent new plan conflicts on networkRef.
            const referencingPlans = db.collection("dataPlans")
              .where("networkId", "==", networkRef.id)
              .limit(1);
            const plansSnapshot = await transaction.get(referencingPlans);
            if (!plansSnapshot.empty) {
              throw invalid(
                "This airtime network cannot be deleted while data plans reference it. Reassign or delete those plans first.",
                409,
              );
            }
          }
        }

        let response;
        if (operation === "create") {
          transaction.create(networkRef, {
            ...network,
            createdAt: timestamp,
            updatedAt: timestamp,
          });
          response = { id: networkRef.id, network };
        } else if (operation === "update") {
          transaction.set(networkRef, { ...network, updatedAt: timestamp }, { merge: true });
          response = { id: networkRef.id, network };
        } else if (operation === "status") {
          const status = req.body.status;
          transaction.set(networkRef, {
            status,
            active: status === "active",
            updatedAt: timestamp,
          }, { merge: true });
          response = { id: networkRef.id, status };
        } else {
          transaction.delete(networkRef);
          response = { id: networkRef.id, deleted: true };
        }

        transaction.create(auditRef, createAdminAuditOutboxEvent({
          eventId: auditEventId,
          action: operation === "create" ? "airtime_network_created"
            : operation === "delete" ? "airtime_network_deleted"
              : operation === "status" ? "airtime_network_status_changed" : "airtime_network_updated",
          actorUid,
          resourceType: "airtimeNetworks",
          resourceId: networkRef.id,
          changedFields: changedFieldsFor(operation, network),
          method: methodFor(operation),
          occurredAt: timestamp,
        }));
        return response;
      });

      // The network mutation and its audit row have both committed.
      req.adminAuditDurable = true;
      const statusCode = operation === "create" ? 201 : 200;
      return res.set("Cache-Control", "no-store").status(statusCode).json(result);
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 500;
      if (status === 500) {
        console.error("Admin airtime network mutation failed:", error?.code || "write_failed");
      }
      const messages = {
        create: "Unable to save the airtime network.",
        update: "Unable to update the airtime network.",
        status: "Unable to update the network status.",
        delete: "Unable to delete the airtime network.",
      };
      return res.status(status).json({
        error: status === 500 ? messages[operation] : error.message,
      });
    }
  }

  router.post("/", (req, res) => mutate(req, res, "create"));
  router.put("/:networkId", (req, res) => mutate(req, res, "update"));
  router.patch("/:networkId/status", (req, res) => mutate(req, res, "status"));
  router.delete("/:networkId", (req, res) => mutate(req, res, "delete"));

  return router;
}

import express from "express";
import { randomUUID } from "node:crypto";
import { createAdminAuditOutboxEvent } from "./adminAuditOutbox.js";
import { dataPlanCategoryDocumentId, normalizeDataPlanCategoryKey } from "./dataPlanCategoryModel.js";
import { createDataPlanCursorCodec } from "./dataPlanCursor.js";
import { createAdminReadAccessMiddleware } from "./adminReadAccessAudit.js";

const ADMIN_PAGE_SIZE = 50;
const MIGRATION_STATE_PATH = "catalogueMigrationState/dataPlanCategories";
const ADMIN_CURSOR_SCOPE = { networkId: "admin_all", category: "admin_all" };

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function mapAdminPlan({ id, data = {} }) {
  const legacyCode = typeof data.code === "string" ? data.code : "";
  const categoryOrder = Number(data.categoryOrder);
  const sortOrder = Number(data.sortOrder);
  const price = Number(data.price);
  return {
    id,
    name: typeof data.name === "string" ? data.name : "",
    networkId: typeof data.networkId === "string" ? data.networkId : "",
    networkCode: typeof data.networkCode === "string" ? data.networkCode : legacyCode,
    networkName: typeof data.networkName === "string" ? data.networkName : "",
    ...(legacyCode ? { code: legacyCode } : {}),
    dataAmount: String(data.dataAmount || data.volume || ""),
    validity: typeof data.validity === "string" ? data.validity : "",
    price: Number.isFinite(price) && price >= 0 ? price : 0,
    category: typeof data.category === "string" ? data.category : "",
    categoryLabel: typeof data.categoryLabel === "string" ? data.categoryLabel : "",
    categoryOrder: Number.isFinite(categoryOrder) && categoryOrder >= 0 ? categoryOrder : 0,
    description: typeof data.description === "string" ? data.description : "",
    featured: data.featured === true,
    sortOrder: Number.isFinite(sortOrder) && sortOrder >= 0 ? sortOrder : 0,
    status: data.status === "active" ? "active" : "disabled",
  };
}

function validatePlan(input) {
  const name = String(input?.name || "").trim();
  const networkId = String(input?.networkId || "").trim();
  const dataAmount = String(input?.dataAmount || "").trim();
  const validity = String(input?.validity || "").trim();
  const categoryLabel = String(input?.categoryLabel || "").trim();
  const categoryKey = normalizeDataPlanCategoryKey(input?.category || categoryLabel);
  const price = Number(input?.price);
  const categoryOrder = Number(input?.categoryOrder ?? 0);
  const sortOrder = Number(input?.sortOrder ?? 0);
  const status = input?.status ?? "active";

  const description = String(input?.description || "").trim();
  if (!name || name.length > 100 || !networkId || networkId.length > 128
    || networkId.includes("/") || networkId === "." || networkId === ".."
    || !dataAmount || dataAmount.length > 40 || !validity || validity.length > 40
    || !categoryLabel || categoryLabel.length > 60 || !categoryKey
    || !Number.isFinite(price) || price <= 0 || price > 100_000_000
    || !Number.isSafeInteger(categoryOrder) || categoryOrder < 0 || categoryOrder > 100_000
    || !Number.isSafeInteger(sortOrder) || sortOrder < 0 || sortOrder > 100_000
    || description.length > 240
    || !["active", "disabled"].includes(status)
    || (input?.featured !== undefined && typeof input.featured !== "boolean")) {
    throw httpError(400, "The data plan details are invalid or incomplete.");
  }
  return {
    name, networkId, dataAmount, validity, price, category: categoryKey,
    categoryLabel, categoryOrder, sortOrder, status, description,
    featured: input?.featured === true,
  };
}

function categoryRef(db, networkId, category) {
  return db.collection("dataPlanCategories").doc(
    dataPlanCategoryDocumentId(networkId, category),
  );
}

function categoryDelta(category, status, amount) {
  if (!category) return null;
  return {
    ref: category.ref,
    networkId: category.networkId,
    categoryKey: category.categoryKey,
    label: category.label,
    sortOrder: category.sortOrder,
    planCount: amount,
    activePlanCount: status === "active" ? amount : 0,
    disabledPlanCount: status === "disabled" ? amount : 0,
  };
}

function combineDeltas(items) {
  const combined = new Map();
  for (const item of items.filter(Boolean)) {
    const current = combined.get(item.ref.path);
    if (!current) combined.set(item.ref.path, { ...item });
    else {
      current.planCount += item.planCount;
      current.activePlanCount += item.activePlanCount;
      current.disabledPlanCount += item.disabledPlanCount;
    }
  }
  return [...combined.values()];
}

export function createDataPlanAdminRouter({
  getDb, requireFirebaseAuth, requireAdmin, recordReadAccess, readCollectionPage, readDocument, cursorSecret,
}) {
  if (typeof getDb !== "function" || !requireFirebaseAuth || !requireAdmin || typeof recordReadAccess !== "function") {
    throw new TypeError("Firestore and administrator middleware are required.");
  }
  if (typeof readCollectionPage !== "function" || typeof readDocument !== "function") {
    throw new TypeError("Paginated admin catalogue readers are required.");
  }
  const cursorCodec = typeof cursorSecret === "string" && Buffer.byteLength(cursorSecret, "utf8") >= 32
    ? createDataPlanCursorCodec({ secret: cursorSecret })
    : null;
  const router = express.Router();
  router.use(requireFirebaseAuth, requireAdmin);

  router.get("/", createAdminReadAccessMiddleware({ recordReadAccess, action: "admin_data_plans_page" }), async (req, res) => {
    if (!cursorCodec) {
      return res.status(503).json({ error: "Admin catalogue pagination is not configured." });
    }
    const token = req.query.cursor === undefined ? "" : String(req.query.cursor);
    let startAfter = [];
    if (token) {
      const decoded = cursorCodec.decode(token, ADMIN_CURSOR_SCOPE);
      if (!decoded.ok) {
        return res.status(400).json({ error: "The admin page cursor is invalid or expired. Reload the list to continue." });
      }
      startAfter = decoded.values;
    }
    try {
      const state = await readDocument(MIGRATION_STATE_PATH);
      if (state?.data?.status !== "ready" || state.data.version !== 1) {
        return res.status(503).json({ error: "Data-plan catalogue migration is not ready. The admin list is temporarily unavailable." });
      }
      const page = await readCollectionPage("dataPlans", {
        orderBy: [
          { field: "sortOrder", direction: "asc" },
          { field: "__name__", direction: "asc" },
        ],
        limit: ADMIN_PAGE_SIZE,
        startAfter,
      });
      const plans = page.documents.map(mapAdminPlan);
      const nextCursor = page.hasMore && page.nextCursor
        ? cursorCodec.encode({ ...ADMIN_CURSOR_SCOPE, values: page.nextCursor })
        : null;
      return res.set("Cache-Control", "no-store").json({
        plans, hasMore: page.hasMore === true, nextCursor, pageSize: ADMIN_PAGE_SIZE,
      });
    } catch (error) {
      console.error("Admin data plan page read failed:", error?.message || error);
      return res.status(503).json({ error: "Unable to load data plans right now." });
    }
  });

  async function mutatePlan(req, res, operation) {
    try {
      const db = getDb();
      const planId = req.params.planId;
      const planRef = planId ? db.collection("dataPlans").doc(planId) : db.collection("dataPlans").doc();
      if (operation === "status" && !["active", "disabled"].includes(req.body?.status)) {
        throw httpError(400, "Choose a valid plan status.");
      }
      const input = operation === "delete" || operation === "status"
        ? null : validatePlan(req.body);
      const actorUid = typeof req.firebaseUser?.uid === "string" ? req.firebaseUser.uid : "";
      if (!actorUid) throw httpError(401, "A verified administrator identity is required.");
      // Created once per request, outside the transaction callback, so Firestore
      // transaction retries reuse the same outbox document identity.
      const auditEventId = randomUUID();
      const auditRef = db.collection("adminAuditOutbox").doc(auditEventId);

      const result = await db.runTransaction(async (transaction) => {
        const migrationStateRef = db.doc("catalogueMigrationState/dataPlanCategories");
        const migrationStateSnapshot = await transaction.get(migrationStateRef);
        const migrationState = migrationStateSnapshot.exists ? migrationStateSnapshot.data() : null;
        if (migrationState?.status !== "ready" || migrationState?.version !== 1) {
          throw httpError(503, "Data-plan category metadata is not ready yet. Plan changes are temporarily paused.");
        }

        const currentSnapshot = operation === "create" ? null : await transaction.get(planRef);
        if (operation !== "create" && !currentSnapshot.exists) {
          throw httpError(404, "The data plan was not found.");
        }
        const current = currentSnapshot?.data() || null;

        const networkId = input?.networkId || current?.networkId;
        if (!networkId) throw httpError(400, "Select a valid network before changing this plan.");
        let networkName = String(current?.networkName || "");
        let networkCode = String(current?.networkCode || current?.code || "").toUpperCase();
        if (operation === "create" || operation === "update") {
          const networkRef = db.collection("airtimeNetworks").doc(networkId);
          const networkSnapshot = await transaction.get(networkRef);
          if (!networkSnapshot.exists) throw httpError(404, "The selected network was not found.");
          const network = networkSnapshot.data() || {};
          networkName = String(network.name || "").trim();
          networkCode = String(network.code || "").trim().toUpperCase();
          if (!networkName || !networkCode) throw httpError(409, "The selected network is missing its name or code.");
        }

        const next = operation === "delete" ? null : operation === "status"
          ? { ...current, status: req.body.status, networkName, networkCode }
          : { ...input, networkName, networkCode };
        const oldCategoryKey = current?.networkId && current?.category
          ? normalizeDataPlanCategoryKey(current.category) : "";
        const nextCategoryKey = next?.category || "";
        const oldCategoryRef = oldCategoryKey ? categoryRef(db, current.networkId, oldCategoryKey) : null;
        const nextCategoryRef = nextCategoryKey ? categoryRef(db, next.networkId, nextCategoryKey) : null;

        if (oldCategoryRef && nextCategoryRef && oldCategoryRef.path === nextCategoryRef.path
          && (String(current.categoryLabel || "").trim() !== next.categoryLabel
            || Number(current.categoryOrder ?? 0) !== next.categoryOrder)) {
          throw httpError(409, "A category label or display order cannot be changed while plans still use that category. Resolve it through the category management process.");
        }

        const refs = new Map();
        if (oldCategoryRef) refs.set(oldCategoryRef.path, oldCategoryRef);
        if (nextCategoryRef) refs.set(nextCategoryRef.path, nextCategoryRef);
        const categorySnapshots = new Map();
        for (const [path, categoryDocumentRef] of refs) {
          categorySnapshots.set(path, await transaction.get(categoryDocumentRef));
        }

        const deltas = [];
        if (current && oldCategoryRef) {
          deltas.push(categoryDelta({
            ref: oldCategoryRef,
            networkId: current.networkId,
            categoryKey: oldCategoryKey,
            label: String(current.categoryLabel || "").trim(),
            sortOrder: Number(current.categoryOrder ?? 0),
          }, current.status === "active" ? "active" : "disabled", -1));
        }
        if (next && nextCategoryRef) {
          deltas.push(categoryDelta({
            ref: nextCategoryRef,
            networkId: next.networkId,
            categoryKey: nextCategoryKey,
            label: next.categoryLabel,
            sortOrder: next.categoryOrder,
          }, next.status, 1));
        }

        const combined = combineDeltas(deltas);
        for (const delta of combined) {
          const snapshot = categorySnapshots.get(delta.ref.path);
          const existing = snapshot?.exists ? snapshot.data() : null;
          if (existing && (existing.label !== delta.label || Number(existing.sortOrder) !== delta.sortOrder)) {
            throw httpError(409, "This category already has a different label or display order. Resolve the category configuration before saving this plan.");
          }
          const counts = {
            planCount: Number(existing?.planCount || 0) + delta.planCount,
            activePlanCount: Number(existing?.activePlanCount || 0) + delta.activePlanCount,
            disabledPlanCount: Number(existing?.disabledPlanCount || 0) + delta.disabledPlanCount,
          };
          if (Object.values(counts).some((count) => !Number.isInteger(count) || count < 0)) {
            throw httpError(409, "Category counts are inconsistent. Run the catalogue audit before changing this plan.");
          }
          transaction.set(delta.ref, {
            networkId: delta.networkId,
            categoryKey: delta.categoryKey,
            label: delta.label,
            sortOrder: delta.sortOrder,
            ...counts,
            ...(existing ? {} : { createdAt: new Date().toISOString() }),
            updatedAt: new Date().toISOString(),
          }, { merge: true });
        }

        const timestamp = new Date().toISOString();
        let mutationResult;
        if (operation === "delete") {
          transaction.delete(planRef);
          mutationResult = { id: planRef.id, deleted: true };
        } else {
          transaction.set(planRef, {
            ...next,
            ...(current ? {} : { createdAt: timestamp }),
            updatedAt: timestamp,
          }, { merge: false });
          mutationResult = { id: planRef.id, plan: next };
        }

        const safeChangedFields = Object.keys(
          req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {},
        )
          .filter((field) => /^[a-zA-Z][a-zA-Z0-9_]{0,49}$/.test(field)
            && !/password|token|secret|otp|email|phone|nin|bvn|identity|account|card|payment|pin|credential|authorization/i.test(field))
          .slice(0, 30)
          .sort();
        transaction.create(auditRef, createAdminAuditOutboxEvent({
          eventId: auditEventId,
          action: operation === "create" ? "data_plan_created"
            : operation === "delete" ? "data_plan_deleted"
              : operation === "status" ? "data_plan_status_changed" : "data_plan_updated",
          actorUid,
          resourceType: "dataPlans",
          resourceId: planRef.id,
          changedFields: operation === "delete" ? [] : safeChangedFields,
          method: operation === "create" ? "POST"
            : operation === "delete" ? "DELETE"
              : operation === "status" ? "PATCH" : "PUT",
          occurredAt: timestamp,
        }));
        return mutationResult;
      });

      // Both writes committed. Suppress the legacy post-response success event.
      req.adminAuditDurable = true;
      return res.set("Cache-Control", "no-store").status(operation === "create" ? 201 : 200).json(result);
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 500;
      if (status === 500) console.error("Admin data plan mutation failed:", error?.message);
      return res.status(status).json({
        error: status === 500 ? "Unable to save the data plan right now." : error.message,
      });
    }
  }

  router.post("/", (req, res) => mutatePlan(req, res, "create"));
  router.put("/:planId", (req, res) => mutatePlan(req, res, "update"));
  router.patch("/:planId/status", (req, res) => mutatePlan(req, res, "status"));
  router.delete("/:planId", (req, res) => mutatePlan(req, res, "delete"));
  return router;
}

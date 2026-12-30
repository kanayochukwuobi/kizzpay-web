import { createHmac, randomUUID } from "node:crypto";

const WINDOW_MS = 60_000;
const MAX_WRITES_PER_WINDOW = 60;
const SENSITIVE_FIELD = /password|token|secret|otp|email|phone|nin|bvn|identity|account|card|payment|pin|credential|authorization/i;
const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function actionFor(method) {
  if (method === "POST") return "admin_resource_created";
  if (method === "DELETE") return "admin_resource_deleted";
  if (method === "PATCH") return "admin_resource_updated";
  return "admin_resource_updated";
}

function resourceFromPath(path) {
  const segments = String(path || "").split("?")[0].split("/").filter(Boolean);
  const adminIndex = segments.indexOf("admin");
  if (adminIndex < 0) return null;
  const resourceType = String(segments[adminIndex + 1] || "admin_settings")
    .replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 60) || "admin_settings";
  // The resource ID is the segment immediately after the collection name.
  // Action suffixes such as "/status" must not hide the affected record ID.
  const candidateId = segments[adminIndex + 2] || "";
  const resourceId = candidateId && !["page", "status"].includes(candidateId)
    ? candidateId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 100) || null
    : null;
  return { resourceType, resourceId };
}

export function createAdminAuditRecorder({
  writeEvent,
  hashSecret = "",
  maxEventsPerWindow = MAX_WRITES_PER_WINDOW,
  maxWriteAttempts = 3,
  retryDelay = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  clock = Date.now,
}) {
  if (typeof writeEvent !== "function") throw new TypeError("An admin audit event writer is required.");
  if (!Number.isInteger(maxEventsPerWindow) || maxEventsPerWindow < 1) {
    throw new TypeError("The admin audit write limit is invalid.");
  }
  if (!Number.isInteger(maxWriteAttempts) || maxWriteAttempts < 1 || maxWriteAttempts > 5
    || typeof retryDelay !== "function") {
    throw new TypeError("The admin audit persistence retry configuration is invalid.");
  }

  let activeWindow = null;
  let writesThisWindow = 0;
  let droppedThisWindow = 0;
  let droppedPreviousWindow = 0;

  return function recordAdminMutation(req, res, next) {
    if (!WRITE_METHODS.has(String(req.method || "").toUpperCase())
      || !String(req.path || "").startsWith("/admin/")) {
      return next();
    }

    res.once("finish", () => {
      const succeeded = res.statusCode >= 200 && res.statusCode < 300;
      const failed = res.statusCode >= 400;
      if (!succeeded && !failed) return;
      const actorUid = typeof req.firebaseUser?.uid === "string" ? req.firebaseUser.uid : "";
      // Admin mutations must be authenticated. Do not create unattributed audit rows.
      if (!actorUid) return;

      const now = clock();
      const window = Math.floor(now / WINDOW_MS);
      if (activeWindow !== window) {
        activeWindow = window;
        writesThisWindow = 0;
        droppedPreviousWindow = droppedThisWindow;
        droppedThisWindow = 0;
      }
      if (writesThisWindow >= maxEventsPerWindow) {
        droppedThisWindow += 1;
        return;
      }
      writesThisWindow += 1;

      const path = String(req.originalUrl || req.path || "/").split("?")[0].slice(0, 180);
      const resource = resourceFromPath(path);
      if (!resource) return;
      const explicitResourceId = typeof req.adminAuditResourceId === "string"
        ? req.adminAuditResourceId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 100) : "";
      if (explicitResourceId) resource.resourceId = explicitResourceId;
      const ip = String(req.ip || req.socket?.remoteAddress || "unknown").slice(0, 128);
      const ipHash = typeof hashSecret === "string" && Buffer.byteLength(hashSecret, "utf8") >= 32
        ? createHmac("sha256", hashSecret).update(ip).digest("hex") : null;
      const changedFields = Object.keys(req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {})
        .filter((field) => /^[a-zA-Z][a-zA-Z0-9_]{0,49}$/.test(field) && !SENSITIVE_FIELD.test(field))
        .slice(0, 30)
        .sort();

      const event = {
        eventId: randomUUID(),
        category: "admin_audit",
        action: succeeded ? actionFor(String(req.method).toUpperCase()) : "admin_resource_mutation_failed",
        attemptedAction: actionFor(String(req.method).toUpperCase()),
        outcome: succeeded ? "succeeded" : (res.statusCode >= 500 ? "error" : "rejected"),
        severity: succeeded ? "info" : (res.statusCode >= 500 ? "error" : "warning"),
        statusCode: res.statusCode,
        method: String(req.method || "UNKNOWN").slice(0, 12),
        path,
        actorUid,
        resourceType: resource.resourceType,
        resourceId: resource.resourceId,
        changedFields,
        ipHash,
        userAgent: String(req.headers?.["user-agent"] || "").slice(0, 180),
        occurredAt: new Date(now).toISOString(),
        expiresAt: new Date(now + 90 * 24 * 60 * 60 * 1000),
        droppedPreviousWindow,
      };

      const persistWithRetry = async () => {
        let lastError;
        for (let attempt = 1; attempt <= maxWriteAttempts; attempt += 1) {
          try {
            await writeEvent(event);
            return;
          } catch (error) {
            lastError = error;
            if (attempt < maxWriteAttempts) {
              await retryDelay(Math.min(1_000, 100 * (2 ** (attempt - 1))));
            }
          }
        }
        throw lastError;
      };
      void persistWithRetry().catch((error) => {
        console.error("Admin audit event could not be persisted after retries:", error?.code || "write_failed");
      });
    });
    return next();
  };
}

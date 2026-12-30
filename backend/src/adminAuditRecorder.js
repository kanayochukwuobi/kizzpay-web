import { createHmac, randomUUID } from "node:crypto";

const SENSITIVE_FIELD = /password|token|secret|otp|email|phone|nin|bvn|identity|account|card|payment|pin|credential|authorization/i;
const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function actionFor(method) {
  if (method === "POST") return "admin_resource_created";
  if (method === "DELETE") return "admin_resource_deleted";
  if (method === "PATCH") return "admin_resource_updated";
  return "admin_resource_updated";
}

const COMMAND_ACTIONS = new Map([
  ["paystack-transfer-approvals", new Map([
    ["verify", "paystack_transfer_verify"],
    ["resend-otp", "paystack_transfer_otp_resend"],
    ["finalize", "paystack_transfer_otp_finalize"],
  ])],
  ["withdrawals", new Map([
    ["approve", "withdrawal_owner_approval"],
  ])],
]);

function commandForPath(method, path) {
  if (method !== "POST") return null;
  const segments = String(path || "").split("?")[0].split("/").filter(Boolean);
  const adminIndex = segments.indexOf("admin");
  if (adminIndex < 0) return null;
  const resourceType = segments[adminIndex + 1] || "";
  const commandName = segments[adminIndex + 3] || "";
  return COMMAND_ACTIONS.get(resourceType)?.get(commandName) || null;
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
  maxWriteAttempts = 3,
  retryDelay = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  clock = Date.now,
}) {
  if (typeof writeEvent !== "function") throw new TypeError("An admin audit event writer is required.");
  if (!Number.isInteger(maxWriteAttempts) || maxWriteAttempts < 1 || maxWriteAttempts > 5
    || typeof retryDelay !== "function") {
    throw new TypeError("The admin audit persistence retry configuration is invalid.");
  }

  return function recordAdminMutation(req, res, next) {
    if (!WRITE_METHODS.has(String(req.method || "").toUpperCase())
      || !String(req.path || "").startsWith("/admin/")) {
      return next();
    }

    res.once("finish", () => {
      // Transactional audit rows already committed by the mutation route must
      // not be duplicated by this legacy post-response recorder.
      if (req.adminAuditDurable === true) return;
      const succeeded = res.statusCode >= 200 && res.statusCode < 300;
      const failed = res.statusCode >= 400;
      if (!succeeded && !failed) return;
      const actorUid = typeof req.firebaseUser?.uid === "string" ? req.firebaseUser.uid : "";
      // Admin mutations must be authenticated. Do not create unattributed audit rows.
      if (!actorUid) return;

      const now = clock();

      const path = String(req.originalUrl || req.path || "/").split("?")[0].slice(0, 180);
      const resource = resourceFromPath(path);
      if (!resource) return;
      const explicitResourceId = typeof req.adminAuditResourceId === "string"
        ? req.adminAuditResourceId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 100) : "";
      if (explicitResourceId) resource.resourceId = explicitResourceId;
      const ip = String(req.ip || req.socket?.remoteAddress || "unknown").slice(0, 128);
      const ipHash = typeof hashSecret === "string" && Buffer.byteLength(hashSecret, "utf8") >= 32
        ? createHmac("sha256", hashSecret).update(ip).digest("hex") : null;
      const requestMethod = String(req.method || "UNKNOWN").toUpperCase();
      const commandAction = commandForPath(requestMethod, path);
      const attemptedAction = commandAction || actionFor(requestMethod);
      const action = succeeded
        ? (commandAction ? "admin_command_accepted" : actionFor(requestMethod))
        : commandAction
          ? (res.statusCode >= 500 ? "admin_command_error" : "admin_command_rejected")
          : "admin_resource_mutation_failed";
      const changedFields = commandAction ? [] : Object.keys(
        req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {},
      )
        .filter((field) => /^[a-zA-Z][a-zA-Z0-9_]{0,49}$/.test(field) && !SENSITIVE_FIELD.test(field))
        .slice(0, 30)
        .sort();

      const event = {
        eventId: randomUUID(),
        category: "admin_audit",
        action,
        attemptedAction,
        outcome: succeeded ? (commandAction ? "accepted" : "succeeded") : (res.statusCode >= 500 ? "error" : "rejected"),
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

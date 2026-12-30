const EVENT_CATEGORY = "admin_audit";
const EVENT_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const EVENT_SEVERITIES = new Set(["info", "warning"]);
const SAFE_FIELD = /^[a-zA-Z][a-zA-Z0-9_]{0,49}$/;
const SENSITIVE_FIELD = /password|token|secret|otp|email|phone|nin|bvn|identity|account|card|payment|pin|credential|authorization/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EVENT_KEYS = new Set([
  "schemaVersion",
  "eventId",
  "category",
  "action",
  "outcome",
  "severity",
  "actorUid",
  "resourceType",
  "resourceId",
  "changedFields",
  "method",
  "occurredAt",
  "expiresAt",
]);

function invalidEvent(message) {
  throw new TypeError("Invalid admin audit outbox event: " + message);
}

function validString(value, maxLength, pattern = null) {
  return typeof value === "string"
    && value.length > 0
    && value.length <= maxLength
    && value.trim() === value
    && (!pattern || pattern.test(value));
}

function timestampMillis(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value?.toDate === "function") {
    const date = value.toDate();
    return date instanceof Date ? date.getTime() : NaN;
  }
  if (typeof value?.toMillis === "function") return value.toMillis();
  return NaN;
}

function canonicalIsoTimestamp(value) {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) return false;
  return new Date(value).toISOString() === value;
}

function validateChangedFields(fields) {
  if (!Array.isArray(fields) || fields.length > 30) return false;
  const normalized = [];
  for (const field of fields) {
    if (!validString(field, 50, SAFE_FIELD) || SENSITIVE_FIELD.test(field)) return false;
    normalized.push(field);
  }
  const unique = [...new Set(normalized)];
  return unique.length === normalized.length
    && normalized.every((field, index) => index === 0 || normalized[index - 1].localeCompare(field) <= 0);
}

export function isValidAdminAuditOutboxEvent(event, { documentId } = {}) {
  if (!event || typeof event !== "object" || Array.isArray(event)) return false;
  const keys = Object.keys(event);
  if (keys.some((key) => !EVENT_KEYS.has(key))) return false;
  if (event.schemaVersion !== undefined && event.schemaVersion !== 1) return false;
  if (!validString(event.eventId, 36, UUID)
    || (documentId !== undefined && event.eventId !== documentId)
    || event.category !== EVENT_CATEGORY
    || !validString(event.action, 80, /^[a-z][a-z0-9_]{2,79}$/)
    || event.outcome !== "succeeded"
    || !EVENT_SEVERITIES.has(event.severity)
    || !validString(event.actorUid, 128)
    || !validString(event.resourceType, 80, /^[A-Za-z][A-Za-z0-9_-]{0,79}$/)
    || !validString(event.resourceId, 1500)
    || event.resourceId.includes("/")
    || !validateChangedFields(event.changedFields)
    || !EVENT_METHODS.has(event.method)
    || !canonicalIsoTimestamp(event.occurredAt)) return false;

  const expiresAt = timestampMillis(event.expiresAt);
  const occurredAt = Date.parse(event.occurredAt);
  return Number.isFinite(expiresAt) && expiresAt > occurredAt;
}

export function createAdminAuditOutboxEvent({
  eventId,
  action,
  actorUid,
  resourceType,
  resourceId,
  changedFields = [],
  method,
  occurredAt = new Date().toISOString(),
  severity = "info",
}) {
  const fields = [...changedFields].sort((left, right) => left.localeCompare(right));
  const occurredAtMs = Date.parse(occurredAt);
  const event = {
    schemaVersion: 1,
    eventId,
    category: EVENT_CATEGORY,
    action,
    outcome: "succeeded",
    severity,
    actorUid,
    resourceType,
    resourceId,
    changedFields: fields,
    method,
    occurredAt,
    expiresAt: new Date(occurredAtMs + 90 * 24 * 60 * 60 * 1000),
  };
  if (!isValidAdminAuditOutboxEvent(event, { documentId: eventId })) {
    invalidEvent("the event fields do not satisfy schema version 1");
  }
  return Object.freeze({
    ...event,
    changedFields: Object.freeze(fields),
  });
}

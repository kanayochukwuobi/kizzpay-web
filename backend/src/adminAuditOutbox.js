const EVENT_CATEGORY = "admin_audit";
const EVENT_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const EVENT_SEVERITIES = new Set(["info", "warning"]);
const SYSTEM_ACTOR = "paystack_webhook_worker";
const WITHDRAWAL_SERVICE_ACTOR = "withdrawal_service";
const SYSTEM_REVERSAL_FIELDS = new Set([
  "createdAt", "firstSignalAt", "lastSignalAt", "signalCount", "status", "updatedAt",
]);
const SYSTEM_WITHDRAWAL_FIELDS = new Set([
  "ledgerId", "providerStatus", "providerVerificationReason", "settledAt", "status", "updatedAt",
]);
const SYSTEM_WITHDRAWAL_ACTIONS = new Set([
  "withdrawal_marked_pending",
  "withdrawal_settled",
  "withdrawal_failed_reservation_released",
  "withdrawal_pre_settlement_reversal_released",
  "withdrawal_otp_finalization_released",
]);
const SYSTEM_ONLY_ACTIONS = new Set([
  "withdrawal_reversal_signal_received",
  "withdrawal_marked_pending",
  "withdrawal_settled",
  "withdrawal_failed_reservation_released",
  "withdrawal_pre_settlement_reversal_released",
]);
const SYSTEM_ACTOR_CONFIG = new Map([
  [SYSTEM_ACTOR, {
    actions: new Set(["withdrawal_reversal_signal_received"]),
    fields: SYSTEM_REVERSAL_FIELDS,
    sourceEventIdRequired: true,
  }],
  [WITHDRAWAL_SERVICE_ACTOR, {
    actions: SYSTEM_WITHDRAWAL_ACTIONS,
    fields: SYSTEM_WITHDRAWAL_FIELDS,
    sourceEventIdRequired: false,
  }],
]);
const BASE_EVENT_KEYS = new Set([
  "schemaVersion", "eventId", "category", "action", "outcome", "severity",
  "resourceType", "resourceId", "changedFields", "occurredAt", "expiresAt",
]);
const EVENT_KEYS = new Set([...BASE_EVENT_KEYS, "actorUid", "method"]);
const SYSTEM_EVENT_KEYS = new Set([
  ...BASE_EVENT_KEYS, "actorType", "actorSystem", "sourceEventId",
]);
const ACTIONS_BY_RESOURCE = new Map([
  ["dataPlans", new Set([
    "data_plan_created", "data_plan_updated", "data_plan_status_changed", "data_plan_deleted",
  ])],
  ["airtimeNetworks", new Set([
    "airtime_network_created", "airtime_network_updated",
    "airtime_network_status_changed", "airtime_network_deleted",
  ])],
  ["serviceProducts", new Set([
    "service_product_created", "service_product_updated", "service_product_deleted",
  ])],
  ["promotions", new Set([
    "promotion_created", "promotion_updated", "promotion_active_changed", "promotion_deleted",
  ])],
  ["serviceCatalog", new Set([
    "service_catalogue_created", "service_catalogue_updated",
    "service_catalogue_status_changed", "service_catalogue_deleted", "service_catalogue_seeded",
  ])],
  ["games", new Set(["game_created", "game_updated", "game_deleted"])],
  ["gamePacks", new Set(["game_pack_created", "game_pack_updated", "game_pack_deleted"])],
  ["platformSettings", new Set(["platform_feature_settings_updated"])],
  ["withdrawalRequests", new Set([
    "withdrawal_owner_approval_started", "withdrawal_owner_approval_recovered",
    "withdrawal_owner_approval_completed", "withdrawal_owner_approval_released",
    "withdrawal_otp_finalization_claimed", "withdrawal_otp_finalization_recovered",
    "withdrawal_otp_finalization_released",
    "withdrawal_marked_pending", "withdrawal_settled",
    "withdrawal_failed_reservation_released", "withdrawal_pre_settlement_reversal_released",
  ])],
  ["withdrawalReversalCases", new Set(["withdrawal_reversal_signal_received"])],
]);
const SAFE_FIELD = /^[a-zA-Z][a-zA-Z0-9_]{0,49}$/;
const SENSITIVE_FIELD = /password|token|secret|otp|email|phone|nin|bvn|identity|account|card|payment|pin|credential|authorization/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SOURCE_EVENT_ID = /^[a-f0-9]{64}$/;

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
  return new Set(normalized).size === normalized.length;
}

function validCommonEvent(event, documentId) {
  return validString(event.eventId, 36, UUID)
    && (documentId === undefined || event.eventId === documentId)
    && event.category === EVENT_CATEGORY
    && validString(event.action, 80, /^[a-z][a-z0-9_]{2,79}$/)
    && ACTIONS_BY_RESOURCE.get(event.resourceType)?.has(event.action) === true
    && event.outcome === "succeeded"
    && EVENT_SEVERITIES.has(event.severity)
    && validString(event.resourceType, 80, /^[A-Za-z][A-Za-z0-9_-]{0,79}$/)
    && validString(event.resourceId, 1500)
    && !event.resourceId.includes("/")
    && validateChangedFields(event.changedFields)
    && canonicalIsoTimestamp(event.occurredAt)
    && (() => {
      const expiresAt = timestampMillis(event.expiresAt);
      return Number.isFinite(expiresAt)
        && expiresAt === Date.parse(event.occurredAt) + 90 * 24 * 60 * 60 * 1000;
    })();
}

export function isValidAdminAuditOutboxEvent(event, { documentId } = {}) {
  if (!event || typeof event !== "object" || Array.isArray(event)) return false;
  const keys = Object.keys(event);

  // Version 1 and legacy records are exclusively human administrator actions.
  if (event.schemaVersion === undefined || event.schemaVersion === 1) {
    return !keys.some((key) => !EVENT_KEYS.has(key))
      && validCommonEvent(event, documentId)
      && !SYSTEM_ONLY_ACTIONS.has(event.action)
      && validString(event.actorUid, 128)
      && EVENT_METHODS.has(event.method);
  }

  // Version 2 accepts only explicitly registered system identities and actions.
  if (event.schemaVersion === 2) {
    const actorConfig = SYSTEM_ACTOR_CONFIG.get(event.actorSystem);
    const sourceEventIsValid = actorConfig?.sourceEventIdRequired
      ? validString(event.sourceEventId, 64, SOURCE_EVENT_ID)
      : event.sourceEventId === undefined;
    return !keys.some((key) => !SYSTEM_EVENT_KEYS.has(key))
      && validCommonEvent(event, documentId)
      && event.actorType === "system"
      && actorConfig?.actions.has(event.action) === true
      && Array.isArray(event.changedFields)
      && event.changedFields.length >= 1
      && event.changedFields.every((field) => actorConfig.fields.has(field))
      && sourceEventIsValid;
  }

  return false;
}

export function createAdminAuditOutboxEvent({
  eventId, action, actorUid, resourceType, resourceId, changedFields = [],
  method, occurredAt = new Date().toISOString(), severity = "info",
}) {
  if (!Array.isArray(changedFields)) invalidEvent("changedFields must be an array");
  const fields = [...changedFields].sort((left, right) => left.localeCompare(right));
  const occurredAtMs = Date.parse(occurredAt);
  const event = {
    schemaVersion: 1, eventId, category: EVENT_CATEGORY, action,
    outcome: "succeeded", severity, actorUid, resourceType, resourceId,
    changedFields: fields, method, occurredAt,
    expiresAt: new Date(occurredAtMs + 90 * 24 * 60 * 60 * 1000),
  };
  if (!isValidAdminAuditOutboxEvent(event, { documentId: eventId })) {
    invalidEvent("the event fields do not satisfy schema version 1");
  }
  return Object.freeze({ ...event, changedFields: Object.freeze(fields) });
}

export function createWithdrawalReversalAuditOutboxEvent({
  eventId, sourceEventId, resourceId, changedFields, occurredAt,
}) {
  if (!Array.isArray(changedFields)) invalidEvent("system changedFields must be an array");
  const fields = [...changedFields].sort((left, right) => left.localeCompare(right));
  const occurredAtMs = Date.parse(occurredAt);
  const event = {
    schemaVersion: 2, eventId, category: EVENT_CATEGORY,
    action: "withdrawal_reversal_signal_received", outcome: "succeeded",
    severity: "warning", actorType: "system", actorSystem: SYSTEM_ACTOR,
    sourceEventId, resourceType: "withdrawalReversalCases", resourceId,
    changedFields: fields, occurredAt,
    expiresAt: new Date(occurredAtMs + 90 * 24 * 60 * 60 * 1000),
  };
  if (!isValidAdminAuditOutboxEvent(event, { documentId: eventId })) {
    invalidEvent("the event fields do not satisfy system schema version 2");
  }
  return Object.freeze({ ...event, changedFields: Object.freeze(fields) });
}

export function createWithdrawalServiceAuditOutboxEvent({
  eventId, action, resourceId, changedFields, occurredAt, severity = "info",
}) {
  if (!SYSTEM_WITHDRAWAL_ACTIONS.has(action) || !Array.isArray(changedFields)) {
    invalidEvent("the withdrawal-service system action is not registered");
  }
  const fields = [...changedFields].sort((left, right) => left.localeCompare(right));
  const occurredAtMs = Date.parse(occurredAt);
  const event = {
    schemaVersion: 2, eventId, category: EVENT_CATEGORY, action,
    outcome: "succeeded", severity, actorType: "system",
    actorSystem: WITHDRAWAL_SERVICE_ACTOR,
    resourceType: "withdrawalRequests", resourceId,
    changedFields: fields, occurredAt,
    expiresAt: new Date(occurredAtMs + 90 * 24 * 60 * 60 * 1000),
  };
  if (!isValidAdminAuditOutboxEvent(event, { documentId: eventId })) {
    invalidEvent("the event fields do not satisfy withdrawal-service schema version 2");
  }
  return Object.freeze({ ...event, changedFields: Object.freeze(fields) });
}

import { createHmac, timingSafeEqual } from "node:crypto";

const CURSOR_VERSION = 1;
const DEFAULT_TTL_SECONDS = 30 * 60;
const MAX_TOKEN_LENGTH = 2048;

function encode(value) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function sign(value, secret) {
  return createHmac("sha256", secret).update(value).digest();
}

function validCursorValues(values) {
  if (!Array.isArray(values)) return false;
  // Service catalogue ordering: category, sortOrder, name, document ID.
  if (values.length === 4 && typeof values[0] === "string") {
    return ["Airtime & Data", "Bills & Utilities", "Digital & Fun", "More"].includes(values[0])
      && typeof values[1] === "number"
      && Number.isFinite(values[1])
      && values[1] >= 0
      && typeof values[2] === "string"
      && values[2].length <= 150
      && typeof values[3] === "string"
      && values[3].length > 0
      && values[3].length <= 150;
  }
  // Customer data-plan ordering: featured, sortOrder, price, document ID.
  if (values.length === 4 && typeof values[0] === "boolean") {
    return typeof values[1] === "number"
      && Number.isFinite(values[1])
      && values[1] >= 0
      && typeof values[2] === "number"
      && Number.isFinite(values[2])
      && values[2] > 0
      && typeof values[3] === "string"
      && values[3].length > 0
      && values[3].length <= 150;
  }
  // Game pack ordering: sortOrder, price, name, document ID.
  if (values.length === 4) {
    return typeof values[0] === "number"
      && Number.isFinite(values[0])
      && values[0] >= 0
      && typeof values[1] === "number"
      && Number.isFinite(values[1])
      && values[1] > 0
      && typeof values[2] === "string"
      && values[2].length <= 150
      && typeof values[3] === "string"
      && values[3].length > 0
      && values[3].length <= 150;
  }
  // Document-ID-only pagination for small admin reference catalogues.
  if (values.length === 1) {
    return typeof values[0] === "string" && values[0].length > 0 && values[0].length <= 150;
  }
  // Security event ordering: ISO timestamp, document ID.
  if (values.length === 2 && typeof values[0] === "string" && typeof values[1] === "string") {
    return values[0].length <= 40
      && Number.isFinite(Date.parse(values[0]))
      && values[1].length > 0
      && values[1].length <= 150;
  }
  // Admin catalogue ordering: sortOrder, document ID.
  if (values.length === 2) {
    return typeof values[0] === "number"
      && Number.isFinite(values[0])
      && values[0] >= 0
      && typeof values[1] === "string"
      && values[1].length > 0
      && values[1].length <= 150;
  }
  // Service products or games: sortOrder, name, document ID.
  if (values.length === 3 && typeof values[1] === "string") {
    return typeof values[0] === "number"
      && Number.isFinite(values[0])
      && values[0] >= 0
      && values[1].length <= 150
      && typeof values[2] === "string"
      && values[2].length > 0
      && values[2].length <= 150;
  }
  // Game packs with legacy missing name fields still have a bounded cursor.
  return values.length === 3
    && typeof values[0] === "number"
    && Number.isFinite(values[0])
    && values[0] >= 0
    && typeof values[1] === "number"
    && Number.isFinite(values[1])
    && values[1] > 0
    && typeof values[2] === "string"
    && values[2].length > 0
    && values[2].length <= 150;
}

export function createDataPlanCursorCodec({
  secret,
  ttlSeconds = DEFAULT_TTL_SECONDS,
  now = () => Math.floor(Date.now() / 1000),
} = {}) {
  if (typeof secret !== "string" || Buffer.byteLength(secret, "utf8") < 32) {
    throw new TypeError("A catalogue cursor secret of at least 32 bytes is required.");
  }
  if (!Number.isInteger(ttlSeconds) || ttlSeconds < 60 || ttlSeconds > 24 * 60 * 60) {
    throw new TypeError("Cursor lifetime must be between 60 seconds and 24 hours.");
  }
  if (typeof now !== "function") throw new TypeError("A clock function is required.");

  return {
    encode({ networkId, category, values }) {
      const safeNetworkId = String(networkId || "").trim();
      const safeCategory = String(category || "").trim();
      if (!safeNetworkId || safeNetworkId.length > 128
        || !/^[a-z0-9]+(?:_[a-z0-9]+)*$/.test(safeCategory)
        || !validCursorValues(values)) {
        throw new TypeError("The data-plan cursor values are invalid.");
      }
      const issuedAt = now();
      const payload = {
        v: CURSOR_VERSION,
        n: safeNetworkId,
        c: safeCategory,
        p: values,
        iat: issuedAt,
        exp: issuedAt + ttlSeconds,
      };
      const encodedPayload = encode(payload);
      const signature = sign(encodedPayload, secret).toString("base64url");
      return encodedPayload + "." + signature;
    },

    decode(token, { networkId, category } = {}) {
      if (typeof token !== "string" || token.length === 0 || token.length > MAX_TOKEN_LENGTH) {
        return { ok: false, error: "invalid_cursor" };
      }
      const parts = token.split(".");
      if (parts.length !== 2 || !parts[0] || !parts[1]) {
        return { ok: false, error: "invalid_cursor" };
      }

      let suppliedSignature;
      try {
        suppliedSignature = Buffer.from(parts[1], "base64url");
      } catch {
        return { ok: false, error: "invalid_cursor" };
      }
      const expectedSignature = sign(parts[0], secret);
      if (suppliedSignature.length !== expectedSignature.length
        || !timingSafeEqual(suppliedSignature, expectedSignature)) {
        return { ok: false, error: "invalid_cursor" };
      }

      let payload;
      try {
        payload = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
      } catch {
        return { ok: false, error: "invalid_cursor" };
      }

      const currentTime = now();
      if (!payload || payload.v !== CURSOR_VERSION
        || typeof payload.n !== "string" || !payload.n
        || typeof payload.c !== "string" || !/^[a-z0-9]+(?:_[a-z0-9]+)*$/.test(payload.c)
        || !validCursorValues(payload.p)
        || !Number.isInteger(payload.iat) || !Number.isInteger(payload.exp)
        || payload.iat > currentTime + 60 || payload.exp <= currentTime
        || payload.exp <= payload.iat || payload.exp - payload.iat > ttlSeconds) {
        return { ok: false, error: "invalid_cursor" };
      }

      if (payload.n !== String(networkId || "").trim()
        || payload.c !== String(category || "").trim()) {
        return { ok: false, error: "cursor_scope_mismatch" };
      }
      return { ok: true, values: payload.p };
    },
  };
}

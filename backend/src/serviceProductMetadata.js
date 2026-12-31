const SECRET_FIELD_PATTERN = /\b(?:api[\s_-]?key|api[\s_-]?secret|secret(?:[\s_-]?key)?|password|passwd|passphrase|access[\s_-]?token|refresh[\s_-]?token|token|authorization|client[\s_-]?secret|private[\s_-]?key|webhook[\s_-]?secret|access[\s_-]?key)\b\s*["']?\s*[:=]\s*["']?\S+/i;
const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/-]{12,}={0,2}/i;
const PRIVATE_KEY_PATTERN = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i;
const KNOWN_TOKEN_PATTERN = /\b(?:sk_(?:live|test)_[A-Za-z0-9]{8,}|whsec_[A-Za-z0-9]{8,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[A-Z0-9]{16}|xox[baprs]-[A-Za-z0-9-]{10,})\b/i;
const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\b/;

/**
 * This field is for descriptive catalogue notes only, never provider credentials.
 * The checks catch common structured credential formats; they are not a replacement
 * for keeping provider secrets in server-side secret management.
 */
export function isSafeServiceProductMetadata(value) {
  if (typeof value !== "string") return false;
  const candidate = value.normalize("NFKC");
  return ![
    SECRET_FIELD_PATTERN,
    BEARER_PATTERN,
    PRIVATE_KEY_PATTERN,
    KNOWN_TOKEN_PATTERN,
    JWT_PATTERN,
  ].some((pattern) => pattern.test(candidate));
}

export function sanitizeServiceProductMetadata(value) {
  if (typeof value !== "string") return "";
  const candidate = value.trim();
  return isSafeServiceProductMetadata(candidate) ? candidate : "";
}

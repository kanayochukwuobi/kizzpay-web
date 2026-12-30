const NS_PER_SECOND = 1_000_000_000n;
const NS_PER_MINUTE = 60n * NS_PER_SECOND;
const NS_PER_HOUR = 60n * NS_PER_MINUTE;
const NS_PER_DAY = 24n * NS_PER_HOUR;

function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function parseRfc3339(value, fieldName) {
  if (typeof value !== "string") {
    throw fail("PREFLIGHT_READ_TIME_INVALID", fieldName + " must be an RFC 3339 timestamp.");
  }
  const match = value.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/);
  if (!match) {
    throw fail("PREFLIGHT_READ_TIME_INVALID", fieldName + " must be an RFC 3339 timestamp.");
  }
  const year = Number(match[1].slice(0, 4));
  if (year < 1) {
    throw fail("PREFLIGHT_READ_TIME_INVALID", fieldName + " must use a year from 0001 through 9999.");
  }
  const calendarMilliseconds = Date.parse(match[1] + "Z");
  if (!Number.isFinite(calendarMilliseconds)
    || new Date(calendarMilliseconds).toISOString().slice(0, 19) !== match[1]) {
    throw fail("PREFLIGHT_READ_TIME_INVALID", fieldName + " contains an invalid calendar date or time.");
  }
  const baseMilliseconds = Date.parse(match[1] + match[3]);
  if (!Number.isFinite(baseMilliseconds)) {
    throw fail("PREFLIGHT_READ_TIME_INVALID", fieldName + " is not a valid timestamp.");
  }
  const seconds = Math.floor(baseMilliseconds / 1000);
  const nanoseconds = Number((match[2] || "").padEnd(9, "0"));
  return {
    seconds,
    nanoseconds,
    epochNanoseconds: BigInt(seconds) * NS_PER_SECOND + BigInt(nanoseconds),
  };
}

/**
 * Validates an operator-supplied Firestore snapshot time before any database
 * adapter is invoked. No default snapshot time is selected.
 *
 * recent: microsecond precision within the previous hour.
 * pitr: whole-minute precision within the previous seven days, with explicit
 *       PITR confirmation and an operator-supplied earliestVersionTime.
 */
export function validateWalletPreflightReadTime({
  readTime,
  mode = "recent",
  pitrEnabled = false,
  earliestVersionTime,
  nowMs = Date.now(),
} = {}) {
  if (!Number.isFinite(nowMs)) {
    throw fail("PREFLIGHT_CLOCK_INVALID", "A valid local clock value is required for read-time validation.");
  }

  const parsed = parseRfc3339(readTime, "readTime");
  const nowNanoseconds = BigInt(Math.floor(nowMs)) * 1_000_000n;

  if (parsed.epochNanoseconds > nowNanoseconds) {
    throw fail("PREFLIGHT_READ_TIME_IN_FUTURE", "The selected snapshot time is in the future.");
  }

  if (mode === "recent") {
    if (parsed.nanoseconds % 1_000 !== 0) {
      throw fail("PREFLIGHT_READ_TIME_PRECISION_INVALID", "Recent Firestore reads require microsecond or coarser precision.");
    }
    if (nowNanoseconds - parsed.epochNanoseconds > NS_PER_HOUR) {
      throw fail("PREFLIGHT_READ_TIME_TOO_OLD", "Recent Firestore read time must be within the previous hour.");
    }
  } else if (mode === "pitr") {
    if (pitrEnabled !== true) {
      throw fail("PREFLIGHT_PITR_CONFIRMATION_REQUIRED", "PITR mode requires explicit confirmation that point-in-time recovery is enabled.");
    }
    if (parsed.epochNanoseconds % NS_PER_MINUTE !== 0n) {
      throw fail("PREFLIGHT_PITR_MINUTE_PRECISION_REQUIRED", "PITR read time must be an exact whole-minute timestamp.");
    }
    if (nowNanoseconds - parsed.epochNanoseconds > 7n * NS_PER_DAY) {
      throw fail("PREFLIGHT_PITR_READ_TIME_TOO_OLD", "PITR read time must be within the previous seven days.");
    }
    const earliest = parseRfc3339(earliestVersionTime, "earliestVersionTime");
    if (parsed.epochNanoseconds < earliest.epochNanoseconds) {
      throw fail("PREFLIGHT_BEFORE_EARLIEST_VERSION", "The selected read time is earlier than the supplied earliestVersionTime.");
    }
  } else {
    throw fail("PREFLIGHT_READ_TIME_MODE_INVALID", "Snapshot mode must be recent or pitr.");
  }

  return Object.freeze({
    mode,
    readTime,
    seconds: parsed.seconds,
    nanoseconds: parsed.nanoseconds,
    canonicalReadTime: new Date(parsed.seconds * 1000).toISOString().slice(0, 19)
      + "." + String(parsed.nanoseconds).padStart(9, "0") + "Z",
  });
}

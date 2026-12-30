import {
  createHmac,
  randomBytes,
  scrypt as scryptCallback,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(scryptCallback);
const PIN_PATTERN = /^\d{4}$/;
const PIN_SALT_PATTERN = /^[a-f0-9]{32}$/i;
const LOCK_THRESHOLD = 5;
const LOCK_DURATION_MS = 30 * 60 * 1000;

function pinError(message, code, extra = {}) {
  return Object.assign(new Error(message), { code, ...extra });
}

function assertUid(uid) {
  if (typeof uid !== "string" || !uid.trim() || uid.length > 256) {
    throw new TypeError("A valid customer account is required.");
  }
}

function assertPin(pin) {
  if (typeof pin !== "string" || !PIN_PATTERN.test(pin)) {
    throw new TypeError("Use a four-digit transaction PIN.");
  }
}

function assertNewPin(pin) {
  assertPin(pin);
  const digits = pin.split("").map(Number);
  const repeated = digits.every((digit) => digit === digits[0]);
  const ascending = digits.every((digit, index) => index === 0 || digit === digits[index - 1] + 1);
  const descending = digits.every((digit, index) => index === 0 || digit === digits[index - 1] - 1);
  const commonPatterns = new Set(["1212", "2020", "2580", "0852", "1470", "7410", "2468", "1357", "6969"]);
  if (repeated || ascending || descending || commonPatterns.has(pin)) {
    throw pinError("Choose a less predictable four-digit transaction PIN.", "TRANSACTION_PIN_TOO_WEAK");
  }
}

function isValidStoredPinRecord(value) {
  if (!value || typeof value !== "object"
    || typeof value.pinSalt !== "string" || !PIN_SALT_PATTERN.test(value.pinSalt)
    || typeof value.pinHash !== "string"
    || !Number.isSafeInteger(value.failedAttempts) || value.failedAttempts < 0
    || !Number.isSafeInteger(value.lockedUntil) || value.lockedUntil < 0) return false;

  const decoded = Buffer.from(value.pinHash, "base64");
  return decoded.length === 64 && decoded.toString("base64") === value.pinHash;
}

export function createTransactionPinService({
  db,
  pepper = "",
  now = () => Date.now(),
  makeRandomBytes = randomBytes,
}) {
  if (!db || typeof db.collection !== "function" || typeof db.runTransaction !== "function"
    || typeof now !== "function" || typeof makeRandomBytes !== "function") {
    throw new TypeError("A Firestore database and clock are required for transaction PINs.");
  }

  const configured = typeof pepper === "string" && Buffer.byteLength(pepper, "utf8") >= 32;
  const collection = db.collection("customerTransactionPins");

  function getRef(uid) {
    assertUid(uid);
    return collection.doc(uid.trim());
  }

  function requireConfigured() {
    if (!configured) {
      throw pinError("Transaction PIN security is not configured on the backend.", "TRANSACTION_PIN_SERVICE_UNAVAILABLE");
    }
  }

  function invalidStoredRecord() {
    return pinError("Transaction PIN security data requires support review.", "TRANSACTION_PIN_RECORD_INVALID");
  }

  async function deriveHash(pin, salt) {
    const keyedInput = createHmac("sha256", pepper).update(pin, "utf8").digest();
    const derived = await scrypt(keyedInput, Buffer.from(salt, "hex"), 64, {
      N: 16_384, r: 8, p: 1, maxmem: 64 * 1024 * 1024,
    });
    return derived.toString("base64");
  }

  async function getStatus({ uid }) {
    const snapshot = await getRef(uid).get();
    return Object.freeze({
      available: configured,
      isSet: snapshot.exists === true && isValidStoredPinRecord(snapshot.data()),
    });
  }

  async function setPin({ uid, pin, confirmPin }) {
    requireConfigured();
    assertNewPin(pin);
    assertPin(confirmPin);
    if (pin !== confirmPin) {
      throw pinError("The PIN entries do not match.", "TRANSACTION_PIN_CONFIRMATION_MISMATCH");
    }
    const ref = getRef(uid);
    const salt = makeRandomBytes(16).toString("hex");
    const pinHash = await deriveHash(pin, salt);
    await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      if (snapshot.exists) {
        throw pinError("A transaction PIN already exists. Use the change-PIN option.", "TRANSACTION_PIN_ALREADY_SET");
      }
      transaction.create(ref, {
        pinSalt: salt,
        pinHash,
        failedAttempts: 0,
        lockedUntil: 0,
        createdAt: now(),
        updatedAt: now(),
      });
    });
    return Object.freeze({ configured: true });
  }

  async function verifyPin({ uid, pin }) {
    requireConfigured();
    assertPin(pin);
    const ref = getRef(uid);
    const snapshot = await ref.get();
    if (!snapshot.exists) {
      throw pinError("Set up your transaction PIN before making this withdrawal.", "TRANSACTION_PIN_NOT_SET");
    }
    const original = snapshot.data();
    if (!isValidStoredPinRecord(original)) throw invalidStoredRecord();

    const lockUntil = original.lockedUntil;
    if (lockUntil > now()) {
      throw pinError("Too many incorrect PIN attempts. Try again after the security lock expires.", "TRANSACTION_PIN_LOCKED", {
        retryAfterSeconds: Math.max(1, Math.ceil((lockUntil - now()) / 1000)),
      });
    }

    const expected = Buffer.from(original.pinHash, "base64");
    const candidate = Buffer.from(await deriveHash(pin, original.pinSalt), "base64");
    const matches = expected.length === candidate.length && timingSafeEqual(expected, candidate);

    const outcome = await db.runTransaction(async (transaction) => {
      const latestSnapshot = await transaction.get(ref);
      if (!latestSnapshot.exists) {
        throw pinError("The transaction PIN has changed. Refresh and try again.", "TRANSACTION_PIN_STATE_CHANGED");
      }
      const latest = latestSnapshot.data();
      if (!isValidStoredPinRecord(latest)) throw invalidStoredRecord();
      if (latest.pinSalt !== original.pinSalt || latest.pinHash !== original.pinHash) {
        throw pinError("The transaction PIN has changed. Refresh and try again.", "TRANSACTION_PIN_STATE_CHANGED");
      }
      const latestLock = latest.lockedUntil;
      if (latestLock > now()) return { lockedUntil: latestLock };

      if (matches) {
        transaction.update(ref, { failedAttempts: 0, lockedUntil: 0, updatedAt: now() });
        return { valid: true };
      }
      const attempts = latestLock > 0 && latestLock <= now()
        ? 1 : latest.failedAttempts + 1;
      const nextLockedUntil = attempts >= LOCK_THRESHOLD ? now() + LOCK_DURATION_MS : 0;
      transaction.update(ref, { failedAttempts: attempts, lockedUntil: nextLockedUntil, updatedAt: now() });
      return { valid: false, lockedUntil: nextLockedUntil };
    });

    if (outcome.lockedUntil > now()) {
      throw pinError("Too many incorrect PIN attempts. Try again after the security lock expires.", "TRANSACTION_PIN_LOCKED", {
        retryAfterSeconds: Math.max(1, Math.ceil((outcome.lockedUntil - now()) / 1000)),
      });
    }
    if (!outcome.valid) {
      throw pinError("The transaction PIN is incorrect.", "TRANSACTION_PIN_INVALID");
    }
    return true;
  }

  async function changePin({ uid, currentPin, newPin, confirmPin }) {
    requireConfigured();
    assertNewPin(newPin);
    assertPin(confirmPin);
    if (newPin !== confirmPin) {
      throw pinError("The new PIN entries do not match.", "TRANSACTION_PIN_CONFIRMATION_MISMATCH");
    }
    if (currentPin === newPin) {
      throw pinError("Choose a different PIN from your current one.", "TRANSACTION_PIN_UNCHANGED");
    }
    await verifyPin({ uid, pin: currentPin });
    const ref = getRef(uid);
    const currentSnapshot = await ref.get();
    if (!currentSnapshot.exists) {
      throw pinError("Set up your transaction PIN before changing it.", "TRANSACTION_PIN_NOT_SET");
    }
    const current = currentSnapshot.data();
    if (!isValidStoredPinRecord(current)) throw invalidStoredRecord();
    const salt = makeRandomBytes(16).toString("hex");
    const pinHash = await deriveHash(newPin, salt);
    await db.runTransaction(async (transaction) => {
      const latestSnapshot = await transaction.get(ref);
      if (!latestSnapshot.exists || !isValidStoredPinRecord(latestSnapshot.data())
        || latestSnapshot.data()?.pinHash !== current.pinHash
        || latestSnapshot.data()?.pinSalt !== current.pinSalt) {
        throw pinError("The transaction PIN changed during this update. Refresh and try again.", "TRANSACTION_PIN_STATE_CHANGED");
      }
      transaction.update(ref, {
        pinSalt: salt, pinHash, failedAttempts: 0, lockedUntil: 0, updatedAt: now(),
      });
    });
    return Object.freeze({ configured: true });
  }

  return Object.freeze({ getStatus, setPin, verifyPin, changePin });
}

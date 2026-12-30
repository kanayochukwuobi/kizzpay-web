import test from "node:test";
import assert from "node:assert/strict";
import { createTransactionPinService } from "../src/security/transactionPinService.js";

function createMemoryDb() {
  const documents = new Map();
  const snapshot = (value) => ({
    exists: value !== undefined,
    data: () => value === undefined ? undefined : structuredClone(value),
  });
  const db = {
    collection(name) {
      return { doc(id) { return { key: name + "/" + id, async get() { return snapshot(documents.get(name + "/" + id)); } }; } };
    },
    async runTransaction(callback) {
      const transaction = {
        async get(ref) { return snapshot(documents.get(ref.key)); },
        create(ref, value) {
          if (documents.has(ref.key)) throw new Error("Document already exists");
          documents.set(ref.key, structuredClone(value));
        },
        update(ref, patch) {
          if (!documents.has(ref.key)) throw new Error("Document does not exist");
          documents.set(ref.key, { ...documents.get(ref.key), ...structuredClone(patch) });
        },
      };
      return callback(transaction);
    },
    documents,
  };
  return db;
}

const pepper = "test-only-transaction-pin-pepper-minimum-32-bytes";

test("stores a salted PIN verifier and accepts the correct four-digit PIN", async () => {
  const db = createMemoryDb();
  const service = createTransactionPinService({ db, pepper });
  await service.setPin({ uid: "customer-a", pin: "4826", confirmPin: "4826" });
  const stored = db.documents.get("customerTransactionPins/customer-a");
  assert.equal(stored.pinSalt.length, 32);
  assert.notEqual(stored.pinHash, "4826");
  assert.equal((await service.getStatus({ uid: "customer-a" })).isSet, true);
  assert.equal(await service.verifyPin({ uid: "customer-a", pin: "4826" }), true);
});

test("rejects predictable PINs when creating a new transaction PIN", async () => {
  const service = createTransactionPinService({ db: createMemoryDb(), pepper });
  for (const pin of ["0000", "1111", "1234", "4321", "2580", "1212", "2468"]) {
    await assert.rejects(service.setPin({ uid: "customer-a", pin, confirmPin: pin }), {
      code: "TRANSACTION_PIN_TOO_WEAK",
    });
  }
  await service.setPin({ uid: "customer-a", pin: "4826", confirmPin: "4826" });
});

test("rejects predictable replacements while preserving verification of an existing PIN", async () => {
  const service = createTransactionPinService({ db: createMemoryDb(), pepper });
  await service.setPin({ uid: "customer-a", pin: "4826", confirmPin: "4826" });
  for (const newPin of ["0000", "1234", "4321", "2580"]) {
    await assert.rejects(service.changePin({
      uid: "customer-a", currentPin: "4826", newPin, confirmPin: newPin,
    }), { code: "TRANSACTION_PIN_TOO_WEAK" });
  }
  assert.equal(await service.verifyPin({ uid: "customer-a", pin: "4826" }), true);
});

test("rejects mismatched confirmation and duplicate PIN setup", async () => {
  const service = createTransactionPinService({ db: createMemoryDb(), pepper });
  await assert.rejects(service.setPin({ uid: "customer-a", pin: "4826", confirmPin: "4827" }), {
    code: "TRANSACTION_PIN_CONFIRMATION_MISMATCH",
  });
  await service.setPin({ uid: "customer-a", pin: "4826", confirmPin: "4826" });
  await assert.rejects(service.setPin({ uid: "customer-a", pin: "1937", confirmPin: "1937" }), {
    code: "TRANSACTION_PIN_ALREADY_SET",
  });
});

test("locks verification for thirty minutes after five incorrect PIN attempts", async () => {
  const db = createMemoryDb();
  let currentTime = 1_000;
  const service = createTransactionPinService({ db, pepper, now: () => currentTime });
  await service.setPin({ uid: "customer-a", pin: "4826", confirmPin: "4826" });
  for (let count = 0; count < 4; count += 1) {
    await assert.rejects(service.verifyPin({ uid: "customer-a", pin: "0000" }), {
      code: "TRANSACTION_PIN_INVALID",
    });
  }
  await assert.rejects(service.verifyPin({ uid: "customer-a", pin: "0000" }), {
    code: "TRANSACTION_PIN_LOCKED",
  });
  await assert.rejects(service.verifyPin({ uid: "customer-a", pin: "4826" }), {
    code: "TRANSACTION_PIN_LOCKED",
  });
  currentTime += 30 * 60 * 1000 + 1;
  assert.equal(await service.verifyPin({ uid: "customer-a", pin: "4826" }), true);
});

test("requires the current PIN when changing it", async () => {
  const service = createTransactionPinService({ db: createMemoryDb(), pepper });
  await service.setPin({ uid: "customer-a", pin: "4826", confirmPin: "4826" });
  await assert.rejects(service.changePin({
    uid: "customer-a", currentPin: "0000", newPin: "1937", confirmPin: "1937",
  }), { code: "TRANSACTION_PIN_INVALID" });
  await service.changePin({
    uid: "customer-a", currentPin: "4826", newPin: "1937", confirmPin: "1937",
  });
  assert.equal(await service.verifyPin({ uid: "customer-a", pin: "1937" }), true);
});

test("fails closed without a configured server-side pepper", async () => {
  const service = createTransactionPinService({ db: createMemoryDb(), pepper: "" });
  assert.deepEqual(await service.getStatus({ uid: "customer-a" }), { available: false, isSet: false });
  await assert.rejects(service.setPin({ uid: "customer-a", pin: "4826", confirmPin: "4826" }), {
    code: "TRANSACTION_PIN_SERVICE_UNAVAILABLE",
  });
});

test("treats malformed stored PIN records as unavailable and refuses verification", async () => {
  const db = createMemoryDb();
  const service = createTransactionPinService({ db, pepper });
  const key = "customerTransactionPins/customer-a";
  const valid = {
    pinSalt: "a".repeat(32),
    pinHash: Buffer.alloc(64, 7).toString("base64"),
    failedAttempts: 0,
    lockedUntil: 0,
  };
  for (const invalid of [
    { ...valid, pinSalt: "not-a-salt" },
    { ...valid, pinHash: "malformed" },
    { ...valid, failedAttempts: -1 },
    { ...valid, lockedUntil: Number.NaN },
  ]) {
    db.documents.set(key, invalid);
    assert.equal((await service.getStatus({ uid: "customer-a" })).isSet, false);
    await assert.rejects(service.verifyPin({ uid: "customer-a", pin: "4826" }), {
      code: "TRANSACTION_PIN_RECORD_INVALID",
    });
  }
});

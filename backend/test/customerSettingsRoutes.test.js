import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { createCustomerSettingsRouter } from "../src/customerSettingsRoutes.js";

function createMemoryDb(initial = {}) {
  const documents = new Map();
  for (const [path, value] of Object.entries(initial)) documents.set(path, structuredClone(value));
  let generatedId = 0;
  const db = {
    collection(name) {
      return {
        doc(id) {
          const path = name + "/" + id;
          return {
            path,
            async get() {
              const value = documents.get(path);
              return { exists: value !== undefined, data: () => value === undefined ? undefined : structuredClone(value) };
            },
            async update(patch) {
              if (!documents.has(path)) throw new Error("Document does not exist.");
              documents.set(path, { ...documents.get(path), ...structuredClone(patch) });
            },
            async create(value) {
              if (documents.has(path)) throw new Error("Document already exists.");
              documents.set(path, structuredClone(value));
            },
          };
        },
        async add(value) {
          generatedId += 1;
          const path = name + "/auto-" + generatedId;
          documents.set(path, structuredClone(value));
          return { id: "auto-" + generatedId, path };
        },
      };
    },
    async runTransaction(callback) {
      const operations = [];
      const transaction = {
        async get(ref) {
          const value = documents.get(ref.path);
          return { exists: value !== undefined, data: () => value === undefined ? undefined : structuredClone(value) };
        },
        create(ref, value) { operations.push({ kind: "create", path: ref.path, value: structuredClone(value) }); },
        set(ref, value, options = {}) { operations.push({ kind: "set", path: ref.path, value: structuredClone(value), merge: options.merge === true }); },
        update(ref, patch) { operations.push({ kind: "update", path: ref.path, value: structuredClone(patch) }); },
      };
      const result = await callback(transaction);
      for (const operation of operations) {
        if (operation.kind === "create") {
          if (documents.has(operation.path)) throw new Error("Document already exists.");
          documents.set(operation.path, operation.value);
        } else if (operation.kind === "set") {
          documents.set(operation.path, operation.merge
            ? { ...(documents.get(operation.path) || {}), ...operation.value }
            : operation.value);
        } else {
          if (!documents.has(operation.path)) throw new Error("Document does not exist.");
          documents.set(operation.path, { ...documents.get(operation.path), ...operation.value });
        }
      }
      return result;
    },
    documents,
  };
  return db;
}

async function withApi({ db = createMemoryDb(), uid = "customer-a", verified = true, now = () => Date.UTC(2026, 11, 27, 12) } = {}, run) {
  const app = express();
  app.use(express.json());
  app.use("/api", createCustomerSettingsRouter({
    requireFirebaseAuth(req, res, next) {
      if (req.headers.authorization !== "Bearer valid-test-token") {
        return res.status(401).json({ error: "Authentication is required." });
      }
      req.firebaseUser = { uid, email: uid + "@example.test", email_verified: verified };
      return next();
    },
    getDb: () => db,
    serverTimestamp: () => "SERVER_TIMESTAMP",
    now,
  }));
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await run("http://127.0.0.1:" + server.address().port, db);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

const authHeaders = { Authorization: "Bearer valid-test-token" };

test("profile endpoint returns only the authenticated account profile", async () => {
  const db = createMemoryDb({
    "users/customer-a": {
      uid: "customer-a", fullName: "Customer A", phone: "08012345678",
      email: "private@example.test", role: "customer", emailVerified: false,
      createdAt: "2026-12-27T08:00:00.000Z", kycStatus: "pending",
    },
    "users/customer-b": { uid: "customer-b", fullName: "Other User", role: "admin" },
  });
  await withApi({ db }, async (base) => {
    const response = await fetch(base + "/api/profile", { headers: authHeaders });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body.profile, {
      fullName: "Customer A",
      phone: "08012345678",
      email: "customer-a@example.test",
      emailVerified: true,
      createdAt: "2026-12-27T08:00:00.000Z",
      kycStatus: "not_verified",
      accountId: "customer-a",
    });
    assert.equal(JSON.stringify(body).includes("customer-b"), false);
  });
});

test("profile updates accept only name and phone and preserve trusted account fields", async () => {
  const db = createMemoryDb({
    "users/customer-a": {
      uid: "customer-a", fullName: "Old Name", phone: "08012345678",
      email: "customer-a@example.test", role: "customer", kycStatus: "not_verified",
    },
  });
  await withApi({ db }, async (base) => {
    const response = await fetch(base + "/api/profile", {
      method: "PATCH",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ fullName: "  New   Name ", phone: "08123456789" }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).profile, { fullName: "New Name", phone: "08123456789" });
    const stored = db.documents.get("users/customer-a");
    assert.equal(stored.fullName, "New Name");
    assert.equal(stored.phone, "08123456789");
    assert.equal(stored.role, "customer");
    assert.equal(stored.email, "customer-a@example.test");
    assert.equal(stored.kycStatus, "not_verified");
  });
});

test("profile endpoint rejects untrusted fields and malformed Nigerian phone numbers", async () => {
  const db = createMemoryDb({ "users/customer-a": { uid: "customer-a", role: "customer", fullName: "Customer A" } });
  await withApi({ db }, async (base) => {
    const roleAttempt = await fetch(base + "/api/profile", {
      method: "PATCH", headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ role: "admin" }),
    });
    assert.equal(roleAttempt.status, 400);
    const phoneAttempt = await fetch(base + "/api/profile", {
      method: "PATCH", headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ phone: "12345" }),
    });
    assert.equal(phoneAttempt.status, 400);
    assert.equal(db.documents.get("users/customer-a").role, "customer");
  });
});

test("referral code is generated once, owner-bound, and explicitly inactive until rewards launch", async () => {
  const db = createMemoryDb();
  await withApi({ db }, async (base) => {
    const first = await fetch(base + "/api/referrals/me", { method: "POST", headers: authHeaders });
    const second = await fetch(base + "/api/referrals/me", { method: "POST", headers: authHeaders });
    assert.equal(first.status, 200);
    const firstReferral = (await first.json()).referral;
    const secondReferral = (await second.json()).referral;
    assert.match(firstReferral.code, /^KIZZ[A-F0-9]{6}$/);
    assert.equal(firstReferral.code, secondReferral.code);
    assert.equal(firstReferral.status, "inactive");
    assert.equal(firstReferral.rewardsActive, false);
    assert.equal(firstReferral.referralCount, 0);
    assert.equal(firstReferral.earnedMinor, 0);
    assert.equal(db.documents.get("customerReferralCodeOwners/" + firstReferral.code).ownerUid, "customer-a");
  });
});

test("reading referral summary does not create a referral code", async () => {
  const db = createMemoryDb();
  await withApi({ db }, async (base) => {
    const response = await fetch(base + "/api/referrals/me", { headers: authHeaders });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.referral.code, null);
    assert.equal(db.documents.size, 0);
  });
});

test("feedback is stored against the authenticated UID and never accepts a client-selected owner", async () => {
  const db = createMemoryDb();
  await withApi({ db }, async (base) => {
    const response = await fetch(base + "/api/customer-feedback", {
      method: "POST", headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ uid: "customer-b", category: "suggestion", message: "Please add a transaction export option." }),
    });
    assert.equal(response.status, 201);
    assert.deepEqual(await response.json(), { submitted: true, remainingToday: 2 });
    const saved = [...db.documents.entries()].find(([key]) => key.startsWith("customerFeedback/"))[1];
    assert.equal(saved.ownerUid, "customer-a");
    assert.equal(saved.category, "suggestion");
    assert.equal(saved.status, "new");
    assert.equal("uid" in saved, false);
  });
});

test("feedback validates content and enforces a persistent per-account daily quota", async () => {
  const db = createMemoryDb();
  await withApi({ db }, async (base) => {
    const send = (message) => fetch(base + "/api/customer-feedback", {
      method: "POST", headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ category: "bug", message }),
    });
    assert.equal((await send("too short")).status, 400);
    assert.equal((await send("A valid feedback item one.")).status, 201);
    assert.equal((await send("A valid feedback item two.")).status, 201);
    assert.equal((await send("A valid feedback item three.")).status, 201);
    const limited = await send("A valid feedback item four.");
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get("retry-after")) > 0);
    const saved = [...db.documents.keys()].filter((key) => key.startsWith("customerFeedback/"));
    assert.equal(saved.length, 3);
  });
});

test("settings endpoints require Firebase authentication", async () => {
  await withApi({}, async (base) => {
    const response = await fetch(base + "/api/profile");
    assert.equal(response.status, 401);
  });
});

test("unmatched API routes are not intercepted by settings authentication middleware", async () => {
  await withApi({}, async (base) => {
    const response = await fetch(base + "/api/catalogue/public");
    assert.equal(response.status, 404);
  });
});

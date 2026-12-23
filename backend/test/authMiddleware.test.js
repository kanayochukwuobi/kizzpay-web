import test from "node:test";
import assert from "node:assert/strict";
import { createAuthMiddleware } from "../src/authMiddleware.js";

function createResponse() {
  return {
    statusCode: 200,
    body: undefined,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(value) {
      this.body = value;
      return this;
    },
  };
}

async function invoke(handler, { authorization, uid = "customer-uid" } = {}) {
  const req = {
    headers: authorization ? { authorization } : {},
    firebaseUser: { uid, email: uid === "admin-uid" ? "owner@example.test" : "customer@example.test", email_verified: true },
  };
  const res = createResponse();
  let nextCalled = false;
  await handler(req, res, () => {
    nextCalled = true;
  });
  return { req, res, nextCalled };
}

function createHarness(overrides = {}) {
  const dependencies = {
    initializeAdmin() {},
    async verifyIdToken(token) {
      if (token !== "valid-token") throw new Error("invalid token");
      return { uid: token === "owner-token" ? "admin-uid" : "customer-uid", email: token === "owner-token" ? "owner@example.test" : "customer@example.test", email_verified: true };
    },
    async getUserProfile(uid) {
      return {
        exists: uid === "admin-uid" || uid === "customer-uid",
        data: () => ({ role: uid === "admin-uid" ? "admin" : "customer" }),
      };
    },
    ...overrides,
  };
  return createAuthMiddleware(dependencies);
}

test("rejects requests without a bearer token", async () => {
  const middleware = createHarness();
  const { res, nextCalled } = await invoke(middleware.requireFirebaseAuth);
  assert.equal(res.statusCode, 401);
  assert.deepEqual(res.body, { error: "Authentication is required." });
  assert.equal(nextCalled, false);
});

test("rejects an invalid Firebase ID token", async () => {
  const middleware = createHarness();
  const { res, nextCalled } = await invoke(middleware.requireFirebaseAuth, {
    authorization: "Bearer invalid-token",
  });
  assert.equal(res.statusCode, 401);
  assert.match(res.body.error, /session is invalid or has expired/i);
  assert.equal(nextCalled, false);
});

test("rejects a valid token when the email is not verified", async () => {
  const middleware = createHarness({
    async verifyIdToken() {
      return { uid: "customer-uid", email_verified: false };
    },
  });
  const { res, nextCalled } = await invoke(middleware.requireFirebaseAuth, {
    authorization: "Bearer valid-token",
  });
  assert.equal(res.statusCode, 403);
  assert.deepEqual(res.body, { error: "Please verify your email address first." });
  assert.equal(nextCalled, false);
});

test("allows a verified Firebase user through authentication", async () => {
  const middleware = createHarness();
  const { req, res, nextCalled } = await invoke(middleware.requireFirebaseAuth, {
    authorization: "Bearer valid-token",
  });
  assert.equal(res.statusCode, 200);
  assert.equal(req.firebaseUser.uid, "customer-uid");
  assert.equal(nextCalled, true);
});

test("rejects a user with no Firestore profile from admin access", async () => {
  const middleware = createHarness({
    async getUserProfile() {
      return { exists: false, data: () => undefined };
    },
  });
  const { res, nextCalled } = await invoke(middleware.requireAdmin);
  assert.equal(res.statusCode, 403);
  assert.deepEqual(res.body, { error: "Administrator access is required." });
  assert.equal(nextCalled, false);
});

test("rejects a customer role from admin access", async () => {
  const middleware = createHarness();
  const { res, nextCalled } = await invoke(middleware.requireAdmin);
  assert.equal(res.statusCode, 403);
  assert.deepEqual(res.body, { error: "Administrator access is required." });
  assert.equal(nextCalled, false);
});

test("allows an administrator role through admin authorization", async () => {
  const middleware = createHarness();
  const { req, res, nextCalled } = await invoke(middleware.requireAdmin, {
    uid: "admin-uid",
  });
  assert.equal(res.statusCode, 200);
  assert.equal(req.firebaseUserProfile.role, "admin");
  assert.equal(nextCalled, true);
});

test("returns a safe service error when Firebase Admin cannot initialize", async () => {
  const middleware = createHarness({
    initializeAdmin() {
      throw new Error("private configuration detail");
    },
  });
  const { res, nextCalled } = await invoke(middleware.requireFirebaseAuth, {
    authorization: "Bearer valid-token",
  });
  assert.equal(res.statusCode, 503);
  assert.deepEqual(res.body, {
    error: "Secure authentication is not configured correctly.",
  });
  assert.equal(nextCalled, false);
});

test("returns a safe service error when the admin profile lookup fails", async () => {
  const middleware = createHarness({
    async getUserProfile() {
      throw new Error("private database detail");
    },
  });
  const { res, nextCalled } = await invoke(middleware.requireAdmin);
  assert.equal(res.statusCode, 503);
  assert.deepEqual(res.body, {
    error: "Administrator permissions could not be verified.",
  });
  assert.equal(nextCalled, false);
});

test("only the configured Firebase UID receives super-admin access", async () => {
  const middleware = createHarness({ superAdminUid: "admin-uid", superAdminEmail: "owner@example.test" });
  const allowed = await invoke(middleware.requireSuperAdmin, { uid: "admin-uid" });
  assert.equal(allowed.res.statusCode, 200);
  assert.equal(allowed.req.firebaseUserProfile.role, "admin");
  assert.equal(allowed.nextCalled, true);

  const denied = await invoke(middleware.requireSuperAdmin, { uid: "customer-uid" });
  assert.equal(denied.res.statusCode, 403);
  assert.equal(denied.nextCalled, false);
});

test("rejects the configured owner UID when the verified email does not match", async () => {
  const middleware = createHarness({ superAdminUid: "admin-uid", superAdminEmail: "owner@example.test" });
  const { res, nextCalled } = await invoke(middleware.requireSuperAdmin, { uid: "admin-uid" });
  res.statusCode = 200;
  // The middleware must compare the signed Firebase email claim, not profile input.
  const mismatchMiddleware = createAuthMiddleware({
    initializeAdmin() {},
    async verifyIdToken() { return { uid: "admin-uid", email: "different@example.test", email_verified: true }; },
    async getUserProfile() { return { exists: true, data: () => ({ role: "admin" }) }; },
    superAdminUid: "admin-uid",
    superAdminEmail: "owner@example.test",
  });
  const mismatch = await invoke(mismatchMiddleware.requireSuperAdmin, { uid: "admin-uid" });
  assert.equal(mismatch.res.statusCode, 403);
  assert.equal(mismatch.nextCalled, false);
});

test("super-admin access fails closed when no owner UID is configured", async () => {
  const middleware = createHarness({ superAdminUid: "", superAdminEmail: "" });
  const { res, nextCalled } = await invoke(middleware.requireSuperAdmin, { uid: "admin-uid" });
  assert.equal(res.statusCode, 403);
  assert.equal(nextCalled, false);
});


test("super-admin UID configuration ignores accidental surrounding whitespace", async () => {
  const middleware = createHarness({ superAdminUid: "  admin-uid  ", superAdminEmail: " OWNER@example.test " });
  const { req, res, nextCalled } = await invoke(middleware.requireSuperAdmin, { uid: "admin-uid" });
  assert.equal(res.statusCode, 200);
  assert.equal(nextCalled, true);
});

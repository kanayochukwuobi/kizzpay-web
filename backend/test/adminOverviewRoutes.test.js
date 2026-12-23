import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { createAdminOverviewRouter } from "../src/adminOverviewRoutes.js";

async function withApi({
  countDocuments,
  auth = (req, _res, next) => { req.firebaseUser = { uid: "ordinary-admin", email: "admin@example.com", email_verified: true }; next(); },
  admin = (req, _res, next) => { req.firebaseUserProfile = { role: "admin" }; next(); },
  superAdminUid,
  superAdminEmail,
}, run) {
  const app = express();
  app.use("/api", createAdminOverviewRouter({ countDocuments, requireFirebaseAuth: auth, requireAdmin: admin, superAdminUid, superAdminEmail }));
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try { await run("http://127.0.0.1:" + server.address().port); }
  finally { await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
}

test("admin overview uses aggregate counts rather than reading full collections", async () => {
  const calls = [];
  await withApi({ countDocuments: async (...args) => {
    calls.push(args);
    if (args[0] === "serviceCatalog") return args.length === 1 ? 12 : 8;
    return args.length === 1 ? 20 : 5;
  } }, async (base) => {
    const response = await fetch(base + "/api/admin/overview");
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { services: 12, activeServices: 8, promotions: 20, activePromotions: 5, isSuperAdmin: false });
    assert.deepEqual(calls, [
      ["serviceCatalog"], ["serviceCatalog", [["status", "==", "active"]]],
      ["promotions"], ["promotions", [["active", "==", true]]],
    ]);
    assert.equal(response.headers.get("cache-control"), "no-store");
  });
});

test("admin overview requires both authentication and administrator authorization", async () => {
  await withApi({
    countDocuments: async () => 0,
    auth: (_req, res) => res.status(401).json({ error: "Unauthorized" }),
  }, async (base) => assert.equal((await fetch(base + "/api/admin/overview")).status, 401));
  await withApi({
    countDocuments: async () => 0,
    admin: (_req, res) => res.status(403).json({ error: "Forbidden" }),
  }, async (base) => assert.equal((await fetch(base + "/api/admin/overview")).status, 403));
});

test("admin overview reports a controlled error when aggregate counts fail", async () => {
  await withApi({ countDocuments: async () => { throw new Error("Firestore unavailable"); } }, async (base) => {
    const response = await fetch(base + "/api/admin/overview");
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: "Overview data is temporarily unavailable." });
  });
});

test("admin overview exposes super-admin navigation capability only for the configured verified UID and email", async () => {
  const countDocuments = async () => 0;
  await withApi({
    countDocuments,
    superAdminUid: "owner-uid",
    superAdminEmail: "owner@example.com",
    auth: (req, _res, next) => {
      req.firebaseUser = { uid: "owner-uid", email: "OWNER@example.com", email_verified: true };
      next();
    },
    admin: (req, _res, next) => { req.firebaseUserProfile = { role: "admin" }; next(); },
  }, async (base) => {
    const response = await fetch(base + "/api/admin/overview");
    assert.equal(response.status, 200);
    assert.equal((await response.json()).isSuperAdmin, true);
  });

  await withApi({
    countDocuments,
    superAdminUid: "owner-uid",
    superAdminEmail: "owner@example.com",
    auth: (req, _res, next) => {
      req.firebaseUser = { uid: "different-uid", email: "owner@example.com", email_verified: true };
      next();
    },
  }, async (base) => {
    const response = await fetch(base + "/api/admin/overview");
    assert.equal((await response.json()).isSuperAdmin, false);
  });

  await withApi({
    countDocuments,
    superAdminUid: "owner-uid",
    superAdminEmail: "owner@example.com",
    auth: (req, _res, next) => {
      req.firebaseUser = { uid: "owner-uid", email: "owner@example.com", email_verified: false };
      next();
    },
  }, async (base) => {
    const response = await fetch(base + "/api/admin/overview");
    assert.equal((await response.json()).isSuperAdmin, false);
  });
});

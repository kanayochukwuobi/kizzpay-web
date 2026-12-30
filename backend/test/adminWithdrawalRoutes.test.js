import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { createAdminWithdrawalRouter } from "../src/payments/adminWithdrawalRoutes.js";
import { createAdminAuditRecorder } from "../src/adminAuditRecorder.js";

async function withApi({ authenticated = true, admin = true, owner = true, authAgeSeconds = 60, service } = {}, run) {
  const app = express();
  const legacyAuditEvents = [];
  app.use(express.json());
  app.use("/api", createAdminAuditRecorder({
    writeEvent: async event => { legacyAuditEvents.push(event); },
    retryDelay: async () => {},
  }));
  app.use("/api", createAdminWithdrawalRouter({
    requireFirebaseAuth(req, res, next) {
      if (!authenticated || req.headers.authorization !== "Bearer valid-token") {
        return res.status(401).json({ error: "Authentication is required." });
      }
      req.firebaseUser = {
        uid: owner ? "owner-uid" : "admin-uid",
        email: owner ? "owner@example.com" : "admin@example.com",
        email_verified: true,
        auth_time: Math.floor(Date.now() / 1000) - authAgeSeconds,
      };
      return next();
    },
    requireAdmin(req, res, next) {
      if (!admin) return res.status(403).json({ error: "Administrator access is required." });
      req.firebaseUserProfile = { role: "admin" };
      return next();
    },
    requireSuperAdmin(_req, res, next) {
      if (!owner) return res.status(403).json({ error: "Super administrator access is required." });
      return next();
    },
    recordReadAccess: async () => {},
    superAdminUid: "owner-uid",
    superAdminEmail: "owner@example.com",
    withdrawalService: service || {
      async listAdminWithdrawals(input) {
        return { withdrawals: [], nextCursor: null, input };
      },
      async approveHighValueWithdrawal(input) {
        return { status: "successful", request: { id: input.requestId } };
      },
    },
  }));
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await run("http://127.0.0.1:" + server.address().port, legacyAuditEvents);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

test("withdrawal register requires an authenticated administrator", async () => {
  await withApi({ authenticated: false }, async (base) => {
    const response = await fetch(base + "/api/admin/withdrawals");
    assert.equal(response.status, 401);
  });
  await withApi({ admin: false }, async (base) => {
    const response = await fetch(base + "/api/admin/withdrawals", {
      headers: { Authorization: "Bearer valid-token" },
    });
    assert.equal(response.status, 403);
  });
  await withApi({ owner: false }, async (base) => {
    const response = await fetch(base + "/api/admin/withdrawals", {
      headers: { Authorization: "Bearer valid-token" },
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).canApproveHighValue, false);
  });
});

test("owner can read a bounded page from the withdrawal register", async () => {
  let received;
  await withApi({
    service: {
      async listAdminWithdrawals(input) {
        received = input;
        return { withdrawals: [{ id: "a".repeat(64), status: "successful" }], nextCursor: "b".repeat(64) };
      },
      async approveHighValueWithdrawal() { throw new Error("unused"); },
    },
  }, async (base) => {
    const response = await fetch(base + "/api/admin/withdrawals?limit=25&cursor=" + "c".repeat(64), {
      headers: { Authorization: "Bearer valid-token" },
    });
    assert.equal(response.status, 200);
    assert.deepEqual(received, { limit: 25, cursor: "c".repeat(64) });
    const body = await response.json();
    assert.equal(body.withdrawals[0].status, "successful");
    assert.equal(body.nextCursor, "b".repeat(64));
  });
});

test("register rejects an invalid pagination cursor", async () => {
  await withApi({}, async (base) => {
    const response = await fetch(base + "/api/admin/withdrawals?cursor=not-a-document-id", {
      headers: { Authorization: "Bearer valid-token" },
    });
    assert.equal(response.status, 400);
  });
});

test("high-value approval requires a recently re-authenticated owner session", async () => {
  await withApi({ authAgeSeconds: 601 }, async (base) => {
    const response = await fetch(base + "/api/admin/withdrawals/" + "a".repeat(64) + "/approve", {
      method: "POST",
      headers: { Authorization: "Bearer valid-token", "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(response.status, 403);
    assert.equal((await response.json()).code, "WITHDRAWAL_OWNER_REAUTH_REQUIRED");
  });
});

test("owner approval sends authenticated operator and critical confirmation to service", async () => {
  let received;
  await withApi({
    service: {
      async listAdminWithdrawals() { return { withdrawals: [], nextCursor: null }; },
      async approveHighValueWithdrawal(input) {
        received = input;
        return { status: "pending", message: "Transfer queued in Test Mode." };
      },
    },
  }, async (base, legacyAuditEvents) => {
    const id = "d".repeat(64);
    const response = await fetch(base + "/api/admin/withdrawals/" + id + "/approve", {
      method: "POST",
      headers: { Authorization: "Bearer valid-token", "Content-Type": "application/json" },
      body: JSON.stringify({ criticalConfirmation: "kizzpay_wd_" + "e".repeat(32) }),
    });
    assert.equal(response.status, 202);
    assert.equal(received.requestId, id);
    assert.equal(received.operatorUid, "owner-uid");
    assert.equal(received.criticalConfirmation, "kizzpay_wd_" + "e".repeat(32));
    assert.equal(legacyAuditEvents.length, 0);
  });
});

import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { createAdminAuditRecorder } from "../src/adminAuditRecorder.js";

async function withApi({ writeEvent, clock = () => 1_800_000_000_000, maxWriteAttempts = 3, retryDelay = async () => {} }, run) {
  const app = express();
  app.use(express.json());
  app.use("/api", createAdminAuditRecorder({
    writeEvent: writeEvent || (async () => {}),
    hashSecret: "admin-audit-test-secret-with-more-than-32-bytes",
    clock,
    maxWriteAttempts,
    retryDelay,
  }));
  app.post("/api/admin/promotions/:promotionId", (req, res) => {
    req.firebaseUser = { uid: "trusted-admin-uid" };
    res.status(200).json({ ok: true });
  });
  app.patch("/api/admin/platform/features", (req, res) => {
    req.firebaseUser = { uid: "trusted-admin-uid" };
    res.status(200).json({ ok: true });
  });
  app.patch("/api/admin/data-plans/:planId/status", (req, res) => {
    req.firebaseUser = { uid: "trusted-admin-uid" };
    res.status(200).json({ ok: true });
  });
  app.post("/api/admin/generated", (req, res) => {
    req.firebaseUser = { uid: "trusted-admin-uid" };
    req.adminAuditResourceId = "created-789";
    res.status(201).json({ ok: true });
  });
  app.post("/api/admin/unauthenticated", (req, res) => res.status(200).json({ ok: true }));
  app.post("/api/admin/fail", (req, res) => {
    req.firebaseUser = { uid: "trusted-admin-uid" };
    res.status(400).json({ error: "invalid" });
  });
  app.post("/api/admin/fail-server", (req, res) => {
    req.firebaseUser = { uid: "trusted-admin-uid" };
    res.status(500).json({ error: "internal" });
  });
  app.post("/api/admin/paystack-transfer-approvals/:requestId/:operation", (req, res) => {
    req.firebaseUser = { uid: "trusted-admin-uid" };
    const requestedStatus = Number(req.query.status);
    const status = [202, 400, 409, 500, 503].includes(requestedStatus) ? requestedStatus : 200;
    res.status(status).json({ ok: true });
  });
  app.post("/api/admin/withdrawals/:requestId/approve", (req, res) => {
    req.firebaseUser = { uid: "trusted-admin-uid" };
    const requestedStatus = Number(req.query.status);
    const status = [202, 400, 409, 500, 503].includes(requestedStatus) ? requestedStatus : 200;
    res.status(status).json({ ok: true });
  });
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try { await run("http://127.0.0.1:" + server.address().port); }
  finally { await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
}

test("records successful admin mutations with actor, resource and safe changed-field names", async () => {
  const events = [];
  await withApi({ writeEvent: async (event) => events.push(event) }, async (base) => {
    const response = await fetch(base + "/api/admin/promotions/promo-123?ignored=yes", {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": "audit-test" },
      body: JSON.stringify({ title: "Weekend offer", active: true, password: "never-log-this", paymentSecret: "never-log-this-either" }),
    });
    assert.equal(response.status, 200);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(events.length, 1);
    assert.equal(events[0].category, "admin_audit");
    assert.equal(events[0].action, "admin_resource_created");
    assert.equal(events[0].actorUid, "trusted-admin-uid");
    assert.equal(events[0].resourceType, "promotions");
    assert.equal(events[0].resourceId, "promo-123");
    assert.deepEqual(events[0].changedFields, ["active", "title"]);
    assert.equal(events[0].ipHash.length, 64);
    assert.equal(JSON.stringify(events[0]).includes("never-log-this"), false);
    assert.equal(events[0].path, "/api/admin/promotions/promo-123");
  });
});

test("records rejected authenticated mutations without recording unauthenticated mutations", async () => {
  const events = [];
  await withApi({ writeEvent: async (event) => events.push(event) }, async (base) => {
    await fetch(base + "/api/admin/fail", { method: "POST" });
    await fetch(base + "/api/admin/unauthenticated", { method: "POST" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(events.length, 1);
    assert.equal(events[0].action, "admin_resource_mutation_failed");
    assert.equal(events[0].attemptedAction, "admin_resource_created");
    assert.equal(events[0].outcome, "rejected");
    assert.equal(events[0].statusCode, 400);
    assert.equal(events[0].actorUid, "trusted-admin-uid");
  });
});

test("records update actions with safe changed-field names", async () => {
  const events = [];
  await withApi({
    writeEvent: async (event) => events.push(event),
    clock: () => 1_800_000_000_000,
  }, async (base) => {
    const response = await fetch(base + "/api/admin/platform/features", {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ walletAvailable: false }),
    });
    assert.equal(response.status, 200);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(events[0].action, "admin_resource_updated");
    assert.deepEqual(events[0].changedFields, ["walletAvailable"]);
  });
});

test("keeps the affected resource ID when an admin route has an action suffix", async () => {
  const events = [];
  await withApi({ writeEvent: async (event) => events.push(event) }, async (base) => {
    const response = await fetch(base + "/api/admin/data-plans/plan-456/status", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "disabled" }),
    });
    assert.equal(response.status, 200);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(events.length, 1);
    assert.equal(events[0].resourceType, "data-plans");
    assert.equal(events[0].resourceId, "plan-456");
    assert.deepEqual(events[0].changedFields, ["status"]);
  });
});

test("records distinct admin mutations without silently dropping them at an audit-only cap", async () => {
  const events = [];
  await withApi({ writeEvent: async (event) => events.push(event) }, async (base) => {
    const first = await fetch(base + "/api/admin/promotions/first", { method: "POST" });
    const second = await fetch(base + "/api/admin/promotions/second", { method: "POST" });
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(events.length, 2);
    assert.deepEqual(events.map((event) => event.resourceId).sort(), ["first", "second"]);
  });
});


test("records generated resource IDs supplied by successful create handlers", async () => {
  const events = [];
  await withApi({ writeEvent: async (event) => events.push(event) }, async (base) => {
    const response = await fetch(base + "/api/admin/generated", { method: "POST" });
    assert.equal(response.status, 201);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(events.length, 1);
    assert.equal(events[0].resourceType, "generated");
    assert.equal(events[0].resourceId, "created-789");
  });
});


test("retries transient audit persistence failures with the same event identity", async () => {
  const events = [];
  const attemptedIds = [];
  let attempts = 0;
  await withApi({
    maxWriteAttempts: 3,
    retryDelay: async () => {},
    writeEvent: async (event) => {
      attempts += 1;
      attemptedIds.push(event.eventId);
      if (attempts < 3) throw Object.assign(new Error("temporary write failure"), { code: "unavailable" });
      events.push(event);
    },
  }, async (base) => {
    const response = await fetch(base + "/api/admin/promotions/retry-test", { method: "POST" });
    assert.equal(response.status, 200);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(attempts, 3);
    assert.equal(events.length, 1);
    assert.match(events[0].eventId, /^[0-9a-f-]{36}$/i);
    assert.equal(new Set(attemptedIds).size, 1);
    assert.equal(attemptedIds[0], events[0].eventId);
  });
});


test("classifies authenticated server-side admin mutation failures as errors", async () => {
  const events = [];
  await withApi({ writeEvent: async (event) => events.push(event) }, async (base) => {
    const response = await fetch(base + "/api/admin/fail-server", { method: "POST" });
    assert.equal(response.status, 500);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(events.length, 1);
    assert.equal(events[0].action, "admin_resource_mutation_failed");
    assert.equal(events[0].outcome, "error");
    assert.equal(events[0].severity, "error");
    assert.equal(events[0].statusCode, 500);
  });
});

test("records Paystack verify, resend and finalize POSTs as command attempts, not resource creates", async () => {
  const events = [];
  const requestId = "e".repeat(64);
  const commandCases = [
    ["verify", 200, "paystack_transfer_verify"],
    ["resend-otp", 200, "paystack_transfer_otp_resend"],
    ["finalize", 202, "paystack_transfer_otp_finalize"],
  ];
  await withApi({ writeEvent: async (event) => events.push(event) }, async (base) => {
    for (const [command, status] of commandCases) {
      const response = await fetch(
        base + "/api/admin/paystack-transfer-approvals/" + requestId + "/" + command + "?status=" + status,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            otp: "123456",
            paymentReference: "must-not-be-logged",
            providerPayload: "must-not-be-logged",
          }),
        },
      );
      assert.equal(response.status, status);
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(events.length, 3);
    for (let index = 0; index < commandCases.length; index += 1) {
      const [, status, attemptedAction] = commandCases[index];
      assert.equal(events[index].action, "admin_command_accepted");
      assert.equal(events[index].attemptedAction, attemptedAction);
      assert.equal(events[index].outcome, "accepted");
      assert.equal(events[index].statusCode, status);
      assert.equal(events[index].resourceType, "paystack-transfer-approvals");
      assert.equal(events[index].resourceId, requestId);
      assert.deepEqual(events[index].changedFields, []);
      assert.equal(JSON.stringify(events[index]).includes("123456"), false);
      assert.equal(JSON.stringify(events[index]).includes("must-not-be-logged"), false);
    }
  });
});

test("records rejected and errored withdrawal commands without calling them resource creation", async () => {
  const events = [];
  const requestId = "f".repeat(64);
  await withApi({ writeEvent: async (event) => events.push(event) }, async (base) => {
    const rejected = await fetch(
      base + "/api/admin/withdrawals/" + requestId + "/approve?status=409",
      { method: "POST" },
    );
    const failed = await fetch(
      base + "/api/admin/paystack-transfer-approvals/" + requestId + "/verify?status=503",
      { method: "POST" },
    );
    assert.equal(rejected.status, 409);
    assert.equal(failed.status, 503);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(events.length, 2);
    assert.equal(events[0].action, "admin_command_rejected");
    assert.equal(events[0].attemptedAction, "withdrawal_owner_approval");
    assert.equal(events[0].outcome, "rejected");
    assert.equal(events[1].action, "admin_command_error");
    assert.equal(events[1].attemptedAction, "paystack_transfer_verify");
    assert.equal(events[1].outcome, "error");
  });
});


import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { createPaystackTransferApprovalRouter } from "../src/payments/paystackTransferApprovalRoutes.js";

async function withApi({ authenticated = true, superAdmin = true, service } = {}, run) {
  const calls = [];
  const app = express();
  app.use(express.json());
  app.use("/api", createPaystackTransferApprovalRouter({
    requireFirebaseAuth(req, res, next) {
      if (!authenticated || req.headers.authorization !== "Bearer valid-owner-token") {
        return res.status(401).json({ error: "Authentication is required." });
      }
      req.firebaseUser = { uid: "configured-owner-uid" };
      return next();
    },
    requireSuperAdmin(_req, res, next) {
      if (!superAdmin) return res.status(403).json({ error: "Super administrator access is required." });
      return next();
    },
    recordReadAccess: async () => {},
    withdrawalService: service || {
      async listPaystackTransferApprovals() {
        calls.push({ method: "list" });
        return [{ id: "a".repeat(64), status: "pending" }];
      },
      async verifyPaystackTransferApproval(input) {
        calls.push({ method: "verify", input });
        return { status: "pending", message: "Pending." };
      },
      async resendPaystackTransferOtp(input) {
        calls.push({ method: "resend", input });
        return { status: "pending", message: "Resent." };
      },
      async finalizePaystackTransferOtp(input) {
        calls.push({ method: "finalize", input });
        return { status: "successful", message: "Completed." };
      },
    },
  }));
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await run("http://127.0.0.1:" + server.address().port, calls);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

test("transfer approval queue requires authenticated super-admin access", async () => {
  await withApi({ authenticated: false }, async (base) => {
    const response = await fetch(base + "/api/admin/paystack-transfer-approvals");
    assert.equal(response.status, 401);
  });
  await withApi({ superAdmin: false }, async (base) => {
    const response = await fetch(base + "/api/admin/paystack-transfer-approvals", {
      headers: { Authorization: "Bearer valid-owner-token" },
    });
    assert.equal(response.status, 403);
  });
});

test("returns pending approval summaries only after super-admin authorization", async () => {
  await withApi({}, async (base, calls) => {
    const response = await fetch(base + "/api/admin/paystack-transfer-approvals", {
      headers: { Authorization: "Bearer valid-owner-token" },
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).approvals.length, 1);
    assert.equal(calls.some((call) => call.method === "list"), true);
  });
});

test("finalize route validates OTP and obtains operator UID only from verified auth", async () => {
  const id = "b".repeat(64);
  let received;
  const service = {
    async listPaystackTransferApprovals() { return []; },
    async verifyPaystackTransferApproval() { return { status: "pending", message: "Pending." }; },
    async resendPaystackTransferOtp() { return { status: "pending", message: "Resent." }; },
    async finalizePaystackTransferOtp(input) {
      received = input;
      return { status: "successful", message: "Completed." };
    },
  };
  await withApi({ service }, async (base) => {
    const malformed = await fetch(base + "/api/admin/paystack-transfer-approvals/" + id + "/finalize", {
      method: "POST",
      headers: {
        Authorization: "Bearer valid-owner-token",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ otp: "12345", operatorUid: "attacker" }),
    });
    assert.equal(malformed.status, 400);

    const response = await fetch(base + "/api/admin/paystack-transfer-approvals/" + id + "/finalize", {
      method: "POST",
      headers: {
        Authorization: "Bearer valid-owner-token",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ otp: "123456", operatorUid: "attacker", ownerUid: "attacker" }),
    });
    assert.equal(response.status, 200);
    assert.equal(received.otp, "123456");
    assert.equal(received.operatorUid, "configured-owner-uid");
    assert.equal(Object.hasOwn(received, "ownerUid"), false);
  });
});

test("resend and verify endpoints pass only the selected withdrawal ID", async () => {
  const id = "c".repeat(64);
  await withApi({}, async (base, calls) => {
    const headers = { Authorization: "Bearer valid-owner-token" };
    const resend = await fetch(base + "/api/admin/paystack-transfer-approvals/" + id + "/resend-otp", {
      method: "POST", headers,
    });
    const verify = await fetch(base + "/api/admin/paystack-transfer-approvals/" + id + "/verify", {
      method: "POST", headers,
    });
    assert.equal(resend.status, 200);
    assert.equal(verify.status, 200);
    assert.deepEqual(calls.filter((call) => call.method !== "list").map((call) => call.input), [
      { requestId: id, operatorUid: "configured-owner-uid" }, { requestId: id },
    ]);
  });
});


test("an expired OTP finalization lease requires status verification before another code", async () => {
  const id = "d".repeat(64);
  const service = {
    async listPaystackTransferApprovals() { return []; },
    async verifyPaystackTransferApproval() { return { status: "pending", message: "Checked." }; },
    async resendPaystackTransferOtp() { return { status: "pending", message: "Resent." }; },
    async finalizePaystackTransferOtp() {
      const error = new Error("The previous OTP approval lease expired. Verify the existing transfer status before submitting another OTP.");
      error.code = "OTP_APPROVAL_RECONCILIATION_REQUIRED";
      throw error;
    },
  };
  await withApi({ service }, async (base, calls) => {
    const response = await fetch(base + "/api/admin/paystack-transfer-approvals/" + id + "/finalize", {
      method: "POST",
      headers: {
        Authorization: "Bearer valid-owner-token",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ otp: "123456" }),
    });
    const body = await response.json();
    assert.equal(response.status, 409);
    assert.equal(body.code, "OTP_APPROVAL_RECONCILIATION_REQUIRED");
    assert.match(body.error, /verify the existing transfer status/i);
    assert.equal(calls.length, 0);
  });
});

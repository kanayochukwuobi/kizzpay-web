import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { createWithdrawalRouter } from "../src/payments/withdrawalRoutes.js";

async function withApi({ authenticated = true, service } = {}, run) {
  const app = express();
  app.use(express.json());
  app.use("/api/withdrawals", createWithdrawalRouter({
    requireFirebaseAuth(req, res, next) {
      if (!authenticated || req.headers.authorization !== "Bearer valid-test-token") {
        return res.status(401).json({ error: "Authentication is required." });
      }
      req.firebaseUser = { uid: "uid-from-verified-token" };
      return next();
    },
    verifyTransactionPin: async ({ pin }) => {
      if (pin !== "4826") {
        throw Object.assign(new Error("The transaction PIN is incorrect."), { code: "TRANSACTION_PIN_INVALID" });
      }
      return true;
    },
    withdrawalService: service || {
      async createTestBeneficiary({ ownerUid }) {
        return { reused: false, beneficiary: { id: "a".repeat(64), ownerUid } };
      },
      async listBeneficiaries({ ownerUid }) { return [{ ownerUid }]; },
      async createRequest(input) {
        return {
          status: "successful",
          message: "Test transfer completed.",
          request: { id: "b".repeat(64), ownerUid: input.ownerUid },
        };
      },
      async listRequests({ ownerUid }) { return [{ ownerUid }]; },
      async verifyRequest({ ownerUid, requestId }) {
        return { status: "pending", message: "Pending.", request: { id: requestId, ownerUid } };
      },
    },
  }));
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await run("http://127.0.0.1:" + server.address().port);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

test("withdrawal APIs require verified Firebase authentication", async () => {
  await withApi({ authenticated: false }, async (base) => {
    const response = await fetch(base + "/api/withdrawals/beneficiaries");
    assert.equal(response.status, 401);
  });
});

test("creates only a Test Mode beneficiary through the authenticated route", async () => {
  let ownerUid;
  await withApi({
    service: {
      async createTestBeneficiary(input) {
        ownerUid = input.ownerUid;
        return { reused: false, beneficiary: { id: "a".repeat(64), accountNumberLast4: "0001" } };
      },
      async listBeneficiaries() { return []; },
      async createRequest() {},
      async listRequests() { return []; },
      async verifyRequest() {},
    },
  }, async (base) => {
    const response = await fetch(base + "/api/withdrawals/beneficiaries/test-account", {
      method: "POST",
      headers: { Authorization: "Bearer valid-test-token", "Content-Type": "application/json" },
      body: JSON.stringify({ ownerUid: "attacker-selected-uid", accountNumber: "1234567890" }),
    });
    assert.equal(response.status, 201);
    assert.equal(ownerUid, "uid-from-verified-token");
    const data = await response.json();
    assert.equal(data.beneficiary.accountNumberLast4, "0001");
  });
});

test("withdrawal creation requires an idempotency key", async () => {
  await withApi({}, async (base) => {
    const response = await fetch(base + "/api/withdrawals/requests", {
      method: "POST",
      headers: { Authorization: "Bearer valid-test-token", "Content-Type": "application/json" },
      body: JSON.stringify({ amount: "2000.00", beneficiaryId: "a".repeat(64) }),
    });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).code, "IDEMPOTENCY_KEY_REQUIRED");
  });
});

test("withdrawal creation requires a four-digit PIN", async () => {
  await withApi({}, async (base) => {
    const response = await fetch(base + "/api/withdrawals/requests", {
      method: "POST",
      headers: {
        Authorization: "Bearer valid-test-token",
        "Content-Type": "application/json",
        "Idempotency-Key": "withdrawal-api-idempotency-key-01",
      },
      body: JSON.stringify({ amount: "2000.00", beneficiaryId: "a".repeat(64) }),
    });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).code, "TRANSACTION_PIN_INVALID");
  });
});

test("withdrawal owner identity comes only from verified auth, never the request body", async () => {
  let received;
  await withApi({
    service: {
      async createTestBeneficiary() {},
      async listBeneficiaries() { return []; },
      async createRequest(input) {
        received = input;
        return {
          status: "successful",
          message: "Completed.",
          request: { id: "b".repeat(64) },
        };
      },
      async listRequests() { return []; },
      async verifyRequest() {},
    },
  }, async (base) => {
    const response = await fetch(base + "/api/withdrawals/requests", {
      method: "POST",
      headers: {
        Authorization: "Bearer valid-test-token",
        "Content-Type": "application/json",
        "Idempotency-Key": "withdrawal-api-idempotency-key-01",
      },
      body: JSON.stringify({
        ownerUid: "attacker-selected-uid",
        amount: "2000.00",
        beneficiaryId: "a".repeat(64),
        pin: "4826",
      }),
    });
    assert.equal(response.status, 200);
    assert.equal(received.ownerUid, "uid-from-verified-token");
    assert.equal(received.amount, "2000.00");
    assert.equal(received.idempotencyKey, "withdrawal-api-idempotency-key-01");
  });
});

test("withdrawal status endpoint requires authenticated owner scope", async () => {
  let received;
  await withApi({
    service: {
      async createTestBeneficiary() {},
      async listBeneficiaries() { return []; },
      async createRequest() {},
      async listRequests() { return []; },
      async verifyRequest(input) {
        received = input;
        return { status: "pending", message: "Pending.", request: { id: input.requestId } };
      },
    },
  }, async (base) => {
    const id = "b".repeat(64);
    const response = await fetch(base + "/api/withdrawals/requests/" + id + "/verify", {
      method: "POST",
      headers: { Authorization: "Bearer valid-test-token" },
    });
    assert.equal(response.status, 202);
    assert.equal(received.ownerUid, "uid-from-verified-token");
    assert.equal(received.requestId, id);
  });
});

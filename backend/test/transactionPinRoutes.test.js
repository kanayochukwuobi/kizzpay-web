import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { createTransactionPinRouter } from "../src/security/transactionPinRoutes.js";

async function withApi({ verified = true, service } = {}, run) {
  const app = express();
  app.use(express.json());
  app.use("/api/security", createTransactionPinRouter({
    requireFirebaseAuth(req, res, next) {
      if (req.headers.authorization !== "Bearer valid-test-token") {
        return res.status(401).json({ error: "Authentication is required." });
      }
      req.firebaseUser = { uid: "customer-a", email_verified: verified };
      return next();
    },
    transactionPinService: service || {
      async getStatus() { return { available: true, isSet: false }; },
      async setPin(input) { return { configured: true, uid: input.uid }; },
      async changePin(input) { return { configured: true, uid: input.uid }; },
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

test("PIN routes require a verified Firebase account", async () => {
  await withApi({ verified: false }, async (base) => {
    const response = await fetch(base + "/api/security/transaction-pin/status", {
      headers: { Authorization: "Bearer valid-test-token" },
    });
    assert.equal(response.status, 403);
  });
});

test("creates a PIN for the authenticated account only", async () => {
  let received;
  await withApi({
    service: {
      async getStatus() { return { available: true, isSet: false }; },
      async setPin(input) { received = input; return { configured: true }; },
      async changePin() { throw new Error("unexpected"); },
    },
  }, async (base) => {
    const response = await fetch(base + "/api/security/transaction-pin", {
      method: "POST",
      headers: { Authorization: "Bearer valid-test-token", "Content-Type": "application/json" },
      body: JSON.stringify({ uid: "untrusted-uid", pin: "4826", confirmPin: "4826" }),
    });
    assert.equal(response.status, 201);
    assert.equal(received.uid, "customer-a");
    assert.equal(received.pin, "4826");
  });
});

test("changes a PIN for the authenticated account only", async () => {
  let received;
  await withApi({
    service: {
      async getStatus() { return { available: true, isSet: true }; },
      async setPin() { throw new Error("unexpected"); },
      async changePin(input) { received = input; return { configured: true }; },
    },
  }, async (base) => {
    const response = await fetch(base + "/api/security/transaction-pin", {
      method: "PUT",
      headers: { Authorization: "Bearer valid-test-token", "Content-Type": "application/json" },
      body: JSON.stringify({ uid: "untrusted-uid", currentPin: "4826", newPin: "1937", confirmPin: "1937" }),
    });
    assert.equal(response.status, 200);
    assert.equal(received.uid, "customer-a");
  });
});

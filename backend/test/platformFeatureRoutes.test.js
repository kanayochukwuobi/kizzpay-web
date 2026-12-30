import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { createPlatformFeatureRouter } from "../src/platformFeatureRoutes.js";

async function withApi({ owner = false } = {}, run) {
  const stored = {};
  const app = express();
  app.use(express.json());
  app.use("/api", createPlatformFeatureRouter({
    getDb: () => ({
      collection: () => ({
        doc: () => ({
          async get() {
            return { exists: Object.keys(stored).length > 0, data: () => ({ ...stored }) };
          },
          async set(value, options) {
            Object.assign(stored, options?.merge ? value : value);
          },
        }),
      }),
    }),
    requireFirebaseAuth: (req, res, next) => {
      if (req.headers.authorization !== "Bearer test-token") {
        return res.status(401).json({ error: "Authentication is required." });
      }
      req.firebaseUser = { uid: "test-owner-uid" };
      return next();
    },
    requireSuperAdmin: (_req, res, next) => owner
      ? next()
      : res.status(403).json({ error: "Super administrator access is required." }),
  }));
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await run("http://127.0.0.1:" + server.address().port, stored);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

test("public platform feature status exposes customer settings but not internal risk thresholds", async () => {
  await withApi({}, async (base) => {
    const response = await fetch(base + "/api/platform/features");
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      walletComingSoon: true,
      walletStatus: "coming_soon",
      withdrawalEnabled: false,
      withdrawalFeeMinor: 0,
      withdrawalMinimumMinor: 100000,
    });
  });
});

test("platform feature updates reject requests without authentication", async () => {
  await withApi({ owner: true }, async (base) => {
    const response = await fetch(base + "/api/admin/platform/features", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ walletComingSoon: false }),
    });
    assert.equal(response.status, 401);
  });
});

test("ordinary administrators cannot change wallet availability", async () => {
  await withApi({ owner: false }, async (base, stored) => {
    const response = await fetch(base + "/api/admin/platform/features", {
      method: "PUT",
      headers: { Authorization: "Bearer test-token", "Content-Type": "application/json" },
      body: JSON.stringify({ walletComingSoon: false }),
    });
    assert.equal(response.status, 403);
    assert.deepEqual(stored, {});
  });
});

test("the authorized owner can update wallet availability", async () => {
  await withApi({ owner: true }, async (base, stored) => {
    const response = await fetch(base + "/api/admin/platform/features", {
      method: "PUT",
      headers: { Authorization: "Bearer test-token", "Content-Type": "application/json" },
      body: JSON.stringify({ walletComingSoon: false }),
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).walletComingSoon, false);
    assert.equal(stored.walletComingSoon, false);
    assert.equal(stored.updatedBy, "test-owner-uid");
  });
});

test("platform feature updates reject non-boolean values", async () => {
  await withApi({ owner: true }, async (base, stored) => {
    const response = await fetch(base + "/api/admin/platform/features", {
      method: "PUT",
      headers: { Authorization: "Bearer test-token", "Content-Type": "application/json" },
      body: JSON.stringify({ walletComingSoon: "false" }),
    });
    assert.equal(response.status, 400);
    assert.deepEqual(stored, {});
  });
});


test("the authorized owner can configure withdrawal availability and the flat fee", async () => {
  await withApi({ owner: true }, async (base, stored) => {
    const response = await fetch(base + "/api/admin/platform/features", {
      method: "PUT",
      headers: { Authorization: "Bearer test-token", "Content-Type": "application/json" },
      body: JSON.stringify({ withdrawalEnabled: true, withdrawalFeeMinor: 12500, withdrawalMinimumMinor: 100000 }),
    });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.withdrawalEnabled, true);
    assert.equal(result.withdrawalFeeMinor, 12500);
    assert.equal(result.withdrawalMinimumMinor, 100000);
    assert.equal(stored.withdrawalEnabled, true);
    assert.equal(stored.withdrawalFeeMinor, 12500);
    assert.equal(stored.withdrawalMinimumMinor, 100000);
    assert.equal(stored.updatedBy, "test-owner-uid");
  });
});

test("ordinary administrators cannot change withdrawal settings", async () => {
  await withApi({ owner: false }, async (base, stored) => {
    const response = await fetch(base + "/api/admin/platform/features", {
      method: "PUT",
      headers: { Authorization: "Bearer test-token", "Content-Type": "application/json" },
      body: JSON.stringify({ withdrawalEnabled: true, withdrawalFeeMinor: 12500, withdrawalMinimumMinor: 100000 }),
    });
    assert.equal(response.status, 403);
    assert.deepEqual(stored, {});
  });
});

test("withdrawal settings reject negative and fractional minor-unit fees", async () => {
  await withApi({ owner: true }, async (base, stored) => {
    const negative = await fetch(base + "/api/admin/platform/features", {
      method: "PUT",
      headers: { Authorization: "Bearer test-token", "Content-Type": "application/json" },
      body: JSON.stringify({ withdrawalFeeMinor: -1 }),
    });
    const fractional = await fetch(base + "/api/admin/platform/features", {
      method: "PUT",
      headers: { Authorization: "Bearer test-token", "Content-Type": "application/json" },
      body: JSON.stringify({ withdrawalFeeMinor: 12.5 }),
    });
    const invalidMinimum = await fetch(base + "/api/admin/platform/features", {
      method: "PUT",
      headers: { Authorization: "Bearer test-token", "Content-Type": "application/json" },
      body: JSON.stringify({ withdrawalMinimumMinor: 0 }),
    });
    assert.equal(negative.status, 400);
    assert.equal(fractional.status, 400);
    assert.equal(invalidMinimum.status, 400);
    assert.deepEqual(stored, {});
  });
});

test("withdrawal minimum must exceed the configured flat fee", async () => {
  await withApi({ owner: true }, async (base, stored) => {
    const response = await fetch(base + "/api/admin/platform/features", {
      method: "PUT",
      headers: { Authorization: "Bearer test-token", "Content-Type": "application/json" },
      body: JSON.stringify({ withdrawalFeeMinor: 100000, withdrawalMinimumMinor: 100000 }),
    });
    assert.equal(response.status, 400);
    assert.deepEqual(stored, {});
  });
});

test("partial withdrawal updates preserve the existing wallet feature setting", async () => {
  await withApi({ owner: true }, async (base, stored) => {
    stored.walletComingSoon = false;
    const response = await fetch(base + "/api/admin/platform/features", {
      method: "PUT",
      headers: { Authorization: "Bearer test-token", "Content-Type": "application/json" },
      body: JSON.stringify({ withdrawalFeeMinor: 7500 }),
    });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.walletComingSoon, false);
    assert.equal(result.withdrawalFeeMinor, 7500);
  });
});

test("platform feature updates reject unsupported keys", async () => {
  await withApi({ owner: true }, async (base, stored) => {
    const response = await fetch(base + "/api/admin/platform/features", {
      method: "PUT",
      headers: { Authorization: "Bearer test-token", "Content-Type": "application/json" },
      body: JSON.stringify({ withdrawalEnabled: true, ownerUid: "untrusted" }),
    });
    assert.equal(response.status, 400);
    assert.deepEqual(stored, {});
  });
});


test("the owner can set ordered withdrawal risk thresholds", async () => {
  await withApi({ owner: true }, async (base, stored) => {
    const response = await fetch(base + "/api/admin/platform/features", {
      method: "PUT",
      headers: { Authorization: "Bearer test-token", "Content-Type": "application/json" },
      body: JSON.stringify({
        withdrawalMonitorThresholdMinor: 10000000,
        withdrawalOwnerApprovalThresholdMinor: 50000000,
        withdrawalCriticalThresholdMinor: 100000000,
      }),
    });
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.withdrawalMonitorThresholdMinor, 10000000);
    assert.equal(data.withdrawalOwnerApprovalThresholdMinor, 50000000);
    assert.equal(data.withdrawalCriticalThresholdMinor, 100000000);
    assert.equal(stored.withdrawalOwnerApprovalThresholdMinor, 50000000);
  });
});

test("risk thresholds must be valid and ordered", async () => {
  await withApi({ owner: true }, async (base, stored) => {
    const response = await fetch(base + "/api/admin/platform/features", {
      method: "PUT",
      headers: { Authorization: "Bearer test-token", "Content-Type": "application/json" },
      body: JSON.stringify({
        withdrawalMonitorThresholdMinor: 50000000,
        withdrawalOwnerApprovalThresholdMinor: 10000000,
        withdrawalCriticalThresholdMinor: 100000000,
      }),
    });
    assert.equal(response.status, 400);
    assert.deepEqual(stored, {});
  });
});


test("public platform settings do not disclose stored internal risk thresholds", async () => {
  await withApi({}, async (base, stored) => {
    stored.withdrawalMonitorThresholdMinor = 12000000;
    stored.withdrawalOwnerApprovalThresholdMinor = 60000000;
    stored.withdrawalCriticalThresholdMinor = 120000000;
    const response = await fetch(base + "/api/platform/features");
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal("withdrawalMonitorThresholdMinor" in data, false);
    assert.equal("withdrawalOwnerApprovalThresholdMinor" in data, false);
    assert.equal("withdrawalCriticalThresholdMinor" in data, false);
  });
});

test("internal platform risk thresholds require super-admin authorization", async () => {
  await withApi({ owner: false }, async (base) => {
    const unauthenticated = await fetch(base + "/api/admin/platform/features");
    assert.equal(unauthenticated.status, 401);
    const ordinaryAdmin = await fetch(base + "/api/admin/platform/features", {
      headers: { Authorization: "Bearer test-token" },
    });
    assert.equal(ordinaryAdmin.status, 403);
  });
});

test("the authorized owner can read internal platform risk thresholds", async () => {
  await withApi({ owner: true }, async (base, stored) => {
    stored.withdrawalMonitorThresholdMinor = 12000000;
    stored.withdrawalOwnerApprovalThresholdMinor = 60000000;
    stored.withdrawalCriticalThresholdMinor = 120000000;
    const response = await fetch(base + "/api/admin/platform/features", {
      headers: { Authorization: "Bearer test-token" },
    });
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.withdrawalMonitorThresholdMinor, 12000000);
    assert.equal(data.withdrawalOwnerApprovalThresholdMinor, 60000000);
    assert.equal(data.withdrawalCriticalThresholdMinor, 120000000);
  });
});

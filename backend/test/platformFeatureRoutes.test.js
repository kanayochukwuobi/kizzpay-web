import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { createPlatformFeatureRouter } from "../src/platformFeatureRoutes.js";

async function withApi({
  owner = false,
  actorUid = "test-owner-uid",
  failAudit = false,
  simulateRetry = false,
  initialSettings = {},
  recordReadAccess = async () => {},
} = {}, run) {
  const stored = { ...initialSettings };
  const auditRecords = new Map();
  const auditIdsSeenByCallback = [];
  let transactionQueue = Promise.resolve();
  let retryRemaining = simulateRetry;
  const readOrder = [];

  const settingsRef = { collection: "platformSettings", id: "features" };
  const db = {
    collection(name) {
      return {
        doc(id) {
          if (name === "platformSettings" && id === "features") return settingsRef;
          if (name === "adminAuditOutbox") return { collection: name, id };
          throw new Error("Unexpected Firestore document: " + name + "/" + id);
        },
      };
    },
    async runTransaction(callback) {
      const previous = transactionQueue;
      let release;
      transactionQueue = new Promise((resolve) => { release = resolve; });
      await previous;
      try {
        for (let attempt = 0; attempt < 3; attempt += 1) {
          const staged = [];
          const transaction = {
            async get(ref) {
              assert.equal(ref, settingsRef);
              const exists = Object.keys(stored).length > 0;
              const snapshot = { ...stored };
              return { exists, data: () => ({ ...snapshot }) };
            },
            set(ref, value, options) {
              assert.equal(ref, settingsRef);
              staged.push({ type: "set", data: { ...value }, merge: options?.merge === true });
            },
            create(ref, value) {
              assert.equal(ref.collection, "adminAuditOutbox");
              auditIdsSeenByCallback.push(ref.id);
              if (failAudit) throw new Error("synthetic audit outbox failure");
              staged.push({ type: "create", id: ref.id, data: { ...value } });
            },
          };

          const result = await callback(transaction);
          if (retryRemaining) {
            retryRemaining = false;
            continue;
          }

          const nextSettings = { ...stored };
          const nextAuditRecords = new Map(auditRecords);
          for (const operation of staged) {
            if (operation.type === "set") {
              Object.assign(nextSettings, operation.merge
                ? operation.data
                : operation.data);
            } else {
              if (nextAuditRecords.has(operation.id)) {
                const error = new Error("synthetic already exists");
                error.code = 6;
                throw error;
              }
              nextAuditRecords.set(operation.id, operation.data);
            }
          }
          for (const key of Object.keys(stored)) delete stored[key];
          Object.assign(stored, nextSettings);
          auditRecords.clear();
          for (const [id, event] of nextAuditRecords) auditRecords.set(id, event);
          return result;
        }
        throw new Error("Synthetic transaction retry limit exceeded.");
      } finally {
        release();
      }
    },
  };

  settingsRef.get = async () => {
    readOrder.push("settings_read");
    return {
      exists: Object.keys(stored).length > 0,
      data: () => ({ ...stored }),
    };
  };

  const app = express();
  app.use(express.json());
  app.use("/api", (req, _res, next) => {
    req.firebaseUser = actorUid ? { uid: actorUid } : undefined;
    next();
  });
  app.use("/api", createPlatformFeatureRouter({
    getDb: () => db,
    requireFirebaseAuth: (req, res, next) => {
      if (req.headers.authorization !== "Bearer test-token") {
        return res.status(401).json({ error: "Authentication is required." });
      }
      return next();
    },
    requireSuperAdmin: (_req, res, next) => owner
      ? next()
      : res.status(403).json({ error: "Super administrator access is required." }),
    recordReadAccess: async (req, action) => {
      readOrder.push(action);
      await recordReadAccess(req, action);
    },
  }));

  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await run("http://127.0.0.1:" + server.address().port, {
      stored, auditRecords, auditIdsSeenByCallback, readOrder,
    });
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

function ownerHeaders() {
  return { Authorization: "Bearer test-token", "Content-Type": "application/json" };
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

test("internal platform settings read is audited after authorization and before source access", async () => {
  await withApi({ owner: true }, async (base, state) => {
    const response = await fetch(base + "/api/admin/platform/features", { headers: ownerHeaders() });
    assert.equal(response.status, 200);
    assert.deepEqual(state.readOrder, ["admin_platform_feature_settings_page", "settings_read"]);
  });
});

test("platform settings read fails closed when the access audit cannot persist", async () => {
  await withApi({
    owner: true,
    recordReadAccess: async () => {
      throw Object.assign(new Error("private storage error"), { code: "unavailable" });
    },
  }, async (base, state) => {
    const response = await fetch(base + "/api/admin/platform/features", { headers: ownerHeaders() });
    assert.equal(response.status, 503);
    assert.deepEqual(state.readOrder, ["admin_platform_feature_settings_page"]);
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
  await withApi({ owner: false }, async (base, state) => {
    const response = await fetch(base + "/api/admin/platform/features", {
      method: "PUT",
      headers: ownerHeaders(),
      body: JSON.stringify({ walletComingSoon: false }),
    });
    assert.equal(response.status, 403);
    assert.deepEqual(state.stored, {});
  });
});

test("the authorized owner can update wallet availability with an audit row", async () => {
  await withApi({ owner: true }, async (base, state) => {
    const response = await fetch(base + "/api/admin/platform/features", {
      method: "PUT",
      headers: ownerHeaders(),
      body: JSON.stringify({ walletComingSoon: false }),
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).walletComingSoon, false);
    assert.equal(state.stored.walletComingSoon, false);
    assert.equal(state.stored.updatedBy, "test-owner-uid");
    assert.equal(state.auditRecords.size, 1);
    const event = [...state.auditRecords.values()][0];
    assert.equal(event.action, "platform_feature_settings_updated");
    assert.equal(event.actorUid, "test-owner-uid");
    assert.equal(event.resourceId, "features");
    assert.deepEqual(event.changedFields, ["walletComingSoon"]);
    assert.equal(JSON.stringify(event).includes("false"), false);
  });
});

test("platform feature updates reject non-boolean values", async () => {
  await withApi({ owner: true }, async (base, state) => {
    const response = await fetch(base + "/api/admin/platform/features", {
      method: "PUT",
      headers: ownerHeaders(),
      body: JSON.stringify({ walletComingSoon: "false" }),
    });
    assert.equal(response.status, 400);
    assert.deepEqual(state.stored, {});
    assert.equal(state.auditRecords.size, 0);
  });
});

test("withdrawals cannot be enabled with a zero fee", async () => {
  await withApi({ owner: true }, async (base, state) => {
    const response = await fetch(base + "/api/admin/platform/features", {
      method: "PUT",
      headers: ownerHeaders(),
      body: JSON.stringify({ withdrawalEnabled: true }),
    });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /positive withdrawal fee/i);
    assert.deepEqual(state.stored, {});
    assert.equal(state.auditRecords.size, 0);
  });
});

test("public settings fail closed for legacy enabled withdrawals with a zero fee", async () => {
  await withApi({
    initialSettings: { withdrawalEnabled: true, withdrawalFeeMinor: 0, withdrawalMinimumMinor: 100000 },
  }, async (base) => {
    const response = await fetch(base + "/api/platform/features");
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.withdrawalEnabled, false);
    assert.equal(body.withdrawalFeeMinor, 0);
  });
});

test("owner can safely disable a legacy zero-fee withdrawal configuration", async () => {
  await withApi({
    owner: true,
    initialSettings: { withdrawalEnabled: true, withdrawalFeeMinor: 0 },
  }, async (base, state) => {
    const response = await fetch(base + "/api/admin/platform/features", {
      method: "PUT",
      headers: ownerHeaders(),
      body: JSON.stringify({ withdrawalEnabled: false }),
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).withdrawalEnabled, false);
    assert.equal(state.stored.withdrawalEnabled, false);
  });
});

test("the authorized owner can update fee and minimum settings atomically", async () => {
  await withApi({ owner: true }, async (base, state) => {
    const response = await fetch(base + "/api/admin/platform/features", {
      method: "PUT",
      headers: ownerHeaders(),
      body: JSON.stringify({
        withdrawalEnabled: true,
        withdrawalFeeMinor: 12500,
        withdrawalMinimumMinor: 100000,
      }),
    });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.withdrawalEnabled, true);
    assert.equal(result.withdrawalFeeMinor, 12500);
    assert.equal(result.withdrawalMinimumMinor, 100000);
    assert.equal(state.stored.withdrawalFeeMinor, 12500);
    assert.equal(state.stored.withdrawalMinimumMinor, 100000);
    assert.equal(state.stored.updatedBy, "test-owner-uid");
    assert.equal(state.auditRecords.size, 1);
  });
});

test("ordinary administrators cannot change withdrawal settings", async () => {
  await withApi({ owner: false }, async (base, state) => {
    const response = await fetch(base + "/api/admin/platform/features", {
      method: "PUT",
      headers: ownerHeaders(),
      body: JSON.stringify({ withdrawalFeeMinor: 12500, withdrawalMinimumMinor: 100000 }),
    });
    assert.equal(response.status, 403);
    assert.deepEqual(state.stored, {});
    assert.equal(state.auditRecords.size, 0);
  });
});

test("withdrawal settings reject negative, fractional and zero minor-unit values", async () => {
  await withApi({ owner: true }, async (base, state) => {
    const cases = [
      { withdrawalFeeMinor: -1 },
      { withdrawalFeeMinor: 12.5 },
      { withdrawalMinimumMinor: 0 },
      { withdrawalMinimumMinor: Number.MAX_SAFE_INTEGER + 1 },
    ];
    const responses = await Promise.all(cases.map((body) => fetch(base + "/api/admin/platform/features", {
      method: "PUT",
      headers: ownerHeaders(),
      body: JSON.stringify(body),
    })));
    assert.deepEqual(responses.map((response) => response.status), [400, 400, 400, 400]);
    assert.deepEqual(state.stored, {});
    assert.equal(state.auditRecords.size, 0);
  });
});

test("withdrawal minimum must exceed the configured flat fee", async () => {
  await withApi({ owner: true }, async (base, state) => {
    const response = await fetch(base + "/api/admin/platform/features", {
      method: "PUT",
      headers: ownerHeaders(),
      body: JSON.stringify({ withdrawalFeeMinor: 100000, withdrawalMinimumMinor: 100000 }),
    });
    assert.equal(response.status, 400);
    assert.deepEqual(state.stored, {});
    assert.equal(state.auditRecords.size, 0);
  });
});

test("partial settings updates preserve the rest of the effective feature configuration", async () => {
  await withApi({ owner: true, initialSettings: { walletComingSoon: false } }, async (base, state) => {
    const response = await fetch(base + "/api/admin/platform/features", {
      method: "PUT",
      headers: ownerHeaders(),
      body: JSON.stringify({ withdrawalFeeMinor: 7500 }),
    });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.walletComingSoon, false);
    assert.equal(result.withdrawalFeeMinor, 7500);
    assert.equal(state.stored.walletComingSoon, false);
    assert.equal(state.stored.withdrawalFeeMinor, 7500);
    assert.equal(state.auditRecords.size, 1);
  });
});

test("platform feature updates reject unsupported keys", async () => {
  await withApi({ owner: true }, async (base, state) => {
    const response = await fetch(base + "/api/admin/platform/features", {
      method: "PUT",
      headers: ownerHeaders(),
      body: JSON.stringify({ withdrawalEnabled: true, ownerUid: "untrusted" }),
    });
    assert.equal(response.status, 400);
    assert.deepEqual(state.stored, {});
    assert.equal(state.auditRecords.size, 0);
  });
});

test("risk thresholds must be positive safe integers and ordered", async () => {
  await withApi({ owner: true }, async (base, state) => {
    const response = await fetch(base + "/api/admin/platform/features", {
      method: "PUT",
      headers: ownerHeaders(),
      body: JSON.stringify({
        withdrawalMonitorThresholdMinor: 50000000,
        withdrawalOwnerApprovalThresholdMinor: 10000000,
        withdrawalCriticalThresholdMinor: 100000000,
      }),
    });
    assert.equal(response.status, 400);
    assert.deepEqual(state.stored, {});
    assert.equal(state.auditRecords.size, 0);
  });
});

test("the authorized owner can set ordered risk thresholds", async () => {
  await withApi({ owner: true }, async (base, state) => {
    const response = await fetch(base + "/api/admin/platform/features", {
      method: "PUT",
      headers: ownerHeaders(),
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
    assert.equal(state.stored.withdrawalOwnerApprovalThresholdMinor, 50000000);
    assert.equal(state.auditRecords.size, 1);
  });
});

test("public platform settings do not disclose internal risk thresholds", async () => {
  await withApi({
    initialSettings: {
      withdrawalMonitorThresholdMinor: 12000000,
      withdrawalOwnerApprovalThresholdMinor: 60000000,
      withdrawalCriticalThresholdMinor: 120000000,
    },
  }, async (base) => {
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
  await withApi({
    owner: true,
    initialSettings: {
      withdrawalMonitorThresholdMinor: 12000000,
      withdrawalOwnerApprovalThresholdMinor: 60000000,
      withdrawalCriticalThresholdMinor: 120000000,
    },
  }, async (base) => {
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

test("settings changes roll back when the audit outbox write fails", async () => {
  await withApi({
    owner: true,
    failAudit: true,
    initialSettings: { walletComingSoon: false, withdrawalFeeMinor: 5000 },
  }, async (base, state) => {
    const before = { ...state.stored };
    const response = await fetch(base + "/api/admin/platform/features", {
      method: "PUT",
      headers: ownerHeaders(),
      body: JSON.stringify({ withdrawalFeeMinor: 7500 }),
    });
    assert.equal(response.status, 500);
    assert.deepEqual(state.stored, before);
    assert.equal(state.auditRecords.size, 0);
  });
});

test("transaction callback retries reuse the same platform-settings audit event ID", async () => {
  await withApi({ owner: true, simulateRetry: true }, async (base, state) => {
    const response = await fetch(base + "/api/admin/platform/features", {
      method: "PUT",
      headers: ownerHeaders(),
      body: JSON.stringify({ walletComingSoon: false }),
    });
    assert.equal(response.status, 200);
    assert.equal(state.auditIdsSeenByCallback.length, 2);
    assert.equal(state.auditIdsSeenByCallback[0], state.auditIdsSeenByCallback[1]);
    assert.equal(state.auditRecords.size, 1);
  });
});

test("concurrent risk-threshold updates validate against the committed transaction state", async () => {
  await withApi({
    owner: true,
    initialSettings: {
      withdrawalMonitorThresholdMinor: 10000000,
      withdrawalOwnerApprovalThresholdMinor: 50000000,
      withdrawalCriticalThresholdMinor: 100000000,
    },
  }, async (base, state) => {
    const [ownerThreshold, criticalThreshold] = await Promise.all([
      fetch(base + "/api/admin/platform/features", {
        method: "PUT",
        headers: ownerHeaders(),
        body: JSON.stringify({ withdrawalOwnerApprovalThresholdMinor: 90000000 }),
      }),
      fetch(base + "/api/admin/platform/features", {
        method: "PUT",
        headers: ownerHeaders(),
        body: JSON.stringify({ withdrawalCriticalThresholdMinor: 80000000 }),
      }),
    ]);
    assert.deepEqual(
      [ownerThreshold.status, criticalThreshold.status].sort((a, b) => a - b),
      [200, 400],
    );
    assert.ok(
      state.stored.withdrawalCriticalThresholdMinor
        >= state.stored.withdrawalOwnerApprovalThresholdMinor,
    );
    assert.equal(state.auditRecords.size, 1);
  });
});

test("audit records store safe changed field names and no submitted setting values", async () => {
  await withApi({ owner: true }, async (base, state) => {
    const response = await fetch(base + "/api/admin/platform/features", {
      method: "PUT",
      headers: ownerHeaders(),
      body: JSON.stringify({ withdrawalFeeMinor: 4321 }),
    });
    assert.equal(response.status, 200);
    const event = [...state.auditRecords.values()][0];
    assert.deepEqual(event.changedFields, ["withdrawalFeeMinor"]);
    assert.equal(JSON.stringify(event).includes("4321"), false);
    assert.equal(JSON.stringify(event).includes("test-owner-uid"), true);
  });
});

import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { createDataPlanAdminRouter } from "../src/dataPlanAdminRoutes.js";

const SECRET = "test-only-admin-catalogue-cursor-secret-32-bytes";

async function withApi({
  readCollectionPage = async () => ({ documents: [], hasMore: false, nextCursor: null }),
  readDocument = async () => ({ data: { status: "ready", version: 1 } }),
  cursorSecret = SECRET,
  recordReadAccess = async () => {},
} = {}, run) {
  const app = express();
  app.use(express.json());
  app.use("/api/admin/data-plans", createDataPlanAdminRouter({
    getDb: () => { throw new Error("GET page must not open a mutation transaction"); },
    requireFirebaseAuth: (_req, _res, next) => next(),
    requireAdmin: (_req, _res, next) => next(),
    readCollectionPage,
    readDocument,
    cursorSecret,
    recordReadAccess,
  }));
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  try {
    await run("http://127.0.0.1:" + address.port);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

test("admin data-plan list uses a bounded stable page and returns a signed cursor", async () => {
  let query;
  await withApi({
    readCollectionPage: async (...args) => {
      query = args;
      return {
        documents: [{
          id: "plan-1",
          data: {
            name: "1GB", networkId: "n1", networkCode: "N1", networkName: "Network One",
            dataAmount: "1GB", validity: "30 days", price: 500, category: "basic",
            categoryLabel: "Basic", categoryOrder: 2, description: "Starter data",
            featured: true, sortOrder: 1, status: "active",
            ownerUid: "private-owner", email: "private@example.invalid",
            apiKey: "must-not-leak", providerConfig: { token: "must-not-leak" },
          },
        }],
        hasMore: true,
        nextCursor: [1, "plan-1"],
      };
    },
  }, async (base) => {
    const response = await fetch(base + "/api/admin/data-plans/");
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body.plans[0], {
      id: "plan-1", name: "1GB", networkId: "n1", networkCode: "N1",
      networkName: "Network One", dataAmount: "1GB", validity: "30 days",
      price: 500, category: "basic", categoryLabel: "Basic", categoryOrder: 2,
      description: "Starter data", featured: true, sortOrder: 1, status: "active",
    });
    const serialized = JSON.stringify(body.plans[0]);
    for (const secret of ["private-owner", "private@example.invalid", "must-not-leak", "providerConfig"]) {
      assert.equal(serialized.includes(secret), false);
    }
    assert.equal(body.hasMore, true);
    assert.equal(typeof body.nextCursor, "string");
    assert.deepEqual(query, ["dataPlans", {
      orderBy: [
        { field: "sortOrder", direction: "asc" },
        { field: "__name__", direction: "asc" },
      ],
      limit: 50,
      startAfter: [],
    }]);
    const next = await fetch(base + "/api/admin/data-plans/?cursor=" + encodeURIComponent(body.nextCursor));
    assert.equal(next.status, 200);
    assert.deepEqual(query[1].startAfter, [1, "plan-1"]);
  });
});

test("admin data-plan access audit runs before migration and page reads", async () => {
  let migrationRead = false;
  await withApi({
    recordReadAccess: async (_req, action) => {
      assert.equal(action, "admin_data_plans_page");
      throw new Error("audit unavailable");
    },
    readDocument: async () => { migrationRead = true; return { data: { status: "ready", version: 1 } }; },
    readCollectionPage: async () => { throw new Error("page read must not run"); },
  }, async (base) => {
    const response = await fetch(base + "/api/admin/data-plans/");
    assert.equal(response.status, 503);
    assert.equal(migrationRead, false);
  });
});

test("admin data-plan list fails closed until migration readiness and cursor secret are available", async () => {
  await withApi({
    readDocument: async () => ({ data: { status: "running", version: 1 } }),
  }, async (base) => {
    const response = await fetch(base + "/api/admin/data-plans/");
    assert.equal(response.status, 503);
  });
  await withApi({ cursorSecret: "weak" }, async (base) => {
    const response = await fetch(base + "/api/admin/data-plans/");
    assert.equal(response.status, 503);
  });
});

test("admin data-plan list rejects malformed or expired cursors", async () => {
  await withApi({}, async (base) => {
    const response = await fetch(base + "/api/admin/data-plans/?cursor=invalid");
    assert.equal(response.status, 400);
  });
});

function createMutationDb({ failOutbox = false } = {}) {
  const committed = [];
  const refs = {
    "catalogueMigrationState/dataPlanCategories": { path: "catalogueMigrationState/dataPlanCategories", id: "dataPlanCategories" },
    "airtimeNetworks/network-1": { path: "airtimeNetworks/network-1", id: "network-1" },
  };
  const makeRef = (collection, id) => ({ id, path: collection + "/" + id });
  const db = {
    committed,
    doc(path) {
      return refs[path] || { path, id: path.split("/").at(-1) };
    },
    collection(name) {
      return {
        doc(id) {
          return makeRef(name, id || (name === "dataPlans" ? "generated-plan-1" : "generated-id"));
        },
      };
    },
    async runTransaction(callback) {
      const staged = [];
      const tx = {
        async get(ref) {
          if (ref.path === "catalogueMigrationState/dataPlanCategories") {
            return { exists: true, data: () => ({ status: "ready", version: 1 }) };
          }
          if (ref.path === "airtimeNetworks/network-1") {
            return { exists: true, data: () => ({ name: "Network One", code: "N1" }) };
          }
          return { exists: false, data: () => ({}) };
        },
        set(ref, data, options) { staged.push({ kind: "set", path: ref.path, data, options }); },
        delete(ref) { staged.push({ kind: "delete", path: ref.path }); },
        create(ref, data) {
          if (failOutbox && ref.path.startsWith("adminAuditOutbox/")) {
            throw new Error("synthetic outbox failure");
          }
          staged.push({ kind: "create", path: ref.path, data });
        },
      };
      const result = await callback(tx);
      committed.push(...staged);
      return result;
    },
  };
  return db;
}

async function withMutationApi(db, run) {
  const app = express();
  app.use(express.json());
  app.use("/api", (req, _res, next) => {
    req.firebaseUser = { uid: "synthetic-admin-uid" };
    next();
  });
  const { createAdminAuditRecorder } = await import("../src/adminAuditRecorder.js");
  app.use("/api", createAdminAuditRecorder({ writeEvent: async () => {} }));
  app.use("/api/admin/data-plans", createDataPlanAdminRouter({
    getDb: () => db,
    requireFirebaseAuth: (_req, _res, next) => next(),
    requireAdmin: (_req, _res, next) => next(),
    readCollectionPage: async () => ({ documents: [], hasMore: false, nextCursor: null }),
    readDocument: async () => ({ data: { status: "ready", version: 1 } }),
    cursorSecret: SECRET,
    recordReadAccess: async () => {},
  }));
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try { await run("http://127.0.0.1:" + server.address().port); }
  finally { await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
}

test("data-plan creation commits the plan and its masked-field audit outbox row together", async () => {
  const db = createMutationDb();
  await withMutationApi(db, async (base) => {
    const response = await fetch(base + "/api/admin/data-plans/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Starter", networkId: "network-1", dataAmount: "1GB", validity: "30 days",
        categoryLabel: "Basic", price: 500, email: "not-recorded@example.invalid",
      }),
    });
    assert.equal(response.status, 201);
    const planWrite = db.committed.find((item) => item.path === "dataPlans/generated-plan-1");
    const auditWrite = db.committed.find((item) => item.path.startsWith("adminAuditOutbox/"));
    assert.ok(planWrite);
    assert.ok(auditWrite);
    assert.equal(auditWrite.data.resourceId, "generated-plan-1");
    assert.equal(auditWrite.data.actorUid, "synthetic-admin-uid");
    assert.deepEqual(auditWrite.data.changedFields, ["categoryLabel", "dataAmount", "name", "networkId", "price", "validity"]);
    assert.equal(JSON.stringify(auditWrite.data).includes("not-recorded@example.invalid"), false);
  });
});

test("data-plan mutation does not commit catalogue writes when its audit outbox write fails", async () => {
  const db = createMutationDb({ failOutbox: true });
  await withMutationApi(db, async (base) => {
    const response = await fetch(base + "/api/admin/data-plans/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Starter", networkId: "network-1", dataAmount: "1GB", validity: "30 days",
        categoryLabel: "Basic", price: 500,
      }),
    });
    assert.equal(response.status, 500);
    assert.equal(db.committed.length, 0);
  });
});

test("data-plan writes reject oversized text, invalid network IDs and fractional ordering before opening a transaction", async () => {
  const cases = [
    { dataAmount: "x".repeat(41) },
    { validity: "x".repeat(41) },
    { categoryLabel: "x".repeat(61) },
    { description: "x".repeat(241) },
    { networkId: "invalid/network" },
    { categoryOrder: 1.5 },
    { sortOrder: 2.5 },
  ];
  for (const patch of cases) {
    const db = createMutationDb();
    await withMutationApi(db, async (base) => {
      const response = await fetch(base + "/api/admin/data-plans/", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "Starter", networkId: "network-1", dataAmount: "1GB", validity: "30 days",
          categoryLabel: "Basic", price: 500, ...patch,
        }),
      });
      assert.equal(response.status, 400);
      assert.equal(db.committed.length, 0);
    });
  }
});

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
          data: { name: "1GB", networkId: "n1", dataAmount: "1GB", price: 500, sortOrder: 1, status: "active" },
        }],
        hasMore: true,
        nextCursor: [1, "plan-1"],
      };
    },
  }, async (base) => {
    const response = await fetch(base + "/api/admin/data-plans/");
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.plans[0].id, "plan-1");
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

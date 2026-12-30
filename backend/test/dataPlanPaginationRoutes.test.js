import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { createDataPlanPaginationRouter } from "../src/dataPlanPaginationRoutes.js";

const SECRET = "test-only-catalogue-cursor-secret-32-bytes-minimum";

async function withApi({
  readCollectionPage = async () => ({ documents: [], hasMore: false, nextCursor: null }),
  servicePage = { documents: [{ id: "mobile-data", data: { name: "Mobile Data", status: "active" } }], hasMore: false, nextCursor: null },
  readDocument = async (path) => path === "catalogueMigrationState/dataPlanCategories"
    ? { id: "dataPlanCategories", data: { status: "ready", version: 1 } }
    : path === "airtimeNetworks/n1"
      ? { id: "n1", data: { name: "Network One", code: "N1", status: "active", active: true } }
      : null,
  cursorSecret = SECRET,
  pageSize = 2,
} = {}, run) {
  const app = express();
  app.use("/api", createDataPlanPaginationRouter({
    readCollectionPage: async (collection, options) => {
      if (collection === "serviceCatalog") return servicePage;
      return readCollectionPage(collection, options);
    },
    readDocument, cursorSecret, pageSize,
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

test("category endpoint returns only valid categories with active plans in stable order", async () => {
  let query;
  await withApi({
    readCollectionPage: async (...args) => {
      query = args;
      return {
        documents: [
          { id: "n1__monthly", data: { categoryKey: "monthly", label: "Monthly", sortOrder: 2, activePlanCount: 3 } },
          { id: "n1__weekly", data: { categoryKey: "weekly", label: "Weekly", sortOrder: 1, activePlanCount: 2 } },
          { id: "n1__empty", data: { categoryKey: "empty", label: "Empty", sortOrder: 0, activePlanCount: 0 } },
          { id: "n1__invalid", data: { categoryKey: "invalid", label: "Invalid", sortOrder: -1, activePlanCount: 5 } },
        ],
        hasMore: false,
        nextCursor: null,
      };
    },
  }, async (base) => {
    const response = await fetch(base + "/api/data-plan-categories?networkId=n1");
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).categories.map((item) => item.id), ["weekly", "monthly"]);
    assert.deepEqual(query, ["dataPlanCategories", {
      filters: [["networkId", "==", "n1"]],
      orderBy: [{ field: "__name__", direction: "asc" }],
      limit: 100,
      startAfter: [],
    }]);
  });
});

test("category endpoint requires migration readiness and a valid network ID", async () => {
  await withApi({
    readDocument: async () => ({ data: { status: "running", version: 1 } }),
  }, async (base) => {
    assert.equal((await fetch(base + "/api/data-plan-categories?networkId=n1")).status, 503);
    assert.equal((await fetch(base + "/api/data-plan-categories")).status, 400);
  });
});

test("paginated plan endpoint applies network/category/status filters and stable ordering", async () => {
  let query;
  await withApi({
    readCollectionPage: async (...args) => {
      query = args;
      return {
        documents: [{
          id: "plan-1",
          data: {
            networkId: "n1", networkCode: "MTN", networkName: "MTN",
            name: "1GB", dataAmount: "1GB", validity: "30 days",
            price: 500, category: "monthly", categoryLabel: "Monthly",
            featured: true, sortOrder: 1, status: "active",
          },
        }],
        hasMore: false,
        nextCursor: null,
      };
    },
  }, async (base) => {
    const response = await fetch(base + "/api/data-plans/page?networkId=n1&category=monthly");
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body.plans.map((plan) => plan.id), ["plan-1"]);
    assert.equal(body.hasMore, false);
    assert.equal(body.nextCursor, null);
    assert.deepEqual(query, ["dataPlans", {
      filters: [
        ["networkId", "==", "n1"],
        ["category", "==", "monthly"],
        ["status", "==", "active"],
      ],
      orderBy: [
        { field: "featured", direction: "desc" },
        { field: "sortOrder", direction: "asc" },
        { field: "price", direction: "asc" },
        { field: "__name__", direction: "asc" },
      ],
      limit: 2,
      startAfter: [],
    }]);
  });
});

test("public Mobile Data endpoints block unavailable and duplicate service records", async () => {
  for (const servicePage of [
    { documents: [{ id: "mobile-data", data: { name: "Mobile Data", status: "coming_soon" } }], hasMore: false },
    { documents: [], hasMore: false },
    { documents: [{ id: "one", data: { name: "Mobile Data", status: "active" } }, { id: "two", data: { name: "Mobile Data", status: "active" } }], hasMore: false },
  ]) {
    let childReads = 0;
    await withApi({
      servicePage,
      readCollectionPage: async () => { childReads += 1; return { documents: [], hasMore: false, nextCursor: null }; },
    }, async (base) => {
      const categories = await fetch(base + "/api/data-plan-categories?networkId=n1");
      const plans = await fetch(base + "/api/data-plans/page?networkId=n1&category=monthly");
      assert.ok([404, 503].includes(categories.status));
      assert.ok([404, 503].includes(plans.status));
      assert.equal(childReads, 0);
    });
  }
});

test("public data-plan endpoints reject inactive or missing parent networks before querying children", async () => {
  let childReads = 0;
  const paths = [];
  await withApi({
    readDocument: async (path) => {
      paths.push(path);
      if (path === "catalogueMigrationState/dataPlanCategories") {
        return { id: "dataPlanCategories", data: { status: "ready", version: 1 } };
      }
      if (path === "airtimeNetworks/disabled") {
        return { id: "disabled", data: { status: "disabled", active: false } };
      }
      if (path === "airtimeNetworks/coming-soon") {
        return { id: "coming-soon", data: { status: "coming_soon", active: false } };
      }
      return null;
    },
    readCollectionPage: async () => {
      childReads += 1;
      return { documents: [], hasMore: false, nextCursor: null };
    },
  }, async (base) => {
    for (const networkId of ["disabled", "coming-soon", "missing"]) {
      const categories = await fetch(base + "/api/data-plan-categories?networkId=" + networkId);
      const plans = await fetch(base + "/api/data-plans/page?networkId=" + networkId + "&category=monthly");
      assert.equal(categories.status, 404);
      assert.equal(plans.status, 404);
    }
    assert.equal((await fetch(base + "/api/data-plans/page?networkId=bad%2Fid&category=monthly")).status, 400);
    assert.equal(childReads, 0);
    assert.equal(paths.filter((path) => path.startsWith("airtimeNetworks/")).length, 6);
  });
});

test("public data-plan endpoints fail closed when parent network status cannot be read", async () => {
  let childReads = 0;
  await withApi({
    readDocument: async (path) => {
      if (path === "catalogueMigrationState/dataPlanCategories") {
        return { id: "dataPlanCategories", data: { status: "ready", version: 1 } };
      }
      throw new Error("network read unavailable");
    },
    readCollectionPage: async () => {
      childReads += 1;
      return { documents: [], hasMore: false, nextCursor: null };
    },
  }, async (base) => {
    assert.equal((await fetch(base + "/api/data-plan-categories?networkId=n1")).status, 503);
    assert.equal((await fetch(base + "/api/data-plans/page?networkId=n1&category=monthly")).status, 503);
    assert.equal(childReads, 0);
  });
});

test("paginated endpoint signs continuation cursor and validates it against request scope", async () => {
  let lastQuery;
  await withApi({
    readCollectionPage: async (_collection, options) => {
      lastQuery = options;
      return {
        documents: [],
        hasMore: true,
        nextCursor: [true, 3, 600, "plan-next"],
      };
    },
  }, async (base) => {
    const first = await fetch(base + "/api/data-plans/page?networkId=n1&category=monthly");
    const token = (await first.json()).nextCursor;
    assert.equal(typeof token, "string");
    const next = await fetch(base + "/api/data-plans/page?networkId=n1&category=monthly&cursor=" + encodeURIComponent(token));
    assert.equal(next.status, 200);
    assert.deepEqual(lastQuery.startAfter, [true, 3, 600, "plan-next"]);
    const mismatch = await fetch(base + "/api/data-plans/page?networkId=n2&category=monthly&cursor=" + encodeURIComponent(token));
    assert.equal(mismatch.status, 400);
  });
});

test("paginated endpoint rejects invalid cursors and missing migration readiness", async () => {
  await withApi({
    readDocument: async () => null,
  }, async (base) => {
    const invalid = await fetch(base + "/api/data-plans/page?networkId=n1&category=monthly&cursor=bad");
    assert.equal(invalid.status, 400);
    const notReady = await fetch(base + "/api/data-plans/page?networkId=n1&category=monthly");
    assert.equal(notReady.status, 503);
  });
});

test("pagination fails closed when cursor signing is not configured", async () => {
  await withApi({ cursorSecret: "weak" }, async (base) => {
    assert.equal((await fetch(base + "/api/data-plan-categories?networkId=n1")).status, 503);
    assert.equal((await fetch(base + "/api/data-plans/page?networkId=n1&category=monthly")).status, 503);
  });
});


test("paginated pages exclude malformed plans just like the legacy public catalogue", async () => {
  await withApi({
    readCollectionPage: async () => ({
      documents: [
        { id: "valid", data: { networkId: "n1", name: "1GB", dataAmount: "1GB", price: 500, category: "monthly", categoryLabel: "Monthly", featured: false, sortOrder: 1 } },
        { id: "no-price", data: { networkId: "n1", name: "Free", dataAmount: "1GB", price: 0, category: "monthly", categoryLabel: "Monthly", featured: false, sortOrder: 2 } },
        { id: "no-name", data: { networkId: "n1", name: "", dataAmount: "2GB", price: 700, category: "monthly", categoryLabel: "Monthly", featured: false, sortOrder: 3 } },
      ],
      hasMore: false,
      nextCursor: null,
    }),
  }, async (base) => {
    const response = await fetch(base + "/api/data-plans/page?networkId=n1&category=monthly");
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).plans.map((plan) => plan.id), ["valid"]);
  });
});

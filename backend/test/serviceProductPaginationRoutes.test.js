import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { createServiceProductPaginationRouter } from "../src/serviceProductPaginationRoutes.js";

const SECRET = "test-only-service-product-cursor-secret-32-bytes";

async function withApi({
  readCollectionPage = async () => ({ documents: [], hasMore: false, nextCursor: null }),
  serviceStatus = "active",
  duplicateService = false,
  getDb = () => ({ getAll: async () => [] }),
  cursorSecret = SECRET,
  pageSize = 2,
  adminPageSize = 2,
  superAdmin = true,
  recordReadAccess = async () => {},
} = {}, run) {
  const app = express();
  app.use("/api", createServiceProductPaginationRouter({
    readCollectionPage: async (collection, options) => {
      if (collection === "serviceCatalog") {
        const serviceName = options?.filters?.[0]?.[2];
        const allowed = new Set(["Gift Cards", "Foreign Numbers", "Cable TV", "Electricity"]);
        if (!allowed.has(serviceName)) return { documents: [], hasMore: false, nextCursor: null };
        const record = { id: serviceName.toLowerCase().replace(/[^a-z0-9]+/g, "-"), data: { name: serviceName, status: serviceStatus } };
        return { documents: duplicateService ? [record, { ...record, id: record.id + "-duplicate" }] : [record], hasMore: false, nextCursor: null };
      }
      return readCollectionPage(collection, options);
    },
    getDb,
    requireFirebaseAuth: (_req, _res, next) => next(),
    requireSuperAdmin: (_req, res, next) => superAdmin ? next() : res.status(403).json({ error: "Super administrator access is required." }),
    recordReadAccess,
    cursorSecret, pageSize, adminPageSize,
  }));
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  try { await run("http://127.0.0.1:" + address.port); }
  finally { await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
}

test("customer service product page is bounded, service-scoped and excludes private fields", async () => {
  let query;
  await withApi({
    readCollectionPage: async (...args) => {
      query = args;
      return {
        documents: [
          { id: "p1", data: { service: "gift_cards", name: "Apple", active: true, sortOrder: 1, price: 10, metadata: "legacy-secret" } },
          { id: "p2", data: { service: "gift_cards", name: "Amazon", active: false, sortOrder: 2, price: 20 } },
        ],
        hasMore: true, nextCursor: [1, "Apple", "p1"],
      };
    },
  }, async (base) => {
    const response = await fetch(base + "/api/service-products/page?service=gift_cards");
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body.products.map((item) => item.id), ["p1"]);
    assert.equal("metadata" in body.products[0], false);
    assert.equal(body.hasMore, true);
    assert.equal(typeof body.nextCursor, "string");
    assert.deepEqual(query, ["serviceProducts", {
      filters: [["service", "==", "gift_cards"], ["active", "==", true]],
      orderBy: [
        { field: "sortOrder", direction: "asc" },
        { field: "name", direction: "asc" },
        { field: "__name__", direction: "asc" },
      ],
      limit: 2, startAfter: [],
    }]);
  });
});

test("public catalogue projection hides private product configuration and never reads private documents", async () => {
  let privateConfigReads = 0;
  await withApi({
    readCollectionPage: async () => ({
      documents: [{
        id: "public-item",
        data: {
          service: "gift_cards",
          name: "Gift Card",
          description: "Public description",
          imageUrl: "https://example.com/product.png",
          category: "Digital",
          price: 25,
          currency: "NGN",
          sortOrder: 1,
          active: true,
          metadata: "LEGACY_PRIVATE_NOTE",
          providerConfig: { secret: "DO_NOT_EXPOSE" },
          apiKey: "private-api-key",
          ownerUid: "another-owner",
          customerEmail: "private@example.test",
        },
      }],
      hasMore: false,
      nextCursor: null,
    }),
    getDb: () => {
      privateConfigReads += 1;
      throw new Error("Customer catalogue must never read private product config.");
    },
  }, async (base) => {
    const response = await fetch(base + "/api/service-products/page?service=gift_cards");
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.products.length, 1);
    assert.deepEqual(Object.keys(body.products[0]).sort(), [
      "active", "category", "currency", "description", "id", "imageUrl",
      "name", "price", "service", "sortOrder",
    ].sort());
    const serialized = JSON.stringify(body);
    for (const secret of ["LEGACY_PRIVATE_NOTE", "DO_NOT_EXPOSE", "private-api-key", "another-owner", "private@example.test"]) {
      assert.equal(serialized.includes(secret), false);
    }
    assert.equal(privateConfigReads, 0);
  });
});

test("customer service products are hidden when their parent service is not active", async () => {
  let productReads = 0;
  await withApi({
    serviceStatus: "coming_soon",
    readCollectionPage: async () => { productReads += 1; return { documents: [], hasMore: false, nextCursor: null }; },
  }, async (base) => {
    for (const service of ["gift_cards", "foreign_numbers", "cable_tv", "electricity"]) {
      const response = await fetch(base + "/api/service-products/page?service=" + service);
      assert.equal(response.status, 404);
    }
    assert.equal(productReads, 0);
  });
});

test("customer service-product reads fail closed when parent service records are duplicated", async () => {
  await withApi({ duplicateService: true }, async (base) => {
    const response = await fetch(base + "/api/service-products/page?service=gift_cards");
    assert.equal(response.status, 503);
  });
});

test("admin service-product catalogue remains available for repair when public service is disabled", async () => {
  let adminReads = 0;
  await withApi({
    serviceStatus: "disabled",
    getDb: () => ({
      collection: () => ({ doc: (id) => ({ id }) }),
      getAll: async () => [{ id: "p1", exists: false, data: () => ({}) }],
    }),
    readCollectionPage: async (collection) => {
      if (collection === "serviceCatalog") return { documents: [{ id: "gift-cards", data: { name: "Gift Cards", status: "disabled" } }], hasMore: false, nextCursor: null };
      adminReads += 1;
      return { documents: [{ id: "p1", data: { service: "gift_cards", name: "Legacy", active: false, price: 10, sortOrder: 1 } }], hasMore: false, nextCursor: null };
    },
  }, async (base) => {
    const response = await fetch(base + "/api/admin/service-products?service=gift_cards");
    assert.equal(response.status, 200);
    assert.equal(adminReads, 1);
  });
});

test("customer cursor is signed and bound to the selected service", async () => {
  await withApi({
    readCollectionPage: async () => ({ documents: [], hasMore: true, nextCursor: [1, "Apple", "p1"] }),
  }, async (base) => {
    const first = await fetch(base + "/api/service-products/page?service=gift_cards");
    const token = (await first.json()).nextCursor;
    const next = await fetch(base + "/api/service-products/page?service=gift_cards&cursor=" + encodeURIComponent(token));
    assert.equal(next.status, 200);
    const mismatch = await fetch(base + "/api/service-products/page?service=electricity&cursor=" + encodeURIComponent(token));
    assert.equal(mismatch.status, 400);
    assert.equal((await fetch(base + "/api/service-products/page?service=gift_cards&cursor=bad")).status, 400);
  });
});

test("admin product page is protected, bounded and attaches private config only on admin response", async () => {
  let query;
  let requestedPrivateIds = [];
  let auditAction = null;
  await withApi({
    readCollectionPage: async (...args) => {
      query = args;
      return {
        documents: [
          { id: "p1", data: { service: "gift_cards", name: "Apple", active: false, sortOrder: 1, price: 10 } },
          { id: "legacy-broken", data: { service: "gift_cards", active: true } },
        ],
        hasMore: false, nextCursor: null,
      };
    },
    recordReadAccess: async (_req, action) => { auditAction = action; },
    getDb: () => ({
      collection: (name) => ({ doc: (id) => ({ name, id }) }),
      getAll: async (...refs) => {
        requestedPrivateIds = refs.map((ref) => ref.id);
        return [
          { id: "p1", exists: true, data: () => ({ metadata: "provider-config" }) },
          { id: "legacy-broken", exists: false, data: () => ({}) },
        ];
      },
    }),
  }, async (base) => {
    const response = await fetch(base + "/api/admin/service-products?service=gift_cards");
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.products[0].metadata, "provider-config");
    assert.equal(body.products.length, 2);
    assert.equal(body.products[1].id, "legacy-broken");
    assert.equal(body.products[1].name, "");
    assert.deepEqual(requestedPrivateIds, ["p1", "legacy-broken"]);
    assert.equal(auditAction, "admin_service_products_page");
    assert.equal(query[1].limit, 2);
    assert.deepEqual(query[1].filters, [["service", "==", "gift_cards"]]);
    assert.deepEqual(query[1].orderBy, [{ field: "__name__", direction: "asc" }]);
  });
});


test("admin service-product response suppresses credential-like private and legacy notes", async () => {
  await withApi({
    readCollectionPage: async () => ({
      documents: [
        { id: "private-risk", data: { service: "gift_cards", name: "Private risk", active: false, sortOrder: 1, price: 10 } },
        { id: "legacy-risk", data: { service: "gift_cards", name: "Legacy risk", active: false, sortOrder: 2, price: 20, metadata: 'api_key="legacy-secret-value"' } },
      ],
      hasMore: false, nextCursor: null,
    }),
    getDb: () => ({
      collection: (name) => ({ doc: (id) => ({ name, id }) }),
      getAll: async () => [
        { id: "private-risk", exists: true, data: () => ({ metadata: "PAYSTACK_SECRET_KEY=sk_live_12345678901234567890" }) },
        { id: "legacy-risk", exists: false, data: () => ({}) },
      ],
    }),
  }, async (base) => {
    const response = await fetch(base + "/api/admin/service-products?service=gift_cards");
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body.products.map((item) => item.metadata), ["", ""]);
    assert.equal(JSON.stringify(body).includes("sk_live_"), false);
    assert.equal(JSON.stringify(body).includes("legacy-secret-value"), false);
  });
});

test("admin catalogue reads are audited before product and private-config reads", async () => {
  const order = [];
  await withApi({
    recordReadAccess: async (_req, action) => {
      order.push("audit:" + action);
    },
    readCollectionPage: async (collection) => {
      order.push("catalogue:" + collection);
      return {
        documents: [{
          id: "p1",
          data: { service: "gift_cards", name: "Gift Card", active: false, price: 10, sortOrder: 1 },
        }],
        hasMore: false,
        nextCursor: null,
      };
    },
    getDb: () => ({
      collection: () => ({ doc: (id) => ({ id }) }),
      getAll: async () => {
        order.push("private-config");
        return [{ id: "p1", exists: true, data: () => ({ metadata: "safe internal note" }) }];
      },
    }),
  }, async (base) => {
    const response = await fetch(base + "/api/admin/service-products?service=gift_cards");
    assert.equal(response.status, 200);
    assert.deepEqual(order, [
      "audit:admin_service_products_page",
      "catalogue:serviceProducts",
      "private-config",
    ]);
  });
});

test("private service-product reads fail closed when access audit persistence fails", async () => {
  let sourceRead = false;
  await withApi({
    recordReadAccess: async () => {
      throw Object.assign(new Error("private storage error"), { code: "unavailable" });
    },
    readCollectionPage: async () => {
      sourceRead = true;
      return { documents: [], hasMore: false, nextCursor: null };
    },
  }, async (base) => {
    const response = await fetch(base + "/api/admin/service-products?service=gift_cards");
    assert.equal(response.status, 503);
    assert.equal(sourceRead, false);
  });
});

test("ordinary administrators cannot access the private service-product admin page", async () => {
  await withApi({ superAdmin: false }, async (base) => {
    const response = await fetch(base + "/api/admin/service-products?service=gift_cards");
    assert.equal(response.status, 403);
  });
});

test("pagination fails closed without a strong cursor secret and rejects invalid service", async () => {
  await withApi({ cursorSecret: "weak" }, async (base) => {
    assert.equal((await fetch(base + "/api/service-products/page?service=gift_cards")).status, 503);
  });
  await withApi({}, async (base) => {
    assert.equal((await fetch(base + "/api/service-products/page?service=unknown")).status, 400);
  });
});

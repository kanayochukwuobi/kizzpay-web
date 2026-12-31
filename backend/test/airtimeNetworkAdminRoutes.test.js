import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { createAirtimeNetworkAdminRouter } from "../src/airtimeNetworkAdminRoutes.js";
import { createAdminAuditRecorder } from "../src/adminAuditRecorder.js";

async function withApi(run, {
  authorized = true,
  actorUid = "admin-1",
  failOutbox = false,
  simulateRetry = false,
} = {}) {
  const networks = new Map();
  const dataPlans = new Map();
  const auditRecords = new Map();
  const transactionAuditIds = [];
  const referenceQueries = [];
  const legacyEvents = [];
  let networkSequence = 0;

  function makeRef(collectionName, id) {
    return {
      collectionName,
      id,
      path: collectionName + "/" + id,
    };
  }

  const db = {
    collection(name) {
      assert.ok(["airtimeNetworks", "dataPlans", "adminAuditOutbox"].includes(name));
      return {
        doc(id) {
          const nextId = id || (name === "airtimeNetworks"
            ? "network-" + (++networkSequence)
            : "unexpected-audit-id");
          return makeRef(name, nextId);
        },
        where(field, operator, value) {
          assert.equal(name, "dataPlans");
          assert.equal(field, "networkId");
          assert.equal(operator, "==");
          return {
            collectionName: name,
            query: { field, operator, value, limit: null },
            limit(count) {
              return {
                collectionName: name,
                query: { field, operator, value, limit: count },
              };
            },
          };
        },
      };
    },
    async runTransaction(callback) {
      const execute = async () => {
        const staged = [];
        const transaction = {
          async get(ref) {
            if (ref.collectionName === "dataPlans" && ref.query) {
              referenceQueries.push({ ...ref.query });
              const matches = [...dataPlans.entries()]
                .filter(([, plan]) => plan?.[ref.query.field] === ref.query.value)
                .slice(0, ref.query.limit ?? undefined)
                .map(([id, data]) => ({ id, data }));
              return { empty: matches.length === 0, size: matches.length, docs: matches };
            }
            const source = ref.collectionName === "airtimeNetworks" ? networks : auditRecords;
            const value = source.get(ref.id);
            return { exists: source.has(ref.id), data: () => value };
          },
          create(ref, data) {
            if (ref.collectionName === "adminAuditOutbox") {
              transactionAuditIds.push(ref.id);
              if (failOutbox) throw new Error("synthetic outbox create failure");
            }
            staged.push({ operation: "create", ref, data: { ...data } });
          },
          set(ref, data, options) {
            staged.push({ operation: "set", ref, data: { ...data }, merge: options?.merge === true });
          },
          delete(ref) {
            staged.push({ operation: "delete", ref });
          },
        };
        const result = await callback(transaction);
        return { staged, result };
      };

      const firstAttempt = await execute();
      const committedAttempt = simulateRetry ? await execute() : firstAttempt;

      for (const item of committedAttempt.staged) {
        if (item.operation === "create") {
          const source = item.ref.collectionName === "airtimeNetworks" ? networks : auditRecords;
          if (source.has(item.ref.id)) throw new Error("synthetic already-exists");
        }
      }
      for (const item of committedAttempt.staged) {
        const source = item.ref.collectionName === "airtimeNetworks" ? networks : auditRecords;
        if (item.operation === "create") source.set(item.ref.id, item.data);
        else if (item.operation === "delete") source.delete(item.ref.id);
        else source.set(item.ref.id, item.merge ? { ...(source.get(item.ref.id) || {}), ...item.data } : item.data);
      }
      return committedAttempt.result;
    },
  };

  const app = express();
  app.use(express.json());
  app.use("/api", (req, _res, next) => {
    if (authorized) req.firebaseUser = { uid: actorUid };
    next();
  });
  app.use("/api", createAdminAuditRecorder({
    writeEvent: async (event) => { legacyEvents.push(event); },
    retryDelay: async () => {},
  }));
  app.use("/api/admin/airtime-networks", createAirtimeNetworkAdminRouter({
    getDb: () => db,
    requireFirebaseAuth: (req, res, next) => {
      if (!authorized) return res.status(401).json({ error: "Authentication required." });
      next();
    },
    requireAdmin: (_req, _res, next) => next(),
  }));

  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  try {
    await run("http://127.0.0.1:" + address.port, {
      networks, dataPlans, auditRecords, transactionAuditIds, legacyEvents, referenceQueries,
    });
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

const valid = {
  name: "MTN",
  code: "MTN",
  logoUrl: "https://example.com/mtn.png",
  prefixes: ["0803", "0806"],
  status: "active",
  sortOrder: 1,
};

test("airtime network create, update, status and delete commit an audit row with each mutation", async () => {
  await withApi(async (base, state) => {
    const created = await fetch(base + "/api/admin/airtime-networks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...valid, unrecognizedInput: "must-not-be-audited" }),
    });
    assert.equal(created.status, 201);
    const { id } = await created.json();
    assert.equal(state.networks.get(id).code, "MTN");

    let events = [...state.auditRecords.values()];
    assert.equal(events.length, 1);
    assert.equal(events[0].action, "airtime_network_created");
    assert.equal(events[0].actorUid, "admin-1");
    assert.equal(events[0].resourceId, id);
    assert.deepEqual(events[0].changedFields, ["active", "code", "logoUrl", "name", "prefixes", "sortOrder", "status"]);
    assert.equal(JSON.stringify(events[0]).includes("https://example.com/mtn.png"), false);
    assert.equal(JSON.stringify(events[0]).includes("must-not-be-audited"), false);

    const status = await fetch(base + "/api/admin/airtime-networks/" + id + "/status", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "coming_soon" }),
    });
    assert.equal(status.status, 200);
    assert.equal(state.networks.get(id).active, false);

    const updated = await fetch(base + "/api/admin/airtime-networks/" + id, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...valid, name: "MTN Nigeria" }),
    });
    assert.equal(updated.status, 200);
    assert.equal(state.networks.get(id).name, "MTN Nigeria");

    const removed = await fetch(base + "/api/admin/airtime-networks/" + id, { method: "DELETE" });
    assert.equal(removed.status, 200);
    assert.equal(state.networks.has(id), false);

    events = [...state.auditRecords.values()];
    assert.equal(events.length, 4);
    assert.deepEqual(events.map((event) => event.action).sort(), [
      "airtime_network_created",
      "airtime_network_deleted",
      "airtime_network_status_changed",
      "airtime_network_updated",
    ]);
    assert.equal(state.legacyEvents.length, 0);
  });
});

test("network writes roll back when the audit outbox create fails", async () => {
  await withApi(async (base, state) => {
    const response = await fetch(base + "/api/admin/airtime-networks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(valid),
    });
    assert.equal(response.status, 500);
    assert.equal(state.networks.size, 0);
    assert.equal(state.auditRecords.size, 0);
  }, { failOutbox: true });
});

test("transaction callback retries reuse the same audit event identity", async () => {
  await withApi(async (base, state) => {
    const response = await fetch(base + "/api/admin/airtime-networks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(valid),
    });
    assert.equal(response.status, 201);
    assert.equal(state.transactionAuditIds.length, 2);
    assert.equal(state.transactionAuditIds[0], state.transactionAuditIds[1]);
    assert.equal(state.auditRecords.size, 1);
  }, { simulateRetry: true });
});


test("airtime network deletion is blocked while a data plan references the network", async () => {
  await withApi(async (base, state) => {
    state.networks.set("network-1", { ...valid });
    state.dataPlans.set("plan-1", {
      name: "1GB",
      networkId: "network-1",
      status: "disabled",
    });

    const response = await fetch(base + "/api/admin/airtime-networks/network-1", {
      method: "DELETE",
    });
    const body = await response.json();

    assert.equal(response.status, 409);
    assert.match(body.error, /data plans reference it/i);
    assert.equal(state.networks.has("network-1"), true);
    assert.equal(state.dataPlans.has("plan-1"), true);
    assert.equal(state.auditRecords.size, 0);
    assert.deepEqual(state.referenceQueries, [{
      field: "networkId",
      operator: "==",
      value: "network-1",
      limit: 1,
    }]);
  });
});

test("airtime network mutation rejects invalid fields, unknown status and missing records", async () => {
  await withApi(async (base) => {
    const invalidResponse = await fetch(base + "/api/admin/airtime-networks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...valid, logoUrl: "javascript:alert(1)" }),
    });
    assert.equal(invalidResponse.status, 400);

    const statusResponse = await fetch(base + "/api/admin/airtime-networks/network-1/status", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "unknown" }),
    });
    assert.equal(statusResponse.status, 400);

    const missingResponse = await fetch(base + "/api/admin/airtime-networks/not-found", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(valid),
    });
    assert.equal(missingResponse.status, 404);
  });
});

test("airtime network writes reject credential-bearing logo URLs and invalid document IDs", async () => {
  await withApi(async (base, state) => {
    const unsafeLogo = await fetch(base + "/api/admin/airtime-networks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...valid, logoUrl: "https://user:password@example.com/logo.png" }),
    });
    assert.equal(unsafeLogo.status, 400);
    assert.equal(state.networks.size, 0);

    const invalidId = await fetch(base + "/api/admin/airtime-networks/__reserved__", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(valid),
    });
    assert.equal(invalidId.status, 400);
    assert.equal(state.networks.size, 0);
    assert.equal(state.auditRecords.size, 0);
  });
});

test("airtime network mutation requires authentication and a verified actor UID", async () => {
  await withApi(async (base) => {
    const unauthorized = await fetch(base + "/api/admin/airtime-networks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(valid),
    });
    assert.equal(unauthorized.status, 401);
  }, { authorized: false });

  await withApi(async (base) => {
    const response = await fetch(base + "/api/admin/airtime-networks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(valid),
    });
    assert.equal(response.status, 401);
  }, { actorUid: "" });
});

import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { Timestamp } from "firebase-admin/firestore";
import { createWithdrawalReversalCaseRouter } from "../src/withdrawalReversalCaseRoutes.js";

const cursorSecret = "synthetic-cursor-secret-with-at-least-32-bytes";
const requestId = "a".repeat(64);

const safeCase = {
  requestId,
  status: "review_required",
  source: "paystack_webhook",
  providerEventType: "transfer.reversed",
  signalCount: 2,
  firstSignalAt: "2026-12-30T10:00:00.000Z",
  lastSignalAt: "2026-12-30T10:05:00.000Z",
  createdAt: "2026-12-30T10:00:00.000Z",
  updatedAt: "2026-12-30T10:05:00.000Z",
  originalSettlementLedgerPresent: true,
  ownerUid: "private-owner",
  firstWebhookEventId: "b".repeat(64),
  providerReference: "must-not-be-exposed",
  amountMinor: 999999,
};

async function withApi(run, { authenticated = true, authorized = true, readPage } = {}) {
  const calls = [];
  const app = express();
  app.use("/api", createWithdrawalReversalCaseRouter({
    readCollectionPage: async (...args) => {
      calls.push(args);
      return readPage ? readPage(...args) : {
        documents: [{ id: requestId, data: safeCase }],
        hasMore: false,
        nextCursor: null,
      };
    },
    requireFirebaseAuth(req, res, next) {
      if (!authenticated) return res.status(401).json({ error: "Authentication required." });
      req.firebaseUser = { uid: "reviewer-1" };
      next();
    },
    requireSuperAdmin(_req, res, next) {
      if (!authorized) return res.status(403).json({ error: "Super administrator required." });
      next();
    },
    cursorSecret,
  }));
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await run("http://127.0.0.1:" + server.address().port, calls);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

test("reversal review queue is bounded, super-admin only and returns a minimal safe projection", async () => {
  await withApi(async (base, calls) => {
    const response = await fetch(base + "/api/admin/withdrawal-reversal-cases/page");
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const body = await response.json();
    assert.equal(body.compensationEnabled, false);
    assert.equal(body.cases.length, 1);
    assert.deepEqual(body.cases[0], {
      id: requestId,
      requestId,
      status: "review_required",
      signalCount: 2,
      source: "paystack_webhook",
      firstSignalAt: "2026-12-30T10:00:00.000Z",
      lastSignalAt: "2026-12-30T10:05:00.000Z",
      createdAt: "2026-12-30T10:00:00.000Z",
      updatedAt: "2026-12-30T10:05:00.000Z",
      originalSettlementLedgerPresent: true,
    });
    const serialized = JSON.stringify(body);
    assert.equal(serialized.includes("private-owner"), false);
    assert.equal(serialized.includes("must-not-be-exposed"), false);
    assert.equal(serialized.includes("999999"), false);
    assert.deepEqual(calls[0], ["withdrawalReversalCases", {
      filters: [["status", "==", "review_required"]],
      orderBy: [
        { field: "createdAt", direction: "desc" },
        { field: "__name__", direction: "desc" },
      ],
      limit: 50,
      startAfter: [],
    }]);
  });
});

test("reversal review queue rejects unauthenticated and non-super-admin callers before reading", async () => {
  await withApi(async (base, calls) => {
    const response = await fetch(base + "/api/admin/withdrawal-reversal-cases/page");
    assert.equal(response.status, 401);
    assert.equal(calls.length, 0);
  }, { authenticated: false });

  await withApi(async (base, calls) => {
    const response = await fetch(base + "/api/admin/withdrawal-reversal-cases/page");
    assert.equal(response.status, 403);
    assert.equal(calls.length, 0);
  }, { authorized: false });
});

test("reversal review queue hides malformed records and rejects invalid cursors", async () => {
  await withApi(async (base) => {
    const response = await fetch(base + "/api/admin/withdrawal-reversal-cases/page?cursor=not-a-cursor");
    assert.equal(response.status, 400);
  });

  await withApi(async (base) => {
    const response = await fetch(base + "/api/admin/withdrawal-reversal-cases/page");
    const body = await response.json();
    assert.equal(body.cases.length, 0);
  }, {
    readPage: async () => ({
      documents: [{
        id: requestId,
        data: { ...safeCase, ownerUid: "private", status: "compensated" },
      }],
      hasMore: false,
      nextCursor: null,
    }),
  });
});


test("reversal review cursor safely paginates real Firestore Timestamp values", async () => {
  const timestamp = Timestamp.fromDate(new Date("2026-12-30T10:00:00.000Z"));
  const readOptions = [];
  await withApi(async (base) => {
    const first = await fetch(base + "/api/admin/withdrawal-reversal-cases/page");
    assert.equal(first.status, 200);
    const firstBody = await first.json();
    assert.equal(firstBody.hasMore, true);
    assert.equal(typeof firstBody.nextCursor, "string");

    const second = await fetch(
      base + "/api/admin/withdrawal-reversal-cases/page?cursor=" + encodeURIComponent(firstBody.nextCursor),
    );
    assert.equal(second.status, 200);
    const secondBody = await second.json();
    assert.equal(secondBody.hasMore, false);

    assert.equal(readOptions.length, 2);
    assert.ok(readOptions[1].startAfter[0] instanceof Date);
    assert.equal(readOptions[1].startAfter[0].toISOString(), "2026-12-30T10:00:00.000Z");
    assert.equal(readOptions[1].startAfter[1], requestId);
  }, {
    readPage: async (_collectionName, options) => {
      readOptions.push(options);
      return readOptions.length === 1
        ? {
          documents: [{ id: requestId, data: {
            ...safeCase,
            createdAt: timestamp,
            firstSignalAt: timestamp,
            lastSignalAt: timestamp,
            updatedAt: timestamp,
          } }],
          hasMore: true,
          nextCursor: [timestamp, requestId],
        }
        : { documents: [], hasMore: false, nextCursor: null };
    },
  });
});

test("reversal review rejects malformed Firestore timestamp cursor values", async () => {
  await withApi(async (base) => {
    const response = await fetch(base + "/api/admin/withdrawal-reversal-cases/page");
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("cache-control"), "no-store");
  }, {
    readPage: async () => ({
      documents: [],
      hasMore: true,
      nextCursor: [{ toDate() { throw new Error("malformed timestamp"); } }, requestId],
    }),
  });
});

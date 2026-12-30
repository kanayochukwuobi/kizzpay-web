import { createHash } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { createDataPlanCursorCodec } from "../src/dataPlanCursor.js";
import { createRefundHistoryRouter } from "../src/refundHistoryRoutes.js";

const cursorSecret = "synthetic-refund-history-cursor-secret-32-bytes";
const reference = "kizzpay_0123456789abcdef0123456789abcdef";
const paymentId = createHash("sha256").update(reference).digest("hex");
const providerRefundId = 123456;
const refundDocumentId = createHash("sha256").update(paymentId + "\0" + providerRefundId).digest("hex");
const cursorCodec = createDataPlanCursorCodec({ secret: cursorSecret });
const safePayment = {
  reference, ownerUid: "private-customer-uid", amountMinor: 250000, currency: "NGN",
  status: "credited", createdAt: "2026-12-20T10:00:00.000Z",
  refundStatus: "processed", refundAmountMinor: 250000, refundProcessedAmountMinor: 250000,
  refundRecordCount: 1, refundProviderIds: [providerRefundId],
  refundTransactionAmountMinor: 250000, refundSettlementRequired: true,
};
const safeRefund = {
  schemaVersion: 1, paymentId, providerRefundId, transactionId: 987654,
  status: "processed", amountMinor: 250000, currency: "NGN", domain: "test",
  refundReference: "refund_ref_123", providerUpdatedAt: "2026-12-30T10:05:00.000Z",
  observedAt: "2026-12-30T10:06:00.000Z",
};

async function withApi(run, {
  authenticated = true, authorized = true,
  paymentDocument = { id: paymentId, data: safePayment },
  readPage, cursorSecretValue = cursorSecret, recordAttempt = async () => {},
} = {}) {
  const documentCalls = [];
  const pageCalls = [];
  const auditCalls = [];
  const app = express();
  app.use("/api", createRefundHistoryRouter({
    readDocument: async (...args) => { documentCalls.push(args); return paymentDocument; },
    readCollectionPage: async (...args) => {
      pageCalls.push(args);
      return readPage ? readPage(...args) : {
        documents: [{ id: refundDocumentId, data: safeRefund }], hasMore: false, nextCursor: null,
      };
    },
    requireFirebaseAuth(req, res, next) {
      if (!authenticated) return res.status(401).json({ error: "Authentication required." });
      req.firebaseUser = { uid: "verified-super-admin" };
      next();
    },
    requireSuperAdmin(_req, res, next) {
      if (!authorized) return res.status(403).json({ error: "Super administrator required." });
      next();
    },
    async recordAccessAttempt(req) {
      auditCalls.push(req.firebaseUser?.uid || null);
      await recordAttempt(req);
    },
    cursorSecret: cursorSecretValue,
  }));
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await run("http://127.0.0.1:" + server.address().port, { documentCalls, pageCalls, auditCalls });
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

test("refund history is super-admin only and returns an allowlisted per-refund projection", async () => {
  await withApi(async (base, calls) => {
    const response = await fetch(base + "/api/admin/refund-history/page?reference=" + reference);
    assert.equal(response.status, 200);
    assert.deepEqual(calls.auditCalls, ["verified-super-admin"]);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const body = await response.json();
    assert.deepEqual(body.payment, {
      reference, amountMinor: 250000, currency: "NGN", paymentStatus: "credited",
      createdAt: "2026-12-20T10:00:00.000Z", refundStatus: "processed",
      refundAmountMinor: 250000, refundProcessedAmountMinor: 250000, refundRecordCount: 1,
      refundSettlementRequired: true, journalStatus: "available", transactionAmountMinor: 250000,
    });
    assert.deepEqual(body.refunds, [{
      providerRefundId, transactionId: 987654, status: "processed", amountMinor: 250000,
      currency: "NGN", domain: "test", refundReference: "refund_ref_123",
      providerUpdatedAt: "2026-12-30T10:05:00.000Z",
    }]);
    const serialized = JSON.stringify(body);
    for (const secret of ["private-customer-uid", paymentId, refundDocumentId, "observedAt"]) {
      assert.equal(serialized.includes(secret), false);
    }
    assert.deepEqual(calls.documentCalls, [["walletPayments", paymentId]]);
    assert.deepEqual(calls.pageCalls[0], ["walletPaymentRefunds", {
      filters: [["paymentId", "==", paymentId]],
      orderBy: [
        { field: "providerUpdatedAt", direction: "desc" },
        { field: "__name__", direction: "desc" },
      ],
      limit: 50,
      startAfter: [],
    }]);
  });
});

test("refund history rejects unauthenticated and non-super-admin callers before reading", async () => {
  await withApi(async (base, calls) => {
    const response = await fetch(base + "/api/admin/refund-history/page?reference=" + reference);
    assert.equal(response.status, 401);
    assert.equal(calls.documentCalls.length, 0);
    assert.equal(calls.pageCalls.length, 0);
    assert.equal(calls.auditCalls.length, 0);
  }, { authenticated: false });
  await withApi(async (base, calls) => {
    const response = await fetch(base + "/api/admin/refund-history/page?reference=" + reference);
    assert.equal(response.status, 403);
    assert.equal(calls.documentCalls.length, 0);
    assert.equal(calls.pageCalls.length, 0);
    assert.equal(calls.auditCalls.length, 0);
  }, { authorized: false });
});

test("refund history fails closed before reading payment data when the access audit cannot persist", async () => {
  await withApi(async (base, calls) => {
    const response = await fetch(base + "/api/admin/refund-history/page?reference=" + reference);
    assert.equal(response.status, 503);
    assert.equal(calls.auditCalls.length, 1);
    assert.equal(calls.documentCalls.length, 0);
    assert.equal(calls.pageCalls.length, 0);
    assert.match((await response.json()).error, /access audit could not be recorded/);
  }, {
    recordAttempt: async () => {
      throw Object.assign(new Error("private Firestore detail"), { code: "unavailable" });
    },
  });
});

test("refund history validates payment references and hides missing or mismatched payments", async () => {
  await withApi(async (base, calls) => {
    const response = await fetch(base + "/api/admin/refund-history/page?reference=not-a-reference");
    assert.equal(response.status, 400);
    assert.equal(calls.documentCalls.length, 0);
  });
  await withApi(async (base, calls) => {
    const response = await fetch(base + "/api/admin/refund-history/page?reference=" + reference);
    assert.equal(response.status, 404);
    assert.equal(calls.pageCalls.length, 0);
  }, { paymentDocument: null });
  await withApi(async (base, calls) => {
    const response = await fetch(base + "/api/admin/refund-history/page?reference=" + reference);
    assert.equal(response.status, 404);
    assert.equal(calls.pageCalls.length, 0);
  }, { paymentDocument: { id: paymentId, data: { ...safePayment, reference: "other-reference" } } });
});

test("refund history rejects unknown journal fields and invalid deterministic document IDs", async () => {
  await withApi(async (base) => {
    const response = await fetch(base + "/api/admin/refund-history/page?reference=" + reference);
    assert.equal(response.status, 503);
  }, {
    readPage: async () => ({
      documents: [{ id: refundDocumentId, data: { ...safeRefund, customer_note: "private provider note" } }],
      hasMore: false, nextCursor: null,
    }),
  });
  await withApi(async (base) => {
    const response = await fetch(base + "/api/admin/refund-history/page?reference=" + reference);
    assert.equal(response.status, 503);
  }, {
    readPage: async () => ({
      documents: [{ id: "f".repeat(64), data: safeRefund }],
      hasMore: false, nextCursor: null,
    }),
  });
});

test("refund history preserves canonical ISO timestamp strings in page cursors", async () => {
  const timestamp = "2026-12-30T10:05:00.000Z";
  const nextDocumentId = "f".repeat(64);
  const readOptions = [];
  await withApi(async (base, calls) => {
    const first = await fetch(base + "/api/admin/refund-history/page?reference=" + reference);
    assert.equal(first.status, 200);
    const firstBody = await first.json();
    assert.equal(firstBody.hasMore, true);
    assert.equal(typeof firstBody.nextCursor, "string");
    const second = await fetch(base + "/api/admin/refund-history/page?reference=" + reference
      + "&cursor=" + encodeURIComponent(firstBody.nextCursor));
    assert.equal(second.status, 200);
    assert.equal((await second.json()).hasMore, false);
    assert.equal(readOptions.length, 2);
    assert.equal(readOptions[1].startAfter[0], timestamp);
    assert.equal(typeof readOptions[1].startAfter[0], "string");
    assert.equal(readOptions[1].startAfter[1], nextDocumentId);
    assert.equal(calls.pageCalls.length, 2);
  }, {
    readPage: async (_collectionName, options) => {
      readOptions.push(options);
      return readOptions.length === 1
        ? {
          documents: [{ id: refundDocumentId, data: safeRefund }],
          hasMore: true, nextCursor: [timestamp, nextDocumentId],
        }
        : { documents: [], hasMore: false, nextCursor: null };
    },
  });
});

test("refund history cursor is bound to the searched payment reference", async () => {
  const otherPaymentId = "b".repeat(64);
  const cursor = cursorCodec.encode({
    networkId: "wallet_refunds_" + otherPaymentId,
    category: "refund_history",
    values: ["2026-12-30T10:05:00.000Z", "f".repeat(64)],
  });
  await withApi(async (base, calls) => {
    const response = await fetch(base + "/api/admin/refund-history/page?reference=" + reference
      + "&cursor=" + encodeURIComponent(cursor));
    assert.equal(response.status, 400);
    assert.equal(calls.documentCalls.length, 0);
    assert.equal(calls.pageCalls.length, 0);
  });
});

test("refund history fails closed when journal metadata is malformed instead of treating it as legacy", async () => {
  await withApi(async (base, calls) => {
    const response = await fetch(base + "/api/admin/refund-history/page?reference=" + reference);
    assert.equal(response.status, 404);
    assert.equal(calls.pageCalls.length, 0);
  }, {
    paymentDocument: {
      id: paymentId,
      data: { ...safePayment, refundRecordCount: -1 },
    },
  });

  await withApi(async (base, calls) => {
    const response = await fetch(base + "/api/admin/refund-history/page?reference=" + reference);
    assert.equal(response.status, 404);
    assert.equal(calls.pageCalls.length, 0);
  }, {
    paymentDocument: {
      id: paymentId,
      data: { ...safePayment, refundAmountMinor: "250000" },
    },
  });
});

test("refund history reports legacy aggregate-only payments without inventing child records", async () => {
  await withApi(async (base, calls) => {
    const response = await fetch(base + "/api/admin/refund-history/page?reference=" + reference);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.payment.journalStatus, "legacy_summary_only");
    assert.deepEqual(body.refunds, []);
    assert.equal(calls.pageCalls.length, 0);
  }, {
    paymentDocument: {
      id: paymentId,
      data: Object.fromEntries(Object.entries(safePayment)
        .filter(([key]) => !["refundRecordCount", "refundProviderIds"].includes(key))),
    },
  });
});

test("refund history fails closed without a cursor secret", async () => {
  await withApi(async (base, calls) => {
    const response = await fetch(base + "/api/admin/refund-history/page?reference=" + reference);
    assert.equal(response.status, 503);
    assert.equal(calls.documentCalls.length, 0);
  }, { cursorSecretValue: "" });
});

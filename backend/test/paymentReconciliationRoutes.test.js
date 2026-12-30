import test from "node:test";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { buildLedgerDocumentId } from "../src/wallet/firestoreLedgerStore.js";
import { createPaymentReconciliationRouter } from "../src/paymentReconciliationRoutes.js";

const SECRET = "test-only-payment-reconciliation-cursor-secret-32-bytes";
const REFERENCE = "kizzpay_0123456789abcdef0123456789abcdef";

function makeLedger(ownerUid, amountMinor) {
  return {
    ownerUid,
    idempotencyKey: `payment:${REFERENCE}`,
    transaction: {
      ownerUid,
      transactionType: "wallet_funding",
      idempotencyKey: `payment:${REFERENCE}`,
      currency: "NGN",
      totalMinor: amountMinor,
      entries: [
        { accountKind: "wallet", accountId: "spend_NGN", ownerUid, walletType: "spend", currency: "NGN", direction: "credit", amountMinor },
        { accountKind: "system", accountId: "system:payment_clearing:NGN", systemAccount: "payment_clearing", currency: "NGN", direction: "debit", amountMinor },
      ],
    },
  };
}

async function withApi({ documents = [], fundingRequestDocuments = [], webhookEventDocuments = [], paymentPageResponses = [], fundingRequestPageResponses = [], webhookEventPageResponses = [], ledgerById = new Map(), fundingRequests = new Map(), paymentById = new Map(), withdrawalRequests = new Map(), duplicateReferenceCounts = new Map(), ledgerReadFailure = false, parentReadFailure = false, cursorSecret = SECRET, now = () => 1000, requireSuperAdmin = (_req, _res, next) => next() } = {}, run) {
  let readArgs;
  const readCalls = [];
  let paymentPageIndex = 0;
  let fundingRequestPageIndex = 0;
  let webhookPageIndex = 0;
  const webhookEventRecords = new Map(webhookEventDocuments.map((document) => [document.id, document.data]));
  const app = express();
  app.use("/api", createPaymentReconciliationRouter({
    getDb: () => ({
      collection(name) {
        assert.ok(["walletLedger", "walletFundingRequests", "walletPayments", "withdrawalRequests", "paystackWebhookEvents"].includes(name));
        const records = name === "walletLedger" ? ledgerById
          : name === "walletFundingRequests" ? fundingRequests
            : name === "withdrawalRequests" ? withdrawalRequests
              : name === "paystackWebhookEvents" ? webhookEventRecords : paymentById;
        const collection = {
          doc(id) {
            return { async get() {
              if (name === "walletLedger" && ledgerReadFailure) {
                throw new Error("temporary ledger read failure");
              }
              if (name === "walletPayments" && parentReadFailure) {
                throw new Error("temporary parent read failure");
              }
              const value = records.get(id);
              return { exists: Boolean(value), data: () => value };
            } };
          },
          where(field, operator, value) {
            assert.equal(operator, "==");
            const queryFor = (filters) => ({
              where(nextField, nextOperator, nextValue) {
                assert.equal(nextOperator, "==");
                return queryFor([...filters, { field: nextField, value: nextValue }]);
              },
              limit(maximum) {
                return {
                  async get() {
                    const matchingEntries = [...records.entries()]
                      .filter(([, item]) => filters.every(filter => item[filter.field] === filter.value))
                      .slice(0, maximum);
                    const firstFilter = filters.length === 1 ? filters[0] : null;
                    const matchingCount = name === "walletPayments"
                      && firstFilter?.field === "reference"
                      && duplicateReferenceCounts.has(firstFilter.value)
                      ? duplicateReferenceCounts.get(firstFilter.value)
                      : matchingEntries.length;
                    const count = Math.min(maximum, matchingCount);
                    return {
                      docs: Array.from({ length: count }, (_, index) => ({
                        id: matchingEntries[index]?.[0] || "match-" + index,
                        data: () => matchingEntries[index]?.[1] || Object.fromEntries(filters.map(filter => [filter.field, filter.value])),
                      })),
                    };
                  },
                };
              },
            });
            return queryFor([{ field, value }]);
          },
        };
        return collection;
      },
    }),
    readCollectionPage: async (collectionName, ...args) => {
      const call = [collectionName, ...args];
      readCalls.push(call);
      if (!readArgs) readArgs = call;
      if (collectionName === "walletPayments" && paymentPageResponses.length) {
        const configured = paymentPageResponses[paymentPageIndex++];
        if (configured) return configured;
      }
      if (collectionName === "walletFundingRequests" && fundingRequestPageResponses.length) {
        const configured = fundingRequestPageResponses[fundingRequestPageIndex++];
        if (configured) return configured;
      }
      if (collectionName === "paystackWebhookEvents" && webhookEventPageResponses.length) {
        const configured = webhookEventPageResponses[webhookPageIndex++];
        if (configured) return configured;
      }
      const rows = collectionName === "walletFundingRequests" ? fundingRequestDocuments
        : collectionName === "paystackWebhookEvents" ? webhookEventDocuments : documents;
      return { documents: rows, hasMore: false, nextCursor: null };
    },
    requireFirebaseAuth: (_req, _res, next) => next(),
    requireSuperAdmin,
    recordReadAccess: async () => {},
    cursorSecret,
    pageSize: 10,
    now,
  }));
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await run("http://127.0.0.1:" + server.address().port, () => readArgs, () => readCalls);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

test("owner reconciliation classifies matching ledger and pending records without exposing raw identifiers", async () => {
  const ownerUid = "customer-owner-123456";
  const ledgerId = buildLedgerDocumentId(ownerUid, `payment:${REFERENCE}`);
  await withApi({
    documents: [
      { id: createHash("sha256").update(REFERENCE).digest("hex"), data: { reference: REFERENCE, ownerUid, amountMinor: 25000, currency: "NGN", status: "credited", ledgerId, createdAt: "2026-12-23T00:00:00.000Z" } },
      { id: "pending-doc", data: { reference: "kizzpay_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", ownerUid, amountMinor: 5000, currency: "NGN", status: "pending", createdAt: "2026-12-22T00:00:00.000Z" } },
    ],
    ledgerById: new Map([[ledgerId, makeLedger(ownerUid, 25000)]]),
  }, async (base, getReadArgs) => {
    const response = await fetch(base + "/api/admin/payment-reconciliation/page");
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const body = await response.json();
    assert.equal(body.readOnly, true);
    assert.equal(body.records[0].classification, "reconciled");
    assert.equal(body.records[0].ledgerStatus, "matching");
    assert.equal(body.records[0].paymentLedgerLinkStatus, "matching");
    assert.equal(body.records[0].reference.includes(REFERENCE), false);
    assert.equal(body.records[0].ownerUid.includes(ownerUid), false);
    assert.equal(body.records[1].classification, "pending");
    assert.deepEqual(getReadArgs()[0], "walletPayments");
    assert.equal(getReadArgs()[1].limit, 10);
  });
});

test("keeps payment reconciliation records visible when one ledger read fails", async () => {
  const ownerUid = "customer-owner-123456";
  await withApi({
    documents: [{
      id: createHash("sha256").update(REFERENCE).digest("hex"),
      data: {
        reference: REFERENCE, ownerUid, amountMinor: 25000, currency: "NGN",
        status: "credited",
      },
    }],
    ledgerReadFailure: true,
  }, async (base) => {
    const response = await fetch(base + "/api/admin/payment-reconciliation/page");
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.records.length, 1);
    assert.equal(body.records[0].ledgerStatus, "verification_unavailable");
    assert.equal(body.records[0].paymentLedgerLinkStatus, "verification_unavailable");
    assert.equal(body.records[0].classification, "ledger_verification_unavailable");
  });
});

test("flags a credited payment without a matching ledger entry", async () => {
  await withApi({
    documents: [{ id: "payment-doc", data: { reference: REFERENCE, ownerUid: "customer-owner-123456", amountMinor: 25000, currency: "NGN", status: "credited", createdAt: "2026-12-23T00:00:00.000Z" } }],
  }, async (base) => {
    const body = await (await fetch(base + "/api/admin/payment-reconciliation/page")).json();
    assert.equal(body.records[0].classification, "credited_without_ledger");
  });
});

test("classifies an abandoned payment without a ledger entry as abandoned", async () => {
  const ownerUid = "customer-owner-123456";
  await withApi({
    documents: [{ id: "abandoned-doc", data: {
      reference: REFERENCE, ownerUid, amountMinor: 25000,
      currency: "NGN", status: "abandoned",
    } }],
  }, async (base) => {
    const body = await (await fetch(base + "/api/admin/payment-reconciliation/page")).json();
    assert.equal(body.records[0].paymentStatus, "abandoned");
    assert.equal(body.records[0].ledgerStatus, "not_found");
    assert.equal(body.records[0].classification, "abandoned");
  });
});

test("flags an abandoned payment that unexpectedly has a matching ledger entry", async () => {
  const ownerUid = "customer-owner-123456";
  const ledgerId = buildLedgerDocumentId(ownerUid, `payment:${REFERENCE}`);
  await withApi({
    documents: [{ id: "abandoned-doc", data: {
      reference: REFERENCE, ownerUid, amountMinor: 25000,
      currency: "NGN", status: "abandoned",
    } }],
    ledgerById: new Map([[ledgerId, makeLedger(ownerUid, 25000)]]),
  }, async (base) => {
    const body = await (await fetch(base + "/api/admin/payment-reconciliation/page")).json();
    assert.equal(body.records[0].paymentStatus, "abandoned");
    assert.equal(body.records[0].ledgerStatus, "matching");
    assert.equal(body.records[0].classification, "payment_ledger_link_missing");
    assert.equal(body.records[0].paymentLedgerLinkStatus, "missing");
  });
});

test("flags a ledger/payment amount mismatch without changing either record", async () => {
  const ownerUid = "customer-owner-123456";
  const ledgerId = buildLedgerDocumentId(ownerUid, `payment:${REFERENCE}`);
  await withApi({
    documents: [{ id: "payment-doc", data: { reference: REFERENCE, ownerUid, amountMinor: 25000, currency: "NGN", status: "pending", createdAt: "2026-12-23T00:00:00.000Z" } }],
    ledgerById: new Map([[ledgerId, makeLedger(ownerUid, 20000)]]),
  }, async (base) => {
    const body = await (await fetch(base + "/api/admin/payment-reconciliation/page")).json();
    assert.equal(body.records[0].classification, "ledger_mismatch");
    assert.equal(body.records[0].ledgerStatus, "mismatch");
  });
});

test("flags a payment record whose saved ledger link disagrees with its deterministic ledger", async () => {
  const ownerUid = "customer-owner-123456";
  const ledgerId = buildLedgerDocumentId(ownerUid, `payment:${REFERENCE}`);
  await withApi({
    documents: [{ id: "payment-doc", data: {
      reference: REFERENCE, ownerUid, amountMinor: 25000, currency: "NGN",
      status: "credited", ledgerId: "f".repeat(64),
    } }],
    ledgerById: new Map([[ledgerId, makeLedger(ownerUid, 25000)]]),
  }, async (base) => {
    const body = await (await fetch(base + "/api/admin/payment-reconciliation/page")).json();
    assert.equal(body.records[0].ledgerStatus, "matching");
    assert.equal(body.records[0].paymentLedgerLinkStatus, "mismatch");
    assert.equal(body.records[0].classification, "payment_ledger_link_mismatch");
  });
});

test("flags an orphaned saved payment ledger link when its deterministic ledger is absent", async () => {
  const ownerUid = "customer-owner-123456";
  const ledgerId = buildLedgerDocumentId(ownerUid, `payment:${REFERENCE}`);
  await withApi({
    documents: [{ id: "payment-doc", data: {
      reference: REFERENCE, ownerUid, amountMinor: 25000, currency: "NGN",
      status: "credited", ledgerId,
    } }],
  }, async (base) => {
    const body = await (await fetch(base + "/api/admin/payment-reconciliation/page")).json();
    assert.equal(body.records[0].ledgerStatus, "not_found");
    assert.equal(body.records[0].paymentLedgerLinkStatus, "orphaned");
    assert.equal(body.records[0].classification, "payment_ledger_orphaned");
  });
});

test("verifies the payment-to-funding-request parent link", async () => {
  const ownerUid = "customer-owner-123456";
  const requestId = "a".repeat(64);
  const paymentDocumentId = createHash("sha256").update(REFERENCE).digest("hex");
  const ledgerId = buildLedgerDocumentId(ownerUid, `payment:${REFERENCE}`);
  await withApi({
    documents: [{
      id: paymentDocumentId,
      data: {
        reference: REFERENCE, ownerUid, amountMinor: 25000, currency: "NGN",
        status: "credited", ledgerId, idempotencyRequestId: requestId,
        initializationStatus: "ready", createdAt: "2026-12-23T00:00:00.000Z",
      },
    }],
    ledgerById: new Map([[ledgerId, makeLedger(ownerUid, 25000)]]),
    fundingRequests: new Map([[requestId, {
      ownerUid, reference: REFERENCE, amountMinor: 25000, currency: "NGN",
      status: "ready", createdAt: "2026-12-23T00:00:00.000Z",
    }]]),
  }, async (base) => {
    const body = await (await fetch(base + "/api/admin/payment-reconciliation/page")).json();
    assert.equal(body.records[0].fundingRequestLinkStatus, "matching");
    assert.equal(body.records[0].paymentDocumentIdentityStatus, "matching");
  });
});

test("flags a payment whose funding-request parent is missing", async () => {
  const ownerUid = "customer-owner-123456";
  await withApi({
    documents: [{
      id: createHash("sha256").update(REFERENCE).digest("hex"),
      data: {
        reference: REFERENCE, ownerUid, amountMinor: 25000, currency: "NGN",
        status: "pending", idempotencyRequestId: "b".repeat(64),
        initializationStatus: "initializing",
      },
    }],
  }, async (base) => {
    const body = await (await fetch(base + "/api/admin/payment-reconciliation/page")).json();
    assert.equal(body.records[0].fundingRequestLinkStatus, "orphaned");
  });
});

test("flags funding-request records with mismatched owner, reference, amount or currency", async () => {
  const ownerUid = "customer-owner-123456";
  const requestId = "c".repeat(64);
  await withApi({
    documents: [{
      id: createHash("sha256").update(REFERENCE).digest("hex"),
      data: {
        reference: REFERENCE, ownerUid, amountMinor: 25000, currency: "NGN",
        status: "pending", idempotencyRequestId: requestId, initializationStatus: "ready",
      },
    }],
    fundingRequests: new Map([[requestId, {
      ownerUid: "another-owner",
      reference: "kizzpay_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      amountMinor: 50000,
      currency: "USD",
      status: "ready",
    }]]),
  }, async (base) => {
    const body = await (await fetch(base + "/api/admin/payment-reconciliation/page")).json();
    assert.equal(body.records[0].fundingRequestLinkStatus, "mismatch");
  });
});

test("distinguishes a legacy payment without an idempotency reservation pointer", async () => {
  const ownerUid = "customer-owner-123456";
  await withApi({
    documents: [{
      id: createHash("sha256").update(REFERENCE).digest("hex"),
      data: { reference: REFERENCE, ownerUid, amountMinor: 25000, currency: "NGN", status: "pending" },
    }],
  }, async (base) => {
    const body = await (await fetch(base + "/api/admin/payment-reconciliation/page")).json();
    assert.equal(body.records[0].fundingRequestLinkStatus, "not_recorded");
    assert.equal(body.records[0].paymentDocumentIdentityStatus, "matching");
  });
});

test("detects duplicate payment references stored in more than one payment document", async () => {
  const ownerUid = "customer-owner-123456";
  const paymentDocumentId = createHash("sha256").update(REFERENCE).digest("hex");
  await withApi({
    documents: [{
      id: paymentDocumentId,
      data: { reference: REFERENCE, ownerUid, amountMinor: 25000, currency: "NGN", status: "pending" },
    }],
    duplicateReferenceCounts: new Map([[REFERENCE, 2]]),
  }, async (base) => {
    const body = await (await fetch(base + "/api/admin/payment-reconciliation/page")).json();
    assert.equal(body.records[0].paymentDocumentIdentityStatus, "matching");
    assert.equal(body.records[0].paymentReferenceUniquenessStatus, "duplicate");
  });
});

test("marks a payment reference unique when only one payment document contains it", async () => {
  const ownerUid = "customer-owner-123456";
  const paymentId = createHash("sha256").update(REFERENCE).digest("hex");
  await withApi({
    documents: [{
      id: paymentId,
      data: { reference: REFERENCE, ownerUid, amountMinor: 25000, currency: "NGN", status: "pending" },
    }],
    paymentById: new Map([[paymentId, { reference: REFERENCE, ownerUid }]]),
  }, async (base) => {
    const body = await (await fetch(base + "/api/admin/payment-reconciliation/page")).json();
    assert.equal(body.records[0].paymentReferenceUniquenessStatus, "unique");
  });
});

test("reverse funding-request reconciliation finds a reservation without its payment parent", async () => {
  const requestId = "d".repeat(64);
  const request = {
    ownerUid: "customer-owner-123456",
    reference: REFERENCE,
    amountMinor: 25000,
    currency: "NGN",
    status: "initializing",
    createdAt: "2026-12-23T00:00:00.000Z",
  };
  await withApi({
    fundingRequestDocuments: [{ id: requestId, data: request }],
    fundingRequests: new Map([[requestId, request]]),
  }, async (base, getReadArgs) => {
    const response = await fetch(base + "/api/admin/payment-reconciliation/funding-requests/page");
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.readOnly, true);
    assert.equal(body.records[0].integrity, "orphaned_request");
    assert.equal(body.records[0].duplicateReferenceStatus, "unique");
    assert.equal(getReadArgs()[0], "walletFundingRequests");
  });
});

test("reverse funding-request reconciliation verifies its payment parent identity", async () => {
  const requestId = "e".repeat(64);
  const paymentId = createHash("sha256").update(REFERENCE).digest("hex");
  const request = {
    ownerUid: "customer-owner-123456",
    reference: REFERENCE,
    amountMinor: 25000,
    currency: "NGN",
    status: "ready",
    createdAt: "2026-12-23T00:00:00.000Z",
  };
  await withApi({
    fundingRequestDocuments: [{ id: requestId, data: request }],
    fundingRequests: new Map([[requestId, request]]),
    paymentById: new Map([[paymentId, {
      ...request,
      status: "pending",
      initializationStatus: "ready",
      idempotencyRequestId: requestId,
    }]]),
  }, async (base) => {
    const body = await (await fetch(base + "/api/admin/payment-reconciliation/funding-requests/page")).json();
    assert.equal(body.records[0].integrity, "matching");
  });
});

test("reverse funding-request reconciliation flags parent-owner and reservation mismatches", async () => {
  const requestId = "f".repeat(64);
  const paymentId = createHash("sha256").update(REFERENCE).digest("hex");
  const request = {
    ownerUid: "customer-owner-123456",
    reference: REFERENCE,
    amountMinor: 25000,
    currency: "NGN",
    status: "ready",
    createdAt: "2026-12-23T00:00:00.000Z",
  };
  await withApi({
    fundingRequestDocuments: [{ id: requestId, data: request }],
    fundingRequests: new Map([[requestId, request]]),
    paymentById: new Map([[paymentId, {
      ...request,
      ownerUid: "different-customer",
      amountMinor: 50000,
      status: "pending",
      initializationStatus: "ready",
      idempotencyRequestId: "a".repeat(64),
    }]]),
  }, async (base) => {
    const body = await (await fetch(base + "/api/admin/payment-reconciliation/funding-requests/page")).json();
    assert.equal(body.records[0].integrity, "payment_request_mismatch");
  });
});

test("reverse funding-request reconciliation detects multiple reservations for one payment reference", async () => {
  const requestId = "9".repeat(64);
  const request = {
    ownerUid: "customer-owner-123456",
    reference: REFERENCE,
    amountMinor: 25000,
    currency: "NGN",
    status: "initializing",
  };
  await withApi({
    fundingRequestDocuments: [{ id: requestId, data: request }],
    fundingRequests: new Map([
      [requestId, request],
      ["8".repeat(64), { ...request, ownerUid: "customer-two" }],
    ]),
  }, async (base) => {
    const body = await (await fetch(base + "/api/admin/payment-reconciliation/funding-requests/page")).json();
    assert.equal(body.records[0].integrity, "orphaned_request");
    assert.equal(body.records[0].duplicateReferenceStatus, "duplicate");
  });
});

test("lists dead-letter webhook events and verifies their payment parent", async () => {
  const eventId = "a".repeat(64);
  const paymentId = createHash("sha256").update(REFERENCE).digest("hex");
  const event = {
    eventId,
    eventType: "charge.success",
    reference: REFERENCE,
    status: "failed",
    attemptCount: 12,
    nextAttemptAt: null,
    leaseToken: null,
    lastErrorCode: "PAYMENT_SETTLEMENT_NOT_CONFIRMED",
    receivedAt: "2026-12-23T00:00:00.000Z",
    failedAt: "2026-12-23T00:12:00.000Z",
  };
  await withApi({
    webhookEventDocuments: [{ id: eventId, data: event }],
    paymentById: new Map([[paymentId, { reference: REFERENCE, ownerUid: "customer-owner-123456" }]]),
  }, async (base, getReadArgs) => {
    const response = await fetch(base + "/api/admin/payment-reconciliation/webhook-events/page");
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.readOnly, true);
    assert.equal(body.records[0].queueState, "dead_letter");
    assert.equal(body.records[0].parentIntegrity, "matching");
    assert.equal(body.records[0].deliveryUniquenessStatus, "unique");
    assert.equal(body.records[0].needsReview, true);
    assert.equal(body.records[0].lastErrorCode, "PAYMENT_SETTLEMENT_NOT_CONFIRMED");
    assert.equal(getReadArgs()[0], "paystackWebhookEvents");
    assert.equal(body.records[0].id.includes(eventId), false);
    assert.equal(body.records[0].reference.includes(REFERENCE), false);
  });
});

test("flags multiple logical webhook deliveries with the same event type and reference", async () => {
  const firstId = "8".repeat(64);
  const secondId = "9".repeat(64);
  const paymentId = createHash("sha256").update(REFERENCE).digest("hex");
  const sharedEvent = {
    eventType: "charge.success",
    reference: REFERENCE,
    status: "completed",
    outcome: "credited",
    attemptCount: 1,
  };
  await withApi({
    webhookEventDocuments: [
      { id: firstId, data: { ...sharedEvent, eventId: firstId } },
      { id: secondId, data: { ...sharedEvent, eventId: secondId } },
    ],
    paymentById: new Map([[paymentId, { reference: REFERENCE, ownerUid: "customer-owner-123456" }]]),
  }, async (base) => {
    const body = await (await fetch(base + "/api/admin/payment-reconciliation/webhook-events/page")).json();
    assert.equal(body.records.length, 2);
    assert.ok(body.records.every(record => record.deliveryUniquenessStatus === "multiple_deliveries"));
    assert.ok(body.records.every(record => record.needsReview === true));
  });
});

test("does not treat different webhook event types for one payment as duplicate deliveries", async () => {
  const firstId = "a".repeat(64);
  const secondId = "b".repeat(64);
  const paymentId = createHash("sha256").update(REFERENCE).digest("hex");
  await withApi({
    webhookEventDocuments: [
      {
        id: firstId,
        data: {
          eventId: firstId, eventType: "charge.success", reference: REFERENCE,
          status: "completed", outcome: "credited", attemptCount: 1,
        },
      },
      {
        id: secondId,
        data: {
          eventId: secondId, eventType: "refund.processed", reference: REFERENCE,
          status: "completed", outcome: "refund_status_recorded", attemptCount: 1,
        },
      },
    ],
    paymentById: new Map([[paymentId, { reference: REFERENCE, ownerUid: "customer-owner-123456" }]]),
  }, async (base) => {
    const body = await (await fetch(base + "/api/admin/payment-reconciliation/webhook-events/page")).json();
    assert.ok(body.records.every(record => record.deliveryUniquenessStatus === "unique"));
  });
});

test("surfaces completed webhook events that were ignored because the payment parent was missing", async () => {
  const eventId = "b".repeat(64);
  await withApi({
    webhookEventDocuments: [{
      id: eventId,
      data: {
        eventId,
        eventType: "charge.success",
        reference: REFERENCE,
        status: "completed",
        outcome: "ignored_missing_payment",
        attemptCount: 1,
        nextAttemptAt: null,
        receivedAt: "2026-12-23T00:00:00.000Z",
        completedAt: "2026-12-23T00:00:01.000Z",
      },
    }],
  }, async (base) => {
    const body = await (await fetch(base + "/api/admin/payment-reconciliation/webhook-events/page")).json();
    assert.equal(body.records[0].queueState, "completed_missing_parent");
    assert.equal(body.records[0].parentIntegrity, "missing");
    assert.equal(body.records[0].needsReview, true);
  });
});

test("paginates webhook events using an ISO cursor converted back to a Firestore date", async () => {
  const eventId = "7".repeat(64);
  const firstPageTimestamp = new Date("2026-12-23T00:00:00.000Z");
  await withApi({
    webhookEventPageResponses: [
      {
        documents: [{
          id: eventId,
          data: {
            eventId, eventType: "charge.success", reference: REFERENCE,
            status: "completed", outcome: "credited", attemptCount: 1,
            receivedAt: firstPageTimestamp,
          },
        }],
        hasMore: true,
        nextCursor: [firstPageTimestamp, eventId],
      },
      { documents: [], hasMore: false, nextCursor: null },
    ],
  }, async (base, _getReadArgs, getReadCalls) => {
    const firstResponse = await fetch(base + "/api/admin/payment-reconciliation/webhook-events/page");
    assert.equal(firstResponse.status, 200);
    const firstBody = await firstResponse.json();
    assert.equal(typeof firstBody.nextCursor, "string");

    const secondResponse = await fetch(
      base + "/api/admin/payment-reconciliation/webhook-events/page?cursor=" + encodeURIComponent(firstBody.nextCursor),
    );
    assert.equal(secondResponse.status, 200);
    const calls = getReadCalls();
    assert.ok(calls[1][1].startAfter[0] instanceof Date);
    assert.equal(calls[1][1].startAfter[0].toISOString(), firstPageTimestamp.toISOString());
    assert.equal(calls[1][1].startAfter[1], eventId);
  });
});

test("keeps webhook events visible when a parent lookup is temporarily unavailable", async () => {
  const eventId = "f".repeat(64);
  await withApi({
    webhookEventDocuments: [{
      id: eventId,
      data: {
        eventId, eventType: "charge.success", reference: REFERENCE,
        status: "completed", outcome: "credited", attemptCount: 1,
      },
    }],
    parentReadFailure: true,
  }, async (base) => {
    const response = await fetch(base + "/api/admin/payment-reconciliation/webhook-events/page");
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.records.length, 1);
    assert.equal(body.records[0].parentIntegrity, "verification_unavailable");
    assert.equal(body.records[0].needsReview, true);
  });
});

test("webhook event reconciliation requires super-administrator access", async () => {
  await withApi({
    requireSuperAdmin: (_req, res) => res.status(403).json({ error: "Super administrator access is required." }),
  }, async (base) => {
    assert.equal((await fetch(base + "/api/admin/payment-reconciliation/webhook-events/page")).status, 403);
  });
});

test("checks transfer webhook events against the withdrawal parent", async () => {
  const eventId = "c".repeat(64);
  const reference = "kizzpay_wd_" + "d".repeat(32);
  await withApi({
    webhookEventDocuments: [{
      id: eventId,
      data: {
        eventId, eventType: "transfer.reversed", reference,
        status: "completed", outcome: "withdrawal_reversed",
        attemptCount: 1, nextAttemptAt: null,
      },
    }],
    withdrawalRequests: new Map([["request-id", {
      reference, ownerUid: "customer-owner-123456", status: "reversed",
    }]]),
  }, async (base) => {
    const body = await (await fetch(base + "/api/admin/payment-reconciliation/webhook-events/page")).json();
    assert.equal(body.records[0].parentKind, "withdrawal");
    assert.equal(body.records[0].parentIntegrity, "matching");
    assert.equal(body.records[0].queueState, "completed");
    assert.equal(body.records[0].needsReview, false);
  });
});

test("identifies pending webhook worker leases that have expired", async () => {
  const eventId = "d".repeat(64);
  await withApi({
    webhookEventDocuments: [{
      id: eventId,
      data: {
        eventId, eventType: "charge.success", reference: REFERENCE,
        status: "pending", attemptCount: 1,
        leaseToken: "private-worker-lease-token-not-exposed",
        nextAttemptAt: 900,
      },
    }],
    now: () => 1000,
  }, async (base) => {
    const body = await (await fetch(base + "/api/admin/payment-reconciliation/webhook-events/page")).json();
    assert.equal(body.records[0].queueState, "lease_expired");
    assert.equal("leaseToken" in body.records[0], false);
  });
});

test("detects duplicate payment parents for a webhook reference", async () => {
  const eventId = "e".repeat(64);
  const paymentId = createHash("sha256").update(REFERENCE).digest("hex");
  await withApi({
    webhookEventDocuments: [{
      id: eventId,
      data: {
        eventId, eventType: "refund.processed", reference: REFERENCE,
        status: "completed", outcome: "refund_status_recorded", attemptCount: 1,
      },
    }],
    paymentById: new Map([[paymentId, { reference: REFERENCE, ownerUid: "customer-owner-123456" }]]),
    duplicateReferenceCounts: new Map([[REFERENCE, 2]]),
  }, async (base) => {
    const body = await (await fetch(base + "/api/admin/payment-reconciliation/webhook-events/page")).json();
    assert.equal(body.records[0].parentIntegrity, "duplicate");
    assert.equal(body.records[0].needsReview, true);
  });
});

test("payment reconciliation requires owner authorization", async () => {
  await withApi({
    requireSuperAdmin: (_req, res) => res.status(403).json({ error: "Super administrator access is required." }),
  }, async (base) => {
    assert.equal((await fetch(base + "/api/admin/payment-reconciliation/page")).status, 403);
  });
});

test("payment reconciliation fails closed without a strong cursor secret", async () => {
  await withApi({ cursorSecret: "weak" }, async (base) => {
    assert.equal((await fetch(base + "/api/admin/payment-reconciliation/page")).status, 503);
  });
});


test("flags credited payments whose processed refund still requires wallet reconciliation", async () => {
  const ownerUid = "customer-owner-123456";
  const ledgerId = buildLedgerDocumentId(ownerUid, `payment:${REFERENCE}`);
  await withApi({
    documents: [{ id: "payment-doc", data: {
      reference: REFERENCE, ownerUid, amountMinor: 25000, currency: "NGN",
      status: "credited", ledgerId, refundStatus: "processed", refundAmountMinor: 25000,
      refundSettlementRequired: true,
    } }],
    ledgerById: new Map([[ledgerId, makeLedger(ownerUid, 25000)]]),
  }, async (base) => {
    const body = await (await fetch(base + "/api/admin/payment-reconciliation/page")).json();
    assert.equal(body.records[0].classification, "refund_wallet_reconciliation_required");
    assert.equal(body.records[0].refundStatus, "processed");
    assert.equal(body.records[0].refundAmountMinor, 25000);
    assert.equal(body.records[0].refundSettlementRequired, true);
    assert.equal(body.records[0].ledgerStatus, "matching");
  });
});

test("flags pending payments whose customer checkout was abandoned", async () => {
  const ownerUid = "customer-owner-123456";
  await withApi({
    documents: [{ id: "payment-doc", data: {
      reference: REFERENCE, ownerUid, amountMinor: 25000, currency: "NGN",
      status: "pending", customerCheckoutState: "abandoned",
    } }],
  }, async (base) => {
    const body = await (await fetch(base + "/api/admin/payment-reconciliation/page")).json();
    assert.equal(body.records[0].paymentStatus, "pending");
    assert.equal(body.records[0].checkoutState, "abandoned");
    assert.equal(body.records[0].classification, "abandoned_checkout_unresolved");
  });
});

test("does not call a funding ledger matched when it contains an extra posting", async () => {
  const ownerUid = "customer-owner-123456";
  const ledgerId = buildLedgerDocumentId(ownerUid, `payment:${REFERENCE}`);
  const ledger = makeLedger(ownerUid, 25000);
  ledger.transaction.entries.push({
    accountKind: "wallet", ownerUid, walletType: "spend",
    currency: "NGN", direction: "credit", amountMinor: 25000,
  });
  await withApi({
    documents: [{ id: "payment-doc", data: {
      reference: REFERENCE, ownerUid, amountMinor: 25000, currency: "NGN", status: "credited",
    } }],
    ledgerById: new Map([[ledgerId, ledger]]),
  }, async (base) => {
    const body = await (await fetch(base + "/api/admin/payment-reconciliation/page")).json();
    assert.equal(body.records[0].ledgerStatus, "mismatch");
    assert.equal(body.records[0].classification, "ledger_mismatch");
  });
});


test("does not reconcile a ledger entry posted to a different wallet account", async () => {
  const ownerUid = "customer-owner-123456";
  const ledgerId = buildLedgerDocumentId(ownerUid, `payment:${REFERENCE}`);
  const ledger = makeLedger(ownerUid, 25000);
  ledger.transaction.entries[0].accountId = "savings_NGN";
  await withApi({
    documents: [{ id: "payment-doc", data: {
      reference: REFERENCE, ownerUid, amountMinor: 25000, currency: "NGN", status: "credited",
    } }],
    ledgerById: new Map([[ledgerId, ledger]]),
  }, async (base) => {
    const body = await (await fetch(base + "/api/admin/payment-reconciliation/page")).json();
    assert.equal(body.records[0].classification, "ledger_mismatch");
    assert.equal(body.records[0].ledgerStatus, "mismatch");
  });
});

test("flags missing or malformed refund reconciliation metadata instead of marking credits reconciled", async () => {
  const ownerUid = "customer-owner-123456";
  const base = {
    ownerUid,
    amountMinor: 25000,
    currency: "NGN",
    status: "credited",
  };
  const documents = [
    { id: "refund-flag-missing", data: {
      ...base,
      reference: "kizzpay_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      refundStatus: "processed",
      refundAmountMinor: 25000,
    } },
    { id: "refund-flag-false", data: {
      ...base,
      reference: "kizzpay_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      refundStatus: "partially_refunded",
      refundAmountMinor: 5000,
      refundSettlementRequired: false,
    } },
    { id: "refund-flag-malformed", data: {
      ...base,
      reference: "kizzpay_cccccccccccccccccccccccccccccccc",
      refundStatus: "processed",
      refundAmountMinor: 25000,
      refundSettlementRequired: "true",
    } },
    { id: "refund-state-invalid", data: {
      ...base,
      reference: "kizzpay_dddddddddddddddddddddddddddddddd",
      refundStatus: "successful",
      refundAmountMinor: 25000,
      refundSettlementRequired: true,
    } },
    { id: "refund-total-exceeds-payment", data: {
      ...base,
      reference: "kizzpay_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
      refundStatus: "processed",
      refundAmountMinor: 25001,
      refundSettlementRequired: true,
    } },
    { id: "refund-amount-missing", data: {
      ...base,
      reference: "kizzpay_ffffffffffffffffffffffffffffffff",
      refundStatus: "processing",
      refundSettlementRequired: true,
    } },
  ];

  await withApi({ documents }, async (baseUrl) => {
    const body = await (await fetch(baseUrl + "/api/admin/payment-reconciliation/page")).json();
    const byId = new Map(body.records.map((record) => [record.id, record.classification]));
    assert.equal(byId.get("refund-flag-missing"), "refund_wallet_reconciliation_flag_missing");
    assert.equal(byId.get("refund-flag-false"), "refund_wallet_reconciliation_flag_missing");
    assert.equal(byId.get("refund-flag-malformed"), "refund_wallet_reconciliation_flag_missing");
    assert.equal(byId.get("refund-state-invalid"), "refund_state_invalid");
    assert.equal(byId.get("refund-total-exceeds-payment"), "refund_amount_exceeds_payment");
    assert.equal(byId.get("refund-amount-missing"), "refund_amount_invalid");
  });
});

test("flags completed webhook events with missing or unsupported outcomes for review", async () => {
  const eventId = "0".repeat(64);
  const paymentId = createHash("sha256").update(REFERENCE).digest("hex");
  await withApi({
    webhookEventDocuments: [{
      id: eventId,
      data: {
        eventId,
        eventType: "charge.success",
        reference: REFERENCE,
        status: "completed",
        outcome: "settled",
        attemptCount: 1,
        nextAttemptAt: null,
        receivedAt: "2026-12-23T00:00:00.000Z",
        completedAt: "2026-12-23T00:00:01.000Z",
      },
    }],
    paymentById: new Map([[paymentId, {
      reference: REFERENCE,
      ownerUid: "customer-owner-123456",
    }]]),
  }, async (baseUrl) => {
    const body = await (await fetch(baseUrl + "/api/admin/payment-reconciliation/webhook-events/page")).json();
    assert.equal(body.records[0].queueState, "invalid_event_state");
    assert.equal(body.records[0].outcome, null);
    assert.equal(body.records[0].parentIntegrity, "matching");
    assert.equal(body.records[0].deliveryUniquenessStatus, "unique");
    assert.equal(body.records[0].needsReview, true);
  });
});



test("classifies a failed refund explicitly without reversing the original wallet credit", async () => {
  const ownerUid = "customer-owner-123456";
  const ledgerId = buildLedgerDocumentId(ownerUid, `payment:${REFERENCE}`);
  await withApi({
    documents: [{
      id: createHash("sha256").update(REFERENCE).digest("hex"),
      data: {
        reference: REFERENCE, ownerUid, amountMinor: 25000, currency: "NGN",
        status: "credited", ledgerId,
        refundStatus: "failed", refundAmountMinor: 0,
        refundSettlementRequired: false,
      },
    }],
    ledgerById: new Map([[ledgerId, makeLedger(ownerUid, 25000)]]),
  }, async (base) => {
    const body = await (await fetch(base + "/api/admin/payment-reconciliation/page")).json();
    assert.equal(body.records[0].classification, "refund_failed");
    assert.equal(body.records[0].paymentStatus, "credited");
    assert.equal(body.records[0].refundStatus, "failed");
    assert.equal(body.records[0].refundAmountMinor, 0);
    assert.equal(body.records[0].ledgerStatus, "matching");
    assert.equal(body.records[0].refundSettlementRequired, false);
  });
});


test("payment reconciliation paginates the persisted ISO createdAt string unchanged", async () => {
  const paymentId = createHash("sha256").update(REFERENCE).digest("hex");
  const createdAt = "2026-12-29T10:00:00.000Z";
  await withApi({
    paymentPageResponses: [
      {
        documents: [{
          id: paymentId,
          data: {
            reference: REFERENCE,
            ownerUid: "customer-owner-123456",
            amountMinor: 25000,
            currency: "NGN",
            status: "pending",
            createdAt,
          },
        }],
        hasMore: true,
        nextCursor: [createdAt, paymentId],
      },
      { documents: [], hasMore: false, nextCursor: null },
    ],
  }, async (base, _getReadArgs, getReadCalls) => {
    const first = await fetch(base + "/api/admin/payment-reconciliation/page");
    assert.equal(first.status, 200);
    const firstBody = await first.json();
    assert.equal(firstBody.hasMore, true);
    assert.equal(typeof firstBody.nextCursor, "string");

    const second = await fetch(
      base + "/api/admin/payment-reconciliation/page?cursor=" + encodeURIComponent(firstBody.nextCursor),
    );
    assert.equal(second.status, 200);
    assert.equal((await second.json()).hasMore, false);

    const calls = getReadCalls();
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1][1].startAfter, [createdAt, paymentId]);
    assert.equal(typeof calls[1][1].startAfter[0], "string");
  });
});

test("funding-request reconciliation paginates the persisted ISO createdAt string unchanged", async () => {
  const requestId = "e".repeat(64);
  const createdAt = "2026-12-29T11:00:00.000Z";
  await withApi({
    fundingRequestPageResponses: [
      {
        documents: [{
          id: requestId,
          data: {
            reference: REFERENCE,
            ownerUid: "customer-owner-123456",
            amountMinor: 25000,
            currency: "NGN",
            status: "initializing",
            createdAt,
          },
        }],
        hasMore: true,
        nextCursor: [createdAt, requestId],
      },
      { documents: [], hasMore: false, nextCursor: null },
    ],
  }, async (base, _getReadArgs, getReadCalls) => {
    const first = await fetch(base + "/api/admin/payment-reconciliation/funding-requests/page");
    assert.equal(first.status, 200);
    const firstBody = await first.json();
    assert.equal(firstBody.hasMore, true);
    assert.equal(typeof firstBody.nextCursor, "string");

    const second = await fetch(
      base + "/api/admin/payment-reconciliation/funding-requests/page?cursor=" + encodeURIComponent(firstBody.nextCursor),
    );
    assert.equal(second.status, 200);
    assert.equal((await second.json()).hasMore, false);

    const calls = getReadCalls();
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1][1].startAfter, [createdAt, requestId]);
    assert.equal(typeof calls[1][1].startAfter[0], "string");
  });
});

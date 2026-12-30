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

async function withApi({ documents = [], ledgerById = new Map(), fundingRequests = new Map(), duplicateReferenceCounts = new Map(), cursorSecret = SECRET, requireSuperAdmin = (_req, _res, next) => next() } = {}, run) {
  let readArgs;
  const app = express();
  app.use("/api", createPaymentReconciliationRouter({
    getDb: () => ({
      collection(name) {
        assert.ok(["walletLedger", "walletFundingRequests", "walletPayments"].includes(name));
        if (name === "walletPayments") {
          return {
            where(field, operator, value) {
              assert.equal(field, "reference");
              assert.equal(operator, "==");
              return {
                limit(maximum) {
                  return {
                    async get() {
                      const count = Math.min(maximum, duplicateReferenceCounts.get(value) ?? 1);
                      return { docs: Array.from({ length: count }, (_, index) => ({ id: "payment-" + index })) };
                    },
                  };
                },
              };
            },
          };
        }
        const records = name === "walletLedger" ? ledgerById : fundingRequests;
        return { doc(id) { return { async get() {
          const value = records.get(id);
          return { exists: Boolean(value), data: () => value };
        } }; } };
      },
    }),
    readCollectionPage: async (...args) => {
      readArgs = args;
      return { documents, hasMore: false, nextCursor: null };
    },
    requireFirebaseAuth: (_req, _res, next) => next(),
    requireSuperAdmin,
    cursorSecret,
    pageSize: 10,
  }));
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await run("http://127.0.0.1:" + server.address().port, () => readArgs);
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
        initializationStatus: "ready",
      },
    }],
    ledgerById: new Map([[ledgerId, makeLedger(ownerUid, 25000)]]),
    fundingRequests: new Map([[requestId, {
      ownerUid, reference: REFERENCE, amountMinor: 25000, currency: "NGN", status: "ready",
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
  await withApi({
    documents: [{
      id: createHash("sha256").update(REFERENCE).digest("hex"),
      data: { reference: REFERENCE, ownerUid, amountMinor: 25000, currency: "NGN", status: "pending" },
    }],
  }, async (base) => {
    const body = await (await fetch(base + "/api/admin/payment-reconciliation/page")).json();
    assert.equal(body.records[0].paymentReferenceUniquenessStatus, "unique");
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

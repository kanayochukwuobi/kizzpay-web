import test from "node:test";
import assert from "node:assert/strict";
import { createFirestorePaymentStore } from "../src/payments/firestorePaymentStore.js";

const payment = (overrides = {}) => ({
  reference: "kizzpay_0123456789abcdef0123456789abcdef",
  ownerUid: "customer-a",
  amountMinor: 250000,
  currency: "NGN",
  status: "pending",
  createdAt: "2026-12-20T10:00:00.000Z",
  ...overrides,
});

function refundRecord({
  providerRefundId = 123,
  transactionId = 987654,
  status = "processed",
  amountMinor = 250000,
  refundReference = "refund_ref_123",
  providerUpdatedAt = "2026-12-30T10:00:00.000Z",
} = {}) {
  return {
    providerRefundId, transactionId, status, amountMinor,
    currency: "NGN", domain: "test", refundReference, providerUpdatedAt,
  };
}

function refundObservation(refunds, transactionAmountMinor = 250000) {
  const processed = refunds.filter((item) => item.status === "processed");
  const active = refunds.filter((item) => ["pending", "processing", "needs_attention"].includes(item.status));
  const failed = refunds.filter((item) => item.status === "failed");
  const processedAmountMinor = processed.reduce((total, item) => total + item.amountMinor, 0);
  const refundAmountMinor = processedAmountMinor + active.reduce((total, item) => total + item.amountMinor, 0);
  const latest = [...refunds].sort((a, b) => Date.parse(b.providerUpdatedAt) - Date.parse(a.providerUpdatedAt))[0] || null;
  const status = active.some((item) => item.status === "needs_attention") ? "needs_attention"
    : active.some((item) => item.status === "processing") ? "processing"
      : active.length ? "pending"
        : processedAmountMinor >= transactionAmountMinor ? "processed"
          : processedAmountMinor > 0 ? "partially_refunded"
            : failed.length ? "failed" : "none";
  return {
    status, refundAmountMinor, processedAmountMinor,
    refundReference: latest?.refundReference || null,
    refundProviderUpdatedAt: latest?.providerUpdatedAt || null,
    refundCount: refunds.length, transactionId: 987654,
    transactionAmountMinor, refunds, domain: "test", currency: "NGN",
  };
}

function makeFakeFirestore({ collideNextCreate = false } = {}) {
  const documents = new Map();
  let collisionPending = collideNextCreate;
  const collections = new Map();
  function collectionFor(name) {
    if (collections.has(name)) return collections.get(name);
    const collection = {
      doc(id) {
        const path = name + "/" + id;
        return {
          path,
          async create(value) {
            if (documents.has(path)) {
              const error = new Error("Document already exists.");
              error.code = 6;
              throw error;
            }
            documents.set(path, { ...value });
          },
          async get() {
            const value = documents.get(path);
            return { exists: value !== undefined, data: () => value && { ...value } };
          },
        };
      },
      where(field, operator, value) {
        assert.equal(name, "walletPayments");
        assert.equal(field, "ownerUid");
        assert.equal(operator, "==");
        return {
          orderBy(orderField, direction) {
            assert.equal(orderField, "createdAt");
            assert.equal(direction, "desc");
            return {
              limit(max) {
                return {
                  async get() {
                    const docs = [...documents.entries()]
                      .filter(([path, data]) => path.startsWith("walletPayments/") && data[field] === value)
                      .sort((a, b) => Date.parse(b[1].createdAt) - Date.parse(a[1].createdAt))
                      .slice(0, max)
                      .map(([path, data]) => ({ id: path.split("/").pop(), data: () => ({ ...data }) }));
                    return { docs };
                  },
                };
              },
            };
          },
        };
      },
    };
    collections.set(name, collection);
    return collection;
  }
  const db = {
    collection(name) {
      return collectionFor(name);
    },
    async runTransaction(callback) {
      const updates = [];
      const creates = [];
      const transaction = {
        async get(ref) {
          const value = documents.get(ref.path);
          return { exists: value !== undefined, data: () => value && { ...value } };
        },
        create(ref, value) {
          creates.push({ path: ref.path, value });
        },
        update(ref, patch) {
          updates.push({ path: ref.path, patch });
        },
      };
      const result = await callback(transaction);
      if (collisionPending) {
        collisionPending = false;
        // Model a concurrent request winning both deterministic document creates
        // after this transaction read the reservations as missing.
        for (const create of creates) documents.set(create.path, { ...create.value });
        const error = new Error("Document already exists.");
        error.code = 6;
        throw error;
      }
      for (const create of creates) {
        if (documents.has(create.path)) {
          const error = new Error("Document already exists.");
          error.code = 6;
          throw error;
        }
      }
      for (const create of creates) documents.set(create.path, { ...create.value });
      for (const update of updates) {
        documents.set(update.path, { ...documents.get(update.path), ...update.patch });
      }
      return result;
    },
  };
  return { db, documents };
}

function makeStore({ allowLocalCheckout = false } = {}) {
  const fake = makeFakeFirestore();
  const store = createFirestorePaymentStore({
    db: fake.db,
    serverTimestamp: () => "SERVER_TIMESTAMP",
    allowLocalCheckout,
  });
  return { ...fake, store };
}


test("reserves one payment reference for a repeated owner idempotency key", async () => {
  const { store, documents } = makeStore();
  const first = await store.reserveInitialization(payment(), "funding-intent-key-100001");
  const second = await store.reserveInitialization(payment({
    reference: "kizzpay_ffffffffffffffffffffffffffffffff",
  }), "funding-intent-key-100001");
  assert.equal(first.created, true);
  assert.equal(second.created, false);
  assert.equal(second.payment.reference, first.payment.reference);
  assert.equal(documents.size, 2);
  assert.ok([...documents.keys()].some((path) => path.startsWith("walletFundingRequests/")));
});

test("re-reads the winning reservation after a concurrent create collision", async () => {
  const fake = makeFakeFirestore({ collideNextCreate: true });
  const store = createFirestorePaymentStore({
    db: fake.db,
    serverTimestamp: () => "SERVER_TIMESTAMP",
  });
  const result = await store.reserveInitialization(payment(), "funding-intent-key-100007");
  assert.equal(result.created, false);
  assert.equal(result.payment.reference, payment().reference);
  assert.equal([...fake.documents.keys()].filter((path) => path.startsWith("walletPayments/")).length, 1);
  assert.equal([...fake.documents.keys()].filter((path) => path.startsWith("walletFundingRequests/")).length, 1);
});

test("rejects an idempotency key reused with a different amount", async () => {
  const { store, documents } = makeStore();
  await store.reserveInitialization(payment(), "funding-intent-key-100002");
  await assert.rejects(
    () => store.reserveInitialization(payment({
      reference: "kizzpay_ffffffffffffffffffffffffffffffff",
      amountMinor: 500000,
    }), "funding-intent-key-100002"),
    { code: "IDEMPOTENCY_KEY_REUSED" },
  );
  assert.equal([...documents.keys()].filter((path) => path.startsWith("walletPayments/")).length, 1);
});

test("stores and replays the same owner-bound checkout session", async () => {
  const { store } = makeStore();
  const reserved = await store.reserveInitialization(payment(), "funding-intent-key-100003");
  await store.markInitializationReady(payment().reference, "customer-a", {
    authorizationUrl: "https://checkout.paystack.com/test-session",
    accessCode: "test-access-code",
  });
  const replay = await store.reserveInitialization(payment({
    reference: "kizzpay_ffffffffffffffffffffffffffffffff",
  }), "funding-intent-key-100003");
  assert.equal(replay.created, false);
  assert.equal(replay.payment.reference, reserved.payment.reference);
  assert.equal(replay.payment.initializationStatus, "ready");
  assert.equal(replay.payment.checkoutAuthorizationUrl, "https://checkout.paystack.com/test-session");
  assert.equal(replay.payment.checkoutAccessCode, "test-access-code");
});

test("persists a loopback local-mock checkout only when explicitly enabled", async () => {
  const reference = payment().reference;
  const url = "http://localhost:3000/__test/checkout/" + reference;
  const { store, documents } = makeStore({ allowLocalCheckout: true });
  await store.reserveInitialization(payment(), "funding-intent-key-localmock-001");
  await store.markInitializationReady(reference, "customer-a", {
    authorizationUrl: url,
    accessCode: null,
  });
  const stored = [...documents.entries()].find(([documentPath, entry]) =>
    documentPath.startsWith("walletPayments/") && entry.reference === reference)?.[1];
  assert.equal(stored.initializationStatus, "ready");
  assert.equal(stored.checkoutAuthorizationUrl, url);
  assert.equal(stored.checkoutAccessCode, null);

  const disabled = makeStore();
  await disabled.store.reserveInitialization(payment(), "funding-intent-key-localmock-002");
  await assert.rejects(
    () => disabled.store.markInitializationReady(reference, "customer-a", {
      authorizationUrl: url,
      accessCode: null,
    }),
    /initialized checkout session/,
  );
});

test("explicit local-mock store can safely finish an uncertain initialization", async () => {
  const reference = payment().reference;
  const url = "http://localhost:3000/__test/checkout/" + reference;
  const { store, documents } = makeStore({ allowLocalCheckout: true });
  await store.reserveInitialization(payment(), "funding-intent-key-localmock-recover-001");
  const interrupted = await store.markInitializationUncertain(reference, "customer-a");
  assert.equal(interrupted.status, "uncertain");

  const restored = await store.reserveInitialization(
    payment({ reference: "kizzpay_ffffffffffffffffffffffffffffffff" }),
    "funding-intent-key-localmock-recover-001",
  );
  assert.equal(restored.created, false);
  assert.equal(restored.payment.reference, reference);
  assert.equal(restored.payment.initializationStatus, "uncertain");

  await store.markInitializationReady(reference, "customer-a", {
    authorizationUrl: url,
    accessCode: null,
  });
  const savedPayment = [...documents.entries()].find(([path]) => path.startsWith("walletPayments/"))[1];
  const savedRequest = [...documents.entries()].find(([path]) => path.startsWith("walletFundingRequests/"))[1];
  assert.equal(savedPayment.initializationStatus, "ready");
  assert.equal(savedPayment.checkoutAuthorizationUrl, url);
  assert.equal(savedPayment.checkoutAccessCode, null);
  assert.equal(savedRequest.status, "ready");
});

test("non-local provider cannot complete an uncertain initialization", async () => {
  const reference = payment().reference;
  const { store, documents } = makeStore();
  await store.reserveInitialization(payment(), "funding-intent-key-paystack-uncertain-001");
  await store.markInitializationUncertain(reference, "customer-a");
  await assert.rejects(
    () => store.markInitializationReady(reference, "customer-a", {
      authorizationUrl: "https://checkout.paystack.com/test-session",
      accessCode: "test-access-code",
    }),
    { code: "PAYMENT_STATE_CONFLICT" },
  );
  const savedPayment = [...documents.entries()].find(([path]) => path.startsWith("walletPayments/"))[1];
  const savedRequest = [...documents.entries()].find(([path]) => path.startsWith("walletFundingRequests/"))[1];
  assert.equal(savedPayment.initializationStatus, "uncertain");
  assert.equal(savedRequest.status, "uncertain");
});

test("local-mock checkout persistence rejects non-loopback and non-test destinations", async () => {
  const reference = payment().reference;
  const invalidUrls = [
    "http://example.com:3000/__test/checkout/" + reference,
    "http://localhost:3001/__test/checkout/" + reference,
    "http://localhost:3000/__test/checkout/not-a-reference",
    "https://localhost:3000/__test/checkout/" + reference,
    "http://localhost:3000/__test/checkout/" + reference + "?redirect=elsewhere",
    "http://user@localhost:3000/__test/checkout/" + reference,
  ];
  for (const url of invalidUrls) {
    const { store } = makeStore({ allowLocalCheckout: true });
    await store.reserveInitialization(payment(), "funding-intent-key-localmock-" + invalidUrls.indexOf(url));
    await assert.rejects(
      () => store.markInitializationReady(reference, "customer-a", {
        authorizationUrl: url,
        accessCode: null,
      }),
      /approved payment URL/,
    );
  }
});

test("a late initialization error cannot mark an already-credited payment uncertain", async () => {
  const { store, documents } = makeStore();
  await store.reserveInitialization(payment(), "funding-intent-key-100005");
  await store.markInitializationReady(payment().reference, "customer-a", {
    authorizationUrl: "https://checkout.paystack.com/test-session",
    accessCode: "test-access-code",
  });
  await store.markCredited(payment().reference, "customer-a", "ledger-credited-once");
  const result = await store.markInitializationUncertain(payment().reference, "customer-a");
  const stored = [...documents.entries()]
    .find(([path, entry]) => path.startsWith("walletPayments/") && entry.reference === payment().reference)?.[1];
  assert.equal(result.status, "already_resolved");
  assert.equal(stored.status, "credited");
  assert.equal(stored.initializationStatus, "ready");
});

test("does not expose or alias another owner's idempotency reservation", async () => {
  const { store } = makeStore();
  const key = "funding-intent-key-100004";
  const first = await store.reserveInitialization(payment(), key);
  const second = await store.reserveInitialization(payment({
    reference: "kizzpay_ffffffffffffffffffffffffffffffff",
    ownerUid: "customer-b",
  }), key);
  assert.equal(first.created, true);
  assert.equal(second.created, true);
  assert.notEqual(first.payment.reference, second.payment.reference);
});

test("persists a pending payment with a hashed document ID", async () => {
  const { store, documents } = makeStore();
  const result = await store.create(payment());

  assert.equal(result.status, "pending");
  assert.equal(documents.size, 1);
  const [stored] = documents.values();
  assert.equal(stored.ownerUid, "customer-a");
  assert.equal(stored.ledgerId, null);
  assert.equal(stored.updatedAt, "SERVER_TIMESTAMP");
  assert.doesNotMatch([...documents.keys()][0], /customer-a|0123456789/);
});

test("retrieves a payment by reference and returns null when missing", async () => {
  const { store } = makeStore();
  await store.create(payment());
  assert.equal((await store.get(payment().reference)).ownerUid, "customer-a");
  assert.equal(await store.get("kizzpay_ffffffffffffffffffffffffffffffff"), null);
});

test("rejects duplicate payment references without overwriting the original", async () => {
  const { store, documents } = makeStore();
  await store.create(payment());
  await assert.rejects(() => store.create(payment({ amountMinor: 900000 })), { code: 6 });
  assert.equal([...documents.values()][0].amountMinor, 250000);
});

test("validates payment records and Firestore dependencies", async () => {
  assert.throws(() => createFirestorePaymentStore({ db: {}, serverTimestamp: () => 1 }), /Firestore Admin/);
  const { db } = makeFakeFirestore();
  assert.throws(() => createFirestorePaymentStore({ db, serverTimestamp: null }), /timestamp factory/);

  const { store } = makeStore();
  await assert.rejects(() => store.create(payment({ amountMinor: 0 })), /positive integer/);
  await assert.rejects(() => store.create(payment({ currency: "USD" })), /pending NGN/);
  await assert.rejects(() => store.get("invalid-reference"), /valid payment reference/);
});


test("marks failed provider initialization as unusable and makes the transition idempotent", async () => {
  const { store, documents } = makeStore();
  await store.create(payment());

  const first = await store.markInitializationFailed(payment().reference, "customer-a");
  const retry = await store.markInitializationFailed(payment().reference, "customer-a");

  assert.equal(first.status, "initialization_failed");
  assert.equal(retry.status, "already_failed");
  assert.equal([...documents.values()][0].status, "initialization_failed");
});

test("prevents another owner from marking a payment initialization-failed", async () => {
  const { store, documents } = makeStore();
  await store.create(payment());

  await assert.rejects(
    () => store.markInitializationFailed(payment().reference, "customer-b"),
    { code: "PAYMENT_NOT_FOUND" },
  );
  assert.equal([...documents.values()][0].status, "pending");
});

test("marks a payment credited once and permits an identical retry", async () => {
  const { store, documents } = makeStore();
  await store.create(payment());

  const first = await store.markCredited(payment().reference, "customer-a", "ledger-123");
  const retry = await store.markCredited(payment().reference, "customer-a", "ledger-123");

  assert.equal(first.status, "credited");
  assert.equal(retry.status, "already_credited");
  const [stored] = documents.values();
  assert.equal(stored.status, "credited");
  assert.equal(stored.ledgerId, "ledger-123");
  assert.equal(stored.creditedAt, "SERVER_TIMESTAMP");
});

test("prevents cross-owner payment status changes", async () => {
  const { store, documents } = makeStore();
  await store.create(payment());
  await assert.rejects(
    () => store.markCredited(payment().reference, "customer-b", "ledger-123"),
    { code: "PAYMENT_NOT_FOUND" },
  );
  assert.equal([...documents.values()][0].status, "pending");
});

test("rejects conflicting ledger IDs and missing payments", async () => {
  const { store } = makeStore();
  await store.create(payment());
  await store.markCredited(payment().reference, "customer-a", "ledger-123");

  await assert.rejects(
    () => store.markCredited(payment().reference, "customer-a", "ledger-456"),
    { code: "PAYMENT_LEDGER_CONFLICT" },
  );
  await assert.rejects(
    () => store.markCredited("kizzpay_ffffffffffffffffffffffffffffffff", "customer-a", "ledger-123"),
    { code: "PAYMENT_NOT_FOUND" },
  );
});


test("records provider-confirmed failed and abandoned outcomes as terminal states", async () => {
  const { store, documents } = makeStore();
  await store.create(payment());
  const failed = await store.markProviderStatus(payment().reference, "customer-a", "failed", "failed");
  assert.equal(failed.paymentStatus, "failed");
  assert.equal([...documents.values()][0].status, "failed");
  await assert.rejects(
    () => store.markProviderStatus(payment().reference, "customer-a", "abandoned", "abandoned"),
    { code: "PAYMENT_STATE_CONFLICT" },
  );

  const secondPayment = payment({ reference: "kizzpay_ffffffffffffffffffffffffffffffff" });
  await store.create(secondPayment);
  const abandoned = await store.markProviderStatus(secondPayment.reference, "customer-a", "abandoned", "abandoned");
  assert.equal(abandoned.paymentStatus, "abandoned");
  const stored = [...documents.values()].find((entry) => entry.reference === secondPayment.reference);
  assert.equal(stored.providerStatus, "abandoned");
  assert.equal(stored.resolvedAt, "SERVER_TIMESTAMP");
});

test("provider status updates are owner-scoped and only accept terminal states", async () => {
  const { store, documents } = makeStore();
  await store.create(payment());
  await assert.rejects(
    () => store.markProviderStatus(payment().reference, "customer-b", "failed", "failed"),
    { code: "PAYMENT_NOT_FOUND" },
  );
  await assert.rejects(
    () => store.markProviderStatus(payment().reference, "customer-a", "pending", "ongoing"),
    /terminal provider payment status/,
  );
  assert.equal([...documents.values()][0].status, "pending");
});

test("a provider-pending recheck reopens a prior terminal payment", async () => {
  const { store, documents } = makeStore();
  await store.create(payment());
  await store.markProviderStatus(payment().reference, "customer-a", "abandoned", "abandoned");
  const reopened = await store.markPending(payment().reference, "customer-a", "ongoing");
  const [stored] = documents.values();
  assert.equal(reopened.paymentStatus, "pending");
  assert.equal(stored.status, "pending");
  assert.equal(stored.providerStatus, "ongoing");
  assert.equal(stored.resolvedAt, null);
});


test("refreshes provider fee diagnostics on an already-pending payment", async () => {
  const { store, documents } = makeStore();
  await store.create(payment());
  const result = await store.markPending(payment().reference, "customer-a", "success", {
    reason: "amount_mismatch", reportedAmountMinor: 252000, requestedAmountMinor: 250000,
    feeMinor: 1999, amountMatchMode: "mismatch", domain: "test",
  });
  const stored = [...documents.values()][0];
  assert.equal(result.status, "already_pending");
  assert.equal(stored.status, "pending");
  assert.equal(stored.providerStatus, "success");
  assert.equal(stored.providerVerificationReason, "amount_mismatch");
  assert.equal(stored.providerReportedAmountMinor, 252000);
  assert.equal(stored.providerRequestedAmountMinor, 250000);
  assert.equal(stored.providerFeeMinor, 1999);
  assert.equal(stored.providerAmountMatchMode, "mismatch");
  assert.equal(stored.providerDomain, "test");
  assert.equal(stored.providerVerifiedAt, "SERVER_TIMESTAMP");
});

test("stores separate refund rows and safely replays their lifecycle observations", async () => {
  const { store, documents } = makeStore();
  await store.create(payment());
  await store.markCredited(payment().reference, "customer-a", "ledger-123");
  const observation = refundObservation([
    refundRecord({ providerRefundId: 201, amountMinor: 80000, providerUpdatedAt: "2026-12-30T10:00:00.000Z" }),
    refundRecord({ providerRefundId: 202, status: "pending", amountMinor: 60000,
      refundReference: "refund_pending_202", providerUpdatedAt: "2026-12-30T10:05:00.000Z" }),
  ]);
  const first = await store.markRefundStatus(payment().reference, "customer-a", observation);
  const refundEntries = [...documents.entries()].filter(([entryPath]) => entryPath.startsWith("walletPaymentRefunds/"));
  assert.equal(refundEntries.length, 2);
  assert.equal(first.refundStatus, "pending");
  assert.equal(first.refundRecordCount, 2);
  const parent = [...documents.entries()].find(([entryPath]) => entryPath.startsWith("walletPayments/"))[1];
  assert.equal(parent.refundProcessedAmountMinor, 80000);
  assert.equal(parent.refundAmountMinor, 140000);
  assert.equal(parent.refundSettlementRequired, true);
  const allowedKeys = [
    "schemaVersion", "paymentId", "providerRefundId", "transactionId", "status",
    "amountMinor", "currency", "domain", "refundReference", "providerUpdatedAt", "observedAt",
  ].sort();
  for (const [, record] of refundEntries) {
    assert.deepEqual(Object.keys(record).sort(), allowedKeys);
    assert.equal(record.paymentId.length, 64);
    assert.equal(record.customer_note, undefined);
    assert.equal(record.merchant_note, undefined);
  }

  const replay = await store.markRefundStatus(payment().reference, "customer-a", observation);
  assert.equal(replay.status, "unchanged");
  assert.equal(replay.refundRecordCount, 2);
  assert.equal([...documents.keys()].filter((entryPath) => entryPath.startsWith("walletPaymentRefunds/")).length, 2);

  await assert.rejects(
    () => store.markRefundStatus(payment().reference, "customer-a", refundObservation([
      refundRecord({ providerRefundId: 201, amountMinor: 80000, status: "pending",
        providerUpdatedAt: "2026-12-30T10:00:00.000Z" }),
      observation.refunds[1],
    ])),
    { code: "PAYMENT_REFUND_VERSION_CONFLICT" },
  );
  const staleObservation = refundObservation([
    observation.refunds[0],
    { ...observation.refunds[1], amountMinor: 50000, providerUpdatedAt: "2026-12-30T10:04:00.000Z" },
  ]);
  const stale = await store.markRefundStatus(payment().reference, "customer-a", staleObservation);
  assert.equal(stale.staleObservationCount, 1);
  const storedParent = [...documents.entries()].find(([entryPath]) => entryPath.startsWith("walletPayments/"))[1];
  assert.equal(storedParent.refundAmountMinor, 140000);
});

test("records a processed dashboard refund without converting it into a wallet credit", async () => {
  const { store, documents } = makeStore();
  await store.create(payment());
  const result = await store.markRefundStatus(payment().reference, "customer-a", refundObservation([refundRecord({ status: "processed", amountMinor: 250000 })]));
  const stored = [...documents.values()][0];
  assert.equal(result.refundStatus, "processed");
  assert.equal(stored.status, "refunded");
  assert.equal(stored.refundStatus, "processed");
  assert.equal(stored.refundAmountMinor, 250000);
  assert.equal(stored.refundReference, "refund_ref_123");
  assert.equal(stored.refundSettlementRequired, false);
});

test("a processed refund on an already-credited payment requires owner reconciliation", async () => {
  const { store, documents } = makeStore();
  await store.create(payment());
  await store.markCredited(payment().reference, "customer-a", "ledger-123");
  await store.markRefundStatus(payment().reference, "customer-a", refundObservation([refundRecord({ status: "processed", amountMinor: 250000 })]));
  const stored = [...documents.values()][0];
  assert.equal(stored.status, "credited");
  assert.equal(stored.refundStatus, "processed");
  assert.equal(stored.refundSettlementRequired, true);
});

test("a processed refund status cannot be overwritten by a later pending observation", async () => {
  const { store, documents } = makeStore();
  await store.create(payment());
  await store.markRefundStatus(payment().reference, "customer-a", refundObservation([refundRecord({ status: "processed", providerUpdatedAt: "2026-12-30T11:00:00.000Z" })]));
  await store.markRefundStatus(payment().reference, "customer-a", refundObservation([refundRecord({ status: "pending", providerUpdatedAt: "2026-12-30T10:00:00.000Z" })]));
  assert.equal([...documents.values()][0].refundStatus, "processed");
});

test("lists the newest funding attempts for only the authenticated owner before applying the limit", async () => {
  const { store } = makeStore();
  await store.create(payment());
  await store.create(payment({
    reference: "kizzpay_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    createdAt: "2026-12-23T10:00:00.000Z",
  }));
  await store.create(payment({
    reference: "kizzpay_cccccccccccccccccccccccccccccccc",
    createdAt: "2026-12-22T10:00:00.000Z",
  }));
  await store.create(payment({
    reference: "kizzpay_dddddddddddddddddddddddddddddddd",
    ownerUid: "customer-b",
    createdAt: "2026-12-24T10:00:00.000Z",
  }));
  const records = await store.listForOwner("customer-a", 2);
  assert.deepEqual(records.map((record) => record.reference), [
    "kizzpay_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    "kizzpay_cccccccccccccccccccccccccccccccc",
  ]);
  assert.ok(records.every((record) => record.ownerUid === "customer-a"));
  await assert.rejects(() => store.listForOwner("customer-a", 101), /between 1 and 100/);
});


test("marks a customer checkout abandoned without changing provider payment status", async () => {
  const { store, documents } = makeStore();
  await store.reserveInitialization(payment(), "funding-intent-key-200001");
  await store.markInitializationReady(payment().reference, "customer-a", {
    authorizationUrl: "https://checkout.paystack.com/test-session",
    accessCode: "test-access-code",
  });

  const result = await store.markCheckoutAbandoned(payment().reference, "customer-a");
  const stored = [...documents.entries()]
    .find(([documentPath, entry]) => documentPath.startsWith("walletPayments/")
      && entry.reference === payment().reference)?.[1];
  assert.equal(result.status, "abandoned");
  assert.equal(result.paymentStatus, "pending");
  assert.equal(stored.status, "pending");
  assert.equal(stored.customerCheckoutState, "abandoned");
  assert.equal(stored.customerCheckoutAbandonedAt, "SERVER_TIMESTAMP");
  assert.equal(stored.checkoutAuthorizationUrl, null);
  assert.equal(stored.checkoutAccessCode, null);
});

test("checkout abandonment cannot be requested by another owner", async () => {
  const { store, documents } = makeStore();
  await store.create(payment());
  await assert.rejects(
    () => store.markCheckoutAbandoned(payment().reference, "customer-b"),
    { code: "PAYMENT_NOT_FOUND" },
  );
  assert.equal([...documents.values()][0].customerCheckoutState, undefined);
});

test("checkout abandonment never changes an already credited payment", async () => {
  const { store, documents } = makeStore();
  await store.create(payment());
  await store.markCredited(payment().reference, "customer-a", "ledger-123");
  const result = await store.markCheckoutAbandoned(payment().reference, "customer-a");
  const stored = [...documents.values()][0];
  assert.equal(result.status, "already_credited");
  assert.equal(stored.status, "credited");
  assert.equal(stored.customerCheckoutState, undefined);
  assert.equal(stored.ledgerId, "ledger-123");
});


test("records a failed refund without undoing an already-credited payment", async () => {
  const { store, documents } = makeStore();
  await store.create(payment());
  await store.markCredited(payment().reference, "customer-a", "ledger-123");
  await store.markRefundStatus(payment().reference, "customer-a", refundObservation([refundRecord({ status: "failed" })]));
  const stored = [...documents.values()][0];
  assert.equal(stored.status, "credited");
  assert.equal(stored.ledgerId, "ledger-123");
  assert.equal(stored.refundStatus, "failed");
  assert.equal(stored.refundAmountMinor, 0);
  assert.notEqual(stored.refundSettlementRequired, true);
});


test("stale refund observations cannot overwrite newer outcomes, but a newer retry can", async () => {
  const { store, documents } = makeStore();
  await store.create(payment());
  await store.markCredited(payment().reference, "customer-a", "ledger-123");
  await store.markRefundStatus(payment().reference, "customer-a", refundObservation([refundRecord({ status: "failed", providerUpdatedAt: "2026-12-30T11:00:00.000Z" })]));

  const stale = await store.markRefundStatus(payment().reference, "customer-a", refundObservation([refundRecord({ status: "pending", providerUpdatedAt: "2026-12-30T10:00:00.000Z" })]));
  assert.equal(stale.status, "unchanged");
  assert.equal(stale.staleObservationCount, 1);
  assert.equal([...documents.values()][0].refundStatus, "failed");

  const newerRetry = await store.markRefundStatus(payment().reference, "customer-a", refundObservation([
      refundRecord({ status: "failed", providerUpdatedAt: "2026-12-30T11:00:00.000Z" }),
      refundRecord({ providerRefundId: 124, status: "pending", refundReference: "refund_retry_123",
        providerUpdatedAt: "2026-12-30T12:00:00.000Z" }),
    ]));
  const stored = [...documents.values()][0];
  assert.equal(newerRetry.status, "updated");
  assert.equal(stored.status, "credited");
  assert.equal(stored.refundStatus, "pending");
  assert.equal(stored.refundProviderUpdatedAt, "2026-12-30T12:00:00.000Z");
  assert.equal(stored.ledgerId, "ledger-123");
});

test("a newer refund attempt can follow a partial refund without losing the reconciliation flag", async () => {
  const { store, documents } = makeStore();
  await store.create(payment());
  await store.markCredited(payment().reference, "customer-a", "ledger-123");
  await store.markRefundStatus(payment().reference, "customer-a", refundObservation([refundRecord({ amountMinor: 100000, providerUpdatedAt: "2026-12-30T10:00:00.000Z" })]));
  const nextRefund = await store.markRefundStatus(payment().reference, "customer-a", refundObservation([
      refundRecord({ amountMinor: 100000, providerUpdatedAt: "2026-12-30T10:00:00.000Z" }),
      refundRecord({ providerRefundId: 124, status: "pending", amountMinor: 150000,
        refundReference: "refund_retry_123", providerUpdatedAt: "2026-12-30T11:00:00.000Z" }),
    ]));
  const stored = [...documents.values()][0];
  assert.equal(nextRefund.status, "updated");
  assert.equal(stored.status, "credited");
  assert.equal(stored.refundStatus, "pending");
  assert.equal(stored.refundSettlementRequired, true);
  assert.equal(stored.ledgerId, "ledger-123");
});

test("refund store rejects observations without a valid provider update timestamp", async () => {
  const { store } = makeStore();
  await store.create(payment());
  await assert.rejects(
    () => store.markRefundStatus(payment().reference, "customer-a", {
      ...refundObservation([refundRecord({ status: "failed", providerUpdatedAt: null })]),
    }),
    /missing its update timestamp/,
  );
});

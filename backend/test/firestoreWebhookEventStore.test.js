import test from "node:test";
import assert from "node:assert/strict";
import { createFirestorePaystackWebhookEventStore } from "../src/payments/firestoreWebhookEventStore.js";

function makeFakeFirestore() {
  const documents = new Map();
  let transactionTail = Promise.resolve();

  function collectionFor(name) {
    const makeQuery = (filters = []) => ({
      where(field, operator, value) {
        return makeQuery([...filters, { field, operator, value }]);
      },
      orderBy() { return this; },
      limit(maximum) {
        return {
          async get() {
            const entries = [...documents.entries()]
              .filter(([path]) => path.startsWith(`${name}/`))
              .filter(([, data]) => filters.every(filter =>
                filter.operator === "==" ? data[filter.field] === filter.value
                  : filter.operator === "<=" ? data[filter.field] <= filter.value
                    : false))
              .sort((a, b) => a[1].nextAttemptAt - b[1].nextAttemptAt)
              .slice(0, maximum);
            return {
              docs: entries.map(([path, data]) => ({
                id: path.split("/").pop(),
                data: () => ({ ...data }),
              })),
            };
          },
        };
      },
    });

    return {
      doc(id) {
        return { path: `${name}/${id}` };
      },
      where(field, operator, value) {
        return makeQuery([{ field, operator, value }]);
      },
    };
  }

  const db = {
    collection: collectionFor,
    async runTransaction(callback) {
      const previous = transactionTail;
      let release;
      transactionTail = new Promise(resolve => { release = resolve; });
      await previous;
      const creates = [];
      const updates = [];
      const transaction = {
        async get(ref) {
          const data = documents.get(ref.path);
          return { exists: data !== undefined, data: () => data && { ...data } };
        },
        create(ref, value) {
          creates.push({ path: ref.path, value: { ...value } });
        },
        update(ref, patch) {
          updates.push({ path: ref.path, patch: { ...patch } });
        },
      };
      try {
        const result = await callback(transaction);
        for (const item of creates) {
          if (documents.has(item.path)) {
            const error = new Error("Document already exists.");
            error.code = 6;
            throw error;
          }
        }
        for (const item of creates) documents.set(item.path, item.value);
        for (const item of updates) {
          documents.set(item.path, { ...documents.get(item.path), ...item.patch });
        }
        return result;
      } finally {
        release();
      }
    },
  };
  return { db, documents };
}

function makeStore() {
  let nowMs = 1_000;
  const fake = makeFakeFirestore();
  const store = createFirestorePaystackWebhookEventStore({
    db: fake.db,
    serverTimestamp: () => nowMs,
    now: () => nowMs,
  });
  return { ...fake, store, setNow(value) { nowMs = value; } };
}

const rawBody = Buffer.from('{"event":"charge.success","data":{"reference":"kizzpay_0123456789abcdef0123456789abcdef"}}');
const event = {
  eventType: "charge.success",
  reference: "kizzpay_0123456789abcdef0123456789abcdef",
};

test("durably enqueues a minimal event record and deduplicates identical deliveries", async () => {
  const { store, documents } = makeStore();
  const first = await store.enqueue({ ...event, rawBody });
  const duplicate = await store.enqueue({ ...event, rawBody });
  assert.equal(first.created, true);
  assert.equal(duplicate.created, false);
  assert.equal(first.eventId, duplicate.eventId);
  assert.equal(documents.size, 1);
  const saved = [...documents.values()][0];
  assert.equal(saved.reference, event.reference);
  assert.equal(saved.status, "pending");
  assert.equal(saved.attemptCount, 0);
  assert.equal("rawBody" in saved, false);
});

test("validates webhook event payload references and bounded batch sizes", async () => {
  const { store } = makeStore();
  await assert.rejects(() => store.enqueue({ ...event, reference: "bad", rawBody }), /valid reference/);
  await assert.rejects(() => store.enqueue({ ...event, eventType: "transfer.success", rawBody }), /supported Paystack event/);
  await assert.rejects(() => store.enqueue({ ...event, reference: "kizzpay_wd_" + "a".repeat(32), rawBody }), /supported Paystack event/);
  await assert.rejects(() => store.enqueue({ ...event, rawBody: Buffer.alloc(0) }), /bounded webhook body/);
  await assert.rejects(() => store.listDue(0), /batch size/);
});

test("only one concurrent worker can claim a due event", async () => {
  const { store } = makeStore();
  const queued = await store.enqueue({ ...event, rawBody });
  const claims = await Promise.all([
    store.claim(queued.eventId, "worker-token-000000000001"),
    store.claim(queued.eventId, "worker-token-000000000002"),
  ]);
  assert.equal(claims.filter(item => item.claimed).length, 1);
  assert.equal(claims.filter(item => !item.claimed).length, 1);
});

test("expired worker leases can be recovered and stale workers cannot complete", async () => {
  const { store, setNow } = makeStore();
  const queued = await store.enqueue({ ...event, rawBody });
  const first = await store.claim(queued.eventId, "worker-token-000000000001", 10_000);
  assert.equal(first.claimed, true);

  setNow(11_000);
  const replacement = await store.claim(queued.eventId, "worker-token-000000000002", 10_000);
  assert.equal(replacement.claimed, true);
  assert.equal((await store.complete(queued.eventId, "worker-token-000000000001")).status, "stale_lease");
  assert.equal((await store.complete(queued.eventId, "worker-token-000000000002")).status, "completed");
  assert.equal((await store.listDue(10)).length, 0);
});

test("failed verification is rescheduled and eventually retained for review", async () => {
  const { store, setNow, documents } = makeStore();
  const queued = await store.enqueue({ ...event, rawBody });

  const first = await store.claim(queued.eventId, "worker-token-000000000001", 10_000);
  assert.equal(first.claimed, true);
  const scheduled = await store.reschedule(queued.eventId, "worker-token-000000000001", {
    delayMs: 5_000,
    maxAttempts: 2,
    errorCode: "PAYMENT_PENDING",
  });
  assert.equal(scheduled.status, "scheduled");
  assert.equal((await store.listDue(10)).length, 0);

  setNow(6_000);
  const second = await store.claim(queued.eventId, "worker-token-000000000002", 10_000);
  assert.equal(second.event.attemptCount, 2);
  const failed = await store.reschedule(queued.eventId, "worker-token-000000000002", {
    delayMs: 5_000,
    maxAttempts: 2,
    errorCode: "PAYMENT_PENDING",
  });
  assert.equal(failed.status, "failed");
  const saved = [...documents.values()][0];
  assert.equal(saved.status, "failed");
  assert.equal(saved.lastErrorCode, "PAYMENT_PENDING");
  assert.equal(saved.nextAttemptAt, null);
});

test("a new signed delivery can requeue a previously failed event but never a completed one", async () => {
  const { store, setNow } = makeStore();
  const queued = await store.enqueue({ ...event, rawBody });
  await store.claim(queued.eventId, "worker-token-000000000001", 10_000);
  await store.reschedule(queued.eventId, "worker-token-000000000001", {
    delayMs: 1_000,
    maxAttempts: 1,
    errorCode: "PAYMENT_PENDING",
  });
  setNow(2_000);
  const revived = await store.enqueue({ ...event, rawBody });
  assert.equal(revived.requeued, true);
  const claim = await store.claim(queued.eventId, "worker-token-000000000002");
  assert.equal(claim.event.attemptCount, 1);
  await store.complete(queued.eventId, "worker-token-000000000002");
  const completedReplay = await store.enqueue({ ...event, rawBody });
  assert.equal(completedReplay.requeued, false);
  assert.equal(completedReplay.status, "completed");
});


test("durably accepts refund notifications and records that the refund status was reconciled", async () => {
  const { store, documents } = makeStore();
  const refundBody = Buffer.from(JSON.stringify({ event: "refund.processed", data: { transaction_reference: event.reference } }));
  const queued = await store.enqueue({ rawBody: refundBody, eventType: "refund.processed", reference: event.reference });
  const claimed = await store.claim(queued.eventId, "worker-refund-token-00001", 10_000);
  assert.equal(claimed.claimed, true);
  assert.equal(claimed.event.eventType, "refund.processed");
  assert.equal((await store.complete(queued.eventId, "worker-refund-token-00001", "refund_status_recorded")).status, "completed");
  assert.equal([...documents.values()][0].outcome, "refund_status_recorded");
});


test("durably marks a post-settlement reversal webhook as requiring review", async () => {
  const { store, documents } = makeStore();
  const transferReference = "kizzpay_wd_" + "c".repeat(32);
  const transferBody = Buffer.from(JSON.stringify({
    event: "transfer.reversed",
    data: { reference: transferReference, status: "reversed" },
  }));
  const queued = await store.enqueue({
    rawBody: transferBody,
    eventType: "transfer.reversed",
    reference: transferReference,
  });
  await store.claim(queued.eventId, "worker-reversal-token-0001", 10_000);
  await store.complete(
    queued.eventId,
    "worker-reversal-token-0001",
    "withdrawal_reversal_review_required",
  );
  assert.equal([...documents.values()][0].outcome, "withdrawal_reversal_review_required");
});


test("durably marks a post-settlement reversal webhook as requiring review", async () => {
  const { store, documents } = makeStore();
  const transferReference = "kizzpay_wd_" + "c".repeat(32);
  const transferBody = Buffer.from(JSON.stringify({
    event: "transfer.reversed",
    data: { reference: transferReference, status: "reversed" },
  }));
  const queued = await store.enqueue({
    rawBody: transferBody,
    eventType: "transfer.reversed",
    reference: transferReference,
  });
  await store.claim(queued.eventId, "worker-reversal-token-0001", 10_000);
  await store.complete(
    queued.eventId,
    "worker-reversal-token-0001",
    "withdrawal_reversal_review_required",
  );
  assert.equal([...documents.values()][0].outcome, "withdrawal_reversal_review_required");
});

test("durably stores transfer outcome events and marks the transfer reconciliation outcome", async () => {
  const { store, documents } = makeStore();
  const transferReference = "kizzpay_wd_" + "b".repeat(32);
  const transferBody = Buffer.from(JSON.stringify({
    event: "transfer.success",
    data: { reference: transferReference, status: "success" },
  }));
  const queued = await store.enqueue({
    rawBody: transferBody,
    eventType: "transfer.success",
    reference: transferReference,
  });
  const claimed = await store.claim(queued.eventId, "worker-transfer-token-00001", 10_000);
  assert.equal(claimed.claimed, true);
  assert.equal(claimed.event.eventType, "transfer.success");
  assert.equal((await store.complete(
    queued.eventId,
    "worker-transfer-token-00001",
    "withdrawal_successful",
  )).status, "completed");
  assert.equal([...documents.values()][0].outcome, "withdrawal_successful");
});

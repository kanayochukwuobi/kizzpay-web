import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { initializeApp, deleteApp } from "firebase-admin/app";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import { createFirestorePaymentStore } from "../src/payments/firestorePaymentStore.js";
import { createFirestorePaystackWebhookEventStore } from "../src/payments/firestoreWebhookEventStore.js";
import { createFirestoreLedgerStore } from "../src/wallet/firestoreLedgerStore.js";
import { createLedgerTransaction } from "../src/wallet/ledgerModel.js";
import {
  buildWalletBalanceDocumentId,
  buildWalletBalanceMigrationDocumentId,
} from "../src/wallet/walletBalanceIds.js";

const projectId = "demo-kizzpay-firestore-transactions";
let app;
let db;
let paymentStore;
let ledgerStore;
let webhookEventStore;

before(async () => {
  if (!process.env.FIRESTORE_EMULATOR_HOST) return;
  app = initializeApp({ projectId }, `firestore-integration-${process.pid}-${randomUUID()}`);
  db = getFirestore(app);
  paymentStore = createFirestorePaymentStore({ db, serverTimestamp: FieldValue.serverTimestamp });
  ledgerStore = createFirestoreLedgerStore({ db, serverTimestamp: FieldValue.serverTimestamp });
  webhookEventStore = createFirestorePaystackWebhookEventStore({ db, serverTimestamp: FieldValue.serverTimestamp });
});

after(async () => {
  if (app) await deleteApp(app);
});

test("real Firestore transactions serialize duplicate funding reservations and concurrent settlement", {
  skip: !process.env.FIRESTORE_EMULATOR_HOST,
}, async () => {
  const ownerUid = `emulator-customer-${randomUUID()}`;
  const idempotencyKey = `integration-${randomUUID()}`;
  const amountMinor = 12500;
  const createdAt = new Date().toISOString();
  const references = Array.from({ length: 8 }, () => `kizzpay_${randomUUID().replaceAll("-", "")}`);

  const migrationRef = db.collection("walletBalanceMigrations")
    .doc(buildWalletBalanceMigrationDocumentId(ownerUid));
  const balanceRef = db.collection("walletAccounts")
    .doc(buildWalletBalanceDocumentId(ownerUid, "spend", "NGN"));

  await migrationRef.create({
    ownerUid,
    status: "complete",
    version: 1,
    completedAt: FieldValue.serverTimestamp(),
  });
  await balanceRef.create({
    ownerUid,
    walletType: "spend",
    currency: "NGN",
    balanceMinor: 7000,
    updatedAt: FieldValue.serverTimestamp(),
  });

  const reservations = await Promise.all(references.map((reference) =>
    paymentStore.reserveInitialization({
      reference,
      ownerUid,
      amountMinor,
      currency: "NGN",
      status: "pending",
      createdAt,
    }, idempotencyKey)));

  const created = reservations.filter((reservation) => reservation.created);
  assert.equal(created.length, 1, "exactly one concurrent request must create the payment");
  assert.equal(new Set(reservations.map((reservation) => reservation.payment.reference)).size, 1);
  const payment = reservations[0].payment;

  await assert.rejects(
    () => paymentStore.reserveInitialization({
      reference: `kizzpay_${randomUUID().replaceAll("-", "")}`,
      ownerUid,
      amountMinor: amountMinor + 1,
      currency: "NGN",
      status: "pending",
      createdAt,
    }, idempotencyKey),
    (error) => error.code === "IDEMPOTENCY_KEY_REUSED",
  );

  const record = createLedgerTransaction({
    ownerUid,
    transactionType: "wallet_funding",
    idempotencyKey: `payment:${payment.reference}`,
    currency: "NGN",
    createdAt,
    entries: [
      {
        accountKind: "wallet",
        accountId: "spend_NGN",
        ownerUid,
        walletType: "spend",
        currency: "NGN",
        direction: "credit",
        amountMinor,
      },
      {
        accountKind: "system",
        systemAccount: "payment_clearing",
        currency: "NGN",
        direction: "debit",
        amountMinor,
      },
    ],
  });
  const settlementOptions = {
    paymentReference: payment.reference,
    paymentOwnerUid: ownerUid,
    providerVerified: true,
  };

  const settlements = await Promise.all(
    Array.from({ length: 8 }, () => ledgerStore.post(record, settlementOptions)),
  );
  assert.equal(settlements.filter((result) => result.status === "posted").length, 1);
  assert.equal(settlements.filter((result) => result.status === "already_posted").length, 7);
  assert.equal(new Set(settlements.map((result) => result.ledgerId)).size, 1);

  const paymentId = createHash("sha256").update(payment.reference).digest("hex");
  const [storedPayment, storedBalance, storedLedger] = await Promise.all([
    db.collection("walletPayments").doc(paymentId).get(),
    balanceRef.get(),
    db.collection("walletLedger").doc(settlements[0].ledgerId).get(),
  ]);
  assert.equal(storedPayment.data().status, "credited");
  assert.equal(storedPayment.data().ledgerId, settlements[0].ledgerId);
  assert.equal(storedPayment.data().checkoutAuthorizationUrl, null);
  assert.equal(storedPayment.data().checkoutAccessCode, null);
  assert.equal(storedBalance.data().balanceMinor, 7000 + amountMinor);
  assert.equal(storedLedger.exists, true);
});

test("the same idempotency key remains isolated between different owners", {
  skip: !process.env.FIRESTORE_EMULATOR_HOST,
}, async () => {
  const sharedKey = `shared-${randomUUID()}`;
  const createdAt = new Date().toISOString();
  const owners = [`emulator-owner-a-${randomUUID()}`, `emulator-owner-b-${randomUUID()}`];
  const results = await Promise.all(owners.map((ownerUid) =>
    paymentStore.reserveInitialization({
      reference: `kizzpay_${randomUUID().replaceAll("-", "")}`,
      ownerUid,
      amountMinor: 10000,
      currency: "NGN",
      status: "pending",
      createdAt,
    }, sharedKey)));
  assert.ok(results.every((result) => result.created));
  assert.notEqual(results[0].payment.reference, results[1].payment.reference);
});


test("Firestore webhook inbox deduplicates concurrent deliveries and recovers expired worker leases", {
  skip: !process.env.FIRESTORE_EMULATOR_HOST,
}, async () => {
  const reference = `kizzpay_${randomUUID().replaceAll("-", "")}`;
  const rawBody = Buffer.from(JSON.stringify({ event: "charge.success", data: { reference } }));
  const deliveries = await Promise.all(Array.from({ length: 8 }, () =>
    webhookEventStore.enqueue({ rawBody, eventType: "charge.success", reference })));
  assert.equal(deliveries.filter(item => item.created).length, 1);
  assert.equal(new Set(deliveries.map(item => item.eventId)).size, 1);

  const eventId = deliveries[0].eventId;
  const claims = await Promise.all(Array.from({ length: 8 }, (_, index) =>
    webhookEventStore.claim(eventId, `integration-worker-token-${index.toString().padStart(4, "0")}`, 10_000)));
  assert.equal(claims.filter(item => item.claimed).length, 1);

  const eventRef = db.collection("paystackWebhookEvents").doc(eventId);
  await eventRef.update({ nextAttemptAt: Date.now() - 1 });
  const recovered = await webhookEventStore.claim(eventId, "integration-worker-token-recovered", 10_000);
  assert.equal(recovered.claimed, true);
  assert.equal(
    (await webhookEventStore.complete(eventId, claims.find(item => item.claimed).event.leaseToken)).status,
    "stale_lease",
  );
  assert.equal((await webhookEventStore.complete(eventId, "integration-worker-token-recovered")).status, "completed");
});

import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { initializeApp, deleteApp } from "firebase-admin/app";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import { createFirestorePaymentStore } from "../src/payments/firestorePaymentStore.js";
import { createFirestorePaystackWebhookEventStore } from "../src/payments/firestoreWebhookEventStore.js";
import { createFirestoreLedgerStore } from "../src/wallet/firestoreLedgerStore.js";
import { createFirestoreWithdrawalStore } from "../src/payments/firestoreWithdrawalStore.js";
import { createLedgerTransaction } from "../src/wallet/ledgerModel.js";
import {
  collectFirestoreWalletBalancePreflightSnapshot,
  WALLET_PREFLIGHT_FIELD_PROJECTIONS,
} from "../src/wallet/firestoreWalletBalancePreflightSource.js";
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
let withdrawalStore;

before(async () => {
  if (!process.env.FIRESTORE_EMULATOR_HOST) return;
  app = initializeApp({ projectId }, `firestore-integration-${process.pid}-${randomUUID()}`);
  db = getFirestore(app);
  paymentStore = createFirestorePaymentStore({ db, serverTimestamp: FieldValue.serverTimestamp });
  ledgerStore = createFirestoreLedgerStore({ db, serverTimestamp: FieldValue.serverTimestamp });
  webhookEventStore = createFirestorePaystackWebhookEventStore({ db, serverTimestamp: FieldValue.serverTimestamp });
  withdrawalStore = createFirestoreWithdrawalStore({ db, serverTimestamp: FieldValue.serverTimestamp });
});

after(async () => {
  if (app) await deleteApp(app);
});

test("real Firestore keeps independent refund IDs idempotent across concurrent observers", {
  skip: !process.env.FIRESTORE_EMULATOR_HOST,
}, async () => {
  const ownerUid = "emulator-refund-owner-" + randomUUID();
  const reference = "kizzpay_" + randomUUID().replaceAll("-", "");
  const transactionId = 987654321;
  const transactionAmountMinor = 25000;
  const secondStore = createFirestorePaymentStore({ db, serverTimestamp: FieldValue.serverTimestamp });
  await paymentStore.create({
    reference, ownerUid, amountMinor: transactionAmountMinor, currency: "NGN",
    status: "pending", createdAt: new Date().toISOString(),
  });
  await paymentStore.markCredited(reference, ownerUid, "emulator-refund-ledger-" + randomUUID());

  const observation = {
    status: "pending", transactionId, transactionAmountMinor, refundCount: 2,
    refundAmountMinor: 12000, processedAmountMinor: 7000,
    refundReference: "refund_pending_702", refundProviderUpdatedAt: "2026-12-30T10:05:00.000Z",
    currency: "NGN", domain: "test",
    refunds: [
      {
        providerRefundId: 701, transactionId, status: "processed", amountMinor: 7000,
        currency: "NGN", domain: "test", refundReference: "refund_processed_701",
        providerUpdatedAt: "2026-12-30T10:00:00.000Z",
      },
      {
        providerRefundId: 702, transactionId, status: "pending", amountMinor: 5000,
        currency: "NGN", domain: "test", refundReference: "refund_pending_702",
        providerUpdatedAt: "2026-12-30T10:05:00.000Z",
      },
    ],
  };
  const results = await Promise.all([
    paymentStore.markRefundStatus(reference, ownerUid, observation),
    secondStore.markRefundStatus(reference, ownerUid, observation),
  ]);
  assert.deepEqual(results.map((result) => result.refundRecordCount).sort(), [2, 2]);

  const paymentId = createHash("sha256").update(reference).digest("hex");
  const refundSnapshot = await db.collection("walletPaymentRefunds")
    .where("paymentId", "==", paymentId).get();
  assert.equal(refundSnapshot.size, 2);
  assert.deepEqual(refundSnapshot.docs.map((document) => document.data().providerRefundId).sort(), [701, 702]);
  const storedParent = await paymentStore.get(reference);
  assert.equal(storedParent.refundStatus, "pending");
  assert.equal(storedParent.refundProcessedAmountMinor, 7000);
  assert.equal(storedParent.refundAmountMinor, 12000);
  assert.equal(storedParent.refundSettlementRequired, true);

  const staleObservation = {
    ...observation,
    refunds: [
      observation.refunds[0],
      { ...observation.refunds[1], amountMinor: 4500, providerUpdatedAt: "2026-12-30T10:04:00.000Z" },
    ],
  };
  const stale = await paymentStore.markRefundStatus(reference, ownerUid, staleObservation);
  assert.equal(stale.staleObservationCount, 1);
  assert.equal((await paymentStore.get(reference)).refundAmountMinor, 12000);

  const completedSecondRefund = {
    ...observation,
    status: "partially_refunded",
    refundAmountMinor: 12000,
    processedAmountMinor: 12000,
    refunds: [
      observation.refunds[0],
      { ...observation.refunds[1], status: "processed", providerUpdatedAt: "2026-12-30T10:07:00.000Z" },
    ],
  };
  const completed = await secondStore.markRefundStatus(reference, ownerUid, completedSecondRefund);
  assert.equal(completed.refundStatus, "partially_refunded");
  const finalRefundRows = await db.collection("walletPaymentRefunds")
    .where("paymentId", "==", paymentId).get();
  assert.equal(finalRefundRows.size, 2);
  assert.ok(finalRefundRows.docs.every((document) => document.data().status === "processed"));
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
    reservedMinor: 0,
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


test("real Firestore withdrawal reservations serialize concurrent requests and settle once", {
  skip: !process.env.FIRESTORE_EMULATOR_HOST,
}, async () => {
  const ownerUid = "emulator-withdrawal-owner-" + randomUUID();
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
    balanceMinor: 50000,
    reservedMinor: 0,
    updatedAt: FieldValue.serverTimestamp(),
  });

  const beneficiary = await withdrawalStore.saveBeneficiary({
    ownerUid,
    recipientCode: "RCP_" + randomUUID().replaceAll("-", ""),
    recipientId: 12345678,
    bankCode: "057",
    bankName: "Zenith Bank",
    accountName: "Paystack Test Beneficiary",
    accountNumberLast4: "0001",
  });

  const idempotencyKey = "withdrawal-integration-" + randomUUID();
  const reservationInput = {
    ownerUid,
    beneficiaryId: beneficiary.id,
    idempotencyKey,
    amountMinor: 30000,
    feeMinor: 2000,
    transferAmountMinor: 28000,
    minimumMinor: 10000,
  };
  const concurrentReservations = await Promise.all(
    Array.from({ length: 8 }, () => withdrawalStore.reserve(reservationInput)),
  );
  assert.equal(concurrentReservations.filter((item) => item.created).length, 1);
  assert.equal(new Set(concurrentReservations.map((item) => item.request.id)).size, 1);

  await assert.rejects(
    () => withdrawalStore.reserve({
      ...reservationInput,
      idempotencyKey: "withdrawal-competing-" + randomUUID(),
      amountMinor: 25000,
      transferAmountMinor: 23000,
    }),
    (error) => error.code === "WALLET_INSUFFICIENT_FUNDS",
  );

  const request = concurrentReservations[0].request;
  const settlementInput = {
    ownerUid,
    requestId: request.id,
    providerVerified: true,
    providerDomain: "test",
    verifiedReference: request.reference,
    verifiedAmountMinor: request.transferAmountMinor,
    verifiedCurrency: "NGN",
    verifiedRecipientCode: request.recipientCode,
    transferCode: "TRF_" + randomUUID().replaceAll("-", ""),
  };
  const concurrentSettlements = await Promise.all(
    Array.from({ length: 8 }, () => withdrawalStore.settleSuccess(settlementInput)),
  );
  assert.equal(concurrentSettlements.filter((item) => item.status === "settled").length, 1);
  assert.equal(concurrentSettlements.filter((item) => item.status === "already_settled").length, 7);
  assert.equal(new Set(concurrentSettlements.map((item) => item.ledgerId)).size, 1);

  const [storedBalance, storedRequest, storedLedger, otherOwnerRequest] = await Promise.all([
    balanceRef.get(),
    withdrawalStore.getRequest(ownerUid, request.id),
    db.collection("walletLedger").doc(concurrentSettlements[0].ledgerId).get(),
    withdrawalStore.getRequest("another-owner-" + randomUUID(), request.id),
  ]);
  assert.equal(storedBalance.data().balanceMinor, 20000);
  assert.equal(storedBalance.data().reservedMinor, 0);
  assert.equal(storedRequest.status, "successful");
  assert.equal(storedLedger.exists, true);
  assert.equal(storedLedger.data().transaction.transactionType, "wallet_withdrawal");
  assert.equal(storedLedger.data().transaction.totalMinor, 30000);
  assert.equal(otherOwnerRequest, null);
});


test("real Firestore OTP resend leases serialize concurrent resend and finalization claims", {
  skip: !process.env.FIRESTORE_EMULATOR_HOST,
}, async () => {
  const ownerUid = "emulator-otp-owner-" + randomUUID();
  const migrationRef = db.collection("walletBalanceMigrations")
    .doc(buildWalletBalanceMigrationDocumentId(ownerUid));
  const balanceRef = db.collection("walletAccounts")
    .doc(buildWalletBalanceDocumentId(ownerUid, "spend", "NGN"));
  await migrationRef.create({ ownerUid, status: "complete", version: 1 });
  await balanceRef.create({
    ownerUid, walletType: "spend", currency: "NGN",
    balanceMinor: 50000, reservedMinor: 0,
  });
  const beneficiary = await withdrawalStore.saveBeneficiary({
    ownerUid,
    recipientCode: "RCP_" + randomUUID().replaceAll("-", ""),
    recipientId: 12345678,
    bankCode: "057",
    bankName: "Zenith Bank",
    accountName: "Synthetic OTP Test",
    accountNumberLast4: "0001",
  });
  const reserved = await withdrawalStore.reserve({
    ownerUid,
    beneficiaryId: beneficiary.id,
    idempotencyKey: "otp-resend-integration-" + randomUUID(),
    amountMinor: 20000,
    feeMinor: 2000,
    transferAmountMinor: 18000,
    minimumMinor: 10000,
  });
  await withdrawalStore.markPending({
    ownerUid,
    requestId: reserved.request.id,
    providerStatus: "otp",
    transferCode: "TRF_" + randomUUID().replaceAll("-", ""),
  });

  const starts = await Promise.allSettled(Array.from({ length: 8 }, (_, index) =>
    withdrawalStore.beginOtpResendAttempt({
      requestId: reserved.request.id,
      operatorUid: "emulator-super-admin-" + index,
    })));
  const started = starts.filter((result) => result.status === "fulfilled");
  const rejected = starts.filter((result) => result.status === "rejected");
  assert.equal(started.length, 1, "only one resend intent may claim a withdrawal at a time");
  assert.equal(rejected.length, 7);
  assert.ok(rejected.every((result) => result.reason.code === "OTP_RESEND_IN_PROGRESS"));
  const attempt = started[0].value;

  await assert.rejects(
    () => withdrawalStore.claimOtpFinalization({
      requestId: reserved.request.id,
      operatorUid: "emulator-super-admin-finalize",
    }),
    (error) => error.code === "OTP_RESEND_IN_PROGRESS",
  );

  await withdrawalStore.completeOtpResendAttempt({
    requestId: reserved.request.id,
    operatorUid: "emulator-super-admin-" + starts.findIndex((result) => result.status === "fulfilled"),
    attemptId: attempt.attemptId,
    outcome: "provider_acknowledged",
  });
  assert.equal((await db.collection("paystackTransferAttemptResults").doc(attempt.attemptId).get()).exists, true);

  const interrupted = await withdrawalStore.beginOtpResendAttempt({
    requestId: reserved.request.id,
    operatorUid: "emulator-super-admin-interrupted",
  });
  await db.collection("withdrawalRequests").doc(reserved.request.id).update({
    otpResendAttemptStartedAt: new Date(Date.now() - 121_000),
  });
  const recovered = await withdrawalStore.recoverOtpResendAttempt({
    requestId: reserved.request.id,
    attemptId: interrupted.attemptId,
  });
  assert.equal(recovered.recovered, true);
  const recoveredReceipt = await db.collection("paystackTransferAttemptResults").doc(interrupted.attemptId).get();
  assert.equal(recoveredReceipt.data().outcome, "provider_outcome_unknown");
  const afterRecovery = await withdrawalStore.getRequestForAdmin(reserved.request.id);
  assert.equal(afterRecovery.otpResendAttemptId, null);
  assert.equal(afterRecovery.otpResendOutcomeUnknown, true);
  await assert.rejects(
    () => withdrawalStore.beginOtpResendAttempt({
      requestId: reserved.request.id,
      operatorUid: "emulator-super-admin-after-recovery",
    }),
    (error) => error.code === "TRANSFER_OTP_RESEND_RECONCILIATION_REQUIRED",
  );
  const finalizationClaim = await withdrawalStore.claimOtpFinalization({
    requestId: reserved.request.id,
    operatorUid: "emulator-super-admin-finalize-after-unknown",
  });
  assert.equal(finalizationClaim.providerStatus, "otp_processing");
});


test("real Firestore OTP finalization quota is shared across store instances", {
  skip: !process.env.FIRESTORE_EMULATOR_HOST,
}, async () => {
  const ownerUid = "emulator-otp-rate-limit-" + randomUUID();
  const migrationRef = db.collection("walletBalanceMigrations")
    .doc(buildWalletBalanceMigrationDocumentId(ownerUid));
  const balanceRef = db.collection("walletAccounts")
    .doc(buildWalletBalanceDocumentId(ownerUid, "spend", "NGN"));
  await migrationRef.create({ ownerUid, status: "complete", version: 1 });
  await balanceRef.create({
    ownerUid, walletType: "spend", currency: "NGN",
    balanceMinor: 50000, reservedMinor: 0,
  });
  const beneficiary = await withdrawalStore.saveBeneficiary({
    ownerUid,
    recipientCode: "RCP_" + randomUUID().replaceAll("-", ""),
    recipientId: 12345678,
    bankCode: "057",
    bankName: "Zenith Bank",
    accountName: "Synthetic OTP Rate Limit Test",
    accountNumberLast4: "0001",
  });
  const reserved = await withdrawalStore.reserve({
    ownerUid,
    beneficiaryId: beneficiary.id,
    idempotencyKey: "otp-finalize-rate-" + randomUUID(),
    amountMinor: 20000,
    feeMinor: 2000,
    transferAmountMinor: 18000,
    minimumMinor: 10000,
  });
  await withdrawalStore.markPending({
    ownerUid,
    requestId: reserved.request.id,
    providerStatus: "otp",
    transferCode: "TRF_" + randomUUID().replaceAll("-", ""),
  });
  const secondStore = createFirestoreWithdrawalStore({
    db,
    serverTimestamp: FieldValue.serverTimestamp,
  });
  for (let index = 0; index < 5; index += 1) {
    const activeStore = index % 2 === 0 ? withdrawalStore : secondStore;
    const claim = await activeStore.claimOtpFinalization({
      requestId: reserved.request.id,
      operatorUid: "emulator-super-admin-" + index,
    });
    await activeStore.releaseOtpFinalization({
      ownerUid,
      requestId: reserved.request.id,
      claimId: claim.otpFinalizationClaimId,
      restoreOtp: true,
    });
  }
  await assert.rejects(
    () => secondStore.claimOtpFinalization({
      requestId: reserved.request.id,
      operatorUid: "emulator-after-limit",
    }),
    (error) => error.code === "TRANSFER_OTP_RATE_LIMITED",
  );
  const request = await withdrawalStore.getRequestForAdmin(reserved.request.id);
  assert.equal(request.transferFinalizationWindowCount, 5);
});


test("real Firestore reconciliation preserves an active OTP finalization claim", {
  skip: !process.env.FIRESTORE_EMULATOR_HOST,
}, async () => {
  const ownerUid = "emulator-otp-preserve-" + randomUUID();
  const migrationRef = db.collection("walletBalanceMigrations")
    .doc(buildWalletBalanceMigrationDocumentId(ownerUid));
  const balanceRef = db.collection("walletAccounts")
    .doc(buildWalletBalanceDocumentId(ownerUid, "spend", "NGN"));
  await migrationRef.create({ ownerUid, status: "complete", version: 1 });
  await balanceRef.create({
    ownerUid, walletType: "spend", currency: "NGN",
    balanceMinor: 50000, reservedMinor: 0,
  });
  const beneficiary = await withdrawalStore.saveBeneficiary({
    ownerUid,
    recipientCode: "RCP_" + randomUUID().replaceAll("-", ""),
    recipientId: 12345678,
    bankCode: "057",
    bankName: "Zenith Bank",
    accountName: "Synthetic OTP Preserve Test",
    accountNumberLast4: "0001",
  });
  const reserved = await withdrawalStore.reserve({
    ownerUid,
    beneficiaryId: beneficiary.id,
    idempotencyKey: "otp-finalize-preserve-" + randomUUID(),
    amountMinor: 20000,
    feeMinor: 2000,
    transferAmountMinor: 18000,
    minimumMinor: 10000,
  });
  await withdrawalStore.markPending({
    ownerUid,
    requestId: reserved.request.id,
    providerStatus: "otp",
    transferCode: "TRF_" + randomUUID().replaceAll("-", ""),
  });
  const claim = await withdrawalStore.claimOtpFinalization({
    requestId: reserved.request.id,
    operatorUid: "emulator-super-admin",
  });
  const marked = await withdrawalStore.markPending({
    ownerUid,
    requestId: reserved.request.id,
    providerStatus: "otp",
    verificationReason: "approval_required",
  });
  assert.deepEqual(marked, { status: "pending", claimPreserved: true });
  const stored = await withdrawalStore.getRequestForAdmin(reserved.request.id);
  assert.equal(stored.providerStatus, "otp_processing");
  assert.equal(stored.otpFinalizationClaimId, claim.otpFinalizationClaimId);
  await assert.rejects(
    () => withdrawalStore.claimOtpFinalization({
      requestId: reserved.request.id,
      operatorUid: "emulator-second-super-admin",
    }),
    (error) => error.code === "OTP_APPROVAL_IN_PROGRESS",
  );
});


test("real Firestore fences release to the exact OTP finalization claim", {
  skip: !process.env.FIRESTORE_EMULATOR_HOST,
}, async () => {
  const ownerUid = "emulator-otp-fence-owner-" + randomUUID();
  const migrationRef = db.collection("walletBalanceMigrations")
    .doc(buildWalletBalanceMigrationDocumentId(ownerUid));
  const balanceRef = db.collection("walletAccounts")
    .doc(buildWalletBalanceDocumentId(ownerUid, "spend", "NGN"));
  await migrationRef.create({ ownerUid, status: "complete", version: 1 });
  await balanceRef.create({
    ownerUid, walletType: "spend", currency: "NGN",
    balanceMinor: 50000, reservedMinor: 0,
  });
  const beneficiary = await withdrawalStore.saveBeneficiary({
    ownerUid,
    recipientCode: "RCP_" + randomUUID().replaceAll("-", ""),
    recipientId: 12345678,
    bankCode: "057",
    bankName: "Synthetic OTP Fence Test Bank",
    accountName: "Synthetic OTP Fence Test",
    accountNumberLast4: "0001",
  });
  const reserved = await withdrawalStore.reserve({
    ownerUid,
    beneficiaryId: beneficiary.id,
    idempotencyKey: "otp-finalize-fence-" + randomUUID(),
    amountMinor: 20000,
    feeMinor: 2000,
    transferAmountMinor: 18000,
    minimumMinor: 10000,
  });
  await withdrawalStore.markPending({
    ownerUid,
    requestId: reserved.request.id,
    providerStatus: "otp",
    transferCode: "TRF_" + randomUUID().replaceAll("-", ""),
  });

  const firstClaim = await withdrawalStore.claimOtpFinalization({
    requestId: reserved.request.id,
    operatorUid: "emulator-first-super-admin",
  });
  await db.collection("withdrawalRequests").doc(reserved.request.id).update({
    otpFinalizationClaimedAt: new Date(Date.now() - 121_000),
  });
  await assert.rejects(
    () => withdrawalStore.claimOtpFinalization({
      requestId: reserved.request.id,
      operatorUid: "emulator-second-super-admin",
    }),
    (error) => error.code === "OTP_APPROVAL_RECONCILIATION_REQUIRED",
  );
  // Reconciliation is represented by the store receiving the provider-verified
  // OTP state; this integration test performs no provider request.
  await withdrawalStore.markPending({
    ownerUid,
    requestId: reserved.request.id,
    providerStatus: "otp",
    transferCode: "TRF_" + randomUUID().replaceAll("-", ""),
  });
  const recoveredClaim = await withdrawalStore.claimOtpFinalization({
    requestId: reserved.request.id,
    operatorUid: "emulator-second-super-admin",
  });
  assert.notEqual(firstClaim.otpFinalizationClaimId, recoveredClaim.otpFinalizationClaimId);

  const staleRelease = await withdrawalStore.releaseOtpFinalization({
    ownerUid,
    requestId: reserved.request.id,
    claimId: firstClaim.otpFinalizationClaimId,
    restoreOtp: true,
  });
  assert.equal(staleRelease.released, false);
  const stillClaimed = await withdrawalStore.getRequestForAdmin(reserved.request.id);
  assert.equal(stillClaimed.providerStatus, "otp_processing");
  assert.equal(stillClaimed.otpFinalizationOperatorUid, "emulator-second-super-admin");
  assert.equal(stillClaimed.otpFinalizationClaimId, recoveredClaim.otpFinalizationClaimId);

  const currentRelease = await withdrawalStore.releaseOtpFinalization({
    ownerUid,
    requestId: reserved.request.id,
    claimId: recoveredClaim.otpFinalizationClaimId,
    restoreOtp: true,
  });
  assert.equal(currentRelease.released, true);
  const released = await withdrawalStore.getRequestForAdmin(reserved.request.id);
  assert.equal(released.providerStatus, "otp");
  assert.equal(released.otpFinalizationClaimId, null);
});

test("real Firestore read-only wallet preflight pins one snapshot across all seven collections and paginates without writes", {
  skip: !process.env.FIRESTORE_EMULATOR_HOST,
}, async () => {
  const ownerUid = "emulator-preflight-owner-" + randomUUID();
  const collections = [
    "users",
    "walletLedger",
    "walletAccounts",
    "walletPayments",
    "walletFundingRequests",
    "withdrawalRequests",
    "walletBalanceMigrations",
  ];
  const seeded = [];
  const baselineCounts = new Map();
  const fixtureCreatedAt = "2026-12-31T09:00:00.000Z";
  const projectionFixtures = {
    walletLedger: {
      idempotencyKey: "payment:kizzpay_0123456789abcdef0123456789abcdef",
      transaction: {
        schemaVersion: 1,
        ownerUid,
        transactionType: "wallet_funding",
        idempotencyKey: "payment:kizzpay_0123456789abcdef0123456789abcdef",
        currency: "NGN",
        totalMinor: 500,
        createdAt: fixtureCreatedAt,
        entries: [{ accountKind: "wallet", amountMinor: 500 }],
      },
      fingerprint: "fixture-fingerprint",
      postedAt: fixtureCreatedAt,
    },
    walletAccounts: {
      walletType: "spend",
      currency: "NGN",
      balanceMinor: 500,
      reservedMinor: 0,
    },
    walletPayments: {
      reference: "kizzpay_0123456789abcdef0123456789abcdef",
      amountMinor: 500,
      currency: "NGN",
      createdAt: fixtureCreatedAt,
      status: "pending",
      ledgerId: "fixture-ledger-id",
      idempotencyRequestId: "fixture-request-id",
      refundStatus: "none",
      refundSettlementRequired: false,
    },
    walletFundingRequests: {
      reference: "kizzpay_0123456789abcdef0123456789abcdef",
      amountMinor: 500,
      currency: "NGN",
      createdAt: fixtureCreatedAt,
      status: "ready",
    },
    withdrawalRequests: {
      reference: "kizzpay_wd_0123456789abcdef0123456789abcdef",
      currency: "NGN",
      amountMinor: 500,
      feeMinor: 0,
      transferAmountMinor: 500,
      createdAt: fixtureCreatedAt,
      status: "pending",
      ledgerId: "fixture-withdrawal-ledger",
    },
    walletBalanceMigrations: {
      status: "complete",
      version: 1,
      ledgerRecords: 1,
      completedAt: fixtureCreatedAt,
      updatedAt: fixtureCreatedAt,
      startedAt: fixtureCreatedAt,
    },
  };

  try {
    // Other emulator integration tests above this one have already created
    // records. Capture a baseline so this test checks only its own additions.
    for (const collectionName of collections) {
      const baseline = await db.collection(collectionName).get();
      baselineCounts.set(collectionName, baseline.size);
    }

    for (const collectionName of collections) {
      const ids = [
        "preflight-" + randomUUID().replaceAll("-", "") + "-a",
        "preflight-" + randomUUID().replaceAll("-", "") + "-b",
      ].sort();
      const refs = ids.map((id) => db.collection(collectionName).doc(id));
      for (let index = 0; index < refs.length; index += 1) {
        const fixtureData = {
          ownerUid,
          ...projectionFixtures[collectionName],
          preflightFixture: true,
          sequence: index + 1,
          contactEmail: "fixture@example.invalid",
          beneficiaryAccountNumber: "0000000000",
          providerAccessToken: "fixture-only-token",
          ...(collectionName === "users" ? {
            legacyProfile: { unknownNested: [{ historicalWalletBalance: 12500 }] },
          } : {}),
        };
        await refs[index].create(fixtureData);
        seeded.push({ collectionName, ref: refs[index], id: ids[index], fixtureData });
      }
    }

    // Base the snapshot time on Firestore's committed update times, not the
    // runner's wall clock, so clock skew cannot place a fixture write after readTime.
    const writtenSnapshots = await Promise.all(seeded.map(({ ref }) => ref.get()));
    assert.ok(writtenSnapshots.every((item) => item.exists && item.updateTime));
    const latestUpdateTime = writtenSnapshots
      .map((item) => item.updateTime)
      .reduce((latest, candidate) => (
        candidate.seconds > latest.seconds
        || (candidate.seconds === latest.seconds && candidate.nanoseconds > latest.nanoseconds)
          ? candidate : latest
      ));
    let readSeconds = latestUpdateTime.seconds;
    let readNanoseconds = latestUpdateTime.nanoseconds + 1_000_000;
    if (readNanoseconds >= 1_000_000_000) {
      readSeconds += 1;
      readNanoseconds -= 1_000_000_000;
    }
    const readTime = new Date(readSeconds * 1000).toISOString().slice(0, 19)
      + "." + String(readNanoseconds).padStart(9, "0") + "Z";
    const snapshot = await collectFirestoreWalletBalancePreflightSnapshot({
      db,
      readTime,
      pageSize: 1,
      validationNowMs: Date.now(),
    });

    assert.equal(snapshot.complete, true);
    assert.equal(snapshot.readOnly, true);
    const expectedTotalDocuments = collections.reduce(
      (total, collectionName) => total + baselineCounts.get(collectionName) + 2,
      0,
    );
    assert.equal(snapshot.totals.collections, collections.length);
    assert.equal(Date.parse(snapshot.snapshotTime), Date.parse(readTime));

    for (const collectionName of collections) {
      const collected = snapshot.collections[collectionName];
      const expectedCollectionCount = baselineCounts.get(collectionName) + 2;
      assert.equal(collected.complete, true, collectionName);
      assert.equal(
        collected.documentCount,
        expectedCollectionCount,
        collectionName + " document count; baseline=" + baselineCounts.get(collectionName)
          + ", expected=" + expectedCollectionCount + ", actual=" + collected.documentCount,
      );
      assert.equal(collected.pageCount, expectedCollectionCount, collectionName);
      assert.deepEqual(
        collected.documents.map((document) => document.id),
        collected.documents.map((document) => document.id).slice().sort(),
      );
      for (const fixture of seeded.filter((item) => item.collectionName === collectionName)) {
        const found = collected.documents.find((document) => document.id === fixture.id);
        assert.ok(found, collectionName + "/" + fixture.id + " must appear in the snapshot");
        if (collectionName !== "users") {
          assert.equal(found.data.ownerUid, ownerUid);
        }
        const selectedFields = WALLET_PREFLIGHT_FIELD_PROJECTIONS[collectionName];
        const expectedData = selectedFields
          ? Object.fromEntries(selectedFields
            .filter((field) => Object.hasOwn(fixture.fixtureData, field))
            .map((field) => [field, fixture.fixtureData[field]]))
          : {};
        assert.deepEqual(found.data, expectedData, collectionName + " projection");
        if (collectionName === "users") {
          assert.equal(found.legacyWalletFieldDetected, true);
          assert.equal(JSON.stringify(found).includes("fixture@example.invalid"), false);
          assert.equal(JSON.stringify(found).includes("0000000000"), false);
          assert.equal(JSON.stringify(found).includes("fixture-only-token"), false);
          assert.equal(JSON.stringify(found).includes("12500"), false);
        } else {
          assert.equal(found.legacyWalletFieldDetected, undefined);
          assert.equal(found.data.contactEmail, undefined);
          assert.equal(found.data.beneficiaryAccountNumber, undefined);
          assert.equal(found.data.providerAccessToken, undefined);
        }
      }
    }

    assert.equal(snapshot.totals.documents, expectedTotalDocuments);
    assert.equal(snapshot.totals.pages, expectedTotalDocuments);

    // Re-read every seeded document outside the transaction to prove the
    // adapter did not alter or remove any source record.
    const after = await Promise.all(seeded.map(async ({ collectionName, ref, id, fixtureData }) => {
      const document = await ref.get();
      assert.equal(document.exists, true, collectionName + "/" + id);
      assert.deepEqual(document.data(), fixtureData, collectionName + "/" + id + " source remains unchanged");
      return document.id;
    }));
    assert.equal(after.length, collections.length * 2);
  } finally {
    await Promise.all(seeded.map(({ ref }) => ref.delete()));
  }
});

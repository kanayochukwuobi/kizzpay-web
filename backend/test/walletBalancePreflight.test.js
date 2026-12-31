import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createLedgerTransaction } from "../src/wallet/ledgerModel.js";
import {
  buildWalletBalanceDocumentId,
  buildWalletBalanceMigrationDocumentId,
} from "../src/wallet/walletBalanceIds.js";
import { analyzeWalletBalancePreflight } from "../src/wallet/walletBalancePreflight.js";

const OWNER = "preflight-customer-a";
const CREATED_AT = "2026-12-29T10:00:00.000Z";
const PAYMENT_REFERENCE = "kizzpay_" + "a".repeat(32);
const FUNDING_REQUEST_ID = "a".repeat(64);
const hash = (value) => createHash("sha256").update(value).digest("hex");
const buildLedgerDocumentId = (ownerUid, idempotencyKey) => hash(ownerUid.trim() + "\0" + idempotencyKey.trim());

function collection(documents = [], complete = true) {
  return { complete, documents };
}

function baseFixture() {
  const paymentTransaction = createLedgerTransaction({
    ownerUid: OWNER,
    transactionType: "wallet_funding",
    idempotencyKey: "payment:" + PAYMENT_REFERENCE,
    currency: "NGN",
    createdAt: CREATED_AT,
    entries: [
      {
        accountKind: "wallet",
        accountId: "spend_NGN",
        ownerUid: OWNER,
        walletType: "spend",
        currency: "NGN",
        direction: "credit",
        amountMinor: 10000,
      },
      {
        accountKind: "system",
        systemAccount: "payment_clearing",
        currency: "NGN",
        direction: "debit",
        amountMinor: 10000,
      },
    ],
  });
  const paymentLedgerId = buildLedgerDocumentId(OWNER, paymentTransaction.idempotencyKey);
  const collections = {
    users: collection([{ id: OWNER, data: { uid: OWNER } }]),
    walletLedger: collection([{
      id: paymentLedgerId,
      data: {
        ownerUid: OWNER,
        idempotencyKey: paymentTransaction.idempotencyKey,
        fingerprint: hash(JSON.stringify(paymentTransaction)),
        transaction: paymentTransaction,
        postedAt: CREATED_AT,
      },
    }]),
    walletAccounts: collection([
      ["spend", "NGN", 10000],
      ["savings", "NGN", 0],
      ["savings", "USD", 0],
      ["savings", "GBP", 0],
    ].map(([walletType, currency, balanceMinor]) => ({
      id: buildWalletBalanceDocumentId(OWNER, walletType, currency),
      data: {
        ownerUid: OWNER,
        walletType,
        currency,
        balanceMinor,
        reservedMinor: 0,
      },
    }))),
    walletPayments: collection([{
      id: hash(PAYMENT_REFERENCE),
      data: {
        ownerUid: OWNER,
        reference: PAYMENT_REFERENCE,
        amountMinor: 10000,
        currency: "NGN",
        status: "credited",
        ledgerId: paymentLedgerId,
        idempotencyRequestId: FUNDING_REQUEST_ID,
        createdAt: CREATED_AT,
      },
    }]),
    walletFundingRequests: collection([{
      id: FUNDING_REQUEST_ID,
      data: {
        ownerUid: OWNER,
        reference: PAYMENT_REFERENCE,
        amountMinor: 10000,
        currency: "NGN",
        status: "ready",
        createdAt: CREATED_AT,
      },
    }]),
    withdrawalRequests: collection([]),
    walletBalanceMigrations: collection([{
      id: buildWalletBalanceMigrationDocumentId(OWNER),
      data: { ownerUid: OWNER, status: "complete", version: 1, ledgerRecords: 1, completedAt: CREATED_AT, updatedAt: CREATED_AT },
    }]),
  };
  return { collections };
}

function analyze(fixture) {
  return analyzeWalletBalancePreflight(fixture);
}

function withdrawalRecord(id, status = "reserved", overrides = {}) {
  return {
    id,
    data: {
      ownerUid: OWNER,
      reference: "kizzpay_wd_" + id.slice(0, 32),
      amountMinor: 3000,
      feeMinor: 100,
      transferAmountMinor: 2900,
      currency: "NGN",
      status,
      createdAt: CREATED_AT,
      ledgerId: null,
      ...overrides,
    },
  };
}

test("accepts a complete, internally consistent fixture for manual review only", () => {
  const report = analyze(baseFixture());
  assert.equal(report.outcome, "READY_FOR_MANUAL_REVIEW");
  assert.equal(report.totals.READY_FOR_MANUAL_REVIEW, 1);
  assert.equal(report.readOnly, true);
  assert.equal(report.migrationAuthorized, false);
  assert.equal(report.owners[0].ownerKey, hash(OWNER).slice(0, 12));
  assert.equal(JSON.stringify(report).includes(OWNER), false);
});

test("discovers owners found only in each historical financial collection", () => {
  const fixture = baseFixture();
  const onlySources = [
    ["walletLedger", "owner-ledger-only"],
    ["walletPayments", "owner-payment-only"],
    ["walletFundingRequests", "owner-funding-only"],
    ["withdrawalRequests", "owner-withdrawal-only"],
    ["walletAccounts", "owner-summary-only"],
    ["walletBalanceMigrations", "owner-marker-only"],
  ];
  for (const [collectionName, ownerUid] of onlySources) {
    fixture.collections[collectionName].documents.push({
      id: "source-" + ownerUid,
      data: { ownerUid },
    });
  }
  const report = analyze(fixture);
  const ownerKeys = new Set(report.owners.map((item) => item.ownerKey));
  for (const [, ownerUid] of onlySources) assert.ok(ownerKeys.has(hash(ownerUid).slice(0, 12)));
  assert.equal(report.totals.owners, 7);
});

test("marks a snapshot incomplete when any collection has not been fully scanned", () => {
  const fixture = baseFixture();
  fixture.collections.walletFundingRequests = collection([], false);
  const report = analyze(fixture);
  assert.equal(report.outcome, "VERIFICATION_UNAVAILABLE");
  assert.equal(report.owners[0].outcome, "VERIFICATION_UNAVAILABLE");
  assert.ok(report.owners[0].findings.some((item) =>
    item.code === "COLLECTION_SCAN_INCOMPLETE" && item.collection === "walletFundingRequests"));
});

test("blocks a ledger fingerprint mismatch and a non-deterministic ledger ID", () => {
  const fingerprintFixture = baseFixture();
  fingerprintFixture.collections.walletLedger.documents[0].data.fingerprint = "f".repeat(64);
  assert.equal(analyze(fingerprintFixture).outcome, "BLOCKED");

  const idFixture = baseFixture();
  idFixture.collections.walletLedger.documents[0].id = "incorrect-ledger-id";
  assert.equal(analyze(idFixture).outcome, "BLOCKED");
});

test("blocks a ledger-derived balance that differs from the wallet summary", () => {
  const fixture = baseFixture();
  fixture.collections.walletAccounts.documents[0].data.balanceMinor = 9999;
  const report = analyze(fixture);
  assert.equal(report.outcome, "BLOCKED");
  assert.ok(report.owners[0].findings.some((item) => item.code === "LEDGER_AND_SUMMARY_BALANCE_MISMATCH"));
});

test("blocks a credited payment when its matching ledger journal is missing", () => {
  const fixture = baseFixture();
  fixture.collections.walletLedger.documents = [];
  const report = analyze(fixture);
  assert.equal(report.outcome, "BLOCKED");
  assert.ok(report.owners[0].findings.some((item) =>
    item.code === "CREDITED_PAYMENT_LEDGER_MISSING_OR_MISMATCHED"));
});

test("classifies a legacy payment without a funding-request pointer for manual review", () => {
  const fixture = baseFixture();
  delete fixture.collections.walletPayments.documents[0].data.idempotencyRequestId;
  fixture.collections.walletFundingRequests.documents = [];
  const report = analyze(fixture);
  assert.equal(report.outcome, "MANUAL_REVIEW_REQUIRED");
  assert.ok(report.owners[0].findings.some((item) =>
    item.code === "LEGACY_PAYMENT_WITHOUT_FUNDING_REQUEST_LINK"));
});

test("refund status is not applied to posted balance and requires manual accounting review", () => {
  const fixture = baseFixture();
  Object.assign(fixture.collections.walletPayments.documents[0].data, {
    refundStatus: "processed",
    refundAmountMinor: 10000,
    refundReference: "refund_ref_123",
    refundCurrency: "NGN",
    refundDomain: "test",
    refundUpdatedAt: CREATED_AT,
    refundProcessedAt: CREATED_AT,
    refundSettlementRequired: true,
  });
  const report = analyze(fixture);
  assert.equal(report.outcome, "MANUAL_REVIEW_REQUIRED");
  assert.ok(report.owners[0].findings.some((item) =>
    item.code === "REFUND_ACCOUNTING_REQUIRES_MANUAL_REVIEW"));
  assert.equal(report.owners[0].findings.some((item) =>
    item.code === "LEDGER_AND_SUMMARY_BALANCE_MISMATCH"), false);
});

test("reconciles multiple active withdrawal reservations against reservedMinor", () => {
  const fixture = baseFixture();
  fixture.collections.withdrawalRequests.documents = [
    withdrawalRecord("a".repeat(64), "reserved"),
    withdrawalRecord("b".repeat(64), "pending", {
      amountMinor: 2000,
      feeMinor: 100,
      transferAmountMinor: 1900,
    }),
  ];
  fixture.collections.walletAccounts.documents[0].data.reservedMinor = 5000;
  const report = analyze(fixture);
  assert.equal(report.outcome, "READY_FOR_MANUAL_REVIEW");
});

test("blocks an active withdrawal reservation total that differs from reservedMinor", () => {
  const fixture = baseFixture();
  fixture.collections.withdrawalRequests.documents = [withdrawalRecord("c".repeat(64), "reserved")];
  const report = analyze(fixture);
  assert.equal(report.outcome, "BLOCKED");
  assert.ok(report.owners[0].findings.some((item) =>
    item.code === "ACTIVE_WITHDRAWAL_RESERVATION_MISMATCH"));
});

test("verifies a successful withdrawal against its exact deterministic ledger journal", () => {
  const fixture = baseFixture();
  const requestId = "d".repeat(64);
  const idempotencyKey = "withdrawal:" + requestId;
  const transaction = createLedgerTransaction({
    ownerUid: OWNER,
    transactionType: "wallet_withdrawal",
    idempotencyKey,
    currency: "NGN",
    createdAt: CREATED_AT,
    entries: [
      {
        accountKind: "wallet",
        accountId: "spend_NGN",
        ownerUid: OWNER,
        walletType: "spend",
        currency: "NGN",
        direction: "debit",
        amountMinor: 3000,
      },
      {
        accountKind: "system",
        systemAccount: "withdrawal_clearing",
        currency: "NGN",
        direction: "credit",
        amountMinor: 2900,
      },
      {
        accountKind: "system",
        systemAccount: "withdrawal_fee_revenue",
        currency: "NGN",
        direction: "credit",
        amountMinor: 100,
      },
    ],
  });
  const ledgerId = buildLedgerDocumentId(OWNER, idempotencyKey);
  fixture.collections.walletLedger.documents.push({
    id: ledgerId,
    data: {
      ownerUid: OWNER,
      idempotencyKey,
      fingerprint: hash(JSON.stringify(transaction)),
      transaction,
      postedAt: CREATED_AT,
    },
  });
  fixture.collections.withdrawalRequests.documents = [
    withdrawalRecord(requestId, "successful", { ledgerId }),
  ];
  fixture.collections.walletAccounts.documents[0].data.balanceMinor = 7000;
  const report = analyze(fixture);
  assert.equal(report.outcome, "READY_FOR_MANUAL_REVIEW");
});

test("blocks a running migration marker without changing it", () => {
  const fixture = baseFixture();
  fixture.collections.walletBalanceMigrations.documents[0].data.status = "running";
  const report = analyze(fixture);
  assert.equal(report.outcome, "BLOCKED");
  assert.equal(report.migrationAuthorized, false);
  assert.equal(fixture.collections.walletBalanceMigrations.documents[0].data.status, "running");
});

test("blocks ledger journals whose transaction owner differs from the document owner", () => {
  const fixture = baseFixture();
  fixture.collections.walletLedger.documents[0].data.transaction = {
    ...fixture.collections.walletLedger.documents[0].data.transaction,
    ownerUid: "different-owner",
  };
  const report = analyze(fixture);
  assert.equal(report.outcome, "BLOCKED");
  assert.ok(report.owners[0].findings.some((item) => item.code === "LEDGER_RECORD_INVALID"));
});

test("reports orphan documents without exposing their raw document IDs", () => {
  const fixture = baseFixture();
  fixture.collections.withdrawalRequests.documents.push({
    id: "orphan-secret-document-id",
    data: { amountMinor: 1000 },
  });
  const report = analyze(fixture);
  assert.equal(report.outcome, "BLOCKED");
  assert.ok(report.orphanDocuments.some((item) => item.collection === "withdrawalRequests"));
  assert.equal(JSON.stringify(report).includes("orphan-secret-document-id"), false);
});

test("blocks a payment and funding request with inconsistent initialization timestamps", () => {
  const fixture = baseFixture();
  fixture.collections.walletFundingRequests.documents[0].data.createdAt = "2026-12-28T10:00:00.000Z";
  const report = analyze(fixture);
  assert.equal(report.outcome, "BLOCKED");
  assert.ok(report.owners[0].findings.some((item) =>
    item.code === "PAYMENT_FUNDING_INITIALIZATION_TIMESTAMP_MISMATCH"));
});

test("blocks duplicate withdrawal references even when request document IDs differ", () => {
  const fixture = baseFixture();
  const first = withdrawalRecord("e".repeat(64), "reserved");
  const second = withdrawalRecord("f".repeat(64), "pending", {
    reference: first.data.reference,
  });
  fixture.collections.withdrawalRequests.documents = [first, second];
  fixture.collections.walletAccounts.documents[0].data.reservedMinor = 6000;
  const report = analyze(fixture);
  assert.equal(report.outcome, "BLOCKED");
  assert.ok(report.owners[0].findings.some((item) =>
    item.code === "DUPLICATE_WITHDRAWAL_REFERENCE"));
});

test("blocks an absent wallet summary instead of treating it as zero", () => {
  const fixture = baseFixture();
  fixture.collections.walletAccounts.documents = fixture.collections.walletAccounts.documents.slice(1);
  const report = analyze(fixture);
  assert.equal(report.outcome, "BLOCKED");
  assert.ok(report.owners[0].findings.some((item) => item.code === "WALLET_SUMMARY_MISSING"));
});

function appendLedger(fixture, transaction) {
  const id = buildLedgerDocumentId(OWNER, transaction.idempotencyKey);
  fixture.collections.walletLedger.documents.push({
    id,
    data: {
      ownerUid: OWNER,
      idempotencyKey: transaction.idempotencyKey,
      fingerprint: hash(JSON.stringify(transaction)),
      transaction,
      postedAt: CREATED_AT,
    },
  });
  return id;
}


test("requires source reconciliation for balanced legacy and unknown ledger transaction types", () => {
  for (const transactionType of ["service_purchase", "wallet_adjustment", "future_wallet_operation"]) {
    const fixture = baseFixture();
    const walletDirection = transactionType === "service_purchase" ? "debit" : "credit";
    const systemDirection = walletDirection === "debit" ? "credit" : "debit";
    const transaction = createLedgerTransaction({
      ownerUid: OWNER,
      transactionType,
      idempotencyKey: `historic-${transactionType}-01`,
      currency: "NGN",
      createdAt: CREATED_AT,
      entries: [
        {
          accountKind: "wallet", accountId: "spend_NGN", ownerUid: OWNER,
          walletType: "spend", currency: "NGN", direction: walletDirection, amountMinor: 250,
        },
        {
          accountKind: "system", systemAccount: "historical_clearing",
          currency: "NGN", direction: systemDirection, amountMinor: 250,
        },
      ],
    });
    appendLedger(fixture, transaction);
    fixture.collections.walletAccounts.documents[0].data.balanceMinor += walletDirection === "credit" ? 250 : -250;

    const report = analyze(fixture);
    assert.equal(report.outcome, "MANUAL_REVIEW_REQUIRED", transactionType);
    assert.ok(report.owners[0].findings.some((item) =>
      item.code === "LEDGER_TRANSACTION_TYPE_SOURCE_UNVERIFIED"), transactionType);
    assert.equal(report.owners[0].findings.some((item) =>
      item.code === "LEDGER_AND_SUMMARY_BALANCE_MISMATCH"), false, transactionType);
  }
});

function walletAdjustment({ idempotencyKey, direction, amountMinor }) {
  return createLedgerTransaction({
    ownerUid: OWNER,
    transactionType: "wallet_adjustment",
    idempotencyKey,
    currency: "NGN",
    createdAt: CREATED_AT,
    entries: [
      {
        accountKind: "wallet",
        accountId: "spend_NGN",
        ownerUid: OWNER,
        walletType: "spend",
        currency: "NGN",
        direction,
        amountMinor,
      },
      {
        accountKind: "system",
        systemAccount: "wallet_adjustment_clearing",
        currency: "NGN",
        direction: direction === "debit" ? "credit" : "debit",
        amountMinor,
      },
    ],
  });
}


test("does not infer zero reserved funds when a legacy summary omits reservedMinor", () => {
  const fixture = baseFixture();
  fixture.collections.withdrawalRequests.documents = [
    withdrawalRecord("e".repeat(64), "reserved"),
  ];
  delete fixture.collections.walletAccounts.documents[0].data.reservedMinor;

  const report = analyze(fixture);
  assert.equal(report.outcome, "MANUAL_REVIEW_REQUIRED");
  assert.ok(report.owners[0].findings.some((item) =>
    item.code === "RESERVED_MINOR_FIELD_ABSENT"));
  assert.equal(report.owners[0].findings.some((item) =>
    item.code === "ACTIVE_WITHDRAWAL_RESERVATION_MISMATCH"), false);
});



test("does not classify users with legacy wallet fields as empty owners", () => {
  for (const legacyFields of [
    { walletBalance: 0 },
    { legacyWallet: { balanceMinor: 0 } },
  ]) {
    const fixture = baseFixture();
    fixture.collections.users.documents[0].data = { uid: OWNER, ...legacyFields };
    fixture.collections.walletLedger.documents = [];
    fixture.collections.walletAccounts.documents = [];
    fixture.collections.walletPayments.documents = [];
    fixture.collections.walletFundingRequests.documents = [];
    fixture.collections.withdrawalRequests.documents = [];
    fixture.collections.walletBalanceMigrations.documents = [];

    const report = analyze(fixture);
    assert.equal(report.outcome, "BLOCKED");
    assert.ok(report.owners[0].findings.some((item) =>
      item.code === "LEGACY_USER_WALLET_FIELDS_UNRECONCILED"));
    assert.equal(report.owners[0].findings.some((item) =>
      item.code === "EMPTY_WALLET_NOT_INITIALIZED"), false);
  }
});

test("uses only the source-scanned legacy-user verdict and fails closed when it is malformed", () => {
  const detected = baseFixture();
  detected.collections.users.documents[0] = {
    id: OWNER,
    data: {},
    legacyWalletFieldDetected: true,
  };
  const detectedReport = analyze(detected);
  assert.ok(detectedReport.owners[0].findings.some((item) =>
    item.code === "LEGACY_USER_WALLET_FIELDS_UNRECONCILED"));

  const clean = baseFixture();
  clean.collections.users.documents[0] = {
    id: OWNER,
    data: {},
    legacyWalletFieldDetected: false,
  };
  const cleanReport = analyze(clean);
  assert.equal(cleanReport.owners[0].findings.some((item) =>
    item.code === "LEGACY_USER_WALLET_FIELDS_UNRECONCILED"), false);

  const unavailable = baseFixture();
  unavailable.collections.users.documents[0] = {
    id: OWNER,
    data: {},
    legacyWalletFieldDetected: "unknown",
  };
  const unavailableReport = analyze(unavailable);
  assert.equal(unavailableReport.outcome, "VERIFICATION_UNAVAILABLE");
  assert.ok(unavailableReport.owners[0].findings.some((item) =>
    item.code === "LEGACY_USER_WALLET_SCAN_INVALID"));
});

test("blocks an unversioned historical ledger journal instead of normalizing it", () => {
  const fixture = baseFixture();
  fixture.collections.walletLedger.documents[0].data.transaction = {
    ...fixture.collections.walletLedger.documents[0].data.transaction,
  };
  delete fixture.collections.walletLedger.documents[0].data.transaction.schemaVersion;

  const report = analyze(fixture);
  assert.equal(report.outcome, "BLOCKED");
  assert.ok(report.owners[0].findings.some((item) =>
    item.code === "LEDGER_RECORD_INVALID"));
});

test("blocks a negative ledger-derived balance", () => {
  const fixture = baseFixture();
  appendLedger(fixture, walletAdjustment({
    idempotencyKey: "manual-adjustment-negative",
    direction: "debit",
    amountMinor: 11000,
  }));
  const report = analyze(fixture);
  assert.equal(report.outcome, "BLOCKED");
  assert.ok(report.owners[0].findings.some((item) =>
    item.code === "LEDGER_DERIVED_BALANCE_NEGATIVE_OR_INVALID"));
});

test("blocks a ledger-derived balance that overflows safe integer bounds", () => {
  const fixture = baseFixture();
  appendLedger(fixture, walletAdjustment({
    idempotencyKey: "manual-adjustment-overflow",
    direction: "credit",
    amountMinor: Number.MAX_SAFE_INTEGER,
  }));
  const report = analyze(fixture);
  assert.equal(report.outcome, "BLOCKED");
  assert.ok(report.owners[0].findings.some((item) =>
    item.code === "LEDGER_BALANCE_EXCEEDS_SAFE_INTEGER"));
});

test("blocks unsupported migration marker versions without changing the marker", () => {
  const fixture = baseFixture();
  const marker = fixture.collections.walletBalanceMigrations.documents[0].data;
  marker.version = 2;
  const report = analyze(fixture);
  assert.equal(report.outcome, "BLOCKED");
  assert.ok(report.owners[0].findings.some((item) =>
    item.code === "MIGRATION_MARKER_UNSUPPORTED_VERSION"));
  assert.equal(marker.version, 2);
});

test("flags unknown payment and withdrawal statuses for manual review", () => {
  const paymentFixture = baseFixture();
  paymentFixture.collections.walletPayments.documents[0].data.status = "provider_review_pending";
  paymentFixture.collections.walletPayments.documents[0].data.ledgerId = null;
  paymentFixture.collections.walletLedger.documents = [];
  paymentFixture.collections.walletAccounts.documents[0].data.balanceMinor = 0;
  const paymentReport = analyze(paymentFixture);
  assert.equal(paymentReport.outcome, "MANUAL_REVIEW_REQUIRED");
  assert.ok(paymentReport.owners[0].findings.some((item) =>
    item.code === "PAYMENT_STATUS_UNKNOWN"));

  const withdrawalFixture = baseFixture();
  withdrawalFixture.collections.withdrawalRequests.documents = [
    withdrawalRecord("1".repeat(64), "provider_review_pending"),
  ];
  const withdrawalReport = analyze(withdrawalFixture);
  assert.equal(withdrawalReport.outcome, "MANUAL_REVIEW_REQUIRED");
  assert.ok(withdrawalReport.owners[0].findings.some((item) =>
    item.code === "WITHDRAWAL_STATUS_UNKNOWN"));
});

for (const status of ["failed", "reversed"]) {
  test("blocks a " + status + " withdrawal when its deterministic ledger journal exists", () => {
    const fixture = baseFixture();
    const requestId = status === "failed" ? "2".repeat(64) : "3".repeat(64);
    const idempotencyKey = "withdrawal:" + requestId;
    const transaction = createLedgerTransaction({
      ownerUid: OWNER,
      transactionType: "wallet_withdrawal",
      idempotencyKey,
      currency: "NGN",
      createdAt: CREATED_AT,
      entries: [
        {
          accountKind: "wallet",
          accountId: "spend_NGN",
          ownerUid: OWNER,
          walletType: "spend",
          currency: "NGN",
          direction: "debit",
          amountMinor: 3000,
        },
        {
          accountKind: "system",
          systemAccount: "withdrawal_clearing",
          currency: "NGN",
          direction: "credit",
          amountMinor: 2900,
        },
        {
          accountKind: "system",
          systemAccount: "withdrawal_fee_revenue",
          currency: "NGN",
          direction: "credit",
          amountMinor: 100,
        },
      ],
    });
    appendLedger(fixture, transaction);
    fixture.collections.withdrawalRequests.documents = [
      withdrawalRecord(requestId, status),
    ];
    fixture.collections.walletAccounts.documents[0].data.balanceMinor = 7000;

    const report = analyze(fixture);
    assert.equal(report.outcome, "BLOCKED");
    assert.ok(report.owners[0].findings.some((item) =>
      item.code === "WITHDRAWAL_LEDGER_WITHOUT_SUCCESSFUL_STATUS"));
  });
}

test("blocks wallet-funding journals that do not use the payment reference key", () => {
  const fixture = baseFixture();
  const original = fixture.collections.walletLedger.documents[0].data.transaction;
  const transaction = createLedgerTransaction({
    ...original,
    idempotencyKey: "manual-funding-key-001",
  });
  const ledgerId = buildLedgerDocumentId(OWNER, transaction.idempotencyKey);
  fixture.collections.walletLedger.documents = [{
    id: ledgerId,
    data: {
      ownerUid: OWNER,
      idempotencyKey: transaction.idempotencyKey,
      fingerprint: hash(JSON.stringify(transaction)),
      transaction,
      postedAt: CREATED_AT,
    },
  }];
  fixture.collections.walletPayments.documents[0].data.status = "pending";
  fixture.collections.walletPayments.documents[0].data.ledgerId = null;

  const report = analyze(fixture);
  assert.equal(report.outcome, "BLOCKED");
  assert.ok(report.owners[0].findings.some((item) =>
    item.code === "WALLET_FUNDING_LEDGER_KEY_INVALID"));
});

test("blocks wallet-withdrawal journals that cannot be reverse-linked to a withdrawal request", () => {
  const fixture = baseFixture();
  const transaction = createLedgerTransaction({
    ownerUid: OWNER,
    transactionType: "wallet_withdrawal",
    idempotencyKey: "manual-withdrawal-key-001",
    currency: "NGN",
    createdAt: CREATED_AT,
    entries: [
      {
        accountKind: "wallet",
        accountId: "spend_NGN",
        ownerUid: OWNER,
        walletType: "spend",
        currency: "NGN",
        direction: "debit",
        amountMinor: 1000,
      },
      {
        accountKind: "system",
        systemAccount: "withdrawal_clearing",
        currency: "NGN",
        direction: "credit",
        amountMinor: 1000,
      },
    ],
  });
  fixture.collections.walletLedger.documents.push({
    id: buildLedgerDocumentId(OWNER, transaction.idempotencyKey),
    data: {
      ownerUid: OWNER,
      idempotencyKey: transaction.idempotencyKey,
      fingerprint: hash(JSON.stringify(transaction)),
      transaction,
      postedAt: CREATED_AT,
    },
  });
  fixture.collections.walletAccounts.documents[0].data.balanceMinor = 9000;

  const report = analyze(fixture);
  assert.equal(report.outcome, "BLOCKED");
  assert.ok(report.owners[0].findings.some((item) =>
    item.code === "WALLET_WITHDRAWAL_LEDGER_KEY_INVALID"));
});

test("blocks a credited payment whose journal timestamp differs from initialization", () => {
  const fixture = baseFixture();
  const ledger = fixture.collections.walletLedger.documents[0];
  const transaction = createLedgerTransaction({
    ...ledger.data.transaction,
    createdAt: "2026-12-28T10:00:00.000Z",
  });
  ledger.data.transaction = transaction;
  ledger.data.fingerprint = hash(JSON.stringify(transaction));

  const report = analyze(fixture);
  assert.equal(report.outcome, "BLOCKED");
  assert.ok(report.owners[0].findings.some((item) =>
    item.code === "CREDITED_PAYMENT_LEDGER_MISSING_OR_MISMATCHED"));
});

test("blocks a non-credited payment whose saved ledger pointer has no journal", () => {
  const fixture = baseFixture();
  const payment = fixture.collections.walletPayments.documents[0].data;
  payment.status = "pending";
  payment.ledgerId = buildLedgerDocumentId(OWNER, "payment:" + PAYMENT_REFERENCE);
  fixture.collections.walletLedger.documents = [];
  fixture.collections.walletAccounts.documents[0].data.balanceMinor = 0;

  const report = analyze(fixture);
  assert.equal(report.outcome, "BLOCKED");
  assert.ok(report.owners[0].findings.some((item) =>
    item.code === "PAYMENT_LEDGER_LINK_POINTS_TO_MISSING_JOURNAL"));
});

test("blocks funding-request documents whose IDs are not SHA-256-shaped", () => {
  const fixture = baseFixture();
  fixture.collections.walletFundingRequests.documents[0].id = "funding-request-not-hashed";

  const report = analyze(fixture);
  assert.equal(report.outcome, "BLOCKED");
  assert.ok(report.owners[0].findings.some((item) =>
    item.code === "FUNDING_REQUEST_INVALID"));
});

test("accepts a genuinely new owner with no wallet or financial history as uninitialized", () => {
  const fixture = baseFixture();
  for (const name of [
    "walletLedger", "walletAccounts", "walletPayments",
    "walletFundingRequests", "withdrawalRequests", "walletBalanceMigrations",
  ]) {
    fixture.collections[name].documents = [];
  }

  const report = analyze(fixture);
  assert.equal(report.outcome, "READY_FOR_MANUAL_REVIEW");
  assert.ok(report.owners[0].findings.some((item) =>
    item.code === "EMPTY_WALLET_NOT_INITIALIZED" && item.severity === "INFO"));
  assert.equal(report.owners[0].findings.some((item) => item.code === "WALLET_SUMMARY_MISSING"), false);
  assert.equal(report.migrationAuthorized, false);
});

test("accepts a fully refunded payment that was never credited to the wallet", () => {
  const fixture = baseFixture();
  const payment = fixture.collections.walletPayments.documents[0].data;
  Object.assign(payment, {
    status: "refunded",
    ledgerId: null,
    refundStatus: "processed",
    refundAmountMinor: 10000,
    refundReference: "refund_ref_123",
    refundCurrency: "NGN",
    refundDomain: "test",
    refundUpdatedAt: CREATED_AT,
    refundProcessedAt: CREATED_AT,
    refundSettlementRequired: false,
  });
  fixture.collections.walletLedger.documents = [];
  fixture.collections.walletAccounts.documents[0].data.balanceMinor = 0;

  const report = analyze(fixture);
  assert.equal(report.outcome, "READY_FOR_MANUAL_REVIEW");
  assert.ok(report.owners[0].findings.some((item) =>
    item.code === "PROVIDER_REFUNDED_UNCREDITED_PAYMENT" && item.severity === "INFO"));
});

test("blocks a processed refund on a credited payment when the settlement flag is missing or false", () => {
  for (const settlementFlag of [undefined, false]) {
    const fixture = baseFixture();
    const payment = fixture.collections.walletPayments.documents[0].data;
    Object.assign(payment, {
      refundStatus: "processed",
      refundAmountMinor: 10000,
      refundReference: "refund_ref_123",
      refundCurrency: "NGN",
      refundDomain: "test",
      refundUpdatedAt: CREATED_AT,
      refundProcessedAt: CREATED_AT,
    });
    if (settlementFlag === undefined) delete payment.refundSettlementRequired;
    else payment.refundSettlementRequired = settlementFlag;

    const report = analyze(fixture);
    assert.equal(report.outcome, "BLOCKED");
    assert.ok(report.owners[0].findings.some((item) =>
      item.code === "CREDITED_REFUND_SETTLEMENT_FLAG_MISSING"));
  }
});

test("does not treat a failed refund attempt as a wallet debit", () => {
  const fixture = baseFixture();
  Object.assign(fixture.collections.walletPayments.documents[0].data, {
    refundStatus: "failed",
    refundAmountMinor: 10000,
    refundReference: "refund_ref_123",
    refundCurrency: "NGN",
    refundDomain: "test",
    refundUpdatedAt: CREATED_AT,
    refundSettlementRequired: false,
  });

  const report = analyze(fixture);
  assert.equal(report.outcome, "READY_FOR_MANUAL_REVIEW");
  assert.ok(report.owners[0].findings.some((item) =>
    item.code === "REFUND_ATTEMPT_FAILED_NO_POSTED_WALLET_EFFECT" && item.severity === "INFO"));
});

test("blocks refund metadata that disagrees with the payment store's Test Mode schema", () => {
  const fixture = baseFixture();
  Object.assign(fixture.collections.walletPayments.documents[0].data, {
    refundStatus: "pending",
    refundAmountMinor: 10000,
    refundReference: "refund_ref_123",
    refundCurrency: "USD",
    refundDomain: "live",
    refundUpdatedAt: CREATED_AT,
    refundSettlementRequired: false,
  });

  const report = analyze(fixture);
  assert.equal(report.outcome, "BLOCKED");
  assert.ok(report.owners[0].findings.some((item) => item.code === "REFUND_METADATA_INVALID"));
});

test("blocks a refund settlement flag when no refund state exists", () => {
  const fixture = baseFixture();
  fixture.collections.walletPayments.documents[0].data.refundSettlementRequired = true;

  const report = analyze(fixture);
  assert.equal(report.outcome, "BLOCKED");
  assert.ok(report.owners[0].findings.some((item) => item.code === "REFUND_METADATA_WITHOUT_STATUS"));
});

test("requires manual review for an uncredited partial refund with unresolved remainder", () => {
  const fixture = baseFixture();
  const payment = fixture.collections.walletPayments.documents[0].data;
  Object.assign(payment, {
    status: "partially_refunded",
    ledgerId: null,
    refundStatus: "partially_refunded",
    refundAmountMinor: 5000,
    refundReference: "refund_ref_123",
    refundCurrency: "NGN",
    refundDomain: "test",
    refundUpdatedAt: CREATED_AT,
    refundProcessedAt: CREATED_AT,
    refundSettlementRequired: false,
  });
  fixture.collections.walletLedger.documents = [];
  fixture.collections.walletAccounts.documents[0].data.balanceMinor = 0;

  const report = analyze(fixture);
  assert.equal(report.outcome, "MANUAL_REVIEW_REQUIRED");
  assert.ok(report.owners[0].findings.some((item) =>
    item.code === "PARTIAL_REFUND_REMAINDER_REQUIRES_MANUAL_REVIEW"));
});

test("blocks completed refunds without their processed timestamp", () => {
  const fixture = baseFixture();
  const payment = fixture.collections.walletPayments.documents[0].data;
  Object.assign(payment, {
    refundStatus: "processed",
    refundAmountMinor: 10000,
    refundCurrency: "NGN",
    refundDomain: "test",
    refundUpdatedAt: CREATED_AT,
    refundSettlementRequired: true,
  });

  const report = analyze(fixture);
  assert.equal(report.outcome, "BLOCKED");
  assert.ok(report.owners[0].findings.some((item) =>
    item.code === "REFUND_PROCESSED_TIMESTAMP_INVALID"));
});

test("blocks a non-credited payment that still has a posted funding journal", () => {
  const fixture = baseFixture();
  fixture.collections.walletPayments.documents[0].data.status = "pending";

  const report = analyze(fixture);
  assert.equal(report.outcome, "BLOCKED");
  assert.ok(report.owners[0].findings.some((item) =>
    item.code === "PAYMENT_HAS_LEDGER_WITHOUT_CREDITED_STATUS" && item.severity === "BLOCKED"));
});

test("blocks a completed migration marker with invalid completion metadata or start timestamp", () => {
  const fixture = baseFixture();
  const marker = fixture.collections.walletBalanceMigrations.documents[0].data;
  marker.ledgerRecords = -1;
  marker.startedAt = "not-a-timestamp";
  delete marker.completedAt;
  delete marker.updatedAt;

  const report = analyze(fixture);
  assert.equal(report.outcome, "BLOCKED");
  assert.ok(report.owners[0].findings.some((item) =>
    item.code === "MIGRATION_MARKER_COMPLETION_METADATA_INVALID"));
});

test("requires manual review for a wallet-refund journal without a validated refund posting contract", () => {
  const fixture = baseFixture();
  const payment = fixture.collections.walletPayments.documents[0].data;
  Object.assign(payment, {
    refundStatus: "processed",
    refundAmountMinor: 10000,
    refundReference: "refund_ref_123",
    refundCurrency: "NGN",
    refundDomain: "test",
    refundUpdatedAt: CREATED_AT,
    refundProcessedAt: CREATED_AT,
    refundSettlementRequired: true,
  });
  const refundTransaction = createLedgerTransaction({
    ownerUid: OWNER,
    transactionType: "wallet_refund",
    idempotencyKey: "refund:" + PAYMENT_REFERENCE,
    currency: "NGN",
    createdAt: CREATED_AT,
    entries: [
      {
        accountKind: "wallet",
        accountId: "spend_NGN",
        ownerUid: OWNER,
        walletType: "spend",
        currency: "NGN",
        direction: "debit",
        amountMinor: 10000,
      },
      {
        accountKind: "system",
        systemAccount: "refund_clearing",
        currency: "NGN",
        direction: "credit",
        amountMinor: 10000,
      },
    ],
  });
  appendLedger(fixture, refundTransaction);
  fixture.collections.walletAccounts.documents[0].data.balanceMinor = 0;

  const report = analyze(fixture);
  assert.equal(report.outcome, "MANUAL_REVIEW_REQUIRED");
  assert.ok(report.owners[0].findings.some((item) =>
    item.code === "WALLET_REFUND_JOURNAL_UNVERIFIED"));
});

test("blocks a refunded payment that claims there is no refund state", () => {
  const fixture = baseFixture();
  const payment = fixture.collections.walletPayments.documents[0].data;
  payment.status = "refunded";
  payment.refundStatus = "none";
  payment.refundSettlementRequired = false;
  payment.ledgerId = null;
  fixture.collections.walletLedger.documents = [];
  fixture.collections.walletAccounts.documents[0].data.balanceMinor = 0;

  const report = analyze(fixture);
  assert.equal(report.outcome, "BLOCKED");
  assert.ok(report.owners[0].findings.some((item) =>
    item.code === "REFUND_STATUS_CONTRADICTS_PAYMENT_STATE"));
});

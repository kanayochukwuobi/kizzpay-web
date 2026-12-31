import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createFirestoreWithdrawalStore } from "../src/payments/firestoreWithdrawalStore.js";
import { createLedgerTransaction } from "../src/wallet/ledgerModel.js";
import { buildLedgerDocumentId } from "../src/wallet/firestoreLedgerStore.js";
import {
  buildWalletBalanceDocumentId,
  buildWalletBalanceMigrationDocumentId,
} from "../src/wallet/walletBalanceIds.js";

function makeFakeFirestore({
  ownerUid = "customer-a", balanceMinor = 100000, reservedMinor = 0, includeReservedMinor = true,
  userRecord = null, failAuditOutbox = false, failReversalCaseCreate = false,
} = {}) {
  let auditOutboxWriteFails = failAuditOutbox;
  const documents = new Map();
  const walletId = buildWalletBalanceDocumentId(ownerUid, "spend", "NGN");
  const migrationId = buildWalletBalanceMigrationDocumentId(ownerUid);
  documents.set("walletBalanceMigrations/" + migrationId, {
    ownerUid, status: "complete", version: 1,
  });
  const walletSummary = { ownerUid, walletType: "spend", currency: "NGN", balanceMinor };
  if (includeReservedMinor) walletSummary.reservedMinor = reservedMinor;
  documents.set("walletAccounts/" + walletId, walletSummary);
  if (userRecord) documents.set("users/" + ownerUid, structuredClone(userRecord));

  const snapshotFor = (path, value) => ({
    id: path.split("/").at(-1),
    exists: value !== undefined,
    empty: value === undefined,
    data: () => value === undefined ? undefined : structuredClone(value),
  });

  const db = {
    collection(name) {
      return {
        doc(id) {
          const path = name + "/" + id;
          return {
            id,
            path,
            async get() { return snapshotFor(path, documents.get(path)); },
          };
        },
        where(field, operator, expected) {
          if (!["==", "in"].includes(operator)) throw new Error("Unsupported fake query operator");
          const filters = [[field, operator, expected]];
          let sortField = null;
          let sortDirection = "asc";
          let maxRows = null;
          const query = {
            __fakeQuery: true,
            collectionName: name,
            runQuery() {
              let entries = [...documents.entries()]
                .filter(([entryPath, value]) => entryPath.startsWith(name + "/")
                  && filters.every(([filterField, filterOperator, filterValue]) =>
                    filterOperator === "==" ? value?.[filterField] === filterValue
                      : Array.isArray(filterValue) && filterValue.includes(value?.[filterField])
                  ));
              if (sortField) {
                entries.sort((left, right) => {
                  const a = left[1]?.[sortField] ?? "";
                  const b = right[1]?.[sortField] ?? "";
                  const comparison = String(a).localeCompare(String(b))
                    || left[0].localeCompare(right[0]);
                  return sortDirection === "desc" ? -comparison : comparison;
                });
              }
              const limited = maxRows === null ? entries : entries.slice(0, maxRows);
              const docs = limited.map(([entryPath, value]) => ({
                id: entryPath.split("/").at(-1),
                data: () => structuredClone(value),
              }));
              return { docs, empty: docs.length === 0 };
            },
            where(nextField, nextOperator, nextExpected) {
              if (!["==", "in"].includes(nextOperator)) throw new Error("Unsupported fake query operator");
              filters.push([nextField, nextOperator, nextExpected]);
              return query;
            },
            orderBy(nextField, direction = "asc") {
              sortField = nextField;
              sortDirection = direction;
              return query;
            },
            async get() { return query.runQuery(); },
            limit(count) {
              maxRows = count;
              return query;
            },
          };
          return query;
        },
        orderBy(field, direction = "asc") {
          let cursorPath = null;
          return {
            startAfter(snapshot) {
              cursorPath = name + "/" + snapshot.id;
              return this;
            },
            limit(count) {
              return {
                async get() {
                  let entries = [...documents.entries()]
                    .filter(([entryPath]) => entryPath.startsWith(name + "/"))
                    .sort((left, right) => {
                      const a = left[1]?.[field] || "";
                      const b = right[1]?.[field] || "";
                      const comparison = String(a).localeCompare(String(b))
                        || left[0].localeCompare(right[0]);
                      return direction === "desc" ? -comparison : comparison;
                    });
                  if (cursorPath) {
                    const cursorIndex = entries.findIndex(([entryPath]) => entryPath === cursorPath);
                    if (cursorIndex < 0) entries = [];
                    else entries = entries.slice(cursorIndex + 1);
                  }
                  const docs = entries.slice(0, count).map(([entryPath, value]) => ({
                    id: entryPath.split("/").at(-1),
                    data: () => structuredClone(value),
                  }));
                  return { docs, empty: docs.length === 0 };
                },
              };
            },
          };
        },
      };
    },
    async runTransaction(callback) {
      const creates = [];
      const updates = [];
      const transaction = {
        async get(ref) {
          if (ref?.__fakeQuery === true && typeof ref.runQuery === "function") {
            return ref.runQuery();
          }
          return snapshotFor(ref.path, documents.get(ref.path));
        },
        create(ref, value) {
          if (auditOutboxWriteFails && ref.path.startsWith("adminAuditOutbox/")) {
            throw new Error("synthetic audit outbox failure");
          }
          if (failReversalCaseCreate && ref.path.startsWith("withdrawalReversalCases/")) {
            throw new Error("synthetic reversal case write failure");
          }
          if (documents.has(ref.path) || creates.some((item) => item.path === ref.path)) {
            const error = new Error("Document already exists");
            error.code = 6;
            throw error;
          }
          creates.push({ path: ref.path, value: structuredClone(value) });
        },
        update(ref, value) {
          updates.push({ path: ref.path, value: structuredClone(value) });
        },
      };
      const result = await callback(transaction);
      for (const item of creates) {
        if (documents.has(item.path)) throw new Error("Document already exists at commit");
        documents.set(item.path, item.value);
      }
      for (const item of updates) {
        const current = documents.get(item.path);
        if (current === undefined) throw new Error("Document does not exist at commit");
        documents.set(item.path, { ...current, ...item.value });
      }
      return result;
    },
  };

  return {
    db,
    documents,
    walletPath: "walletAccounts/" + walletId,
    setFailAuditOutbox(value) { auditOutboxWriteFails = value === true; },
  };
}

async function setup(options = {}) {
  const fake = makeFakeFirestore(options);
  const store = createFirestoreWithdrawalStore({
    db: fake.db,
    serverTimestamp: () => "SERVER_TIMESTAMP",
    now: options.now || (() => Date.now()),
  });
  const beneficiary = await store.saveBeneficiary({
    ownerUid: options.ownerUid || "customer-a",
    recipientCode: "RCP_test12345",
    recipientId: 12345678,
    bankCode: "057",
    bankName: "Zenith Bank",
    accountName: "John Doe",
    accountNumberLast4: "0001",
    // Extra account-number input must never be persisted by the store.
    accountNumber: "1000000001",
  });
  return { ...fake, store, beneficiary };
}

function reservation(overrides = {}) {
  return {
    ownerUid: "customer-a",
    idempotencyKey: "withdrawal-test-idempotency-001",
    beneficiaryId: "",
    amountMinor: 20000,
    feeMinor: 2000,
    transferAmountMinor: 18000,
    minimumMinor: 10000,
    ...overrides,
  };
}

test("stores verified beneficiary details without a full account number", async () => {
  const { store, documents, beneficiary } = await setup();
  const beneficiaryRecord = documents.get("withdrawalBeneficiaries/" + beneficiary.id);

  assert.equal(beneficiary.bankName, "Zenith Bank");
  assert.equal(beneficiary.accountName, "John Doe");
  assert.equal(beneficiaryRecord.recipientId, 12345678);
  assert.equal(Object.hasOwn(beneficiary, "recipientId"), false);
  assert.equal(beneficiary.accountNumberLast4, "0001");
  assert.equal(beneficiaryRecord.accountNumberLast4, "0001");
  assert.equal(Object.hasOwn(beneficiaryRecord, "accountNumber"), false);
  assert.equal(Object.hasOwn(beneficiaryRecord, "account_number"), false);
  assert.equal((await store.listBeneficiaries("customer-a")).length, 1);
});

test("beneficiaries and withdrawal requests cannot be read by another owner", async () => {
  const { store, beneficiary } = await setup();
  const request = await store.reserve(reservation({ beneficiaryId: beneficiary.id }));
  assert.equal(await store.getBeneficiary("customer-b", beneficiary.id), null);
  assert.equal(await store.getRequest("customer-b", request.request.id), null);
  assert.deepEqual(await store.listBeneficiaries("customer-b"), []);
  assert.deepEqual(await store.listRequests("customer-b"), []);
});



test("blocks new withdrawal reservations when the owner document contains legacy wallet data", async () => {
  const ownerUid = "customer-a";
  const { store, documents, walletPath, beneficiary } = await setup({
    ownerUid,
    userRecord: { uid: ownerUid, legacyWallet: { balanceMinor: 0 } },
  });
  await assert.rejects(
    () => store.reserve(reservation({ ownerUid, beneficiaryId: beneficiary.id })),
    (error) => error.code === "WALLET_BALANCE_MIGRATION_REQUIRED",
  );
  assert.equal([...documents.keys()].some((path) => path.startsWith("withdrawalRequests/")), false);
  assert.equal(documents.get(walletPath).reservedMinor, 0);
});

test("rejects withdrawal reservation when the stored reservation total is absent", async () => {
  const { store, documents, walletPath, beneficiary } = await setup({ includeReservedMinor: false });
  await assert.rejects(
    () => store.reserve(reservation({ beneficiaryId: beneficiary.id })),
    (error) => error.code === "WALLET_BALANCE_SUMMARY_INVALID",
  );
  assert.equal(Object.hasOwn(documents.get(walletPath), "reservedMinor"), false);
  assert.equal([...documents.keys()].some((path) => path.startsWith("withdrawalRequests/")), false);
});

test("reserves the full entered amount atomically and returns the same request on idempotent replay", async () => {
  const { store, documents, walletPath, beneficiary } = await setup();
  const input = reservation({ beneficiaryId: beneficiary.id });
  const first = await store.reserve(input);
  const replay = await store.reserve(input);
  const byReference = await store.getRequestByReference(first.request.reference);
  assert.equal(byReference.recipientId, 12345678);
  assert.equal(await store.getRequestByReference("kizzpay_wd_" + "f".repeat(32)), null);
  const requestRecord = documents.get("withdrawalRequests/" + first.request.id);
  const wallet = documents.get(walletPath);

  assert.equal(first.created, true);
  assert.equal(replay.created, false);
  assert.equal(replay.request.id, first.request.id);
  assert.equal(wallet.balanceMinor, 100000);
  assert.equal(wallet.reservedMinor, 20000);
  assert.equal(requestRecord.amountMinor, 20000);
  assert.equal(requestRecord.feeMinor, 2000);
  assert.equal(requestRecord.transferAmountMinor, 18000);
  assert.equal(requestRecord.status, "reserved");
  assert.equal(requestRecord.recipientCode, "RCP_test12345");
  assert.equal(Object.hasOwn(requestRecord, "accountNumber"), false);
});

test("withdrawal idempotency binds the risk tier and owner-approval requirement", async () => {
  const { store, beneficiary } = await setup();
  const input = reservation({
    beneficiaryId: beneficiary.id,
    riskTier: "high",
    ownerApprovalRequired: true,
  });
  const reserved = await store.reserve(input);
  assert.equal(reserved.created, true);
  assert.equal(reserved.request.ownerApprovalRequired, true);
  assert.equal(reserved.request.riskTier, "high");
  await assert.rejects(
    () => store.reserve({ ...input, ownerApprovalRequired: false }),
    (error) => error.code === "IDEMPOTENCY_KEY_REUSED",
  );
  await assert.rejects(
    () => store.reserve({ ...input, riskTier: "standard" }),
    (error) => error.code === "IDEMPOTENCY_KEY_REUSED",
  );
});

test("does not allow two simultaneous-sized withdrawals to reserve more than the available balance", async () => {
  const { store, documents, walletPath, beneficiary } = await setup({ balanceMinor: 50000 });
  await store.reserve(reservation({
    beneficiaryId: beneficiary.id,
    amountMinor: 40000,
    feeMinor: 2000,
    transferAmountMinor: 38000,
    idempotencyKey: "withdrawal-test-idempotency-A",
  }));
  await assert.rejects(
    () => store.reserve(reservation({
      beneficiaryId: beneficiary.id,
      amountMinor: 20000,
      feeMinor: 2000,
      transferAmountMinor: 18000,
      idempotencyKey: "withdrawal-test-idempotency-B",
    })),
    (error) => error.code === "WALLET_INSUFFICIENT_FUNDS",
  );
  assert.equal(documents.get(walletPath).reservedMinor, 40000);
  assert.equal(documents.get(walletPath).balanceMinor, 50000);
});

test("rejects reuse of an idempotency key for a different withdrawal payload", async () => {
  const { store, beneficiary } = await setup();
  const input = reservation({ beneficiaryId: beneficiary.id });
  await store.reserve(input);
  await assert.rejects(
    () => store.reserve({ ...input, amountMinor: 25000, transferAmountMinor: 23000 }),
    (error) => error.code === "IDEMPOTENCY_KEY_REUSED",
  );
});

test("settles a provider-verified Test Mode transfer exactly once with balanced fee and payout entries", async () => {
  const { store, documents, walletPath, beneficiary } = await setup();
  const reserved = await store.reserve(reservation({ beneficiaryId: beneficiary.id }));
  const input = {
    ownerUid: "customer-a",
    requestId: reserved.request.id,
    providerVerified: true,
    providerDomain: "test",
    verifiedReference: reserved.request.reference,
    verifiedAmountMinor: 18000,
    verifiedCurrency: "NGN",
    verifiedRecipientCode: "RCP_test12345",
    transferCode: "TRF_test12345",
  };

  const first = await store.settleSuccess(input);
  const retry = await store.settleSuccess(input);
  const wallet = documents.get(walletPath);
  const requestRecord = documents.get("withdrawalRequests/" + reserved.request.id);
  const ledgerRecord = documents.get("walletLedger/" + first.ledgerId);

  assert.equal(first.status, "settled");
  assert.equal(retry.status, "already_settled");
  assert.equal(retry.ledgerId, first.ledgerId);
  assert.equal(wallet.balanceMinor, 80000);
  assert.equal(wallet.reservedMinor, 0);
  assert.equal(requestRecord.status, "successful");
  assert.equal(requestRecord.ledgerId, first.ledgerId);
  assert.equal(requestRecord.providerVerificationReason ?? null, null);
  assert.equal(requestRecord.providerReportedAmountMinor ?? null, null);
  assert.equal(ledgerRecord.transaction.transactionType, "wallet_withdrawal");
  assert.equal(ledgerRecord.transaction.entries.find((entry) => entry.accountKind === "wallet").amountMinor, 20000);
  assert.equal(ledgerRecord.transaction.entries.find((entry) => entry.systemAccount === "withdrawal_clearing").amountMinor, 18000);
  assert.equal(ledgerRecord.transaction.entries.find((entry) => entry.systemAccount === "withdrawal_fee_revenue").amountMinor, 2000);
});

test("does not settle a withdrawal without exact provider Test Mode and recipient verification", async () => {
  const { store, documents, walletPath, beneficiary } = await setup();
  const reserved = await store.reserve(reservation({ beneficiaryId: beneficiary.id }));
  const base = {
    ownerUid: "customer-a",
    requestId: reserved.request.id,
    providerVerified: true,
    providerDomain: "test",
    verifiedReference: reserved.request.reference,
    verifiedAmountMinor: 18000,
    verifiedCurrency: "NGN",
    verifiedRecipientCode: "RCP_other99999",
  };
  await assert.rejects(
    () => store.settleSuccess(base),
    (error) => error.code === "WITHDRAWAL_PROVIDER_MISMATCH",
  );
  assert.equal(documents.get(walletPath).balanceMinor, 100000);
  assert.equal(documents.get(walletPath).reservedMinor, 20000);
  assert.equal(documents.get("withdrawalRequests/" + reserved.request.id).status, "reserved");
});

test("releases a failed transfer reservation once without debiting the wallet", async () => {
  const { store, documents, walletPath, beneficiary } = await setup();
  const reserved = await store.reserve(reservation({ beneficiaryId: beneficiary.id }));
  const first = await store.releaseReservation({
    ownerUid: "customer-a",
    requestId: reserved.request.id,
    providerStatus: "failed",
  });
  const retry = await store.releaseReservation({
    ownerUid: "customer-a",
    requestId: reserved.request.id,
    providerStatus: "failed",
  });
  const wallet = documents.get(walletPath);

  assert.equal(first.status, "failed");
  assert.equal(retry.status, "failed");
  assert.equal(wallet.balanceMinor, 100000);
  assert.equal(wallet.reservedMinor, 0);
  assert.equal(documents.get("withdrawalRequests/" + reserved.request.id).status, "failed");
  const releaseEvents = [...documents.values()]
    .filter((item) => item?.action === "withdrawal_failed_reservation_released");
  assert.equal(releaseEvents.length, 1);
  assert.equal(releaseEvents[0].schemaVersion, 2);
  assert.equal(releaseEvents[0].actorSystem, "withdrawal_service");
  assert.deepEqual(releaseEvents[0].changedFields, ["providerStatus", "status"]);
  assert.equal(Object.hasOwn(releaseEvents[0], "amountMinor"), false);
});

test("rolls back pending-state, OTP-claim and OTP-release transitions when their audit write fails", async () => {
  const pendingSetup = await setup();
  const pendingRequest = await pendingSetup.store.reserve(reservation({ beneficiaryId: pendingSetup.beneficiary.id }));
  pendingSetup.setFailAuditOutbox(true);
  await assert.rejects(pendingSetup.store.markPending({
    ownerUid: "customer-a",
    requestId: pendingRequest.request.id,
    providerStatus: "otp",
    transferCode: "TRF_test12345",
  }), /synthetic audit outbox failure/);
  assert.equal((await pendingSetup.store.getRequest("customer-a", pendingRequest.request.id)).status, "reserved");
  assert.equal([...pendingSetup.documents.keys()].some((path) => path.startsWith("adminAuditOutbox/")), false);

  const claimSetup = await setup();
  const claimRequest = await claimSetup.store.reserve(reservation({ beneficiaryId: claimSetup.beneficiary.id }));
  await claimSetup.store.markPending({
    ownerUid: "customer-a",
    requestId: claimRequest.request.id,
    providerStatus: "otp",
    transferCode: "TRF_test12345",
  });
  claimSetup.setFailAuditOutbox(true);
  await assert.rejects(claimSetup.store.claimOtpFinalization({
    requestId: claimRequest.request.id,
    operatorUid: "configured-super-admin",
  }), /synthetic audit outbox failure/);
  const afterClaimFailure = await claimSetup.store.getRequest("customer-a", claimRequest.request.id);
  assert.equal(afterClaimFailure.providerStatus, "otp");
  assert.equal(afterClaimFailure.otpFinalizationOperatorUid, null);
  assert.equal([...claimSetup.documents.values()].some((item) =>
    item?.action === "withdrawal_otp_finalization_claimed"), false);

  const releaseSetup = await setup();
  const releaseRequest = await releaseSetup.store.reserve(reservation({ beneficiaryId: releaseSetup.beneficiary.id }));
  await releaseSetup.store.markPending({
    ownerUid: "customer-a",
    requestId: releaseRequest.request.id,
    providerStatus: "otp",
    transferCode: "TRF_test12345",
  });
  const releaseClaim = await releaseSetup.store.claimOtpFinalization({
    requestId: releaseRequest.request.id,
    operatorUid: "configured-super-admin",
  });
  releaseSetup.setFailAuditOutbox(true);
  await assert.rejects(releaseSetup.store.releaseOtpFinalization({
    ownerUid: "customer-a",
    requestId: releaseRequest.request.id,
    claimId: releaseClaim.otpFinalizationClaimId,
    restoreOtp: true,
  }), /synthetic audit outbox failure/);
  const afterReleaseFailure = await releaseSetup.store.getRequest("customer-a", releaseRequest.request.id);
  assert.equal(afterReleaseFailure.providerStatus, "otp_processing");
  assert.equal(afterReleaseFailure.otpFinalizationOperatorUid, "configured-super-admin");
});

test("rolls back settlement and reservation release when their audit write fails", async () => {
  const settlementSetup = await setup();
  const settlementRequest = await settlementSetup.store.reserve(reservation({ beneficiaryId: settlementSetup.beneficiary.id }));
  settlementSetup.setFailAuditOutbox(true);
  await assert.rejects(settlementSetup.store.settleSuccess({
    ownerUid: "customer-a",
    requestId: settlementRequest.request.id,
    providerVerified: true,
    providerDomain: "test",
    verifiedReference: settlementRequest.request.reference,
    verifiedAmountMinor: 18000,
    verifiedCurrency: "NGN",
    verifiedRecipientCode: "RCP_test12345",
  }), /synthetic audit outbox failure/);
  assert.equal((await settlementSetup.store.getRequest("customer-a", settlementRequest.request.id)).status, "reserved");
  assert.equal(settlementSetup.documents.get(settlementSetup.walletPath).balanceMinor, 100000);
  assert.equal(settlementSetup.documents.get(settlementSetup.walletPath).reservedMinor, 20000);
  assert.equal(settlementSetup.documents.has("walletLedger/" + buildLedgerDocumentId("customer-a", "withdrawal:" + settlementRequest.request.id)), false);
  assert.equal([...settlementSetup.documents.values()].some((item) =>
    item?.action === "withdrawal_settled"), false);

  const releaseSetup = await setup();
  const releaseRequest = await releaseSetup.store.reserve(reservation({ beneficiaryId: releaseSetup.beneficiary.id }));
  releaseSetup.setFailAuditOutbox(true);
  await assert.rejects(releaseSetup.store.releaseReservation({
    ownerUid: "customer-a",
    requestId: releaseRequest.request.id,
    providerStatus: "failed",
  }), /synthetic audit outbox failure/);
  assert.equal((await releaseSetup.store.getRequest("customer-a", releaseRequest.request.id)).status, "reserved");
  assert.equal(releaseSetup.documents.get(releaseSetup.walletPath).reservedMinor, 20000);
  assert.equal([...releaseSetup.documents.values()].some((item) =>
    item?.action === "withdrawal_failed_reservation_released"), false);
});

test("refuses to release a successful transfer as if it were a failed one", async () => {
  const { store, documents, walletPath, beneficiary } = await setup();
  const reserved = await store.reserve(reservation({ beneficiaryId: beneficiary.id }));
  await store.settleSuccess({
    ownerUid: "customer-a",
    requestId: reserved.request.id,
    providerVerified: true,
    providerDomain: "test",
    verifiedReference: reserved.request.reference,
    verifiedAmountMinor: 18000,
    verifiedCurrency: "NGN",
    verifiedRecipientCode: "RCP_test12345",
  });
  await assert.rejects(
    () => store.releaseReservation({
      ownerUid: "customer-a",
      requestId: reserved.request.id,
      providerStatus: "reversed",
    }),
    (error) => error.code === "WITHDRAWAL_REVERSAL_REVIEW_REQUIRED",
  );
  assert.equal((await store.getRequest("customer-a", reserved.request.id)).status, "successful");
  assert.equal((await store.getRequest("customer-a", reserved.request.id)).amountMinor, 20000);
  assert.equal(documents.get(walletPath).balanceMinor, 80000);
  assert.equal(documents.get(walletPath).reservedMinor, 0);
});




async function settleSyntheticWithdrawal(store, beneficiary, overrides = {}) {
  const reserved = await store.reserve(reservation({
    beneficiaryId: beneficiary.id,
    ...overrides,
  }));
  const settled = await store.settleSuccess({
    ownerUid: "customer-a",
    requestId: reserved.request.id,
    providerVerified: true,
    providerDomain: "test",
    verifiedReference: reserved.request.reference,
    verifiedAmountMinor: reserved.request.transferAmountMinor,
    verifiedCurrency: "NGN",
    verifiedRecipientCode: "RCP_test12345",
    transferCode: "TRF_test12345",
  });
  return { ...reserved.request, ledgerId: settled.ledgerId };
}

test("post-settlement reversal signals create one review case without changing wallet or original ledger", async () => {
  const { store, documents, walletPath, beneficiary } = await setup();
  const request = await settleSyntheticWithdrawal(store, beneficiary);
  const ledgerPath = "walletLedger/" + request.ledgerId;
  const originalLedger = structuredClone(documents.get(ledgerPath));
  const originalWallet = structuredClone(documents.get(walletPath));
  const eventId = "a".repeat(64);

  const first = await store.recordPostSettlementReversalSignal({
    reference: request.reference,
    eventId,
  });

  assert.deepEqual(first, {
    found: true,
    matched: true,
    duplicate: false,
    caseId: request.id,
    status: "review_required",
  });
  const caseRecord = documents.get("withdrawalReversalCases/" + request.id);
  assert.equal(caseRecord.status, "review_required");
  assert.equal(caseRecord.providerEventType, "transfer.reversed");
  assert.equal(caseRecord.signalCount, 1);
  assert.equal(caseRecord.originalSettlementLedgerPresent, true);
  assert.equal(documents.has("withdrawalReversalSignals/" + createHash("sha256")
    .update(request.id + "\0" + eventId).digest("hex")), true);
  const reversalAuditEvents = [...documents.entries()]
    .filter(([path, value]) => path.startsWith("adminAuditOutbox/")
      && value.action === "withdrawal_reversal_signal_received");
  assert.equal(reversalAuditEvents.length, 1);
  const reversalAudit = reversalAuditEvents[0][1];
  assert.equal(reversalAudit.schemaVersion, 2);
  assert.equal(reversalAudit.actorType, "system");
  assert.equal(reversalAudit.actorSystem, "paystack_webhook_worker");
  assert.equal(reversalAudit.sourceEventId, eventId);
  assert.equal(reversalAudit.resourceId, request.id);
  assert.equal(Object.hasOwn(reversalAudit, "actorUid"), false);
  assert.equal(Object.hasOwn(reversalAudit, "amountMinor"), false);
  assert.equal(Object.hasOwn(reversalAudit, "reference"), false);
  assert.deepEqual(documents.get(walletPath), originalWallet);
  assert.deepEqual(documents.get(ledgerPath), originalLedger);
  assert.equal((await store.getRequest("customer-a", request.id)).status, "successful");

  const duplicate = await store.recordPostSettlementReversalSignal({
    reference: request.reference,
    eventId,
  });
  assert.equal(duplicate.duplicate, true);
  assert.equal(documents.get("withdrawalReversalCases/" + request.id).signalCount, 1);
  assert.equal([...documents.values()].filter(value =>
    value?.action === "withdrawal_reversal_signal_received").length, 1);

  const second = await store.recordPostSettlementReversalSignal({
    reference: request.reference,
    eventId: "b".repeat(64),
  });
  assert.equal(second.status, "review_required");
  assert.equal(documents.get("withdrawalReversalCases/" + request.id).signalCount, 2);
  assert.equal([...documents.values()].filter(value =>
    value?.action === "withdrawal_reversal_signal_received").length, 2);
  assert.deepEqual(documents.get(walletPath), originalWallet);
  assert.deepEqual(documents.get(ledgerPath), originalLedger);
});

test("post-settlement reversal signal does not open a case for an unsettled request", async () => {
  const { store, documents, beneficiary } = await setup();
  const reserved = await store.reserve(reservation({ beneficiaryId: beneficiary.id }));
  const result = await store.recordPostSettlementReversalSignal({
    reference: reserved.request.reference,
    eventId: "c".repeat(64),
  });
  assert.deepEqual(result, {
    found: true,
    matched: false,
    requestStatus: "reserved",
  });
  assert.equal(documents.has("withdrawalReversalCases/" + reserved.request.id), false);
  assert.equal((await store.getRequest("customer-a", reserved.request.id)).status, "reserved");
});

test("post-settlement reversal case, signal and audit row roll back if the audit write fails", async () => {
  const { store, documents, beneficiary, setFailAuditOutbox } = await setup();
  const request = await settleSyntheticWithdrawal(store, beneficiary);
  setFailAuditOutbox(true);
  await assert.rejects(
    store.recordPostSettlementReversalSignal({
      reference: request.reference,
      eventId: "e".repeat(64),
    }),
    /synthetic audit outbox failure/,
  );
  assert.equal(documents.has("withdrawalReversalCases/" + request.id), false);
  assert.equal([...documents.keys()].some(path => path.startsWith("withdrawalReversalSignals/")), false);
  assert.equal([...documents.values()].some(value =>
    value?.action === "withdrawal_reversal_signal_received"), false);
});

test("post-settlement reversal case and signal write are atomic", async () => {
  const { store, documents, beneficiary, walletPath } = await setup({ failReversalCaseCreate: true });
  const request = await settleSyntheticWithdrawal(store, beneficiary);
  const before = structuredClone(documents.get(walletPath));
  await assert.rejects(
    store.recordPostSettlementReversalSignal({
      reference: request.reference,
      eventId: "d".repeat(64),
    }),
    /synthetic reversal case write failure/,
  );
  assert.equal(documents.has("withdrawalReversalCases/" + request.id), false);
  assert.equal([...documents.keys()].some(path => path.startsWith("withdrawalReversalSignals/")), false);
  assert.deepEqual(documents.get(walletPath), before);
});

test("lists pending OTP requests without exposing them to customers or exposing transfer secrets in approval summaries", async () => {
  const { store, beneficiary } = await setup();
  const reserved = await store.reserve(reservation({ beneficiaryId: beneficiary.id }));
  await store.markPending({
    ownerUid: "customer-a",
    requestId: reserved.request.id,
    providerStatus: "otp",
    transferCode: "TRF_test12345",
  });

  const pending = await store.listOtpPendingRequests();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].id, reserved.request.id);
  assert.equal(pending[0].providerTransferCode, "TRF_test12345");
  assert.equal(await store.getRequestForAdmin("f".repeat(64)), null);
  assert.equal(await store.getRequest("customer-b", reserved.request.id), null);
});

test("OTP approval queue filters eligible provider states before applying its page limit", async () => {
  const { store, documents, beneficiary } = await setup();
  for (let index = 0; index < 60; index += 1) {
    documents.set("withdrawalRequests/" + index.toString(16).padStart(64, "0"), {
      ownerUid: "customer-a",
      reference: "kizzpay_wd_" + index.toString(16).padStart(32, "0"),
      amountMinor: 20000,
      feeMinor: 2000,
      transferAmountMinor: 18000,
      recipientCode: "RCP_test12345",
      status: "pending",
      providerStatus: "processing",
      providerTransferCode: null,
      createdAt: "2026-12-27T10:00:00.000Z",
    });
  }
  const reserved = await store.reserve(reservation({ beneficiaryId: beneficiary.id }));
  await store.markPending({
    ownerUid: "customer-a",
    requestId: reserved.request.id,
    providerStatus: "otp",
    transferCode: "TRF_test12345",
  });

  const page = await store.listOtpPendingRequests(1);
  assert.equal(page.length, 1);
  assert.equal(page[0].id, reserved.request.id);
  assert.equal(page[0].providerStatus, "otp");
});

test("admin withdrawal register independently verifies deterministic ledger links", async () => {
  const { store, documents } = await setup();
  const createdAt = "2026-12-27T10:00:00.000Z";

  function seedWithdrawal(id, status, { withLedger = true, corruptLedger = false, ledgerLink = true } = {}) {
    const ownerUid = "customer-a";
    const idempotencyKey = "withdrawal:" + id;
    const ledgerId = buildLedgerDocumentId(ownerUid, idempotencyKey);
    const transaction = createLedgerTransaction({
      ownerUid,
      transactionType: "wallet_withdrawal",
      idempotencyKey,
      currency: "NGN",
      createdAt,
      entries: [
        {
          accountKind: "wallet", accountId: "spend_NGN", ownerUid,
          walletType: "spend", currency: "NGN", direction: "debit", amountMinor: 20000,
        },
        {
          accountKind: "system", systemAccount: "withdrawal_clearing",
          currency: "NGN", direction: "credit", amountMinor: 18000,
        },
        {
          accountKind: "system", systemAccount: "withdrawal_fee_revenue",
          currency: "NGN", direction: "credit", amountMinor: 2000,
        },
      ],
    });
    documents.set("withdrawalRequests/" + id, {
      ownerUid,
      reference: "kizzpay_wd_" + id.slice(0, 32),
      amountMinor: 20000,
      feeMinor: 2000,
      transferAmountMinor: 18000,
      recipientCode: "RCP_test12345",
      status,
      createdAt,
      ledgerId: ledgerLink ? ledgerId : null,
      bankName: "Zenith Bank",
      accountName: "John Doe",
      accountNumberLast4: "0001",
    });
    if (withLedger) {
      const storedTransaction = structuredClone(transaction);
      if (corruptLedger) storedTransaction.entries[0].amountMinor += 1;
      documents.set("walletLedger/" + ledgerId, {
        ownerUid,
        idempotencyKey,
        fingerprint: createHash("sha256").update(JSON.stringify(transaction)).digest("hex"),
        transaction: storedTransaction,
        postedAt: createdAt,
      });
    }
    return ledgerId;
  }

  seedWithdrawal("a".repeat(64), "successful");
  seedWithdrawal("b".repeat(64), "successful", { withLedger: false });
  seedWithdrawal("c".repeat(64), "successful", { corruptLedger: true });
  seedWithdrawal("d".repeat(64), "pending");

  const page = await store.listAllRequestsForAdmin({ limit: 10 });
  const byId = new Map(page.withdrawals.map((record) => [record.id, record.ledgerIntegrity]));
  assert.equal(byId.get("a".repeat(64)), "verified");
  assert.equal(byId.get("b".repeat(64)), "missing_ledger");
  assert.equal(byId.get("c".repeat(64)), "ledger_mismatch");
  assert.equal(byId.get("d".repeat(64)), "ledger_without_successful_status");
});

test("admin withdrawal register marks ledger read failures without hiding withdrawal records", async () => {
  const { store, db, beneficiary } = await setup();
  const reserved = await store.reserve(reservation({ beneficiaryId: beneficiary.id }));
  const originalCollection = db.collection.bind(db);
  db.collection = (name) => {
    if (name === "walletLedger") {
      return {
        doc() {
          return {
            async get() {
              throw new Error("temporary ledger read failure");
            },
          };
        },
      };
    }
    return originalCollection(name);
  };

  const page = await store.listAllRequestsForAdmin({ limit: 10 });
  assert.equal(page.withdrawals.length, 1);
  assert.equal(page.withdrawals[0].id, reserved.request.id);
  assert.equal(page.withdrawals[0].ledgerIntegrity, "verification_unavailable");
});

test("admin withdrawal register reconciles all active requests against the wallet reservation total", async () => {
  const { store, documents, beneficiary, walletPath } = await setup();
  const first = await store.reserve(reservation({ beneficiaryId: beneficiary.id }));
  const second = await store.reserve(reservation({
    beneficiaryId: beneficiary.id,
    idempotencyKey: "withdrawal-test-idempotency-002",
    amountMinor: 30000,
    feeMinor: 2000,
    transferAmountMinor: 28000,
  }));
  await store.markPending({
    ownerUid: "customer-a",
    requestId: first.request.id,
    providerStatus: "unknown",
    verificationReason: "provider_pending",
  });
  assert.equal(documents.get(walletPath).reservedMinor, 50000);

  const page = await store.listAllRequestsForAdmin({ limit: 10 });
  assert.equal(page.withdrawals.length, 2);
  assert.ok(page.withdrawals.every((record) => record.reservationIntegrity === "verified"));
  assert.equal(page.withdrawals.find((record) => record.id === first.request.id).internalStatus, "pending");
  assert.equal(page.withdrawals.find((record) => record.id === second.request.id).internalStatus, "reserved");
});

test("admin reservation integrity reads are capped and oversized owner histories require review", async () => {
  const { store, documents } = await setup();
  const createdAt = "2026-12-27T10:00:00.000Z";
  for (let index = 0; index < 501; index += 1) {
    const id = index.toString(16).padStart(64, "0");
    documents.set("withdrawalRequests/" + id, {
      ownerUid: "customer-a",
      reference: "kizzpay_wd_" + index.toString(16).padStart(32, "0"),
      amountMinor: 100,
      feeMinor: 0,
      transferAmountMinor: 100,
      recipientCode: "RCP_test12345",
      status: "pending",
      createdAt,
      ledgerId: null,
    });
  }

  const page = await store.listAllRequestsForAdmin({ limit: 1 });
  assert.equal(page.withdrawals.length, 1);
  assert.equal(page.withdrawals[0].reservationIntegrity, "verification_limit_exceeded");
});

test("admin withdrawal register flags a wallet reservation total that differs from active requests", async () => {
  const { store, beneficiary, walletPath, documents } = await setup();
  const reserved = await store.reserve(reservation({ beneficiaryId: beneficiary.id }));
  const wallet = documents.get(walletPath);
  documents.set(walletPath, { ...wallet, reservedMinor: wallet.reservedMinor + 5000 });

  const page = await store.listAllRequestsForAdmin({ limit: 10 });
  assert.equal(page.withdrawals[0].reservationIntegrity, "reservation_mismatch");
  assert.equal(documents.get(walletPath).reservedMinor, 25000);
  assert.equal((await store.getRequest("customer-a", reserved.request.id)).status, "reserved");
});

test("admin withdrawal register reports missing or invalid owner wallet summaries", async () => {
  const { store, beneficiary, walletPath, documents } = await setup();
  await store.reserve(reservation({ beneficiaryId: beneficiary.id }));
  documents.delete(walletPath);

  const missingPage = await store.listAllRequestsForAdmin({ limit: 10 });
  assert.equal(missingPage.withdrawals[0].reservationIntegrity, "wallet_summary_missing");

  documents.set(walletPath, {
    ownerUid: "customer-a",
    walletType: "savings",
    currency: "NGN",
    balanceMinor: 100000,
    reservedMinor: 20000,
  });
  const invalidPage = await store.listAllRequestsForAdmin({ limit: 10 });
  assert.equal(invalidPage.withdrawals[0].reservationIntegrity, "wallet_summary_invalid");
});

test("exposes provider verification mismatch details to admin only", async () => {
  const { store, beneficiary } = await setup();
  const reserved = await store.reserve(reservation({ beneficiaryId: beneficiary.id }));
  await store.markPending({
    ownerUid: "customer-a",
    requestId: reserved.request.id,
    providerStatus: "success",
    verificationReason: "amount_mismatch",
    providerReportedAmountMinor: 17950,
  });

  const adminPage = await store.listAllRequestsForAdmin({ limit: 10 });
  const adminRow = adminPage.withdrawals.find((item) => item.id === reserved.request.id);
  const customerRows = await store.listRequests("customer-a");
  const customerView = customerRows.find((item) => item.id === reserved.request.id);

  assert.equal(adminRow.providerStatus, "success");
  assert.equal(adminRow.providerVerificationReason, "amount_mismatch");
  assert.equal(adminRow.providerReportedAmountMinor, 17950);
  assert.equal(Object.hasOwn(customerView, "providerVerificationReason"), false);
  assert.equal(Object.hasOwn(customerView, "providerReportedAmountMinor"), false);
});

test("claims a transfer OTP once and releases the claim without writing the OTP", async () => {
  const { store, documents, beneficiary } = await setup();
  const reserved = await store.reserve(reservation({ beneficiaryId: beneficiary.id }));
  await store.markPending({
    ownerUid: "customer-a",
    requestId: reserved.request.id,
    providerStatus: "otp",
    transferCode: "TRF_test12345",
  });
  await store.markPending({
    ownerUid: "customer-a",
    requestId: reserved.request.id,
    providerStatus: "otp",
    transferCode: "TRF_test12345",
  });
  const pendingAuditEvents = [...documents.values()]
    .filter((item) => item?.action === "withdrawal_marked_pending");
  assert.equal(pendingAuditEvents.length, 1);
  assert.equal(pendingAuditEvents[0].schemaVersion, 2);
  assert.equal(pendingAuditEvents[0].actorSystem, "withdrawal_service");
  assert.equal(Object.hasOwn(pendingAuditEvents[0], "providerTransferCode"), false);
  assert.equal(Object.hasOwn(pendingAuditEvents[0], "providerReportedAmountMinor"), false);

  const claimed = await store.claimOtpFinalization({
    requestId: reserved.request.id,
    operatorUid: "configured-super-admin",
  });
  assert.equal(claimed.providerStatus, "otp_processing");
  assert.equal(claimed.otpFinalizationOperatorUid, "configured-super-admin");
  assert.equal(Object.hasOwn(claimed, "otp"), false);
  const claimAudit = [...documents.values()]
    .find((item) => item?.action === "withdrawal_otp_finalization_claimed");
  assert.equal(claimAudit.schemaVersion, 1);
  assert.equal(claimAudit.actorUid, "configured-super-admin");
  assert.deepEqual(claimAudit.changedFields, [
    "providerStatus", "transferFinalizationWindowCount",
    "transferFinalizationWindowStartedAt", "updatedAt",
  ]);
  assert.equal(Object.hasOwn(claimAudit, "otp"), false);
  await assert.rejects(
    () => store.claimOtpFinalization({
      requestId: reserved.request.id,
      operatorUid: "configured-super-admin",
    }),
    (error) => error.code === "OTP_APPROVAL_IN_PROGRESS",
  );

  const released = await store.releaseOtpFinalization({
    ownerUid: "customer-a",
    requestId: reserved.request.id,
    claimId: claimed.otpFinalizationClaimId,
    restoreOtp: true,
  });
  assert.equal(released.released, true);
  const request = await store.getRequest("customer-a", reserved.request.id);
  assert.equal(request.providerStatus, "otp");
  assert.equal(request.otpFinalizationClaimId, null);
  assert.equal(request.otpFinalizationClaimedAt, null);
  assert.equal(request.otpFinalizationOperatorUid, null);
  assert.equal(Object.hasOwn(documents.get("withdrawalRequests/" + reserved.request.id), "otp"), false);
  const releaseAudit = [...documents.values()]
    .find((item) => item?.action === "withdrawal_otp_finalization_released");
  assert.equal(releaseAudit.schemaVersion, 1);
  assert.equal(releaseAudit.actorUid, "configured-super-admin");
  assert.equal(Object.hasOwn(releaseAudit, "otp"), false);
});

test("OTP finalization quota is persistent per withdrawal and resets after ten minutes", async () => {
  let clock = Date.parse("2026-12-30T12:00:00.000Z");
  const { store, documents, beneficiary } = await setup({ now: () => clock });
  const reserved = await store.reserve(reservation({ beneficiaryId: beneficiary.id }));
  await store.markPending({
    ownerUid: "customer-a",
    requestId: reserved.request.id,
    providerStatus: "otp",
    transferCode: "TRF_test12345",
  });

  for (let index = 0; index < 5; index += 1) {
    const claim = await store.claimOtpFinalization({
      requestId: reserved.request.id,
      operatorUid: "super-admin-" + index,
    });
    await store.releaseOtpFinalization({
      ownerUid: "customer-a",
      requestId: reserved.request.id,
      claimId: claim.otpFinalizationClaimId,
      restoreOtp: true,
    });
  }
  const limitedRequest = await store.getRequestForAdmin(reserved.request.id);
  assert.equal(limitedRequest.transferFinalizationWindowCount, 5);
  await assert.rejects(
    () => store.claimOtpFinalization({
      requestId: reserved.request.id,
      operatorUid: "another-super-admin",
    }),
    (error) => error.code === "TRANSFER_OTP_RATE_LIMITED",
  );

  clock += 600_001;
  const nextClaim = await store.claimOtpFinalization({
    requestId: reserved.request.id,
    operatorUid: "super-admin-after-window",
  });
  const resetRequest = await store.getRequestForAdmin(reserved.request.id);
  assert.equal(resetRequest.transferFinalizationWindowCount, 1);
  assert.equal(resetRequest.transferFinalizationWindowStartedAt.getTime(), clock);
  await store.releaseOtpFinalization({
    ownerUid: "customer-a",
    requestId: reserved.request.id,
    claimId: nextClaim.otpFinalizationClaimId,
    restoreOtp: true,
  });
  assert.ok([...documents.values()].filter((item) =>
    item?.action === "withdrawal_otp_finalization_claimed").length >= 6);
});

test("OTP finalization fails closed when its persisted rate-limit state is malformed", async () => {
  const { store, documents, beneficiary } = await setup();
  const reserved = await store.reserve(reservation({ beneficiaryId: beneficiary.id }));
  await store.markPending({
    ownerUid: "customer-a",
    requestId: reserved.request.id,
    providerStatus: "otp",
    transferCode: "TRF_test12345",
  });
  const path = "withdrawalRequests/" + reserved.request.id;
  documents.set(path, {
    ...documents.get(path),
    transferFinalizationWindowStartedAt: new Date(),
    transferFinalizationWindowCount: 6,
  });
  await assert.rejects(
    () => store.claimOtpFinalization({
      requestId: reserved.request.id,
      operatorUid: "configured-super-admin",
    }),
    (error) => error.code === "OTP_FINALIZATION_RATE_LIMIT_STATE_INVALID",
  );
  const current = await store.getRequestForAdmin(reserved.request.id);
  assert.equal(current.providerStatus, "otp");
  assert.equal(current.otpFinalizationClaimId, null);
});

test("OTP resend journal uses allowlisted intent and result documents with a transaction lease", async () => {
  const { store, documents, beneficiary } = await setup();
  const reserved = await store.reserve(reservation({ beneficiaryId: beneficiary.id }));
  await store.markPending({
    ownerUid: "customer-a",
    requestId: reserved.request.id,
    providerStatus: "otp",
    transferCode: "TRF_test12345",
  });

  const attempt = await store.beginOtpResendAttempt({
    requestId: reserved.request.id,
    operatorUid: "configured-super-admin",
  });
  const intent = documents.get("paystackTransferAttempts/" + attempt.attemptId);
  assert.deepEqual(Object.keys(intent).sort(), [
    "actorUid", "attemptId", "operation", "requestId", "schemaVersion", "startedAt", "status",
  ]);
  assert.equal(intent.actorUid, "configured-super-admin");
  assert.equal(intent.requestId, reserved.request.id);
  assert.equal(intent.status, "started");
  assert.equal(JSON.stringify(intent).includes("TRF_"), false);
  assert.equal(JSON.stringify(intent).includes("20000"), false);

  await assert.rejects(
    () => store.beginOtpResendAttempt({
      requestId: reserved.request.id,
      operatorUid: "another-super-admin",
    }),
    (error) => error.code === "OTP_RESEND_IN_PROGRESS",
  );
  await assert.rejects(
    () => store.claimOtpFinalization({
      requestId: reserved.request.id,
      operatorUid: "configured-super-admin",
    }),
    (error) => error.code === "OTP_RESEND_IN_PROGRESS",
  );

  await assert.rejects(
    () => store.completeOtpResendAttempt({
      requestId: reserved.request.id,
      operatorUid: "attacker-uid",
      attemptId: attempt.attemptId,
      outcome: "provider_acknowledged",
    }),
    (error) => error.code === "OTP_RESEND_ATTEMPT_CONFLICT",
  );
  const completed = await store.completeOtpResendAttempt({
    requestId: reserved.request.id,
    operatorUid: "configured-super-admin",
    attemptId: attempt.attemptId,
    outcome: "provider_acknowledged",
  });
  assert.equal(completed.recorded, true);
  assert.equal(completed.released, true);
  const receipt = documents.get("paystackTransferAttemptResults/" + attempt.attemptId);
  assert.deepEqual(Object.keys(receipt).sort(), [
    "actorUid", "attemptId", "completedAt", "operation", "outcome", "requestId", "schemaVersion",
  ]);
  assert.equal(receipt.outcome, "provider_acknowledged");
  assert.equal(JSON.stringify(receipt).includes("TRF_"), false);
  assert.equal(JSON.stringify(receipt).includes("20000"), false);

  const replay = await store.completeOtpResendAttempt({
    requestId: reserved.request.id,
    operatorUid: "configured-super-admin",
    attemptId: attempt.attemptId,
    outcome: "provider_acknowledged",
  });
  assert.equal(replay.duplicate, true);
  await assert.rejects(
    () => store.completeOtpResendAttempt({
      requestId: reserved.request.id,
      operatorUid: "configured-super-admin",
      attemptId: attempt.attemptId,
      outcome: "provider_outcome_unknown",
    }),
    (error) => error.code === "OTP_RESEND_RECEIPT_CONFLICT",
  );
  const nextAttempt = await store.beginOtpResendAttempt({
    requestId: reserved.request.id,
    operatorUid: "configured-super-admin",
  });
  assert.notEqual(nextAttempt.attemptId, attempt.attemptId);
});

test("unknown OTP resend outcome permanently blocks another resend but does not retain the active lease", async () => {
  const { store, documents, beneficiary } = await setup();
  const reserved = await store.reserve(reservation({ beneficiaryId: beneficiary.id }));
  await store.markPending({
    ownerUid: "customer-a",
    requestId: reserved.request.id,
    providerStatus: "otp",
    transferCode: "TRF_test12345",
  });
  const attempt = await store.beginOtpResendAttempt({
    requestId: reserved.request.id,
    operatorUid: "configured-super-admin",
  });
  const completed = await store.completeOtpResendAttempt({
    requestId: reserved.request.id,
    operatorUid: "configured-super-admin",
    attemptId: attempt.attemptId,
    outcome: "provider_outcome_unknown",
  });
  assert.equal(completed.released, true);
  const request = await store.getRequestForAdmin(reserved.request.id);
  assert.equal(request.otpResendAttemptId, null);
  assert.equal(request.otpResendOutcomeUnknown, true);
  assert.equal(
    documents.get("paystackTransferAttemptResults/" + attempt.attemptId).outcome,
    "provider_outcome_unknown",
  );
  await assert.rejects(
    () => store.beginOtpResendAttempt({
      requestId: reserved.request.id,
      operatorUid: "configured-super-admin",
    }),
    (error) => error.code === "TRANSFER_OTP_RESEND_RECONCILIATION_REQUIRED",
  );
  const claim = await store.claimOtpFinalization({
    requestId: reserved.request.id,
    operatorUid: "configured-super-admin",
  });
  assert.equal(claim.providerStatus, "otp_processing");
});

test("OTP resend limit is persisted transactionally for each request and resets after ten minutes", async () => {
  let clock = Date.parse("2026-12-30T12:00:00.000Z");
  const { store, beneficiary } = await setup({ now: () => clock });
  const reserved = await store.reserve(reservation({ beneficiaryId: beneficiary.id }));
  await store.markPending({
    ownerUid: "customer-a",
    requestId: reserved.request.id,
    providerStatus: "otp",
    transferCode: "TRF_test12345",
  });

  for (let count = 1; count <= 2; count += 1) {
    const attempt = await store.beginOtpResendAttempt({
      requestId: reserved.request.id,
      operatorUid: "configured-super-admin",
    });
    await store.completeOtpResendAttempt({
      requestId: reserved.request.id,
      operatorUid: "configured-super-admin",
      attemptId: attempt.attemptId,
      outcome: "provider_acknowledged",
    });
  }
  await assert.rejects(
    () => store.beginOtpResendAttempt({
      requestId: reserved.request.id,
      operatorUid: "configured-super-admin",
    }),
    (error) => error.code === "TRANSFER_OTP_RESEND_RATE_LIMITED",
  );

  clock += 600_000;
  const afterWindow = await store.beginOtpResendAttempt({
    requestId: reserved.request.id,
    operatorUid: "configured-super-admin",
  });
  assert.ok(afterWindow.attemptId);
});

test("stale OTP resend recovery writes an unknown receipt before releasing its lease", async () => {
  const { store, documents, beneficiary } = await setup();
  const reserved = await store.reserve(reservation({ beneficiaryId: beneficiary.id }));
  await store.markPending({
    ownerUid: "customer-a",
    requestId: reserved.request.id,
    providerStatus: "otp",
    transferCode: "TRF_test12345",
  });
  const attempt = await store.beginOtpResendAttempt({
    requestId: reserved.request.id,
    operatorUid: "configured-super-admin",
  });
  const requestPath = "withdrawalRequests/" + reserved.request.id;
  documents.set(requestPath, {
    ...documents.get(requestPath),
    otpResendAttemptStartedAt: new Date(Date.now() - 121_000),
  });
  const recovered = await store.recoverOtpResendAttempt({
    requestId: reserved.request.id,
    attemptId: attempt.attemptId,
  });
  assert.deepEqual(recovered, { recovered: true, outcome: "provider_outcome_unknown" });
  const receipt = documents.get("paystackTransferAttemptResults/" + attempt.attemptId);
  assert.equal(receipt.outcome, "provider_outcome_unknown");
  const request = await store.getRequestForAdmin(reserved.request.id);
  assert.equal(request.otpResendAttemptId, null);
  assert.equal(request.otpResendAttemptStartedAt, null);
  assert.equal(request.otpResendOutcomeUnknown, true);
  await assert.rejects(
    () => store.beginOtpResendAttempt({
      requestId: reserved.request.id,
      operatorUid: "configured-super-admin",
    }),
    (error) => error.code === "TRANSFER_OTP_RESEND_RECONCILIATION_REQUIRED",
  );
});

test("does not restore an OTP claim after a transfer has already settled", async () => {
  const { store, beneficiary, documents } = await setup();
  const reserved = await store.reserve(reservation({ beneficiaryId: beneficiary.id }));
  await store.markPending({
    ownerUid: "customer-a",
    requestId: reserved.request.id,
    providerStatus: "otp",
    transferCode: "TRF_test12345",
  });
  const claimed = await store.claimOtpFinalization({
    requestId: reserved.request.id,
    operatorUid: "configured-super-admin",
  });
  await store.settleSuccess({
    ownerUid: "customer-a",
    requestId: reserved.request.id,
    providerVerified: true,
    providerDomain: "test",
    verifiedReference: reserved.request.reference,
    verifiedAmountMinor: 18000,
    verifiedCurrency: "NGN",
    verifiedRecipientCode: "RCP_test12345",
    transferCode: "TRF_test12345",
  });
  const settlementAuditEvents = [...documents.values()]
    .filter((item) => item?.action === "withdrawal_settled");
  assert.equal(settlementAuditEvents.length, 1);
  assert.equal(settlementAuditEvents[0].schemaVersion, 2);
  assert.equal(settlementAuditEvents[0].actorSystem, "withdrawal_service");
  assert.deepEqual(settlementAuditEvents[0].changedFields,
    ["ledgerId", "providerStatus", "settledAt", "status"]);
  assert.equal(Object.hasOwn(settlementAuditEvents[0], "amountMinor"), false);
  const released = await store.releaseOtpFinalization({
    ownerUid: "customer-a",
    requestId: reserved.request.id,
    claimId: claimed.otpFinalizationClaimId,
    restoreOtp: true,
  });
  const request = await store.getRequest("customer-a", reserved.request.id);
  assert.equal(released.released, false);
  assert.equal(request.status, "successful");
  assert.equal(request.providerStatus, "success");
});


test("markPending preserves a fresh OTP finalization claim during concurrent reconciliation", async () => {
  const { store, beneficiary } = await setup();
  const reserved = await store.reserve(reservation({ beneficiaryId: beneficiary.id }));
  await store.markPending({
    ownerUid: "customer-a",
    requestId: reserved.request.id,
    providerStatus: "otp",
    transferCode: "TRF_test12345",
  });
  const claimed = await store.claimOtpFinalization({
    requestId: reserved.request.id,
    operatorUid: "configured-super-admin",
  });
  const reconciled = await store.markPending({
    ownerUid: "customer-a",
    requestId: reserved.request.id,
    providerStatus: "otp",
    verificationReason: "approval_required",
  });
  assert.deepEqual(reconciled, { status: "pending", claimPreserved: true });
  const request = await store.getRequestForAdmin(reserved.request.id);
  assert.equal(request.providerStatus, "otp_processing");
  assert.equal(request.otpFinalizationClaimId, claimed.otpFinalizationClaimId);
  await assert.rejects(
    () => store.claimOtpFinalization({
      requestId: reserved.request.id,
      operatorUid: "second-super-admin",
    }),
    (error) => error.code === "OTP_APPROVAL_IN_PROGRESS",
  );
});

test("markPending fails closed when an OTP finalization claim is malformed", async () => {
  const { store, beneficiary, documents } = await setup();
  const reserved = await store.reserve(reservation({ beneficiaryId: beneficiary.id }));
  await store.markPending({
    ownerUid: "customer-a",
    requestId: reserved.request.id,
    providerStatus: "otp",
    transferCode: "TRF_test12345",
  });
  const requestPath = "withdrawalRequests/" + reserved.request.id;
  documents.set(requestPath, {
    ...documents.get(requestPath),
    providerStatus: "otp_processing",
    otpFinalizationClaimId: "malformed",
    otpFinalizationClaimedAt: "not-a-timestamp",
  });
  await assert.rejects(
    () => store.markPending({
      ownerUid: "customer-a",
      requestId: reserved.request.id,
      providerStatus: "otp",
    }),
    (error) => error.code === "OTP_APPROVAL_CLAIM_STATE_INVALID",
  );
  const request = await store.getRequestForAdmin(reserved.request.id);
  assert.equal(request.providerStatus, "otp_processing");
  assert.equal(request.otpFinalizationClaimId, "malformed");
});

test("makes abandoned OTP finalization claims visible again after the lease expires", async () => {
  const { store, documents, beneficiary } = await setup();
  const reserved = await store.reserve(reservation({ beneficiaryId: beneficiary.id }));
  await store.markPending({
    ownerUid: "customer-a",
    requestId: reserved.request.id,
    providerStatus: "otp",
    transferCode: "TRF_test12345",
  });
  await store.claimOtpFinalization({
    requestId: reserved.request.id,
    operatorUid: "configured-super-admin",
  });
  const requestPath = "withdrawalRequests/" + reserved.request.id;
  documents.set(requestPath, {
    ...documents.get(requestPath),
    otpFinalizationClaimedAt: new Date(Date.now() - 121_000),
  });

  await assert.rejects(
    () => store.claimOtpFinalization({
      requestId: reserved.request.id,
      operatorUid: "second-super-admin",
    }),
    (error) => error.code === "OTP_APPROVAL_RECONCILIATION_REQUIRED",
  );
  const visible = await store.listOtpPendingRequests();
  assert.equal(visible.length, 1);
  assert.equal(visible[0].id, reserved.request.id);
  assert.equal(visible[0].providerStatus, "otp_processing");
});


test("admin withdrawal register paginates and includes customer profile snapshots", async () => {
  const { store, beneficiary } = await setup({ balanceMinor: 100000 });
  for (let index = 1; index <= 3; index += 1) {
    await store.reserve(reservation({
      beneficiaryId: beneficiary.id,
      idempotencyKey: "withdrawal-page-key-" + index.toString().padStart(2, "0"),
      customerFullName: "Customer " + index,
      customerPhone: "0801234567" + index,
    }));
  }

  const first = await store.listAllRequestsForAdmin({ limit: 2 });
  assert.equal(first.withdrawals.length, 2);
  assert.ok(first.nextCursor);
  assert.equal(first.withdrawals[0].customerFullName.startsWith("Customer "), true);
  assert.equal(first.withdrawals[0].customerPhone.startsWith("080"), true);
  assert.equal(first.withdrawals[0].beneficiary.accountNumberLast4, "0001");
  const second = await store.listAllRequestsForAdmin({ limit: 2, cursor: first.nextCursor });
  assert.equal(second.withdrawals.length, 1);
  assert.equal(second.nextCursor, null);
  assert.equal(new Set([...first.withdrawals, ...second.withdrawals].map((item) => item.id)).size, 3);
});

test("owner approval claim and completion create audit rows in their state transactions", async () => {
  const { store, documents, beneficiary } = await setup();
  const reserved = await store.reserve(reservation({
    beneficiaryId: beneficiary.id,
    ownerApprovalRequired: true,
    riskTier: "high",
    customerFullName: "Test Customer",
    customerPhone: "08012345678",
  }));
  const claimed = await store.claimOwnerApproval({
    requestId: reserved.request.id,
    operatorUid: "configured-owner",
  });
  assert.equal(claimed.ownerApprovalStatus, "approved");
  assert.equal(claimed.ownerApprovedBy, "configured-owner");
  let events = [...documents.entries()]
    .filter(([path]) => path.startsWith("adminAuditOutbox/"))
    .map(([, event]) => event);
  assert.equal(events.length, 1);
  assert.equal(events[0].action, "withdrawal_owner_approval_started");
  assert.equal(events[0].actorUid, "configured-owner");
  assert.equal(events[0].resourceId, reserved.request.id);
  assert.deepEqual(events[0].changedFields, [
    "ownerApprovalProcessingAt", "ownerApprovalStatus", "ownerApprovedAt", "ownerApprovedBy",
  ]);
  assert.equal(JSON.stringify(events[0]).includes("Test Customer"), false);
  assert.equal(JSON.stringify(events[0]).includes("08012345678"), false);

  await assert.rejects(
    store.claimOwnerApproval({ requestId: reserved.request.id, operatorUid: "configured-owner" }),
    { code: "WITHDRAWAL_OWNER_APPROVAL_IN_PROGRESS" },
  );
  await store.completeOwnerApproval({
    requestId: reserved.request.id,
    operatorUid: "configured-owner",
  });
  const final = await store.getRequestForAdmin(reserved.request.id);
  assert.equal(final.ownerApprovalStatus, "approved");
  assert.equal(final.ownerApprovalProcessingAt, null);
  assert.equal(final.ownerApprovedBy, "configured-owner");

  events = [...documents.entries()]
    .filter(([path]) => path.startsWith("adminAuditOutbox/"))
    .map(([, event]) => event);
  assert.equal(events.length, 2);
  assert.ok(events.some(event => event.action === "withdrawal_owner_approval_completed"));
});




test("owner approval release is audited in the same transaction as the release transition", async () => {
  const { store, documents, beneficiary } = await setup();
  const reserved = await store.reserve(reservation({
    beneficiaryId: beneficiary.id,
    ownerApprovalRequired: true,
    riskTier: "high",
  }));
  await store.claimOwnerApproval({
    requestId: reserved.request.id,
    operatorUid: "configured-owner",
  });
  const released = await store.releaseOwnerApproval({
    requestId: reserved.request.id,
    operatorUid: "configured-owner",
  });
  assert.equal(released.released, true);
  const final = await store.getRequestForAdmin(reserved.request.id);
  assert.equal(final.ownerApprovalStatus, "pending_owner");
  const events = [...documents.entries()]
    .filter(([path]) => path.startsWith("adminAuditOutbox/"))
    .map(([, event]) => event);
  assert.deepEqual(events.map(event => event.action).sort(), [
    "withdrawal_owner_approval_released",
    "withdrawal_owner_approval_started",
  ]);
});

test("owner approval state does not change if its audit outbox record cannot be created", async () => {
  const { store, documents, beneficiary } = await setup({ failAuditOutbox: true });
  const reserved = await store.reserve(reservation({
    beneficiaryId: beneficiary.id,
    ownerApprovalRequired: true,
    riskTier: "high",
  }));
  await assert.rejects(
    store.claimOwnerApproval({
      requestId: reserved.request.id,
      operatorUid: "configured-owner",
    }),
    /synthetic audit outbox failure/,
  );
  const final = await store.getRequestForAdmin(reserved.request.id);
  assert.equal(final.ownerApprovalStatus, "pending_owner");
  assert.equal(final.ownerApprovedBy, null);
  assert.equal(final.ownerApprovalProcessingAt, null);
  assert.equal([...documents.keys()].filter(path => path.startsWith("adminAuditOutbox/")).length, 0);
});

test("a stale owner approval claim can recover without losing its request reference", async () => {
  const { store, beneficiary, documents } = await setup();
  const reserved = await store.reserve(reservation({
    beneficiaryId: beneficiary.id,
    ownerApprovalRequired: true,
    riskTier: "high",
  }));
  await store.claimOwnerApproval({ requestId: reserved.request.id, operatorUid: "configured-owner" });
  const requestRef = "withdrawalRequests/" + reserved.request.id;
  const saved = documents.get(requestRef);
  documents.set(requestRef, {
    ...saved,
    ownerApprovalProcessingAt: new Date(Date.now() - 180_000),
  });
  const recovered = await store.claimOwnerApproval({
    requestId: reserved.request.id,
    operatorUid: "configured-owner",
  });
  assert.equal(recovered.ownerApprovalRecovered, true);
  assert.equal(recovered.reference, reserved.request.reference);
});

test("customer beneficiary and withdrawal lists select the newest records before limiting", async () => {
  const { store, documents, beneficiary } = await setup();
  const beneficiaryBase = documents.get("withdrawalBeneficiaries/" + beneficiary.id);
  documents.set("withdrawalBeneficiaries/" + beneficiary.id, {
    ...beneficiaryBase,
    createdAt: "2026-12-20T10:00:00.000Z",
  });
  const beneficiaryFixtures = [
    ["1".repeat(64), "2026-12-24T10:00:00.000Z"],
    ["2".repeat(64), "2026-12-25T10:00:00.000Z"],
    ["3".repeat(64), "2026-12-26T10:00:00.000Z"],
  ];
  for (const [id, createdAt] of beneficiaryFixtures) {
    documents.set("withdrawalBeneficiaries/" + id, {
      ...beneficiaryBase,
      createdAt,
    });
  }
  documents.set("withdrawalBeneficiaries/" + "4".repeat(64), {
    ...beneficiaryBase,
    ownerUid: "customer-b",
    createdAt: "2026-12-30T10:00:00.000Z",
  });

  const reserved = await store.reserve(reservation({ beneficiaryId: beneficiary.id }));
  const requestBase = documents.get("withdrawalRequests/" + reserved.request.id);
  documents.set("withdrawalRequests/" + reserved.request.id, {
    ...requestBase,
    createdAt: "2026-12-20T10:00:00.000Z",
  });
  const requestFixtures = [
    ["5".repeat(64), "2026-12-24T10:00:00.000Z"],
    ["6".repeat(64), "2026-12-25T10:00:00.000Z"],
    ["7".repeat(64), "2026-12-26T10:00:00.000Z"],
  ];
  for (const [id, createdAt] of requestFixtures) {
    documents.set("withdrawalRequests/" + id, {
      ...requestBase,
      createdAt,
    });
  }
  documents.set("withdrawalRequests/" + "8".repeat(64), {
    ...requestBase,
    ownerUid: "customer-b",
    createdAt: "2026-12-30T10:00:00.000Z",
  });

  const beneficiaries = await store.listBeneficiaries("customer-a", 2);
  const requests = await store.listRequests("customer-a", 2);
  assert.deepEqual(beneficiaries.map((item) => item.id), ["3".repeat(64), "2".repeat(64)]);
  assert.deepEqual(requests.map((item) => item.id), ["7".repeat(64), "6".repeat(64)]);
});


test("a delayed finalizer cannot release a newer recovered OTP claim", async () => {
  let clock = Date.parse("2026-12-30T12:00:00.000Z");
  const { store, beneficiary } = await setup({ now: () => clock });
  const reserved = await store.reserve(reservation({ beneficiaryId: beneficiary.id }));
  await store.markPending({
    ownerUid: "customer-a",
    requestId: reserved.request.id,
    providerStatus: "otp",
    transferCode: "TRF_test12345",
  });
  const firstClaim = await store.claimOtpFinalization({
    requestId: reserved.request.id,
    operatorUid: "first-super-admin",
  });
  clock += 120_001;
  await assert.rejects(
    () => store.claimOtpFinalization({
      requestId: reserved.request.id,
      operatorUid: "second-super-admin",
    }),
    (error) => error.code === "OTP_APPROVAL_RECONCILIATION_REQUIRED",
  );
  // This represents a separate exact-reference provider verification returning
  // the transfer to the OTP state before another claim can be created.
  await store.markPending({
    ownerUid: "customer-a",
    requestId: reserved.request.id,
    providerStatus: "otp",
    transferCode: "TRF_test12345",
  });
  const recoveredClaim = await store.claimOtpFinalization({
    requestId: reserved.request.id,
    operatorUid: "second-super-admin",
  });
  assert.notEqual(firstClaim.otpFinalizationClaimId, recoveredClaim.otpFinalizationClaimId);
  const staleRelease = await store.releaseOtpFinalization({
    ownerUid: "customer-a",
    requestId: reserved.request.id,
    claimId: firstClaim.otpFinalizationClaimId,
    restoreOtp: true,
  });
  assert.equal(staleRelease.released, false);
  let current = await store.getRequest("customer-a", reserved.request.id);
  assert.equal(current.providerStatus, "otp_processing");
  assert.equal(current.otpFinalizationOperatorUid, "second-super-admin");
  assert.equal(current.otpFinalizationClaimId, recoveredClaim.otpFinalizationClaimId);
  const currentRelease = await store.releaseOtpFinalization({
    ownerUid: "customer-a",
    requestId: reserved.request.id,
    claimId: recoveredClaim.otpFinalizationClaimId,
    restoreOtp: true,
  });
  assert.equal(currentRelease.released, true);
  current = await store.getRequest("customer-a", reserved.request.id);
  assert.equal(current.providerStatus, "otp");
  assert.equal(current.otpFinalizationClaimId, null);
});

test("malformed OTP approval lease state fails closed and remains visible for review", async () => {
  const { store, documents, beneficiary } = await setup();
  const reserved = await store.reserve(reservation({ beneficiaryId: beneficiary.id }));
  await store.markPending({
    ownerUid: "customer-a",
    requestId: reserved.request.id,
    providerStatus: "otp",
    transferCode: "TRF_test12345",
  });
  const requestPath = "withdrawalRequests/" + reserved.request.id;
  documents.set(requestPath, {
    ...documents.get(requestPath),
    providerStatus: "otp_processing",
    otpFinalizationClaimedAt: "not-a-timestamp",
    otpFinalizationOperatorUid: "previous-super-admin",
  });
  await assert.rejects(
    () => store.claimOtpFinalization({
      requestId: reserved.request.id,
      operatorUid: "current-super-admin",
    }),
    (error) => error.code === "OTP_APPROVAL_CLAIM_STATE_INVALID",
  );
  const pending = await store.listOtpPendingRequests();
  assert.equal(pending.some((item) => item.id === reserved.request.id), true);
});

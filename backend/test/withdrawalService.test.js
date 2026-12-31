import test from "node:test";
import assert from "node:assert/strict";
import { createWithdrawalService } from "../src/payments/withdrawalService.js";

const beneficiaryId = "a".repeat(64);
const requestId = "b".repeat(64);
const reference = "kizzpay_wd_" + "c".repeat(32);
const idempotencyKey = "withdrawal-test-key-1234567890";

function makeHarness({
  enabled = true,
  withdrawalFeeMinor = 10000,
  initiatedStatus = "success",
  verificationStatus = "successful",
  verifyError = null,
  finalizeError = null,
  resendError = null,
  resendResponse = { requested: true },
  reserveCreated = true,
  recipientCode = "RCP_test12345",
  providerDomain = "test",
  customerProfile = { fullName: "Test Customer", phone: "08012345678" },
  verifiedAmountMinor,
  verifiedRecipientCode,
  verificationReason = null,
} = {}) {
  const calls = [];
  const beneficiary = {
    id: beneficiaryId,
    ownerUid: "customer-a",
    recipientCode,
    bankCode: "057",
    bankName: "Zenith Bank",
    accountName: "John Doe",
    accountNumberLast4: "0001",
    currency: "NGN",
    status: "active",
  };
  const request = {
    id: requestId,
    ownerUid: "customer-a",
    reference,
    recipientCode,
    recipientId: 12345678,
    beneficiaryId,
    bankCode: "057",
    bankName: "Zenith Bank",
    accountName: "John Doe",
    accountNumberLast4: "0001",
    amountMinor: 200000,
    feeMinor: 10000,
    transferAmountMinor: 190000,
    currency: "NGN",
    status: reserveCreated ? "reserved" : "pending",
    providerStatus: null,
    createdAt: "2026-12-27T10:00:00.000Z",
  };

  const provider = {
    name: "paystack_test",
    async listBanks() {
      calls.push({ method: "listBanks" });
      return [{ code: "057", name: "Zenith Bank", longName: "Zenith Bank Plc" }];
    },
    async resolveBankAccount(input) {
      calls.push({ method: "resolveBankAccount", input });
      return { accountNumber: input.accountNumber, accountName: "John Doe" };
    },
    async createTransferRecipient(input) {
      calls.push({ method: "createTransferRecipient", input });
      return {
        domain: providerDomain,
        recipientCode,
        recipientId: 12345678,
        bankCode: input.bankCode,
        bankName: input.bankName,
        accountName: input.accountName,
        accountNumberLast4: input.accountNumber.slice(-4),
      };
    },
    async initiateTransfer(input) {
      calls.push({ method: "initiateTransfer", input });
      if (initiatedStatus === "network_error") throw new Error("private transfer error");
      return {
        status: initiatedStatus,
        reference: input.reference,
        amountMinor: input.amountMinor,
        currency: "NGN",
        domain: "test",
        transferCode: "TRF_test12345",
      };
    },
    async finalizeTransfer(input) {
      calls.push({ method: "finalizeTransfer", input });
      if (finalizeError) throw finalizeError;
      if (input.otp === "000000" && verifyError === "invalid_otp") {
        throw Object.assign(new Error("provider rejected OTP"), { code: "PAYMENT_PROVIDER_UNAVAILABLE" });
      }
      return {
        domain: "test",
        transferCode: input.transferCode,
        reference: input.expectedReference,
        amountMinor: input.expectedAmountMinor,
        currency: "NGN",
        status: "success",
      };
    },
    async resendTransferOtp(input) {
      calls.push({ method: "resendTransferOtp", input });
      if (resendError) throw resendError;
      return resendResponse;
    },
    async verifyTransfer(input) {
      calls.push({ method: "verifyTransfer", input });
      if (typeof verifyError === "function") verifyError(calls.filter((call) => call.method === "verifyTransfer").length);
      else if (verifyError) throw verifyError;
      return {
        verified: verificationStatus === "successful",
        status: verificationStatus,
        providerStatus: verificationStatus === "successful" ? "success" : verificationStatus,
        domain: providerDomain,
        reference: request.reference,
        amountMinor: verifiedAmountMinor ?? request.transferAmountMinor,
        currency: "NGN",
        recipientCode: verifiedRecipientCode ?? request.recipientCode,
        transferCode: "TRF_test12345",
        reason: verificationReason,
      };
    },
  };

  const withdrawalStore = {
    async saveBeneficiary(input) {
      calls.push({ method: "saveBeneficiary", input });
      return { ...beneficiary, ...input, id: beneficiaryId };
    },
    async listBeneficiaries(ownerUid) {
      calls.push({ method: "listBeneficiaries", ownerUid });
      return [];
    },
    async getBeneficiary(ownerUid, id) {
      calls.push({ method: "getBeneficiary", ownerUid, id });
      return ownerUid === "customer-a" && id === beneficiaryId ? beneficiary : null;
    },
    async reserve(input) {
      calls.push({ method: "reserve", input });
      Object.assign(request, input, {
        ownerApprovalStatus: input.ownerApprovalRequired === true ? "pending_owner" : "not_required",
      });
      const reservedRequest = { ...request, ...input, id: requestId };
      if (!reserveCreated) reservedRequest.status = "pending";
      return { created: reserveCreated, request: reservedRequest };
    },
    async getRequestByReference(value) {
      calls.push({ method: "getRequestByReference", reference: value });
      return value === reference ? request : null;
    },
    async recordPostSettlementReversalSignal(input) {
      calls.push({ method: "recordPostSettlementReversalSignal", input });
      if (input.reference !== reference || request.status !== "successful") {
        return { found: input.reference === reference, matched: false, requestStatus: request.status };
      }
      return {
        found: true,
        matched: true,
        duplicate: false,
        caseId: requestId,
        status: "review_required",
      };
    },
    async getRequest(ownerUid, id) {
      calls.push({ method: "getRequest", ownerUid, id });
      return ownerUid === "customer-a" && id === requestId ? request : null;
    },
    async listRequests(ownerUid) {
      calls.push({ method: "listRequests", ownerUid });
      return [];
    },
    async listOtpPendingRequests() {
      calls.push({ method: "listOtpPendingRequests" });
      return request.providerStatus === "otp" ? [request] : [];
    },
    async getRequestForAdmin(id) {
      calls.push({ method: "getRequestForAdmin", id });
      return id === requestId ? request : null;
    },
    async beginOtpResendAttempt(input) {
      calls.push({ method: "beginOtpResendAttempt", input });
      if (request.otpResendAttemptId) {
        throw Object.assign(new Error("OTP resend in progress"), { code: "OTP_RESEND_IN_PROGRESS" });
      }
      if (request.otpResendOutcomeUnknown === true) {
        throw Object.assign(new Error("OTP resend outcome is unknown"), {
          code: "TRANSFER_OTP_RESEND_RECONCILIATION_REQUIRED",
        });
      }
      if (request.status !== "pending" || request.providerStatus !== "otp") {
        throw Object.assign(new Error("OTP not pending"), { code: "WITHDRAWAL_OTP_NOT_PENDING" });
      }
      const attemptId = "11111111-1111-4111-8111-111111111111";
      request.otpResendAttemptId = attemptId;
      request.otpResendAttemptStartedAt = new Date();
      request.otpResendAttemptOperatorUid = input.operatorUid;
      return { attemptId, request: { ...request, id: requestId } };
    },
    async completeOtpResendAttempt(input) {
      calls.push({ method: "completeOtpResendAttempt", input });
      if (input.outcome === "provider_outcome_unknown") request.otpResendOutcomeUnknown = true;
      if (request.otpResendAttemptId === input.attemptId) {
        request.otpResendAttemptId = null;
        request.otpResendAttemptStartedAt = null;
        request.otpResendAttemptOperatorUid = null;
      }
      return { recorded: true, duplicate: false, released: true };
    },
    async recoverOtpResendAttempt(input) {
      calls.push({ method: "recoverOtpResendAttempt", input });
      request.otpResendOutcomeUnknown = true;
      if (request.otpResendAttemptId === input.attemptId) {
        request.otpResendAttemptId = null;
        request.otpResendAttemptStartedAt = null;
        request.otpResendAttemptOperatorUid = null;
      }
      return { recovered: true, outcome: "provider_outcome_unknown" };
    },
    async listAllRequestsForAdmin(input) {
      calls.push({ method: "listAllRequestsForAdmin", input });
      return { withdrawals: [{ id: requestId, ...request }], nextCursor: null };
    },
    async claimOwnerApproval(input) {
      calls.push({ method: "claimOwnerApproval", input });
      const recovered = request.ownerApprovalStatus === "approved"
        && request.ownerApprovalProcessingAt instanceof Date
        && Date.now() - request.ownerApprovalProcessingAt.getTime() >= 120_000;
      if (input.requestId !== requestId || request.status !== "reserved"
        || (request.ownerApprovalStatus !== "pending_owner" && !recovered)) {
        throw Object.assign(new Error("Owner approval is not pending"), { code: "WITHDRAWAL_OWNER_APPROVAL_NOT_REQUIRED" });
      }
      request.ownerApprovalStatus = "approved";
      request.ownerApprovedBy = input.operatorUid;
      request.ownerApprovalProcessingAt = new Date();
      return { ...request, id: requestId, ownerApprovalRecovered: recovered };
    },
    async completeOwnerApproval(input) {
      calls.push({ method: "completeOwnerApproval", input });
      request.ownerApprovalProcessingAt = null;
      return { status: "approved" };
    },
    async releaseOwnerApproval(input) {
      calls.push({ method: "releaseOwnerApproval", input });
      request.ownerApprovalStatus = "pending_owner";
      request.ownerApprovedBy = null;
      request.ownerApprovalProcessingAt = null;
      return { released: true };
    },
    async claimOtpFinalization(input) {
      calls.push({ method: "claimOtpFinalization", input });
      if (input.requestId !== requestId) {
        throw Object.assign(new Error("Withdrawal request not found"), { code: "WITHDRAWAL_NOT_FOUND" });
      }
      if (request.status !== "pending" || request.providerStatus !== "otp") {
        throw Object.assign(new Error("OTP not pending"), { code: "WITHDRAWAL_OTP_NOT_PENDING" });
      }
      request.providerStatus = "otp_processing";
      request.otpFinalizationClaimId = "33333333-3333-4333-8333-333333333333";
      return { ...request, providerTransferCode: request.providerTransferCode, id: requestId };
    },
    async releaseOtpFinalization(input) {
      calls.push({ method: "releaseOtpFinalization", input });
      if (request.status === "pending" && request.providerStatus === "otp_processing") {
        request.providerStatus = input.restoreOtp ? "otp" : "unknown";
      }
      return { released: true };
    },
    async markPending(input) {
      calls.push({ method: "markPending", input });
      if (request.providerStatus === "otp_processing" && request.otpFinalizationClaimId) {
        return { status: "pending", claimPreserved: true };
      }
      request.status = "pending";
      request.providerStatus = input.providerStatus;
      request.providerVerificationReason = input.verificationReason || null;
      request.providerReportedAmountMinor = input.providerReportedAmountMinor ?? null;
      if (input.transferCode) request.providerTransferCode = input.transferCode;
      return { status: "pending" };
    },
    async settleSuccess(input) {
      calls.push({ method: "settleSuccess", input });
      request.status = "successful";
      return { status: "settled", ledgerId: "internal-ledger-id" };
    },
    async releaseReservation(input) {
      calls.push({ method: "releaseReservation", input });
      request.status = input.providerStatus;
      return {
        status: input.providerStatus,
        request: {
          id: requestId,
          reference,
          amountMinor: request.amountMinor,
          feeMinor: request.feeMinor,
          transferAmountMinor: request.transferAmountMinor,
          currency: "NGN",
          status: input.providerStatus,
          beneficiary: {
            bankName: "Zenith Bank",
            accountName: "John Doe",
            accountNumberLast4: "0001",
          },
        },
      };
    },
  };

  const service = createWithdrawalService({
    provider,
    withdrawalStore,
    getCustomerProfile: async () => customerProfile,
    getFeatureSnapshot: async () => ({
      exists: true,
      data: () => ({
        withdrawalEnabled: enabled,
        withdrawalFeeMinor,
        withdrawalMinimumMinor: 100000,
        withdrawalMonitorThresholdMinor: 10000000,
        withdrawalOwnerApprovalThresholdMinor: 50000000,
        withdrawalCriticalThresholdMinor: 100000000,
      }),
    }),
  });

  return { service, provider, withdrawalStore, calls, beneficiary, request };
}

test("creates only Paystack's published Test Mode beneficiary and stores masked details", async () => {
  const { service, calls } = makeHarness();
  const result = await service.createTestBeneficiary({ ownerUid: "customer-a" });
  const resolveCall = calls.find((call) => call.method === "resolveBankAccount");
  const createCall = calls.find((call) => call.method === "createTransferRecipient");
  const saveCall = calls.find((call) => call.method === "saveBeneficiary");

  assert.equal(resolveCall.input.accountNumber, "1000000001");
  assert.equal(resolveCall.input.bankCode, "057");
  assert.equal(createCall.input.accountNumber, "1000000001");
  assert.equal(saveCall.input.accountNumberLast4, "0001");
  assert.equal(Object.hasOwn(saveCall.input, "accountNumber"), false);
  assert.equal(result.beneficiary.accountName, "John Doe");
  assert.equal(result.beneficiary.accountNumberLast4, "0001");
});

test("refuses to save a beneficiary unless Paystack confirms Test Mode", async () => {
  const { service } = makeHarness({ providerDomain: "live" });
  await assert.rejects(
    () => service.createTestBeneficiary({ ownerUid: "customer-a" }),
    (error) => error.code === "TEST_BENEFICIARY_VERIFICATION_FAILED",
  );
});

test("withdrawal configuration must be enabled before a test beneficiary is created", async () => {
  const { service, calls } = makeHarness({ enabled: false });
  await assert.rejects(
    () => service.createTestBeneficiary({ ownerUid: "customer-a" }),
    (error) => error.code === "WITHDRAWALS_DISABLED",
  );
  assert.equal(calls.some((call) => call.method === "createTransferRecipient"), false);
});

test("customer withdrawals fail closed when enabled settings have a zero fee", async () => {
  const { service, calls } = makeHarness({ enabled: true, withdrawalFeeMinor: 0 });
  await assert.rejects(
    service.createRequest({
      ownerUid: "customer-a",
      amount: "2000.00",
      beneficiaryId,
      idempotencyKey,
    }),
    (error) => error.code === "WITHDRAWAL_SETTINGS_INVALID",
  );
  assert.equal(calls.some((call) => call.method === "reserve"), false);
  assert.equal(calls.some((call) => call.method === "initiateTransfer"), false);
});

test("requires the minimum amount and uses the fee to compute the net Test Mode transfer", async () => {
  const { service, calls } = makeHarness();
  await assert.rejects(
    () => service.createRequest({
      ownerUid: "customer-a",
      amount: "999.99",
      beneficiaryId,
      idempotencyKey,
    }),
    (error) => error.code === "WITHDRAWAL_BELOW_MINIMUM",
  );
  const result = await service.createRequest({
    ownerUid: "customer-a",
    amount: "2000.00",
    beneficiaryId,
    idempotencyKey,
  });
  const reservation = calls.find((call) => call.method === "reserve");
  const transfer = calls.find((call) => call.method === "initiateTransfer");
  assert.equal(reservation.input.ownerUid, "customer-a");
  assert.equal(reservation.input.amountMinor, 200000);
  assert.equal(reservation.input.feeMinor, 10000);
  assert.equal(reservation.input.transferAmountMinor, 190000);
  assert.equal(transfer.input.amountMinor, 190000);
  assert.equal(result.status, "successful");
  assert.equal(result.request.transferAmountMinor, 190000);
  assert.equal(Object.hasOwn(result, "ledgerId"), false);
  assert.equal(calls.find((call) => call.method === "settleSuccess").input.providerDomain, "test");
});

test("only an owner-scoped saved Test Mode beneficiary can be used", async () => {
  const { service } = makeHarness();
  await assert.rejects(
    () => service.createRequest({
      ownerUid: "customer-b",
      amount: "2000.00",
      beneficiaryId,
      idempotencyKey,
    }),
    (error) => error.code === "WITHDRAWAL_BENEFICIARY_NOT_FOUND",
  );
});

test("keeps the reserved amount pending when Paystack transfer initiation is interrupted", async () => {
  const { service, calls } = makeHarness({ initiatedStatus: "network_error" });
  const result = await service.createRequest({
    ownerUid: "customer-a",
    amount: "2000.00",
    beneficiaryId,
    idempotencyKey,
  });
  assert.equal(result.status, "pending");
  assert.equal(calls.some((call) => call.method === "markPending"
    && call.input.providerStatus === "unknown"), true);
  assert.equal(calls.some((call) => call.method === "releaseReservation"), false);
  assert.equal(calls.some((call) => call.method === "settleSuccess"), false);
});

test("releases the reserved amount when Paystack explicitly reports failure", async () => {
  const { service, calls } = makeHarness({ initiatedStatus: "failed" });
  const result = await service.createRequest({
    ownerUid: "customer-a",
    amount: "2000.00",
    beneficiaryId,
    idempotencyKey,
  });
  assert.equal(result.status, "failed");
  assert.equal(calls.some((call) => call.method === "releaseReservation"
    && call.input.providerStatus === "failed"), true);
  assert.equal(calls.some((call) => call.method === "settleSuccess"), false);
});

test("does not release a reservation for a failed transfer whose provider details do not match", async () => {
  for (const overrides of [
    { providerDomain: "live" },
    { verifiedAmountMinor: 189999 },
    { verifiedRecipientCode: "RCP_other99999" },
  ]) {
    const { service, calls } = makeHarness({ verificationStatus: "failed", ...overrides });
    const result = await service.createRequest({
      ownerUid: "customer-a",
      amount: "2000.00",
      beneficiaryId,
      idempotencyKey,
    });
    assert.equal(result.status, "pending");
    assert.equal(calls.some((call) => call.method === "releaseReservation"), false);
    const pending = calls.find((call) => call.method === "markPending");
    assert.ok(pending);
    assert.equal(pending.input.verificationReason, "transfer_details_mismatch");
  }
});

test("does not release a reservation for a reversed transfer whose provider details do not match", async () => {
  const { service, calls } = makeHarness({
    verificationStatus: "reversed",
    verifiedRecipientCode: "RCP_other99999",
  });
  const result = await service.createRequest({
    ownerUid: "customer-a",
    amount: "2000.00",
    beneficiaryId,
    idempotencyKey,
  });
  assert.equal(result.status, "pending");
  assert.equal(calls.some((call) => call.method === "releaseReservation"), false);
});

test("does not debit the wallet when a provider verification has a beneficiary mismatch", async () => {
  const { service, calls } = makeHarness({ verifiedRecipientCode: "RCP_other99999" });
  const result = await service.createRequest({
    ownerUid: "customer-a",
    amount: "2000.00",
    beneficiaryId,
    idempotencyKey,
  });
  assert.equal(result.status, "pending");
  assert.equal(calls.some((call) => call.method === "settleSuccess"), false);
  assert.equal(calls.some((call) => call.method === "markPending"), true);
});

test("keeps a Paystack-success transfer pending and records the amount mismatch for admin review", async () => {
  const { service, calls } = makeHarness({
    verificationStatus: "successful",
    verificationReason: "amount_mismatch",
    verifiedAmountMinor: 189950,
  });
  const result = await service.createRequest({
    ownerUid: "customer-a",
    amount: "2000.00",
    beneficiaryId,
    idempotencyKey,
  });
  const pending = calls.find((call) => call.method === "markPending");
  assert.equal(result.status, "pending");
  assert.equal(pending.input.providerStatus, "success");
  assert.equal(pending.input.verificationReason, "amount_mismatch");
  assert.equal(pending.input.providerReportedAmountMinor, 189950);
  assert.equal(calls.some((call) => call.method === "settleSuccess"), false);
});

test("an idempotent replay verifies the same transfer instead of creating another request", async () => {
  const { service, calls } = makeHarness({ reserveCreated: false });
  const result = await service.createRequest({
    ownerUid: "customer-a",
    amount: "2000.00",
    beneficiaryId,
    idempotencyKey,
  });
  assert.equal(result.status, "successful");
  assert.equal(calls.filter((call) => call.method === "reserve").length, 1);
  assert.equal(calls.filter((call) => call.method === "verifyTransfer").length, 1);
  assert.equal(calls.some((call) => call.method === "initiateTransfer"), false);
});

test("retries the same provider reference only after Paystack says no transfer exists", async () => {
  const { service, calls } = makeHarness({
    reserveCreated: false,
    verifyError: (attempt) => {
      if (attempt === 1) {
        throw Object.assign(new Error("sanitized provider missing reference"), { code: "TRANSFER_NOT_FOUND" });
      }
    },
  });
  const result = await service.createRequest({
    ownerUid: "customer-a",
    amount: "2000.00",
    beneficiaryId,
    idempotencyKey,
  });
  const verifyCall = calls.find((call) => call.method === "verifyTransfer");
  const initCall = calls.find((call) => call.method === "initiateTransfer");
  assert.equal(result.status, "successful");
  assert.equal(verifyCall.input.reference, reference);
  assert.equal(initCall.input.reference, reference);
  assert.equal(initCall.input.amountMinor, 190000);
});

test("a different customer cannot verify another user's withdrawal request", async () => {
  const { service } = makeHarness();
  await assert.rejects(
    () => service.verifyRequest({ ownerUid: "customer-b", requestId }),
    (error) => error.code === "WITHDRAWAL_NOT_FOUND",
  );
});


test("lists only safe Paystack OTP approval details for the owner queue", async () => {
  const { service, request, calls } = makeHarness({ initiatedStatus: "otp", verificationStatus: "pending" });
  await service.createRequest({
    ownerUid: "customer-a", amount: "2000.00", beneficiaryId, idempotencyKey,
  });
  const approvals = await service.listPaystackTransferApprovals();
  assert.equal(approvals.length, 1);
  assert.equal(approvals[0].id, requestId);
  assert.equal(approvals[0].providerStatus, "otp");
  assert.equal(approvals[0].beneficiary.accountNumberLast4, "0001");
  assert.equal(Object.hasOwn(approvals[0], "ownerUid"), false);
  assert.equal(Object.hasOwn(approvals[0], "providerTransferCode"), false);
  assert.equal(Object.hasOwn(approvals[0], "otp"), false);
  assert.equal(calls.some((call) => call.method === "listOtpPendingRequests"), true);
});

test("approval verification does not race an active OTP finalization claim", async () => {
  const { service, calls, request } = makeHarness({
    initiatedStatus: "otp",
    verificationStatus: "otp",
  });
  await service.createRequest({
    ownerUid: "customer-a", amount: "2000.00", beneficiaryId, idempotencyKey,
  });
  request.providerStatus = "otp_processing";
  request.otpFinalizationClaimId = "33333333-3333-4333-8333-333333333333";
  request.otpFinalizationClaimedAt = new Date();
  await assert.rejects(
    () => service.verifyPaystackTransferApproval({ requestId }),
    (error) => error.code === "OTP_APPROVAL_IN_PROGRESS",
  );
  assert.equal(calls.some((call) => call.method === "verifyTransfer"), false);
});

test("approval verification refuses malformed OTP finalization lease metadata", async () => {
  const { service, calls, request } = makeHarness({
    initiatedStatus: "otp",
    verificationStatus: "otp",
  });
  await service.createRequest({
    ownerUid: "customer-a", amount: "2000.00", beneficiaryId, idempotencyKey,
  });
  request.providerStatus = "otp_processing";
  request.otpFinalizationClaimId = "33333333-3333-4333-8333-333333333333";
  request.otpFinalizationClaimedAt = "not-a-timestamp";
  await assert.rejects(
    () => service.verifyPaystackTransferApproval({ requestId }),
    (error) => error.code === "OTP_APPROVAL_CLAIM_STATE_INVALID",
  );
  assert.equal(calls.some((call) => call.method === "verifyTransfer"), false);
});

test("finalizes an OTP transfer server-side and settles only after exact Test Mode verification", async () => {
  const { service, calls, request } = makeHarness({
    initiatedStatus: "otp",
    verificationStatus: "successful",
  });
  const pending = await service.createRequest({
    ownerUid: "customer-a", amount: "2000.00", beneficiaryId, idempotencyKey,
  });
  assert.equal(pending.status, "pending");
  const result = await service.finalizePaystackTransferOtp({
    requestId,
    otp: "123456",
    operatorUid: "configured-super-admin",
  });
  const finalize = calls.find((call) => call.method === "finalizeTransfer");
  assert.equal(finalize.input.otp, "123456");
  assert.equal(finalize.input.transferCode, "TRF_test12345");
  assert.equal(finalize.input.expectedReference, reference);
  assert.equal(finalize.input.expectedAmountMinor, 190000);
  assert.equal(result.status, "successful");
  assert.equal(request.status, "successful");
  assert.equal(Object.hasOwn(request, "otp"), false);
  assert.equal(calls.some((call) => call.method === "settleSuccess"), true);
  assert.equal(calls.some((call) => call.method === "releaseOtpFinalization"
    && call.input.restoreOtp === true
    && call.input.claimId === "33333333-3333-4333-8333-333333333333"), true);
});

test("an unconfirmed OTP finalization becomes unknown and requires a separate status check before retry", async () => {
  const { service, calls, request } = makeHarness({
    initiatedStatus: "otp",
    verificationStatus: "otp",
    finalizeError: new Error("provider response interrupted"),
  });
  await service.createRequest({
    ownerUid: "customer-a", amount: "2000.00", beneficiaryId, idempotencyKey,
  });
  const result = await service.finalizePaystackTransferOtp({
    requestId, otp: "123456", operatorUid: "configured-super-admin",
  });
  assert.equal(result.status, "pending");
  assert.equal(request.providerStatus, "unknown");
  const release = calls.find((call) => call.method === "releaseOtpFinalization");
  assert.equal(release.input.restoreOtp, false);
  assert.equal(calls.filter((call) => call.method === "finalizeTransfer").length, 1);

  await assert.rejects(
    () => service.finalizePaystackTransferOtp({
      requestId, otp: "123456", operatorUid: "configured-super-admin",
    }),
    (error) => error.code === "WITHDRAWAL_OTP_NOT_PENDING",
  );
  assert.equal(calls.filter((call) => call.method === "finalizeTransfer").length, 1);

  const checked = await service.verifyPaystackTransferApproval({ requestId });
  assert.equal(checked.status, "pending");
  assert.equal(request.providerStatus, "otp");
});

test("rejects malformed Paystack OTP before claiming the transfer", async () => {
  const { service, calls } = makeHarness({ initiatedStatus: "otp", verificationStatus: "pending" });
  await service.createRequest({
    ownerUid: "customer-a", amount: "2000.00", beneficiaryId, idempotencyKey,
  });
  await assert.rejects(
    () => service.finalizePaystackTransferOtp({
      requestId, otp: "12a456", operatorUid: "configured-super-admin",
    }),
    (error) => error.code === "TRANSFER_OTP_INVALID",
  );
  assert.equal(calls.some((call) => call.method === "claimOtpFinalization"), false);
  assert.equal(calls.some((call) => call.method === "finalizeTransfer"), false);
});

test("resend persists an operator-attributed intent before the provider call and a safe receipt after acknowledgement", async () => {
  const { service, calls } = makeHarness({ initiatedStatus: "otp", verificationStatus: "pending" });
  await service.createRequest({
    ownerUid: "customer-a", amount: "2000.00", beneficiaryId, idempotencyKey,
  });
  const result = await service.resendPaystackTransferOtp({
    requestId, operatorUid: "configured-super-admin",
  });
  const intent = calls.find((call) => call.method === "beginOtpResendAttempt");
  const resend = calls.find((call) => call.method === "resendTransferOtp");
  const receipt = calls.find((call) => call.method === "completeOtpResendAttempt");
  assert.equal(intent.input.operatorUid, "configured-super-admin");
  assert.equal(resend.input.transferCode, "TRF_test12345");
  assert.ok(calls.indexOf(intent) < calls.indexOf(resend));
  assert.ok(calls.indexOf(resend) < calls.indexOf(receipt));
  assert.equal(receipt.input.outcome, "provider_acknowledged");
  assert.equal(result.status, "pending");
  assert.match(result.message, /does not confirm SMS delivery/i);
  assert.equal(calls.some((call) => call.method === "initiateTransfer"), true);
  assert.equal(calls.filter((call) => call.method === "initiateTransfer").length, 1);
});

test("OTP resend requires an authenticated operator before creating an attempt", async () => {
  const { service, calls } = makeHarness({ initiatedStatus: "otp", verificationStatus: "pending" });
  await service.createRequest({
    ownerUid: "customer-a", amount: "2000.00", beneficiaryId, idempotencyKey,
  });
  await assert.rejects(
    () => service.resendPaystackTransferOtp({ requestId }),
    /authenticated super administrator/i,
  );
  assert.equal(calls.some((call) => call.method === "beginOtpResendAttempt"), false);
  assert.equal(calls.some((call) => call.method === "resendTransferOtp"), false);
});

test("unknown OTP resend responses verify the exact same transfer and permanently block another resend", async () => {
  const { service, calls, request } = makeHarness({
    initiatedStatus: "otp", verificationStatus: "otp", resendError: new Error("response interrupted"),
  });
  await service.createRequest({
    ownerUid: "customer-a", amount: "2000.00", beneficiaryId, idempotencyKey,
  });
  await assert.rejects(
    () => service.resendPaystackTransferOtp({ requestId, operatorUid: "configured-super-admin" }),
    (error) => error.code === "TRANSFER_OTP_RESEND_RECONCILIATION_REQUIRED",
  );
  const verify = calls.find((call) => call.method === "verifyTransfer");
  const receipt = calls.find((call) => call.method === "completeOtpResendAttempt");
  assert.ok(verify);
  assert.equal(receipt.input.outcome, "provider_outcome_unknown");
  assert.ok(calls.indexOf(verify) < calls.indexOf(receipt));
  assert.equal(request.otpResendOutcomeUnknown, true);
  await assert.rejects(
    () => service.resendPaystackTransferOtp({ requestId, operatorUid: "configured-super-admin" }),
    (error) => error.code === "TRANSFER_OTP_RESEND_RECONCILIATION_REQUIRED",
  );
  assert.equal(calls.filter((call) => call.method === "resendTransferOtp").length, 1);
});

test("interrupted OTP resend stays locked when same-reference verification is unavailable", async () => {
  const { service, calls, request } = makeHarness({
    initiatedStatus: "otp",
    verificationStatus: "otp",
    resendError: new Error("response interrupted"),
    verifyError: new Error("verification unavailable"),
  });
  await service.createRequest({
    ownerUid: "customer-a", amount: "2000.00", beneficiaryId, idempotencyKey,
  });
  await assert.rejects(
    () => service.resendPaystackTransferOtp({ requestId, operatorUid: "configured-super-admin" }),
    (error) => error.code === "TRANSFER_OTP_RESEND_RECONCILIATION_REQUIRED",
  );
  assert.ok(request.otpResendAttemptId);
  assert.equal(calls.some((call) => call.method === "completeOtpResendAttempt"), false);
});

test("a stale OTP resend is recovered separately from a new provider command", async () => {
  const { service, calls, request } = makeHarness({
    initiatedStatus: "otp", verificationStatus: "otp",
  });
  await service.createRequest({
    ownerUid: "customer-a", amount: "2000.00", beneficiaryId, idempotencyKey,
  });
  request.otpResendAttemptId = "22222222-2222-4222-8222-222222222222";
  request.otpResendAttemptStartedAt = new Date(Date.now() - 121_000);
  request.otpResendAttemptOperatorUid = "previous-super-admin";

  const recovered = await service.resendPaystackTransferOtp({
    requestId, operatorUid: "configured-super-admin",
  });
  const verifyIndex = calls.findIndex((call) => call.method === "verifyTransfer");
  const recoverIndex = calls.findIndex((call) => call.method === "recoverOtpResendAttempt");
  assert.equal(recovered.status, "pending");
  assert.match(recovered.message, /further resends are blocked/i);
  assert.ok(verifyIndex >= 0 && verifyIndex < recoverIndex);
  assert.equal(calls.some((call) => call.method === "beginOtpResendAttempt"), false);
  assert.equal(calls.some((call) => call.method === "resendTransferOtp"), false);
  assert.equal(request.otpResendAttemptId, null);
  assert.equal(request.otpResendOutcomeUnknown, true);

  // Recovery records uncertainty; a later explicit command still cannot resend.
  await assert.rejects(
    () => service.resendPaystackTransferOtp({
      requestId, operatorUid: "configured-super-admin",
    }),
    (error) => error.code === "TRANSFER_OTP_RESEND_RECONCILIATION_REQUIRED",
  );
  assert.equal(calls.filter((call) => call.method === "resendTransferOtp").length, 0);
});

test("a different or missing approval request cannot be finalized", async () => {
  const { service } = makeHarness();
  await assert.rejects(
    () => service.finalizePaystackTransferOtp({
      requestId: "d".repeat(64), otp: "123456", operatorUid: "configured-super-admin",
    }),
    (error) => error.code === "WITHDRAWAL_NOT_FOUND",
  );
});


test("automatic approval accepts an exact reserved withdrawal reference, amount and recipient", async () => {
  const { service, request, calls } = makeHarness();
  const approved = await service.validatePaystackTransferApproval({
    reference,
    amountMinor: request.transferAmountMinor,
    recipientCode: request.recipientCode,
    source: "balance",
  });
  assert.equal(approved, true);
  assert.equal(calls.some((call) => call.method === "getRequestByReference" && call.reference === reference), true);
});

test("automatic transfer approval rejects high-value requests until owner approval is recorded", async () => {
  const { service, request } = makeHarness();
  request.ownerApprovalRequired = true;
  request.ownerApprovalStatus = "pending_owner";
  assert.equal(await service.validatePaystackTransferApproval({
    reference,
    amountMinor: request.transferAmountMinor,
    recipientCode: request.recipientCode,
    source: "balance",
  }), false);
  request.ownerApprovalStatus = "approved";
  assert.equal(await service.validatePaystackTransferApproval({
    reference,
    amountMinor: request.transferAmountMinor,
    recipientCode: request.recipientCode,
    source: "balance",
  }), true);
});

test("automatic approval rejects an altered amount, recipient, or unresolved request state", async () => {
  const { service, request } = makeHarness();
  assert.equal(await service.validatePaystackTransferApproval({
    reference,
    amountMinor: request.transferAmountMinor + 1,
    recipientCode: request.recipientCode,
    source: "balance",
  }), false);
  assert.equal(await service.validatePaystackTransferApproval({
    reference,
    amountMinor: request.transferAmountMinor,
    recipientCode: "RCP_wrong12345",
    source: "balance",
  }), false);
  request.status = "pending";
  assert.equal(await service.validatePaystackTransferApproval({
    reference,
    amountMinor: request.transferAmountMinor,
    recipientCode: request.recipientCode,
    source: "balance",
  }), false);
});


test("reconciles a signed transfer event using the trusted withdrawal record and provider status", async () => {
  const { service, calls } = makeHarness();
  const result = await service.reconcileTransferWebhook({ reference });
  assert.deepEqual(result, { found: true, status: "successful" });
  assert.equal(calls.some((call) => call.method === "getRequestByReference" && call.reference === reference), true);
  assert.equal(calls.some((call) => call.method === "verifyTransfer"), true);
  assert.equal(calls.some((call) => call.method === "settleSuccess"), true);
});


test("post-settlement reversed webhook opens a review case without provider verification or wallet settlement", async () => {
  const { service, calls, request } = makeHarness();
  request.status = "successful";
  request.ledgerId = "synthetic-ledger-link";
  const eventId = "e".repeat(64);

  const result = await service.reconcileTransferWebhook({
    reference,
    eventType: "transfer.reversed",
    eventId,
  });

  assert.deepEqual(result, {
    found: true,
    status: "reversal_review_required",
    caseId: requestId,
    duplicateSignal: false,
  });
  assert.deepEqual(calls.find(call => call.method === "recordPostSettlementReversalSignal").input, {
    reference,
    eventId,
  });
  assert.equal(calls.some(call => call.method === "verifyTransfer"), false);
  assert.equal(calls.some(call => call.method === "releaseReservation"), false);
  assert.equal(calls.some(call => call.method === "settleSuccess"), false);
});

test("ignores a transfer webhook reference not belonging to a KizzPay withdrawal", async () => {
  const { service } = makeHarness();
  const result = await service.reconcileTransferWebhook({
    reference: "kizzpay_wd_" + "f".repeat(32),
  });
  assert.deepEqual(result, { found: false, status: "ignored" });
});


test("high-value withdrawals stay reserved until owner approval", async () => {
  const { service, calls } = makeHarness();
  const result = await service.createRequest({
    ownerUid: "customer-a",
    amount: "600000.00",
    beneficiaryId,
    idempotencyKey,
  });
  const reserve = calls.find((call) => call.method === "reserve");
  assert.equal(result.status, "pending");
  assert.equal(result.ownerApprovalRequired, true);
  assert.equal(reserve.input.customerFullName, "Test Customer");
  assert.equal(reserve.input.customerPhone, "08012345678");
  assert.equal(reserve.input.riskTier, "high");
  assert.equal(reserve.input.ownerApprovalRequired, true);
  assert.equal(calls.some((call) => call.method === "initiateTransfer"), false);
});

test("critical withdrawals require the exact reference before owner approval", async () => {
  const { service, calls, request } = makeHarness();
  const held = await service.createRequest({
    ownerUid: "customer-a",
    amount: "1000000.00",
    beneficiaryId,
    idempotencyKey,
  });
  assert.equal(held.status, "pending");
  assert.equal(request.riskTier, "critical");
  assert.equal(request.ownerApprovalStatus, "pending_owner");
  await assert.rejects(
    () => service.approveHighValueWithdrawal({
      requestId,
      operatorUid: "configured-owner",
      criticalConfirmation: "wrong-reference",
    }),
    { code: "WITHDRAWAL_CRITICAL_CONFIRMATION_REQUIRED" },
  );
  const approved = await service.approveHighValueWithdrawal({
    requestId,
    operatorUid: "configured-owner",
    criticalConfirmation: reference,
  });
  assert.equal(approved.status, "successful");
  assert.equal(request.ownerApprovalStatus, "approved");
  assert.equal(calls.some((call) => call.method === "claimOwnerApproval"), true);
  assert.equal(calls.some((call) => call.method === "completeOwnerApproval"), true);
  assert.equal(calls.some((call) => call.method === "initiateTransfer"), true);
});

test("withdrawal register service forwards a bounded page request", async () => {
  const { service, calls } = makeHarness();
  const page = await service.listAdminWithdrawals({ limit: 25, cursor: requestId });
  assert.equal(page.withdrawals.length, 1);
  assert.equal(calls.find((call) => call.method === "listAllRequestsForAdmin").input.cursor, requestId);
});


test("withdrawal requires a valid full name and Nigerian phone in the saved customer profile", async () => {
  const { service, calls } = makeHarness({ customerProfile: { fullName: "", phone: "123" } });
  await assert.rejects(
    () => service.createRequest({
      ownerUid: "customer-a",
      amount: "2000.00",
      beneficiaryId,
      idempotencyKey,
    }),
    { code: "WITHDRAWAL_PROFILE_INCOMPLETE" },
  );
  assert.equal(calls.some((call) => call.method === "reserve"), false);
  assert.equal(calls.some((call) => call.method === "initiateTransfer"), false);
});


test("recovered owner approvals verify the existing Paystack reference before retrying initiation", async () => {
  const { service, calls, request } = makeHarness();
  request.ownerApprovalRequired = true;
  request.ownerApprovalStatus = "approved";
  request.ownerApprovalProcessingAt = new Date(Date.now() - 180_000);
  const result = await service.approveHighValueWithdrawal({
    requestId,
    operatorUid: "configured-owner",
    criticalConfirmation: "",
  });
  assert.equal(result.status, "successful");
  assert.equal(calls.some((call) => call.method === "verifyTransfer"), true);
  assert.equal(calls.some((call) => call.method === "initiateTransfer"), false);
});

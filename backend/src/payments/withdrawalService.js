import { parseAmountToMinorUnits } from "../wallet/walletModel.js";

const TEST_ACCOUNT = Object.freeze({
  bankCode: "057",
  bankName: "Zenith Bank",
  accountNumber: "1000000001",
});

function serviceError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function cleanName(value) {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ").toLowerCase() : "";
}

function settingsFromSnapshot(snapshot) {
  const data = snapshot?.exists ? snapshot.data() || {} : {};
  const feeMinor = Number.isSafeInteger(data.withdrawalFeeMinor) && data.withdrawalFeeMinor >= 0
    ? data.withdrawalFeeMinor : 0;
  const minimumMinor = Number.isSafeInteger(data.withdrawalMinimumMinor) && data.withdrawalMinimumMinor > 0
    ? data.withdrawalMinimumMinor : 100_000;
  const monitorThresholdMinor = Number.isSafeInteger(data.withdrawalMonitorThresholdMinor)
    && data.withdrawalMonitorThresholdMinor > 0 ? data.withdrawalMonitorThresholdMinor : 10_000_000;
  const ownerApprovalThresholdMinor = Number.isSafeInteger(data.withdrawalOwnerApprovalThresholdMinor)
    && data.withdrawalOwnerApprovalThresholdMinor > 0 ? data.withdrawalOwnerApprovalThresholdMinor : 50_000_000;
  const criticalThresholdMinor = Number.isSafeInteger(data.withdrawalCriticalThresholdMinor)
    && data.withdrawalCriticalThresholdMinor > 0 ? data.withdrawalCriticalThresholdMinor : 100_000_000;
  if ((data.withdrawalEnabled === true && feeMinor <= 0)
    || minimumMinor <= feeMinor
    || ownerApprovalThresholdMinor < monitorThresholdMinor
    || criticalThresholdMinor < ownerApprovalThresholdMinor) {
    throw serviceError("Withdrawal settings need to be corrected before customers can withdraw.", "WITHDRAWAL_SETTINGS_INVALID");
  }
  return Object.freeze({
    withdrawalEnabled: data.withdrawalEnabled === true,
    feeMinor,
    minimumMinor,
    monitorThresholdMinor,
    ownerApprovalThresholdMinor,
    criticalThresholdMinor,
  });
}

function assertRequestId(id) {
  if (typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id)) {
    throw new TypeError("A valid withdrawal request ID is required.");
  }
}

function isoTimestamp(value) {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString();
  if (typeof value?.toDate === "function") {
    const date = value.toDate();
    return date instanceof Date && Number.isFinite(date.getTime()) ? date.toISOString() : null;
  }
  if (typeof value === "string" && Number.isFinite(Date.parse(value))) return new Date(value).toISOString();
  return null;
}

function timestampMillis(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value?.toMillis === "function") return value.toMillis();
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : NaN;
  }
  return NaN;
}

function safeApprovalView(request) {
  return Object.freeze({
    id: request.id,
    reference: request.reference,
    amountMinor: request.amountMinor,
    feeMinor: request.feeMinor,
    transferAmountMinor: request.transferAmountMinor,
    currency: "NGN",
    status: request.status,
    providerStatus: request.providerStatus || "unknown",
    otpResendOutcomeUnknown: request.otpResendOutcomeUnknown === true,
    beneficiary: Object.freeze({
      bankName: request.bankName,
      accountName: request.accountName,
      accountNumberLast4: request.accountNumberLast4,
    }),
    createdAt: isoTimestamp(request.createdAt),
  });
}

function safeTransferResult(result, request) {
  const safeResult = { ...result };
  delete safeResult.ledgerId;
  return Object.freeze({
    ...safeResult,
    request: {
      id: request.id,
      reference: request.reference,
      amountMinor: request.amountMinor,
      feeMinor: request.feeMinor,
      transferAmountMinor: request.transferAmountMinor,
      currency: "NGN",
      status: result.status,
      riskTier: request.riskTier || "standard",
      ownerApprovalRequired: request.ownerApprovalRequired === true,
      ownerApprovalStatus: request.ownerApprovalStatus || "not_required",
      beneficiary: {
        bankName: request.bankName,
        accountName: request.accountName,
        accountNumberLast4: request.accountNumberLast4,
      },
      // Internal ledger identifiers are never included in customer responses.
    },
  });
}

export function createWithdrawalService({
  provider,
  withdrawalStore,
  getFeatureSnapshot,
  getCustomerProfile = async () => null,
  now = () => new Date(),
}) {
  if (!provider || provider.name !== "paystack_test"
    || typeof provider.listBanks !== "function"
    || typeof provider.resolveBankAccount !== "function"
    || typeof provider.createTransferRecipient !== "function"
    || typeof provider.initiateTransfer !== "function"
    || typeof provider.verifyTransfer !== "function"
    || typeof provider.finalizeTransfer !== "function"
    || typeof provider.resendTransferOtp !== "function") {
    throw new TypeError("A Paystack Test Mode transfer provider is required.");
  }
  if (!withdrawalStore || typeof withdrawalStore.saveBeneficiary !== "function"
    || typeof withdrawalStore.listBeneficiaries !== "function"
    || typeof withdrawalStore.getBeneficiary !== "function"
    || typeof withdrawalStore.reserve !== "function"
    || typeof withdrawalStore.getRequest !== "function"
    || typeof withdrawalStore.listRequests !== "function"
    || typeof withdrawalStore.listOtpPendingRequests !== "function"
    || typeof withdrawalStore.getRequestForAdmin !== "function"
    || typeof withdrawalStore.claimOtpFinalization !== "function"
    || typeof withdrawalStore.beginOtpResendAttempt !== "function"
    || typeof withdrawalStore.completeOtpResendAttempt !== "function"
    || typeof withdrawalStore.recoverOtpResendAttempt !== "function"
    || typeof withdrawalStore.releaseOtpFinalization !== "function"
    || typeof withdrawalStore.markPending !== "function"
    || typeof withdrawalStore.settleSuccess !== "function"
    || typeof withdrawalStore.releaseReservation !== "function"
    || typeof withdrawalStore.listAllRequestsForAdmin !== "function"
    || typeof withdrawalStore.claimOwnerApproval !== "function"
    || typeof withdrawalStore.completeOwnerApproval !== "function"
    || typeof withdrawalStore.releaseOwnerApproval !== "function") {
    throw new TypeError("A secure Firestore withdrawal store is required.");
  }
  if (typeof getFeatureSnapshot !== "function" || typeof getCustomerProfile !== "function" || typeof now !== "function") {
    throw new TypeError("Withdrawal configuration and clock dependencies are required.");
  }

  async function currentSettings() {
    return settingsFromSnapshot(await getFeatureSnapshot());
  }

  async function requireEnabled() {
    const settings = await currentSettings();
    if (!settings.withdrawalEnabled) {
      throw serviceError("Customer withdrawals are currently unavailable.", "WITHDRAWALS_DISABLED");
    }
    return settings;
  }

  async function verifyAndSettle(ownerUid, request, { verification = null, requireExactTransfer = false } = {}) {
    try {
      const verified = verification || await provider.verifyTransfer({
        reference: request.reference,
        expectedAmountMinor: request.transferAmountMinor,
        expectedRecipientCode: request.recipientCode,
        expectedBankCode: request.bankCode,
        expectedAccountNumberLast4: request.accountNumberLast4,
      });
      const exactTransferMatch = Boolean(verified)
        && verified.domain === "test"
        && verified.reference === request.reference
        && verified.amountMinor === request.transferAmountMinor
        && verified.currency === "NGN"
        && verified.recipientCode === request.recipientCode;
      if (requireExactTransfer && !exactTransferMatch) {
        throw serviceError(
          "Paystack could not confirm the exact existing transfer. Keep the resend attempt under review.",
          "TRANSFER_OTP_RESEND_RECONCILIATION_REQUIRED",
        );
      }

      if (verified.status === "successful" && verified.verified === true
        && verified.domain === "test"
        && verified.reference === request.reference
        && verified.amountMinor === request.transferAmountMinor
        && verified.currency === "NGN"
        && verified.recipientCode === request.recipientCode) {
        const settled = await withdrawalStore.settleSuccess({
          ownerUid,
          requestId: request.id,
          providerVerified: true,
          providerDomain: verified.domain,
          verifiedReference: verified.reference,
          verifiedAmountMinor: verified.amountMinor,
          verifiedCurrency: verified.currency,
          verifiedRecipientCode: verified.recipientCode,
          transferCode: verified.transferCode,
        });
        return safeTransferResult({
          status: "successful",
          message: "Your Paystack Test Mode withdrawal was completed successfully.",
          ledgerId: settled.ledgerId,
        }, request);
      }

      if ((verified.status === "failed" || verified.status === "reversed") && !exactTransferMatch) {
        // A negative provider status is not enough to release customer funds.
        // The provider must have confirmed the exact Test Mode reference,
        // amount, currency and beneficiary reserved for this request.
        await withdrawalStore.markPending({
          ownerUid,
          requestId: request.id,
          providerStatus: verified.providerStatus || "unknown",
          verificationReason: verified.reason || "transfer_details_mismatch",
          providerReportedAmountMinor: Number.isSafeInteger(verified.amountMinor) && verified.amountMinor >= 0
            ? verified.amountMinor : null,
        });
        return safeTransferResult({
          status: "pending",
          message: "The transfer result did not match the original withdrawal details. The reserved amount remains protected while this is reviewed.",
        }, request);
      }

      if (verified.status === "failed" || verified.status === "reversed") {
        const released = await withdrawalStore.releaseReservation({
          ownerUid,
          requestId: request.id,
          providerStatus: verified.status,
        });
        return safeTransferResult({
          status: verified.status,
          message: verified.status === "reversed"
            ? "The test transfer was reversed. The reserved wallet amount has been released."
            : "The test transfer failed. The reserved wallet amount has been released.",
        }, { ...request, ...released.request });
      }

      await withdrawalStore.markPending({
        ownerUid,
        requestId: request.id,
        providerStatus: verified.providerStatus || "unknown",
        transferCode: verified.transferCode,
        verificationReason: verified.reason || "provider_pending",
        providerReportedAmountMinor: Number.isSafeInteger(verified.amountMinor) && verified.amountMinor >= 0
          ? verified.amountMinor : null,
      });
      return safeTransferResult({
        status: "pending",
        message: "The transfer is not confirmed yet. Check its status again before retrying.",
      }, request);
    } catch (error) {
      if (requireExactTransfer || error?.code === "TRANSFER_NOT_FOUND"
        || error?.code === "WITHDRAWAL_REVERSAL_REVIEW_REQUIRED") throw error;
      await withdrawalStore.markPending({
        ownerUid,
        requestId: request.id,
        providerStatus: "unknown",
        verificationReason: "verification_unavailable",
      }).catch(() => {});
      return safeTransferResult({
        status: "pending",
        message: "We could not confirm the transfer yet. Your wallet amount remains reserved while its status is checked.",
      }, request);
    }
  }

  async function verifyExactTransferForResend(ownerUid, request) {
    let verification;
    try {
      verification = await provider.verifyTransfer({
        reference: request.reference,
        expectedAmountMinor: request.transferAmountMinor,
        expectedRecipientCode: request.recipientCode,
        expectedBankCode: request.bankCode,
        expectedAccountNumberLast4: request.accountNumberLast4,
      });
    } catch {
      throw serviceError(
        "The previous OTP resend outcome is unknown. Verify the same transfer before trying again.",
        "TRANSFER_OTP_RESEND_RECONCILIATION_REQUIRED",
      );
    }
    return verifyAndSettle(ownerUid, request, {
      verification,
      requireExactTransfer: true,
    });
  }

  async function reconcileStaleOtpResend(requestId, request) {
    const startedAtMs = timestampMillis(request.otpResendAttemptStartedAt);
    const currentTime = now();
    const currentTimeMs = currentTime instanceof Date ? currentTime.getTime()
      : typeof currentTime === "number" ? currentTime : Date.parse(currentTime);
    if (!Number.isFinite(startedAtMs) || !Number.isFinite(currentTimeMs)
      || currentTimeMs - startedAtMs < 120_000) {
      throw serviceError(
        "An OTP resend is already in progress. Wait for its result or verify it after the recovery window.",
        "OTP_RESEND_IN_PROGRESS",
      );
    }

    let checked;
    try {
      checked = await verifyExactTransferForResend(request.ownerUid, request);
    } catch {
      throw serviceError(
        "The previous OTP resend outcome is unknown. Verify the same transfer before trying again.",
        "TRANSFER_OTP_RESEND_RECONCILIATION_REQUIRED",
      );
    }

    try {
      await withdrawalStore.recoverOtpResendAttempt({
        requestId,
        attemptId: request.otpResendAttemptId,
      });
    } catch {
      throw serviceError(
        "The previous OTP resend was verified, but its journal could not be recovered. Do not retry it yet.",
        "TRANSFER_OTP_ATTEMPT_RECORDING_FAILED",
      );
    }
    const latest = await withdrawalStore.getRequestForAdmin(requestId);
    return Object.freeze({ checked, request: latest });
  }

  async function initiateReserved(ownerUid, request) {
    try {
      const initiated = await provider.initiateTransfer({
        reference: request.reference,
        amountMinor: request.transferAmountMinor,
        recipientCode: request.recipientCode,
      });

      if (initiated.status === "success") {
        return await verifyAndSettle(ownerUid, request);
      }
      if (initiated.status === "failed" || initiated.status === "reversed") {
        const released = await withdrawalStore.releaseReservation({
          ownerUid,
          requestId: request.id,
          providerStatus: initiated.status,
        });
        return safeTransferResult({
          status: initiated.status,
          message: initiated.status === "reversed"
            ? "The test transfer was reversed. The reserved wallet amount has been released."
            : "The test transfer failed. The reserved wallet amount has been released.",
        }, { ...request, ...released.request });
      }

      await withdrawalStore.markPending({
        ownerUid,
        requestId: request.id,
        providerStatus: initiated.status,
        transferCode: initiated.transferCode,
        verificationReason: initiated.status === "otp" ? "approval_required" : "provider_pending",
      });
      return safeTransferResult({
        status: "pending",
        message: "Your withdrawal was sent to Paystack Test Mode and is awaiting confirmation.",
      }, request);
    } catch {
      await withdrawalStore.markPending({
        ownerUid,
        requestId: request.id,
        providerStatus: "unknown",
        verificationReason: "verification_unavailable",
      }).catch(() => {});
      return safeTransferResult({
        status: "pending",
        message: "The transfer response was interrupted. Your wallet amount remains reserved while we verify the same reference.",
      }, request);
    }
  }

  return Object.freeze({
    async listTestBanks({ ownerUid }) {
      if (typeof ownerUid !== "string" || !ownerUid.trim()) throw new TypeError("An authenticated customer is required.");
      const banks = await provider.listBanks();
      return Object.freeze(banks.map((bank) => ({
        code: bank.code,
        name: bank.name,
        longName: bank.longName,
      })));
    },

    async createTestBeneficiary({ ownerUid }) {
      if (typeof ownerUid !== "string" || !ownerUid.trim()) throw new TypeError("An authenticated customer is required.");
      await requireEnabled();

      // Only Paystack's published test beneficiary is accepted. Real account
      // details are deliberately not accepted or persisted in this workflow.
      const banks = await provider.listBanks();
      const bank = banks.find((item) => item.code === TEST_ACCOUNT.bankCode
        && item.name.toLowerCase().includes("zenith"));
      if (!bank) {
        throw serviceError("The Paystack Test Mode beneficiary bank is not currently available.", "TEST_BANK_UNAVAILABLE");
      }

      const existing = await withdrawalStore.listBeneficiaries(ownerUid, 100);
      const saved = existing.find((item) => item.bankCode === TEST_ACCOUNT.bankCode
        && item.accountNumberLast4 === TEST_ACCOUNT.accountNumber.slice(-4));
      if (saved) {
        const storedBeneficiary = await withdrawalStore.getBeneficiary(ownerUid, saved.id);
        if (Number.isSafeInteger(storedBeneficiary?.recipientId) && storedBeneficiary.recipientId > 0) {
          return Object.freeze({ beneficiary: saved, reused: true });
        }
      }

      const resolved = await provider.resolveBankAccount({
        accountNumber: TEST_ACCOUNT.accountNumber,
        bankCode: TEST_ACCOUNT.bankCode,
      });
      if (resolved.accountNumber !== TEST_ACCOUNT.accountNumber
        || typeof resolved.accountName !== "string"
        || resolved.accountName.trim().length < 2) {
        throw serviceError("Paystack could not verify its published Test Mode beneficiary.", "TEST_BENEFICIARY_VERIFICATION_FAILED");
      }

      const recipient = await provider.createTransferRecipient({
        accountNumber: TEST_ACCOUNT.accountNumber,
        bankCode: TEST_ACCOUNT.bankCode,
        accountName: resolved.accountName,
        bankName: bank.name,
      });
      if (recipient.domain !== "test" || !Number.isSafeInteger(recipient.recipientId) || recipient.recipientId <= 0
        || recipient.bankCode !== TEST_ACCOUNT.bankCode
        || recipient.accountNumberLast4 !== TEST_ACCOUNT.accountNumber.slice(-4)
        || cleanName(recipient.accountName) !== cleanName(resolved.accountName)) {
        throw serviceError("The Paystack Test Mode recipient did not match the verified account.", "TEST_BENEFICIARY_VERIFICATION_FAILED");
      }
      const beneficiary = await withdrawalStore.saveBeneficiary({
        ownerUid,
        recipientCode: recipient.recipientCode,
        recipientId: recipient.recipientId,
        bankCode: recipient.bankCode,
        bankName: recipient.bankName,
        accountName: recipient.accountName,
        accountNumberLast4: recipient.accountNumberLast4,
      });
      return Object.freeze({ beneficiary, reused: false });
    },

    async listBeneficiaries({ ownerUid }) {
      if (typeof ownerUid !== "string" || !ownerUid.trim()) throw new TypeError("An authenticated customer is required.");
      return withdrawalStore.listBeneficiaries(ownerUid, 100);
    },

    async listRequests({ ownerUid }) {
      if (typeof ownerUid !== "string" || !ownerUid.trim()) throw new TypeError("An authenticated customer is required.");
      return withdrawalStore.listRequests(ownerUid, 50);
    },

    async createRequest({ ownerUid, amount, beneficiaryId, idempotencyKey }) {
      if (typeof ownerUid !== "string" || !ownerUid.trim()) throw new TypeError("An authenticated customer is required.");
      if (typeof idempotencyKey !== "string" || !/^[A-Za-z0-9_-]{20,128}$/.test(idempotencyKey)) {
        throw serviceError("A valid idempotency key is required.", "IDEMPOTENCY_KEY_REQUIRED");
      }
      const settings = await requireEnabled();
      const amountMinor = parseAmountToMinorUnits(amount, "NGN");
      if (amountMinor < settings.minimumMinor) {
        throw serviceError("The entered amount is below the minimum withdrawal.", "WITHDRAWAL_BELOW_MINIMUM");
      }
      if (amountMinor <= settings.feeMinor) {
        throw serviceError("The amount must be greater than the withdrawal fee.", "WITHDRAWAL_AMOUNT_TOO_SMALL");
      }
      if (typeof beneficiaryId !== "string" || !/^[a-f0-9]{64}$/.test(beneficiaryId)) {
        throw new TypeError("Select a verified bank beneficiary.");
      }
      const beneficiary = await withdrawalStore.getBeneficiary(ownerUid, beneficiaryId);
      if (!beneficiary || beneficiary.bankCode !== TEST_ACCOUNT.bankCode
        || beneficiary.accountNumberLast4 !== TEST_ACCOUNT.accountNumber.slice(-4)) {
        throw serviceError("The Paystack Test Mode beneficiary was not found.", "WITHDRAWAL_BENEFICIARY_NOT_FOUND");
      }

      const profile = await getCustomerProfile(ownerUid);
      const customerFullName = typeof profile?.fullName === "string"
        ? profile.fullName.trim().replace(/\s+/g, " ").slice(0, 120) : "";
      const customerPhone = typeof profile?.phone === "string"
        ? profile.phone.trim().replace(/[^0-9]/g, "").slice(0, 20) : "";
      if (customerFullName.length < 2 || !/^0[789][0-9]{9}$/.test(customerPhone)) {
        throw serviceError(
          "Complete your profile with your full name and valid Nigerian phone number before withdrawing.",
          "WITHDRAWAL_PROFILE_INCOMPLETE",
        );
      }
      const riskTier = amountMinor >= settings.criticalThresholdMinor ? "critical"
        : amountMinor >= settings.ownerApprovalThresholdMinor ? "high"
          : amountMinor >= settings.monitorThresholdMinor ? "elevated" : "standard";
      const ownerApprovalRequired = amountMinor >= settings.ownerApprovalThresholdMinor;

      const reservation = await withdrawalStore.reserve({
        ownerUid,
        idempotencyKey,
        beneficiaryId,
        customerFullName,
        customerPhone,
        amountMinor,
        feeMinor: settings.feeMinor,
        transferAmountMinor: amountMinor - settings.feeMinor,
        minimumMinor: settings.minimumMinor,
        riskTier,
        ownerApprovalRequired,
      });
      const request = reservation.request;

      if (!reservation.created) {
        if (request.ownerApprovalStatus === "pending_owner" || request.ownerApprovalStatus === "processing"
          || (request.ownerApprovalStatus === "approved" && request.ownerApprovalProcessingAt)) {
          return safeTransferResult({
            status: "pending",
            ownerApprovalRequired: true,
            message: "This high-value withdrawal is waiting for owner approval. The amount remains reserved.",
          }, request);
        }
        if (request.status === "successful" || request.status === "failed" || request.status === "reversed") {
          return safeTransferResult({
            status: request.status,
            message: request.status === "successful"
              ? "This withdrawal has already been completed."
              : "This withdrawal request has already been resolved.",

          }, request);
        }
        try {
          return await verifyAndSettle(ownerUid, request);
        } catch (error) {
          if (error?.code !== "TRANSFER_NOT_FOUND") throw error;
          return initiateReserved(ownerUid, request);
        }
      }
      if (request.ownerApprovalRequired === true && request.ownerApprovalStatus === "pending_owner") {
        return safeTransferResult({
          status: "pending",
          ownerApprovalRequired: true,
          message: "This high-value withdrawal is waiting for owner approval. The amount remains reserved.",
        }, request);
      }
      return initiateReserved(ownerUid, request);
    },

    async verifyRequest({ ownerUid, requestId }) {
      if (typeof ownerUid !== "string" || !ownerUid.trim()) throw new TypeError("An authenticated customer is required.");
      assertRequestId(requestId);
      const request = await withdrawalStore.getRequest(ownerUid, requestId);
      if (!request) throw serviceError("Withdrawal request was not found.", "WITHDRAWAL_NOT_FOUND");
      if (request.status === "successful" || request.status === "failed" || request.status === "reversed") {
        return safeTransferResult({
          status: request.status,
          message: request.status === "successful"
            ? "This withdrawal has been completed."
            : "This withdrawal request has already been resolved.",
        }, request);
      }
      try {
        return await verifyAndSettle(ownerUid, request);
      } catch (error) {
        if (error?.code === "TRANSFER_NOT_FOUND") {
          return safeTransferResult({
            status: "pending",
            message: "Paystack has not returned a transfer for this reference yet. Your reserved amount remains protected.",
          }, request);
        }
        throw error;
      }
    },
    async reconcileTransferWebhook({ reference, eventType, eventId }) {
      if (typeof reference !== "string" || !/^kizzpay_wd_[a-f0-9]{32}$/.test(reference)
        || typeof withdrawalStore.getRequestByReference !== "function") {
        throw new TypeError("A valid Test Mode withdrawal reference is required.");
      }

      // A reversal notification for a locally settled withdrawal is a review
      // signal, not permission to release a reservation or credit the wallet.
      // Persist the case before acknowledging the webhook inbox item.
      if (eventType === "transfer.reversed") {
        if (typeof eventId !== "string" || !/^[a-f0-9]{64}$/.test(eventId)
          || typeof withdrawalStore.recordPostSettlementReversalSignal !== "function") {
          throw serviceError(
            "Post-settlement reversal review is unavailable.",
            "WITHDRAWAL_REVERSAL_REVIEW_UNAVAILABLE",
          );
        }
        const recorded = await withdrawalStore.recordPostSettlementReversalSignal({ reference, eventId });
        if (recorded?.found === true && recorded?.matched === true) {
          return Object.freeze({
            found: true,
            status: "reversal_review_required",
            caseId: recorded.caseId,
            duplicateSignal: recorded.duplicate === true,
          });
        }
      }

      const request = await withdrawalStore.getRequestByReference(reference);
      if (!request) return Object.freeze({ found: false, status: "ignored" });
      if (["successful", "failed", "reversed"].includes(request.status)) {
        return Object.freeze({ found: true, status: request.status });
      }
      const result = await verifyAndSettle(request.ownerUid, request);
      return Object.freeze({ found: true, status: result.status });
    },

    async validatePaystackTransferApproval({ reference, amountMinor, recipientCode, source }) {
      if (typeof withdrawalStore.getRequestByReference !== "function"
        || typeof reference !== "string" || !/^kizzpay_wd_[a-f0-9]{32}$/.test(reference)
        || !Number.isSafeInteger(amountMinor) || amountMinor <= 0
        || typeof recipientCode !== "string" || !/^RCP_[A-Za-z0-9_-]{4,100}$/.test(recipientCode)
        || source !== "balance") {
        return false;
      }
      const request = await withdrawalStore.getRequestByReference(reference);
      if (!request || request.status !== "reserved" || request.providerStatus !== null) return false;
      if (request.ownerApprovalRequired === true && request.ownerApprovalStatus !== "approved") return false;
      return request.reference === reference
        && request.transferAmountMinor === amountMinor
        && request.currency === "NGN"
        && request.recipientCode === recipientCode
        && Number.isSafeInteger(request.amountMinor)
        && Number.isSafeInteger(request.feeMinor)
        && request.amountMinor === request.feeMinor + request.transferAmountMinor;
    },

    async listAdminWithdrawals({ limit = 50, cursor = null } = {}) {
      if (typeof withdrawalStore.listAllRequestsForAdmin !== "function") {
        throw serviceError("The withdrawal register is unavailable.", "WITHDRAWAL_ADMIN_LIST_UNAVAILABLE");
      }
      return withdrawalStore.listAllRequestsForAdmin({ limit, cursor });
    },

    async approveHighValueWithdrawal({ requestId, operatorUid, criticalConfirmation }) {
      assertRequestId(requestId);
      if (typeof operatorUid !== "string" || !operatorUid.trim()) {
        throw new TypeError("A verified owner account is required.");
      }
      const request = await withdrawalStore.getRequestForAdmin(requestId);
      if (!request) throw serviceError("Withdrawal request was not found.", "WITHDRAWAL_NOT_FOUND");
      if (request.status !== "reserved" || request.ownerApprovalRequired !== true) {
        throw serviceError("This withdrawal does not require owner approval.", "WITHDRAWAL_OWNER_APPROVAL_NOT_REQUIRED");
      }
      if (request.riskTier === "critical" && criticalConfirmation !== request.reference) {
        throw serviceError("Enter the exact withdrawal reference to confirm this critical-value request.", "WITHDRAWAL_CRITICAL_CONFIRMATION_REQUIRED");
      }
      if (typeof withdrawalStore.claimOwnerApproval !== "function"
        || typeof withdrawalStore.completeOwnerApproval !== "function"
        || typeof withdrawalStore.releaseOwnerApproval !== "function") {
        throw serviceError("The owner approval workflow is unavailable.", "WITHDRAWAL_OWNER_APPROVAL_UNAVAILABLE");
      }

      const claimed = await withdrawalStore.claimOwnerApproval({ requestId, operatorUid });
      try {
        let result;
        if (claimed.ownerApprovalRecovered === true) {
          try {
            result = await verifyAndSettle(claimed.ownerUid, claimed);
          } catch (error) {
            if (error?.code !== "TRANSFER_NOT_FOUND") throw error;
            result = await initiateReserved(claimed.ownerUid, claimed);
          }
        } else {
          result = await initiateReserved(claimed.ownerUid, claimed);
        }
        await withdrawalStore.completeOwnerApproval({ requestId, operatorUid });
        return Object.freeze({
          ...result,
          ownerApprovalRequired: true,
          ownerApprovalStatus: "approved",
        });
      } catch (error) {
        await withdrawalStore.releaseOwnerApproval({ requestId, operatorUid }).catch(() => {});
        throw error;
      }
    },

    async listPaystackTransferApprovals() {
      const requests = await withdrawalStore.listOtpPendingRequests(100);
      return Object.freeze(requests.map(safeApprovalView));
    },

    async verifyPaystackTransferApproval({ requestId }) {
      assertRequestId(requestId);
      const request = await withdrawalStore.getRequestForAdmin(requestId);
      if (!request) throw serviceError("Withdrawal request was not found.", "WITHDRAWAL_NOT_FOUND");
      if (["successful", "failed", "reversed"].includes(request.status)) {
        return safeTransferResult({
          status: request.status,
          message: request.status === "successful"
            ? "This Test Mode withdrawal has already completed."
            : "This Test Mode withdrawal has already been resolved.",
        }, request);
      }
      if (request.otpResendAttemptId) {
        const reconciled = await reconcileStaleOtpResend(requestId, request);
        return reconciled.checked;
      }
      if (request.providerStatus === "otp_processing") {
        const claimStartedAtMs = timestampMillis(request.otpFinalizationClaimedAt);
        const currentTime = now();
        const currentTimeMs = currentTime instanceof Date ? currentTime.getTime()
          : typeof currentTime === "number" ? currentTime : Date.parse(currentTime);
        if (!Number.isFinite(claimStartedAtMs) || !Number.isFinite(currentTimeMs)
          || claimStartedAtMs > currentTimeMs) {
          throw serviceError(
            "The existing OTP approval claim has invalid lease data. Keep the request on hold for manual review.",
            "OTP_APPROVAL_CLAIM_STATE_INVALID",
          );
        }
        if (currentTimeMs - claimStartedAtMs < 120_000) {
          throw serviceError(
            "An OTP approval is still being processed. Check its status after the active claim expires.",
            "OTP_APPROVAL_IN_PROGRESS",
          );
        }
      }
      try {
        return await verifyAndSettle(request.ownerUid, request);
      } catch (error) {
        if (error?.code === "TRANSFER_NOT_FOUND") {
          return safeTransferResult({
            status: "pending",
            message: "Paystack has not returned this transfer yet. Its reserved wallet amount remains protected.",
          }, request);
        }
        throw error;
      }
    },

    async resendPaystackTransferOtp({ requestId, operatorUid }) {
      assertRequestId(requestId);
      if (typeof operatorUid !== "string" || !operatorUid.trim()) {
        throw new TypeError("An authenticated super administrator is required.");
      }
      let request = await withdrawalStore.getRequestForAdmin(requestId);
      if (!request) throw serviceError("Withdrawal request was not found.", "WITHDRAWAL_NOT_FOUND");
      if (request.otpResendAttemptId) {
        const reconciled = await reconcileStaleOtpResend(requestId, request);
        if (reconciled.checked.status !== "pending") return reconciled.checked;
        // Recovery is a separate operation. Do not turn one admin click into
        // both a stale-lease recovery and a second provider resend.
        return Object.freeze({
          ...reconciled.checked,
          message: "The previous OTP resend outcome is unknown. Further resends are blocked to avoid duplicates; use an OTP already received or request manual review.",
        });
      }
      if (!request || request.status !== "pending" || request.providerStatus !== "otp"
        || typeof request.providerTransferCode !== "string") {
        throw serviceError("This transfer is not awaiting an OTP. Check its status first.", "WITHDRAWAL_OTP_NOT_PENDING");
      }

      const attempt = await withdrawalStore.beginOtpResendAttempt({
        requestId,
        operatorUid: operatorUid.trim(),
      });
      let providerAcknowledged = false;
      try {
        const response = await provider.resendTransferOtp({
          transferCode: attempt.request.providerTransferCode,
        });
        providerAcknowledged = response?.requested === true;
      } catch {
        // The provider may have accepted the command even when its response was interrupted.
      }

      if (providerAcknowledged) {
        try {
          await withdrawalStore.completeOtpResendAttempt({
            requestId,
            operatorUid: operatorUid.trim(),
            attemptId: attempt.attemptId,
            outcome: "provider_acknowledged",
          });
        } catch {
          // Keep the lease in place. A later same-reference verification is
          // required before another resend can begin.
          throw serviceError(
            "The resend result could not be saved. Verify the existing transfer before retrying.",
            "TRANSFER_OTP_ATTEMPT_RECORDING_FAILED",
          );
        }
        return Object.freeze({
          status: "pending",
          message: "Paystack acknowledged the OTP resend request. This does not confirm SMS delivery.",
          request: safeApprovalView(attempt.request),
        });
      }

      let checked;
      try {
        // Verify the exact existing transfer before recording an unknown result
        // and releasing the resend lease.
        checked = await verifyExactTransferForResend(attempt.request.ownerUid, attempt.request);
      } catch {
        // No receipt and no lease release: the durable intent remains visible as
        // unknown, preventing another resend until the same reference is verified.
        throw serviceError(
          "Paystack's resend outcome could not be confirmed. Verify the same transfer before trying again.",
          "TRANSFER_OTP_RESEND_RECONCILIATION_REQUIRED",
        );
      }
      try {
        await withdrawalStore.completeOtpResendAttempt({
          requestId,
          operatorUid: operatorUid.trim(),
          attemptId: attempt.attemptId,
          outcome: "provider_outcome_unknown",
        });
      } catch {
        throw serviceError(
          "The resend outcome was checked, but its result receipt could not be saved. Do not retry it yet.",
          "TRANSFER_OTP_ATTEMPT_RECORDING_FAILED",
        );
      }
      if (checked.status !== "pending") return checked;
      throw serviceError(
        "The OTP resend outcome remains unknown. Further resend requests are blocked to avoid duplicate notifications. Use an OTP already received or request manual review.",
        "TRANSFER_OTP_RESEND_RECONCILIATION_REQUIRED",
      );
    },

    async finalizePaystackTransferOtp({ requestId, otp, operatorUid }) {
      assertRequestId(requestId);
      if (typeof operatorUid !== "string" || !operatorUid.trim()) {
        throw new TypeError("An authenticated super administrator is required.");
      }
      if (typeof otp !== "string" || !/^\d{6}$/.test(otp)) {
        throw serviceError("Enter the six-digit Paystack transfer OTP.", "TRANSFER_OTP_INVALID");
      }
      const request = await withdrawalStore.claimOtpFinalization({
        requestId,
        operatorUid: operatorUid.trim(),
      });
      let restoreOtp = true;
      try {
        await provider.finalizeTransfer({
          transferCode: request.providerTransferCode,
          otp,
          expectedReference: request.reference,
          expectedAmountMinor: request.transferAmountMinor,
        });
        const result = await verifyAndSettle(request.ownerUid, request);
        if (result.status === "pending") restoreOtp = false;
        return result;
      } catch {
        // A timeout or provider error does not prove the OTP command was rejected.
        // Keep the request non-retryable until a separate status read reconciles it.
        restoreOtp = false;
        try {
          const checked = await verifyAndSettle(request.ownerUid, request);
          if (checked.status !== "pending") return checked;
          return Object.freeze({
            ...checked,
            message: "Paystack has not confirmed this approval yet. Check the transfer status before entering another code.",
          });
        } catch {
          throw serviceError(
            "Paystack could not confirm this OTP approval. Refresh the status before retrying.",
            "TRANSFER_OTP_FINALIZATION_FAILED",
          );
        }
      } finally {
        await withdrawalStore.releaseOtpFinalization({
          ownerUid: request.ownerUid,
          requestId,
          claimId: request.otpFinalizationClaimId,
          restoreOtp,
        }).catch(() => {});
      }
    },

  });
}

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
  if (minimumMinor <= feeMinor) {
    throw serviceError("Withdrawal settings need to be corrected before customers can withdraw.", "WITHDRAWAL_SETTINGS_INVALID");
  }
  return Object.freeze({
    withdrawalEnabled: data.withdrawalEnabled === true,
    feeMinor,
    minimumMinor,
  });
}

function assertRequestId(id) {
  if (typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id)) {
    throw new TypeError("A valid withdrawal request ID is required.");
  }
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
      beneficiary: {
        bankName: request.bankName,
        accountName: request.accountName,
        accountNumberLast4: request.accountNumberLast4,
      },
      // Internal ledger identifiers are never included in customer responses.
    },
  });
}

export function createWithdrawalService({ provider, withdrawalStore, getFeatureSnapshot, now = () => new Date() }) {
  if (!provider || provider.name !== "paystack_test"
    || typeof provider.listBanks !== "function"
    || typeof provider.resolveBankAccount !== "function"
    || typeof provider.createTransferRecipient !== "function"
    || typeof provider.initiateTransfer !== "function"
    || typeof provider.verifyTransfer !== "function") {
    throw new TypeError("A Paystack Test Mode transfer provider is required.");
  }
  if (!withdrawalStore || typeof withdrawalStore.saveBeneficiary !== "function"
    || typeof withdrawalStore.listBeneficiaries !== "function"
    || typeof withdrawalStore.getBeneficiary !== "function"
    || typeof withdrawalStore.reserve !== "function"
    || typeof withdrawalStore.getRequest !== "function"
    || typeof withdrawalStore.listRequests !== "function"
    || typeof withdrawalStore.markPending !== "function"
    || typeof withdrawalStore.settleSuccess !== "function"
    || typeof withdrawalStore.releaseReservation !== "function") {
    throw new TypeError("A secure Firestore withdrawal store is required.");
  }
  if (typeof getFeatureSnapshot !== "function" || typeof now !== "function") {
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

  async function verifyAndSettle(ownerUid, request) {
    try {
      const verified = await provider.verifyTransfer({
        reference: request.reference,
        expectedAmountMinor: request.transferAmountMinor,
        expectedRecipientCode: request.recipientCode,
        expectedBankCode: request.bankCode,
        expectedAccountNumberLast4: request.accountNumberLast4,
      });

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
      });
      return safeTransferResult({
        status: "pending",
        message: "The transfer is not confirmed yet. Check its status again before retrying.",
      }, request);
    } catch (error) {
      if (error?.code === "TRANSFER_NOT_FOUND") throw error;
      if (error?.code === "WITHDRAWAL_REVERSAL_REVIEW_REQUIRED") throw error;
      await withdrawalStore.markPending({
        ownerUid,
        requestId: request.id,
        providerStatus: "unknown",
      }).catch(() => {});
      return safeTransferResult({
        status: "pending",
        message: "We could not confirm the transfer yet. Your wallet amount remains reserved while its status is checked.",
      }, request);
    }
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
      if (saved) return Object.freeze({ beneficiary: saved, reused: true });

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
      if (recipient.domain !== "test" || recipient.bankCode !== TEST_ACCOUNT.bankCode
        || recipient.accountNumberLast4 !== TEST_ACCOUNT.accountNumber.slice(-4)
        || cleanName(recipient.accountName) !== cleanName(resolved.accountName)) {
        throw serviceError("The Paystack Test Mode recipient did not match the verified account.", "TEST_BENEFICIARY_VERIFICATION_FAILED");
      }
      const beneficiary = await withdrawalStore.saveBeneficiary({
        ownerUid,
        recipientCode: recipient.recipientCode,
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

      const reservation = await withdrawalStore.reserve({
        ownerUid,
        idempotencyKey,
        beneficiaryId,
        amountMinor,
        feeMinor: settings.feeMinor,
        transferAmountMinor: amountMinor - settings.feeMinor,
        minimumMinor: settings.minimumMinor,
      });
      const request = reservation.request;

      if (!reservation.created) {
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
  });
}

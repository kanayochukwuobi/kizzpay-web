import { createHash, randomUUID } from "node:crypto";
import {
  createAdminAuditOutboxEvent,
  createWithdrawalReversalAuditOutboxEvent,
  createWithdrawalServiceAuditOutboxEvent,
} from "../adminAuditOutbox.js";
import { createLedgerTransaction } from "../wallet/ledgerModel.js";
import { buildWalletBalanceDocumentId, buildWalletBalanceMigrationDocumentId } from "../wallet/walletBalanceIds.js";
import { buildLedgerDocumentId } from "../wallet/firestoreLedgerStore.js";
import { containsLegacyWalletField } from "../wallet/legacyWalletFieldDetector.js";

const hash = (value) => createHash("sha256").update(value).digest("hex");
const validOwner = (value) => typeof value === "string" && value.trim().length > 0 && value.length <= 128;
const validId = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const validTransferCode = (value) => typeof value === "string" && /^TRF_[A-Za-z0-9_-]{4,100}$/.test(value);
const validUuid = (value) => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const OTP_RESEND_LEASE_MS = 120_000;
const OTP_RESEND_OUTCOMES = new Set(["provider_acknowledged", "provider_outcome_unknown"]);
const MAX_ACTIVE_RESERVATIONS_FOR_ADMIN_INTEGRITY = 500;
const PROVIDER_VERIFICATION_REASONS = new Set([
  "wrong_provider_environment",
  "reference_mismatch",
  "amount_mismatch",
  "currency_mismatch",
  "recipient_mismatch",
  "provider_pending",
  "approval_required",
  "verification_unavailable",
]);

function fail(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function balanceParts(data, ownerUid) {
  const reservedMinor = data.reservedMinor;
  if (data.ownerUid !== ownerUid || data.walletType !== "spend" || data.currency !== "NGN"
    || !Number.isSafeInteger(data.balanceMinor) || data.balanceMinor < 0
    || !Object.hasOwn(data, "reservedMinor") || !Number.isSafeInteger(reservedMinor)
    || reservedMinor < 0 || reservedMinor > data.balanceMinor) {
    throw fail("The stored Spend Wallet balance is invalid.", "WALLET_BALANCE_SUMMARY_INVALID");
  }
  return { balanceMinor: data.balanceMinor, reservedMinor };
}

function beneficiaryView(id, data) {
  return {
    id,
    bankCode: data.bankCode,
    bankName: data.bankName,
    accountName: data.accountName,
    accountNumberLast4: data.accountNumberLast4,
    currency: "NGN",
    createdAt: data.createdAt,
  };
}

function withdrawalView(id, data) {
  return {
    id,
    reference: data.reference,
    amountMinor: data.amountMinor,
    feeMinor: data.feeMinor,
    transferAmountMinor: data.transferAmountMinor,
    currency: "NGN",
    status: data.status,
    providerStatus: data.providerStatus || null,
    beneficiary: {
      bankName: data.bankName,
      accountName: data.accountName,
      accountNumberLast4: data.accountNumberLast4,
    },
    createdAt: data.createdAt,
    settledAt: data.settledAt || null,
  };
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

function matchesLedgerTransaction(actual, expected) {
  if (!actual || typeof actual !== "object"
    || actual.schemaVersion !== expected.schemaVersion
    || actual.ownerUid !== expected.ownerUid
    || actual.transactionType !== expected.transactionType
    || actual.idempotencyKey !== expected.idempotencyKey
    || actual.currency !== expected.currency
    || actual.totalMinor !== expected.totalMinor
    || actual.createdAt !== expected.createdAt
    || !Array.isArray(actual.entries)
    || actual.entries.length !== expected.entries.length) return false;

  const entryFields = [
    "accountKind", "accountId", "ownerUid", "walletType",
    "systemAccount", "currency", "direction", "amountMinor",
  ];
  return expected.entries.every((entry, index) =>
    entryFields.every((field) => actual.entries[index]?.[field] === entry[field])
  );
}

/**
 * Read-only check that a withdrawal's saved ledger link agrees with the
 * deterministic wallet journal expected from the request details.
 * This function never writes to financial records.
 */
/**
 * Compares the owner's aggregate held balance with all active withdrawal
 * requests. This is a read-only diagnostic; it does not repair or release funds.
 */
async function readOwnerReservationIntegrity(db, ownerUid) {
  if (!validOwner(ownerUid)) return "invalid_request_record";
  try {
    const normalizedOwner = ownerUid.trim();
    const activeSnapshot = await db.collection("withdrawalRequests")
      .where("ownerUid", "==", normalizedOwner)
      .where("status", "in", ["reserved", "pending"])
      .limit(MAX_ACTIVE_RESERVATIONS_FOR_ADMIN_INTEGRITY + 1)
      .get();
    const activeDocuments = Array.isArray(activeSnapshot.docs) ? activeSnapshot.docs : [];
    if (activeDocuments.length > MAX_ACTIVE_RESERVATIONS_FOR_ADMIN_INTEGRITY) {
      return "verification_limit_exceeded";
    }

    let expectedReservedMinor = 0;
    for (const document of activeDocuments) {
      const request = document.data() || {};
      if (request.ownerUid !== normalizedOwner
        || !Number.isSafeInteger(request.amountMinor) || request.amountMinor <= 0) {
        return "invalid_active_request";
      }
      expectedReservedMinor += request.amountMinor;
      if (!Number.isSafeInteger(expectedReservedMinor)) return "invalid_active_request";
    }

    const balanceRef = db.collection("walletAccounts")
      .doc(buildWalletBalanceDocumentId(normalizedOwner, "spend", "NGN"));
    const balanceSnapshot = await balanceRef.get();
    if (!balanceSnapshot.exists) return "wallet_summary_missing";

    let wallet;
    try {
      wallet = balanceParts(balanceSnapshot.data() || {}, normalizedOwner);
    } catch {
      return "wallet_summary_invalid";
    }
    return wallet.reservedMinor === expectedReservedMinor
      ? "verified" : "reservation_mismatch";
  } catch {
    return "verification_unavailable";
  }
}

async function readWithdrawalLedgerIntegrity(db, requestId, request) {
  const ownerUid = request?.ownerUid;
  const amountMinor = request?.amountMinor;
  const feeMinor = request?.feeMinor;
  const transferAmountMinor = request?.transferAmountMinor;
  if (!validId(requestId) || !validOwner(ownerUid)
    || !Number.isSafeInteger(amountMinor) || amountMinor <= 0
    || !Number.isSafeInteger(feeMinor) || feeMinor < 0
    || !Number.isSafeInteger(transferAmountMinor) || transferAmountMinor <= 0
    || !Number.isSafeInteger(feeMinor + transferAmountMinor)
    || amountMinor !== feeMinor + transferAmountMinor
    || typeof request.createdAt !== "string" || !Number.isFinite(Date.parse(request.createdAt))) {
    return "invalid_request_record";
  }

  const normalizedOwner = ownerUid.trim();
  const idempotencyKey = "withdrawal:" + requestId;
  const expectedLedgerId = buildLedgerDocumentId(normalizedOwner, idempotencyKey);
  const expectedLedger = createLedgerTransaction({
    ownerUid: normalizedOwner,
    transactionType: "wallet_withdrawal",
    idempotencyKey,
    currency: "NGN",
    createdAt: request.createdAt,
    entries: [
      {
        accountKind: "wallet",
        accountId: "spend_NGN",
        ownerUid: normalizedOwner,
        walletType: "spend",
        currency: "NGN",
        direction: "debit",
        amountMinor,
      },
      {
        accountKind: "system",
        systemAccount: "withdrawal_clearing",
        currency: "NGN",
        direction: "credit",
        amountMinor: transferAmountMinor,
      },
      ...(feeMinor > 0 ? [{
        accountKind: "system",
        systemAccount: "withdrawal_fee_revenue",
        currency: "NGN",
        direction: "credit",
        amountMinor: feeMinor,
      }] : []),
    ],
  });
  const expectedFingerprint = hash(JSON.stringify(expectedLedger));
  const ledgerIdMatches = request.ledgerId === expectedLedgerId;
  let ledgerSnapshot;
  try {
    ledgerSnapshot = await db.collection("walletLedger").doc(expectedLedgerId).get();
  } catch {
    return "verification_unavailable";
  }

  if (!ledgerSnapshot.exists) {
    return request.status === "successful" || request.ledgerId
      ? "missing_ledger" : "not_applicable";
  }
  if (request.status !== "successful") return "ledger_without_successful_status";
  if (!ledgerIdMatches) return "request_link_mismatch";

  const stored = ledgerSnapshot.data() || {};
  if (stored.ownerUid !== normalizedOwner
    || stored.idempotencyKey !== idempotencyKey
    || stored.fingerprint !== expectedFingerprint
    || !matchesLedgerTransaction(stored.transaction, expectedLedger)) {
    return "ledger_mismatch";
  }
  return "verified";
}

function adminWithdrawalView(id, data, nowMs, ledgerIntegrity = "not_applicable", reservationIntegrity = "not_checked") {
  const claimTime = timestampMillis(data.ownerApprovalProcessingAt);
  const recoverableApproval = data.ownerApprovalStatus === "approved"
    && data.status === "reserved" && Number.isFinite(claimTime)
    && nowMs - claimTime >= 120_000;
  const awaitingOwner = data.status === "reserved" && data.ownerApprovalRequired === true
    && (data.ownerApprovalStatus === "pending_owner" || recoverableApproval);
  return Object.freeze({
    id,
    reference: data.reference,
    customerFullName: typeof data.customerFullName === "string" && data.customerFullName
      ? data.customerFullName : "Profile name unavailable",
    customerPhone: typeof data.customerPhone === "string" ? data.customerPhone : "",
    amountMinor: data.amountMinor,
    feeMinor: data.feeMinor,
    transferAmountMinor: data.transferAmountMinor,
    currency: "NGN",
    status: awaitingOwner ? "awaiting_owner_approval" : data.status,
    internalStatus: data.status,
    providerStatus: data.providerStatus || null,
    providerVerificationReason: PROVIDER_VERIFICATION_REASONS.has(data.providerVerificationReason)
      ? data.providerVerificationReason : null,
    providerReportedAmountMinor: Number.isSafeInteger(data.providerReportedAmountMinor)
      && data.providerReportedAmountMinor >= 0 ? data.providerReportedAmountMinor : null,
    riskTier: data.riskTier || "standard",
    ownerApprovalRequired: data.ownerApprovalRequired === true,
    ownerApprovalStatus: recoverableApproval ? "pending_owner" : data.ownerApprovalStatus || "not_required",
    ownerApprovedAt: data.ownerApprovedAt || null,
    ownerApprovedBy: data.ownerApprovedBy || null,
    beneficiary: Object.freeze({
      bankName: data.bankName,
      accountName: data.accountName,
      accountNumberLast4: data.accountNumberLast4,
    }),
    createdAt: data.createdAt,
    settledAt: data.settledAt || null,
    ledgerIntegrity,
    reservationIntegrity,
  });
}



export function createFirestoreWithdrawalStore({ db, serverTimestamp, now = () => Date.now() }) {
  if (!db || typeof db.collection !== "function" || typeof db.runTransaction !== "function"
    || typeof serverTimestamp !== "function" || typeof now !== "function") {
    throw new TypeError("A valid Firestore database and timestamp factory are required.");
  }

  const beneficiaryCollection = db.collection("withdrawalBeneficiaries");
  const requestCollection = db.collection("withdrawalRequests");

  return Object.freeze({
    async saveBeneficiary(input) {
      if (!validOwner(input?.ownerUid)
        || typeof input.recipientCode !== "string" || !/^RCP_[A-Za-z0-9_-]{4,100}$/.test(input.recipientCode)
        || !Number.isSafeInteger(input.recipientId) || input.recipientId <= 0
        || typeof input.bankCode !== "string" || !/^[A-Za-z0-9_-]{1,16}$/.test(input.bankCode)
        || typeof input.bankName !== "string" || input.bankName.trim().length < 2 || input.bankName.trim().length > 100
        || typeof input.accountName !== "string" || input.accountName.trim().length < 2 || input.accountName.trim().length > 120
        || typeof input.accountNumberLast4 !== "string" || !/^\d{4}$/.test(input.accountNumberLast4)) {
        throw new TypeError("Verified beneficiary details are invalid.");
      }
      const ownerUid = input.ownerUid.trim();
      const id = hash(ownerUid + "\0" + input.recipientCode);
      const ref = beneficiaryCollection.doc(id);
      const record = {
        ownerUid,
        recipientCode: input.recipientCode,
        recipientId: input.recipientId,
        bankCode: input.bankCode,
        bankName: input.bankName.trim(),
        accountName: input.accountName.trim(),
        accountNumberLast4: input.accountNumberLast4,
        currency: "NGN",
        status: "active",
        createdAt: new Date().toISOString(),
        updatedAt: serverTimestamp(),
      };
      const saved = await db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        if (snapshot.exists) {
          const old = snapshot.data();
          if (old.ownerUid !== ownerUid || old.recipientCode !== record.recipientCode
            || old.bankCode !== record.bankCode || old.accountNumberLast4 !== record.accountNumberLast4) {
            throw fail("The beneficiary could not be saved.", "WITHDRAWAL_BENEFICIARY_CONFLICT");
          }
          // Upgrade older Test Mode beneficiary records with Paystack's numeric
          // recipient ID so approval callbacks can verify the exact destination.
          if (old.recipientId !== record.recipientId) {
            transaction.update(ref, { recipientId: record.recipientId, updatedAt: serverTimestamp() });
            return { ...old, recipientId: record.recipientId };
          }
          return old;
        }
        transaction.create(ref, record);
        return record;
      });
      return Object.freeze(beneficiaryView(id, saved));
    },

    async listBeneficiaries(ownerUid, limit = 50) {
      if (!validOwner(ownerUid) || !Number.isInteger(limit) || limit < 1 || limit > 100) {
        throw new TypeError("A valid beneficiary owner and page size are required.");
      }
      const snapshot = await beneficiaryCollection.where("ownerUid", "==", ownerUid.trim()).orderBy("createdAt", "desc").limit(limit).get();
      return Object.freeze(snapshot.docs
        .map((doc) => beneficiaryView(doc.id, doc.data()))
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))));
    },

    async getBeneficiary(ownerUid, beneficiaryId) {
      if (!validOwner(ownerUid) || !validId(beneficiaryId)) throw new TypeError("A valid beneficiary is required.");
      const snapshot = await beneficiaryCollection.doc(beneficiaryId).get();
      if (!snapshot.exists || snapshot.data()?.ownerUid !== ownerUid.trim()
        || snapshot.data()?.status !== "active") return null;
      return Object.freeze({ id: snapshot.id, ...snapshot.data() });
    },

    async reserve(input) {
      const ownerUid = input?.ownerUid?.trim();
      if (!validOwner(input?.ownerUid)
        || typeof input.idempotencyKey !== "string" || !/^[A-Za-z0-9_-]{20,128}$/.test(input.idempotencyKey)
        || !validId(input.beneficiaryId)
        || !Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0
        || !Number.isSafeInteger(input.feeMinor) || input.feeMinor < 0
        || !Number.isSafeInteger(input.transferAmountMinor) || input.transferAmountMinor <= 0
        || input.amountMinor !== input.feeMinor + input.transferAmountMinor
        || !Number.isSafeInteger(input.minimumMinor) || input.minimumMinor <= input.feeMinor
        || input.amountMinor < input.minimumMinor
        || (input.customerFullName != null
          && (typeof input.customerFullName !== "string" || input.customerFullName.trim().length > 120))
        || (input.customerPhone != null
          && (typeof input.customerPhone !== "string" || input.customerPhone.length > 20))
        || (input.riskTier != null && !["standard", "elevated", "high", "critical"].includes(input.riskTier))
        || (input.ownerApprovalRequired != null && typeof input.ownerApprovalRequired !== "boolean")) {
        throw new TypeError("The withdrawal reservation details are invalid.");
      }
      const requestId = hash(ownerUid + "\0" + input.idempotencyKey);
      const requestRef = requestCollection.doc(requestId);
      const beneficiaryRef = beneficiaryCollection.doc(input.beneficiaryId);
      const balanceRef = db.collection("walletAccounts")
        .doc(buildWalletBalanceDocumentId(ownerUid, "spend", "NGN"));
      const userRef = db.collection("users").doc(ownerUid);
      const migrationRef = db.collection("walletBalanceMigrations")
        .doc(buildWalletBalanceMigrationDocumentId(ownerUid));
      const fingerprint = hash(JSON.stringify([
        ownerUid, input.amountMinor, input.feeMinor, input.transferAmountMinor,
        input.minimumMinor, input.beneficiaryId,
        input.riskTier || "standard", input.ownerApprovalRequired === true,
      ]));
      const reference = "kizzpay_wd_" + randomUUID().replaceAll("-", "");

      return db.runTransaction(async (transaction) => {
        const existingSnapshot = await transaction.get(requestRef);
        if (existingSnapshot.exists) {
          const existing = existingSnapshot.data();
          if (existing.ownerUid !== ownerUid || existing.fingerprint !== fingerprint) {
            throw fail("This request key has already been used for a different withdrawal.", "IDEMPOTENCY_KEY_REUSED");
          }
          return Object.freeze({ created: false, request: Object.freeze({ id: requestId, ...existing }) });
        }
        const [userSnapshot, beneficiarySnapshot, migrationSnapshot, balanceSnapshot] = await Promise.all([
          transaction.get(userRef),
          transaction.get(beneficiaryRef),
          transaction.get(migrationRef),
          transaction.get(balanceRef),
        ]);
        if (userSnapshot.exists && containsLegacyWalletField(userSnapshot.data() || {})) {
          throw fail("Legacy wallet information requires manual review before a new withdrawal can be reserved.",
            "WALLET_BALANCE_MIGRATION_REQUIRED");
        }
        if (!beneficiarySnapshot.exists || beneficiarySnapshot.data()?.ownerUid !== ownerUid
          || beneficiarySnapshot.data()?.status !== "active") {
          throw fail("The selected bank account was not found.", "WITHDRAWAL_BENEFICIARY_NOT_FOUND");
        }
        if (!migrationSnapshot.exists || migrationSnapshot.data()?.status !== "complete"
          || migrationSnapshot.data()?.version !== 1 || !balanceSnapshot.exists) {
          throw fail("Wallet balances are not ready for a withdrawal.", "WALLET_BALANCE_MIGRATION_REQUIRED");
        }
        const wallet = balanceParts(balanceSnapshot.data(), ownerUid);
        const availableMinor = wallet.balanceMinor - wallet.reservedMinor;
        if (input.amountMinor > availableMinor) {
          throw fail("The withdrawal amount exceeds your available Spend Wallet balance.", "WALLET_INSUFFICIENT_FUNDS");
        }
        const nextReservedMinor = wallet.reservedMinor + input.amountMinor;
        if (!Number.isSafeInteger(nextReservedMinor) || nextReservedMinor > wallet.balanceMinor) {
          throw fail("The withdrawal amount exceeds your available Spend Wallet balance.", "WALLET_INSUFFICIENT_FUNDS");
        }
        const beneficiary = beneficiarySnapshot.data();
        const request = {
          ownerUid,
          fingerprint,
          reference,
          beneficiaryId: input.beneficiaryId,
          customerFullName: typeof input.customerFullName === "string" ? input.customerFullName.trim() : "",
          customerPhone: typeof input.customerPhone === "string" ? input.customerPhone.trim() : "",
          recipientCode: beneficiary.recipientCode,
          recipientId: beneficiary.recipientId,
          bankCode: beneficiary.bankCode,
          bankName: beneficiary.bankName,
          accountName: beneficiary.accountName,
          accountNumberLast4: beneficiary.accountNumberLast4,
          amountMinor: input.amountMinor,
          feeMinor: input.feeMinor,
          transferAmountMinor: input.transferAmountMinor,
          currency: "NGN",
          status: "reserved",
          riskTier: input.riskTier || "standard",
          ownerApprovalRequired: input.ownerApprovalRequired === true,
          ownerApprovalStatus: input.ownerApprovalRequired === true ? "pending_owner" : "not_required",
          ownerApprovedBy: null,
          ownerApprovedAt: null,
          ownerApprovalProcessingAt: null,
          providerStatus: null,
          providerTransferCode: null,
          ledgerId: null,
          createdAt: new Date().toISOString(),
          updatedAt: serverTimestamp(),
          settledAt: null,
        };
        transaction.update(balanceRef, { reservedMinor: nextReservedMinor, updatedAt: serverTimestamp() });
        transaction.create(requestRef, request);
        return Object.freeze({ created: true, request: Object.freeze({ id: requestId, ...request }) });
      });
    },

    async getRequestByReference(reference) {
      if (typeof reference !== "string" || !/^kizzpay_wd_[a-f0-9]{32}$/.test(reference)) {
        throw new TypeError("A valid withdrawal reference is required.");
      }
      const snapshot = await requestCollection.where("reference", "==", reference).limit(1).get();
      if (snapshot.empty || snapshot.docs.length !== 1) return null;
      return Object.freeze({ id: snapshot.docs[0].id, ...snapshot.docs[0].data() });
    },

    async recordPostSettlementReversalSignal({ reference, eventId }) {
      if (typeof reference !== "string" || !/^kizzpay_wd_[a-f0-9]{32}$/.test(reference)
        || typeof eventId !== "string" || !/^[a-f0-9]{64}$/.test(eventId)) {
        throw new TypeError("A valid signed withdrawal reversal signal is required.");
      }

      const matchingRequests = requestCollection.where("reference", "==", reference).limit(2);
      const caseCollection = db.collection("withdrawalReversalCases");
      const signalCollection = db.collection("withdrawalReversalSignals");
      const auditCollection = db.collection("adminAuditOutbox");
      // Keep the event identity stable across Firestore transaction retries.
      const auditEventId = randomUUID();
      const auditEventRef = auditCollection.doc(auditEventId);

      return db.runTransaction(async (transaction) => {
        const requestMatches = await transaction.get(matchingRequests);
        const matches = Array.isArray(requestMatches.docs) ? requestMatches.docs : [];
        if (matches.length === 0) return Object.freeze({ found: false, matched: false });
        if (matches.length !== 1) {
          throw fail("The withdrawal reference is ambiguous and requires manual investigation.",
            "WITHDRAWAL_REFERENCE_AMBIGUOUS");
        }

        const requestDocument = matches[0];
        const requestId = requestDocument.id;
        const request = requestDocument.data() || {};
        if (!validId(requestId) || !validOwner(request.ownerUid)) {
          throw fail("The settled withdrawal record is incomplete and requires manual investigation.",
            "WITHDRAWAL_REVERSAL_CASE_CONFLICT");
        }
        if (request.status !== "successful") {
          return Object.freeze({
            found: true,
            matched: false,
            requestStatus: request.status || "unknown",
          });
        }

        const caseRef = caseCollection.doc(requestId);
        const signalId = hash(requestId + "\0" + eventId);
        const signalRef = signalCollection.doc(signalId);
        const [caseSnapshot, signalSnapshot] = await Promise.all([
          transaction.get(caseRef),
          transaction.get(signalRef),
        ]);

        if (signalSnapshot.exists) {
          const existingCase = caseSnapshot.exists ? caseSnapshot.data() || {} : {};
          if (!caseSnapshot.exists || existingCase.requestId !== requestId
            || existingCase.status !== "review_required") {
            throw fail("The existing reversal signal does not point to an open review case.",
              "WITHDRAWAL_REVERSAL_CASE_CONFLICT");
          }
          return Object.freeze({
            found: true,
            matched: true,
            duplicate: true,
            caseId: requestId,
            status: "review_required",
          });
        }

        const occurredAtMs = now();
        if (!Number.isSafeInteger(occurredAtMs) || occurredAtMs < 0) {
          throw new TypeError("The reversal review clock must return a valid millisecond timestamp.");
        }
        const occurredAt = new Date(occurredAtMs).toISOString();
        transaction.create(signalRef, {
          requestId,
          eventId,
          eventType: "transfer.reversed",
          receivedAt: occurredAt,
        });

        if (!caseSnapshot.exists) {
          transaction.create(caseRef, {
            requestId,
            ownerUid: request.ownerUid.trim(),
            status: "review_required",
            source: "paystack_webhook",
            providerEventType: "transfer.reversed",
            signalCount: 1,
            firstWebhookEventId: eventId,
            lastWebhookEventId: eventId,
            firstSignalAt: occurredAt,
            lastSignalAt: occurredAt,
            originalSettlementLedgerPresent: typeof request.ledgerId === "string" && request.ledgerId.length > 0,
            followUpRequired: false,
            createdAt: occurredAt,
            updatedAt: occurredAt,
          });
        } else {
          const currentCase = caseSnapshot.data() || {};
          if (currentCase.status !== "review_required" || currentCase.requestId !== requestId) {
            throw fail("The existing withdrawal reversal case requires separate manual investigation.",
              "WITHDRAWAL_REVERSAL_CASE_CONFLICT");
          }
          const signalCount = Number.isSafeInteger(currentCase.signalCount) && currentCase.signalCount >= 1
            ? currentCase.signalCount : 1;
          if (signalCount >= 1_000_000) {
            throw fail("The withdrawal reversal signal limit has been reached.",
              "WITHDRAWAL_REVERSAL_SIGNAL_LIMIT");
          }
          transaction.update(caseRef, {
            signalCount: signalCount + 1,
            lastWebhookEventId: eventId,
            lastSignalAt: occurredAt,
            updatedAt: occurredAt,
          });
        }

        const auditChangedFields = caseSnapshot.exists
          ? ["lastSignalAt", "signalCount", "updatedAt"]
          : ["createdAt", "firstSignalAt", "lastSignalAt", "signalCount", "status", "updatedAt"];
        const auditEvent = createWithdrawalReversalAuditOutboxEvent({
          eventId: auditEventId,
          sourceEventId: eventId,
          resourceId: requestId,
          changedFields: auditChangedFields,
          occurredAt,
        });
        // The durable case, deduplication receipt and unified audit record
        // either all commit or all roll back together.
        transaction.create(auditEventRef, auditEvent);

        return Object.freeze({
          found: true,
          matched: true,
          duplicate: false,
          caseId: requestId,
          status: "review_required",
        });
      });
    },

    async getRequest(ownerUid, requestId) {
      if (!validOwner(ownerUid) || !validId(requestId)) throw new TypeError("A valid withdrawal request is required.");
      const snapshot = await requestCollection.doc(requestId).get();
      if (!snapshot.exists || snapshot.data()?.ownerUid !== ownerUid.trim()) return null;
      return Object.freeze({ id: snapshot.id, ...snapshot.data() });
    },

    async listRequests(ownerUid, limit = 50) {
      if (!validOwner(ownerUid) || !Number.isInteger(limit) || limit < 1 || limit > 100) {
        throw new TypeError("A valid withdrawal owner and page size are required.");
      }
      const snapshot = await requestCollection.where("ownerUid", "==", ownerUid.trim()).orderBy("createdAt", "desc").limit(limit).get();
      return Object.freeze(snapshot.docs
        .map((doc) => withdrawalView(doc.id, doc.data()))
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))));
    },

    async listAllRequestsForAdmin({ limit = 50, cursor = null } = {}) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 100
        || (cursor != null && !validId(cursor))) {
        throw new TypeError("A valid withdrawal register page is required.");
      }
      let query = requestCollection.orderBy("createdAt", "desc");
      if (cursor) {
        const cursorSnapshot = await requestCollection.doc(cursor).get();
        if (!cursorSnapshot.exists) {
          throw fail("The withdrawal register cursor is no longer available.", "WITHDRAWAL_CURSOR_INVALID");
        }
        query = query.startAfter(cursorSnapshot);
      }
      const snapshot = await query.limit(limit + 1).get();
      const hasMore = snapshot.docs.length > limit;
      const pageDocs = hasMore ? snapshot.docs.slice(0, limit) : snapshot.docs;
      const owners = [...new Set(pageDocs
        .map((document) => document.data()?.ownerUid)
        .filter(validOwner)
        .map((ownerUid) => ownerUid.trim()))];
      const reservationResults = await Promise.all(owners.map(async (ownerUid) => [
        ownerUid,
        await readOwnerReservationIntegrity(db, ownerUid),
      ]));
      const reservationByOwner = new Map(reservationResults);

      const withdrawals = await Promise.all(pageDocs.map(async (document) => {
        const data = document.data();
        const ledgerIntegrity = await readWithdrawalLedgerIntegrity(db, document.id, data);
        const reservationIntegrity = reservationByOwner.get(data?.ownerUid?.trim?.()) || "invalid_request_record";
        return adminWithdrawalView(document.id, data, now(), ledgerIntegrity, reservationIntegrity);
      }));
      return Object.freeze({
        withdrawals: Object.freeze(withdrawals),
        nextCursor: hasMore && pageDocs.length ? pageDocs[pageDocs.length - 1].id : null,
      });
    },

    async claimOwnerApproval({ requestId, operatorUid }) {
      if (!validId(requestId) || !validOwner(operatorUid)) {
        throw new TypeError("A valid owner approval request is required.");
      }
      const ref = requestCollection.doc(requestId);
      const eventId = randomUUID();
      const auditRef = db.collection("adminAuditOutbox").doc(eventId);
      const occurredAtMs = now();
      const occurredAt = new Date(occurredAtMs).toISOString();
      return db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        if (!snapshot.exists) throw fail("Withdrawal request was not found.", "WITHDRAWAL_NOT_FOUND");
        const current = snapshot.data();
        if (current.status !== "reserved" || current.ownerApprovalRequired !== true) {
          throw fail("This withdrawal is not awaiting owner approval.", "WITHDRAWAL_OWNER_APPROVAL_NOT_REQUIRED");
        }
        const claimedAt = current.ownerApprovalProcessingAt;
        const claimedAtMs = timestampMillis(claimedAt);
        if (current.ownerApprovalStatus === "approved") {
          if (!Number.isFinite(claimedAtMs)) {
            throw fail("This withdrawal has already been approved.", "WITHDRAWAL_OWNER_APPROVAL_NOT_REQUIRED");
          }
          if (occurredAtMs - claimedAtMs < 120_000) {
            throw fail("This withdrawal approval is already being processed.", "WITHDRAWAL_OWNER_APPROVAL_IN_PROGRESS");
          }
        }
        if (!["pending_owner", "approved"].includes(current.ownerApprovalStatus)) {
          throw fail("This withdrawal is not awaiting owner approval.", "WITHDRAWAL_OWNER_APPROVAL_NOT_REQUIRED");
        }
        const recovered = current.ownerApprovalStatus === "approved";
        const updated = {
          ...current,
          id: requestId,
          ownerApprovalStatus: "approved",
          ownerApprovedBy: operatorUid.trim(),
          ownerApprovedAt: current.ownerApprovedAt || occurredAt,
          ownerApprovalProcessingAt: new Date(occurredAtMs),
        };
        transaction.update(ref, {
          ownerApprovalStatus: "approved",
          ownerApprovedBy: operatorUid.trim(),
          ownerApprovedAt: updated.ownerApprovedAt,
          ownerApprovalProcessingAt: updated.ownerApprovalProcessingAt,
          updatedAt: serverTimestamp(),
        });
        transaction.create(auditRef, createAdminAuditOutboxEvent({
          eventId,
          action: recovered ? "withdrawal_owner_approval_recovered" : "withdrawal_owner_approval_started",
          actorUid: operatorUid.trim(),
          resourceType: "withdrawalRequests",
          resourceId: requestId,
          changedFields: [
            "ownerApprovalProcessingAt",
            "ownerApprovalStatus",
            "ownerApprovedAt",
            "ownerApprovedBy",
          ],
          method: "POST",
          occurredAt,
        }));
        return Object.freeze({ ...updated, ownerApprovalRecovered: recovered });
      });
    },

    async completeOwnerApproval({ requestId, operatorUid }) {
      if (!validId(requestId) || !validOwner(operatorUid)) {
        throw new TypeError("A valid owner approval completion is required.");
      }
      const ref = requestCollection.doc(requestId);
      const eventId = randomUUID();
      const auditRef = db.collection("adminAuditOutbox").doc(eventId);
      const occurredAtMs = now();
      const occurredAt = new Date(occurredAtMs).toISOString();
      return db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        if (!snapshot.exists) throw fail("Withdrawal request was not found.", "WITHDRAWAL_NOT_FOUND");
        const current = snapshot.data();
        if (current.ownerApprovalStatus !== "approved" || current.ownerApprovedBy !== operatorUid.trim()) {
          throw fail("Owner approval state changed. Refresh the withdrawal register.", "WITHDRAWAL_OWNER_APPROVAL_STATE_CHANGED");
        }
        transaction.update(ref, {
          ownerApprovalProcessingAt: null,
          ownerApprovalCompletedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        transaction.create(auditRef, createAdminAuditOutboxEvent({
          eventId,
          action: "withdrawal_owner_approval_completed",
          actorUid: operatorUid.trim(),
          resourceType: "withdrawalRequests",
          resourceId: requestId,
          changedFields: ["ownerApprovalCompletedAt", "ownerApprovalProcessingAt"],
          method: "POST",
          occurredAt,
        }));
        return Object.freeze({ status: "approved" });
      });
    },

    async releaseOwnerApproval({ requestId, operatorUid }) {
      if (!validId(requestId) || !validOwner(operatorUid)) {
        throw new TypeError("A valid owner approval release is required.");
      }
      const ref = requestCollection.doc(requestId);
      const eventId = randomUUID();
      const auditRef = db.collection("adminAuditOutbox").doc(eventId);
      const occurredAtMs = now();
      const occurredAt = new Date(occurredAtMs).toISOString();
      return db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        if (!snapshot.exists) return Object.freeze({ released: false });
        const current = snapshot.data();
        if (current.ownerApprovalStatus !== "approved" || current.ownerApprovedBy !== operatorUid.trim()
          || current.status !== "reserved") return Object.freeze({ released: false });
        transaction.update(ref, {
          ownerApprovalStatus: "pending_owner",
          ownerApprovedBy: null,
          ownerApprovedAt: null,
          ownerApprovalProcessingAt: null,
          updatedAt: serverTimestamp(),
        });
        transaction.create(auditRef, createAdminAuditOutboxEvent({
          eventId,
          action: "withdrawal_owner_approval_released",
          actorUid: operatorUid.trim(),
          resourceType: "withdrawalRequests",
          resourceId: requestId,
          changedFields: [
            "ownerApprovalProcessingAt",
            "ownerApprovalStatus",
            "ownerApprovedAt",
            "ownerApprovedBy",
          ],
          method: "POST",
          occurredAt,
          severity: "warning",
        }));
        return Object.freeze({ released: true });
      });
    },

    async listOtpPendingRequests(limit = 50) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
        throw new TypeError("A valid transfer approval page size is required.");
      }
      const snapshot = await requestCollection
        .where("status", "==", "pending")
        .where("providerStatus", "in", ["otp", "unknown", "otp_processing"])
        .limit(limit)
        .get();
      return Object.freeze(snapshot.docs
        .map((doc) => ({ id: doc.id, ...doc.data() }))
        .filter((request) => {
          if (!validTransferCode(request.providerTransferCode)) return false;
          if (["otp", "unknown"].includes(request.providerStatus)) return true;
          if (request.providerStatus !== "otp_processing") return false;
          const claimedAt = request.otpFinalizationClaimedAt;
          const claimedAtMs = claimedAt instanceof Date ? claimedAt.getTime()
            : typeof claimedAt?.toMillis === "function" ? claimedAt.toMillis()
              : typeof claimedAt === "string" ? Date.parse(claimedAt) : NaN;
          // Invalid lease metadata remains visible for owner-only review.
          return !Number.isFinite(claimedAtMs) || now() - claimedAtMs >= 120_000;
        })
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))));
    },

    async getRequestForAdmin(requestId) {
      if (!validId(requestId)) throw new TypeError("A valid withdrawal request is required.");
      const snapshot = await requestCollection.doc(requestId).get();
      if (!snapshot.exists) return null;
      return Object.freeze({ id: snapshot.id, ...snapshot.data() });
    },

    async beginOtpResendAttempt({ requestId, operatorUid }) {
      if (!validId(requestId) || !validOwner(operatorUid)) {
        throw new TypeError("A valid OTP resend request and authenticated operator are required.");
      }
      const normalizedOperator = operatorUid.trim();
      const attemptId = randomUUID();
      const startedAtMs = now();
      if (!Number.isSafeInteger(startedAtMs) || startedAtMs < 0) {
        throw new TypeError("The OTP resend clock must return a valid millisecond timestamp.");
      }
      const startedAt = new Date(startedAtMs);
      const requestRef = requestCollection.doc(requestId);
      const attemptRef = db.collection("paystackTransferAttempts").doc(attemptId);

      return db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(requestRef);
        if (!snapshot.exists) throw fail("Withdrawal request was not found.", "WITHDRAWAL_NOT_FOUND");
        const current = snapshot.data() || {};
        if (current.status !== "pending" || current.providerStatus !== "otp"
          || !validTransferCode(current.providerTransferCode)) {
          throw fail("This transfer is not awaiting Paystack OTP approval.", "WITHDRAWAL_OTP_NOT_PENDING");
        }
        if (current.otpResendAttemptId) {
          throw fail(
            "A previous OTP resend is still being reconciled. Verify the same transfer before trying again.",
            "OTP_RESEND_IN_PROGRESS",
          );
        }
        if (current.otpResendOutcomeUnknown === true) {
          throw fail(
            "The previous OTP resend outcome is unknown. Further resend requests are blocked to avoid duplicate notifications. Use an OTP already received or request manual review.",
            "TRANSFER_OTP_RESEND_RECONCILIATION_REQUIRED",
          );
        }
        if (current.otpResendOutcomeUnknown != null && typeof current.otpResendOutcomeUnknown !== "boolean") {
          throw fail(
            "The stored OTP resend outcome requires manual review.",
            "OTP_RESEND_OUTCOME_STATE_INVALID",
          );
        }

        const resendWindowStartedAtMs = timestampMillis(current.otpResendWindowStartedAt);
        let nextWindowStartedAt = startedAt;
        let nextWindowCount = 1;
        if (current.otpResendWindowStartedAt != null) {
          if (!Number.isFinite(resendWindowStartedAtMs) || resendWindowStartedAtMs > startedAtMs
            || !Number.isSafeInteger(current.otpResendWindowCount)
            || current.otpResendWindowCount < 1 || current.otpResendWindowCount > 2) {
            throw fail("The stored OTP resend rate-limit state requires review.", "OTP_RESEND_RATE_LIMIT_STATE_INVALID");
          }
          if (startedAtMs - resendWindowStartedAtMs < 600_000) {
            if (current.otpResendWindowCount >= 2) {
              throw fail("The OTP resend limit has been reached. Wait before requesting another code.",
                "TRANSFER_OTP_RESEND_RATE_LIMITED");
            }
            nextWindowStartedAt = current.otpResendWindowStartedAt;
            nextWindowCount = current.otpResendWindowCount + 1;
          }
        } else if (current.otpResendWindowCount != null) {
          throw fail("The stored OTP resend rate-limit state requires review.", "OTP_RESEND_RATE_LIMIT_STATE_INVALID");
        }

        const attempt = {
          schemaVersion: 1,
          attemptId,
          requestId,
          actorUid: normalizedOperator,
          operation: "otp_resend",
          status: "started",
          startedAt,
        };
        transaction.create(attemptRef, attempt);
        transaction.update(requestRef, {
          otpResendAttemptId: attemptId,
          otpResendAttemptStartedAt: startedAt,
          otpResendAttemptOperatorUid: normalizedOperator,
          otpResendWindowStartedAt: nextWindowStartedAt,
          otpResendWindowCount: nextWindowCount,
          updatedAt: serverTimestamp(),
        });
        return Object.freeze({
          attemptId,
          request: Object.freeze({ id: requestId, ...current }),
        });
      });
    },

    async completeOtpResendAttempt({ requestId, operatorUid, attemptId, outcome }) {
      if (!validId(requestId) || !validOwner(operatorUid) || !validUuid(attemptId)
        || !OTP_RESEND_OUTCOMES.has(outcome)) {
        throw new TypeError("A valid OTP resend result receipt is required.");
      }
      const normalizedOperator = operatorUid.trim();
      const requestRef = requestCollection.doc(requestId);
      const attemptRef = db.collection("paystackTransferAttempts").doc(attemptId);
      const receiptRef = db.collection("paystackTransferAttemptResults").doc(attemptId);
      const completedAtMs = now();
      if (!Number.isSafeInteger(completedAtMs) || completedAtMs < 0) {
        throw new TypeError("The OTP resend clock must return a valid millisecond timestamp.");
      }
      const completedAt = new Date(completedAtMs);

      return db.runTransaction(async (transaction) => {
        const [requestSnapshot, attemptSnapshot, receiptSnapshot] = await Promise.all([
          transaction.get(requestRef),
          transaction.get(attemptRef),
          transaction.get(receiptRef),
        ]);
        if (!attemptSnapshot.exists) {
          throw fail("The OTP resend attempt could not be verified.", "OTP_RESEND_ATTEMPT_NOT_FOUND");
        }
        const attempt = attemptSnapshot.data() || {};
        const attemptKeys = Object.keys(attempt).sort();
        const expectedAttemptKeys = [
          "actorUid", "attemptId", "operation", "requestId", "schemaVersion", "startedAt", "status",
        ];
        if (JSON.stringify(attemptKeys) !== JSON.stringify(expectedAttemptKeys)
          || attempt.schemaVersion !== 1 || attempt.attemptId !== attemptId
          || attempt.requestId !== requestId || attempt.actorUid !== normalizedOperator
          || attempt.operation !== "otp_resend" || attempt.status !== "started"
          || !Number.isFinite(timestampMillis(attempt.startedAt))) {
          throw fail("The OTP resend attempt does not match this request and operator.", "OTP_RESEND_ATTEMPT_CONFLICT");
        }

        const receipt = {
          schemaVersion: 1,
          attemptId,
          requestId,
          actorUid: normalizedOperator,
          operation: "otp_resend",
          outcome,
          completedAt,
        };
        if (receiptSnapshot.exists) {
          const existing = receiptSnapshot.data() || {};
          const receiptKeys = Object.keys(existing).sort();
          const expectedReceiptKeys = [
            "actorUid", "attemptId", "completedAt", "operation", "outcome", "requestId", "schemaVersion",
          ];
          if (JSON.stringify(receiptKeys) !== JSON.stringify(expectedReceiptKeys)
            || existing.schemaVersion !== 1 || existing.attemptId !== attemptId
            || existing.requestId !== requestId || existing.actorUid !== normalizedOperator
            || existing.operation !== "otp_resend" || !OTP_RESEND_OUTCOMES.has(existing.outcome)
            || !Number.isFinite(timestampMillis(existing.completedAt)) || existing.outcome !== outcome) {
            throw fail("The OTP resend result conflicts with its existing receipt.", "OTP_RESEND_RECEIPT_CONFLICT");
          }
        } else {
          transaction.create(receiptRef, receipt);
        }

        let released = false;
        if (requestSnapshot.exists) {
          const currentRequest = requestSnapshot.data() || {};
          const updates = { updatedAt: serverTimestamp() };
          if (outcome === "provider_outcome_unknown") {
            updates.otpResendOutcomeUnknown = true;
          }
          if (currentRequest.otpResendAttemptId === attemptId) {
            updates.otpResendAttemptId = null;
            updates.otpResendAttemptStartedAt = null;
            updates.otpResendAttemptOperatorUid = null;
            released = true;
          }
          transaction.update(requestRef, updates);
        }
        return Object.freeze({ recorded: true, duplicate: receiptSnapshot.exists, released });
      });
    },

    async recoverOtpResendAttempt({ requestId, attemptId }) {
      if (!validId(requestId) || !validUuid(attemptId)) {
        throw new TypeError("A valid stale OTP resend attempt is required.");
      }
      const requestRef = requestCollection.doc(requestId);
      const attemptRef = db.collection("paystackTransferAttempts").doc(attemptId);
      const receiptRef = db.collection("paystackTransferAttemptResults").doc(attemptId);
      const recoveredAtMs = now();
      if (!Number.isSafeInteger(recoveredAtMs) || recoveredAtMs < 0) {
        throw new TypeError("The OTP resend clock must return a valid millisecond timestamp.");
      }
      const recoveredAt = new Date(recoveredAtMs);

      return db.runTransaction(async (transaction) => {
        const [requestSnapshot, attemptSnapshot, receiptSnapshot] = await Promise.all([
          transaction.get(requestRef),
          transaction.get(attemptRef),
          transaction.get(receiptRef),
        ]);
        if (!requestSnapshot.exists || requestSnapshot.data()?.otpResendAttemptId !== attemptId) {
          return Object.freeze({ recovered: false });
        }
        if (!attemptSnapshot.exists) {
          throw fail("The interrupted OTP resend attempt is missing its durable intent.", "OTP_RESEND_ATTEMPT_CONFLICT");
        }
        const current = requestSnapshot.data() || {};
        const attempt = attemptSnapshot.data() || {};
        const attemptKeys = Object.keys(attempt).sort();
        const expectedAttemptKeys = [
          "actorUid", "attemptId", "operation", "requestId", "schemaVersion", "startedAt", "status",
        ];
        const startedAtMs = timestampMillis(current.otpResendAttemptStartedAt);
        if (JSON.stringify(attemptKeys) !== JSON.stringify(expectedAttemptKeys)
          || attempt.schemaVersion !== 1 || attempt.attemptId !== attemptId
          || attempt.requestId !== requestId || attempt.operation !== "otp_resend"
          || attempt.status !== "started" || attempt.actorUid !== current.otpResendAttemptOperatorUid
          || !Number.isFinite(startedAtMs) || recoveredAtMs - startedAtMs < OTP_RESEND_LEASE_MS) {
          throw fail(
            "The interrupted OTP resend is not ready for recovery. Verify the same transfer before retrying.",
            "OTP_RESEND_IN_PROGRESS",
          );
        }

        let recoveredOutcome = "provider_outcome_unknown";
        if (!receiptSnapshot.exists) {
          transaction.create(receiptRef, {
            schemaVersion: 1,
            attemptId,
            requestId,
            actorUid: attempt.actorUid,
            operation: "otp_resend",
            outcome: recoveredOutcome,
            completedAt: recoveredAt,
          });
        } else {
          const receipt = receiptSnapshot.data() || {};
          const receiptKeys = Object.keys(receipt).sort();
          const expectedReceiptKeys = [
            "actorUid", "attemptId", "completedAt", "operation", "outcome", "requestId", "schemaVersion",
          ];
          if (JSON.stringify(receiptKeys) !== JSON.stringify(expectedReceiptKeys)
            || receipt.schemaVersion !== 1 || receipt.attemptId !== attemptId
            || receipt.requestId !== requestId || receipt.actorUid !== attempt.actorUid
            || receipt.operation !== "otp_resend" || !OTP_RESEND_OUTCOMES.has(receipt.outcome)
            || !Number.isFinite(timestampMillis(receipt.completedAt))) {
            throw fail("The interrupted OTP resend has an invalid result receipt.", "OTP_RESEND_RECEIPT_CONFLICT");
          }
          recoveredOutcome = receipt.outcome;
        }

        transaction.update(requestRef, {
          ...(recoveredOutcome === "provider_outcome_unknown" ? { otpResendOutcomeUnknown: true } : {}),
          otpResendAttemptId: null,
          otpResendAttemptStartedAt: null,
          otpResendAttemptOperatorUid: null,
          updatedAt: serverTimestamp(),
        });
        return Object.freeze({ recovered: true, outcome: recoveredOutcome });
      });
    },

    async claimOtpFinalization({ requestId, operatorUid }) {
      if (!validId(requestId) || !validOwner(operatorUid)) {
        throw new TypeError("A valid transfer approval request is required.");
      }
      const ref = requestCollection.doc(requestId);
      const eventId = randomUUID();
      const auditRef = db.collection("adminAuditOutbox").doc(eventId);
      const occurredAt = new Date(now()).toISOString();
      return db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        if (!snapshot.exists) {
          throw fail("Withdrawal request was not found.", "WITHDRAWAL_NOT_FOUND");
        }
        const current = snapshot.data();
        if (current.otpResendAttemptId) {
          throw fail("An OTP resend is still being reconciled. Verify the same transfer before approving it.",
            "OTP_RESEND_IN_PROGRESS");
        }
        if (current.status !== "pending"
          || !["otp", "otp_processing"].includes(current.providerStatus)
          || !validTransferCode(current.providerTransferCode)) {
          throw fail("This transfer is not awaiting Paystack OTP approval.", "WITHDRAWAL_OTP_NOT_PENDING");
        }
        const claimedAt = current.otpFinalizationClaimedAt;
        const claimedAtMs = claimedAt instanceof Date ? claimedAt.getTime()
          : typeof claimedAt?.toMillis === "function" ? claimedAt.toMillis()
            : typeof claimedAt === "string" ? Date.parse(claimedAt) : NaN;
        if (current.providerStatus === "otp_processing") {
          if (!Number.isFinite(claimedAtMs)) {
            throw fail(
              "The existing OTP approval claim has invalid lease data. Verify the transfer status before approving it.",
              "OTP_APPROVAL_CLAIM_STATE_INVALID",
            );
          }
          if (now() - claimedAtMs < 120_000) {
            throw fail("Another approval attempt is already being processed.", "OTP_APPROVAL_IN_PROGRESS");
          }
          throw fail(
            "The previous OTP approval lease expired. Verify the existing transfer status before submitting another OTP.",
            "OTP_APPROVAL_RECONCILIATION_REQUIRED",
          );
        }
        const currentTimeMs = now();
        if (!Number.isSafeInteger(currentTimeMs) || currentTimeMs < 0) {
          throw new TypeError("The OTP finalization clock must return a valid millisecond timestamp.");
        }
        let nextWindowStartedAt = new Date(currentTimeMs);
        let nextWindowCount = 1;
        const hasWindowStart = current.transferFinalizationWindowStartedAt != null;
        const hasWindowCount = current.transferFinalizationWindowCount != null;
        if (hasWindowStart !== hasWindowCount) {
          throw fail(
            "The stored OTP finalization rate-limit state requires manual review.",
            "OTP_FINALIZATION_RATE_LIMIT_STATE_INVALID",
          );
        }
        if (hasWindowStart) {
          const windowStartedAtMs = timestampMillis(current.transferFinalizationWindowStartedAt);
          if (!Number.isFinite(windowStartedAtMs) || windowStartedAtMs > currentTimeMs
            || !Number.isSafeInteger(current.transferFinalizationWindowCount)
            || current.transferFinalizationWindowCount < 1 || current.transferFinalizationWindowCount > 5) {
            throw fail(
              "The stored OTP finalization rate-limit state requires manual review.",
              "OTP_FINALIZATION_RATE_LIMIT_STATE_INVALID",
            );
          }
          if (currentTimeMs - windowStartedAtMs < 600_000) {
            if (current.transferFinalizationWindowCount >= 5) {
              throw fail(
                "Too many OTP finalization attempts. Wait before requesting another approval.",
                "TRANSFER_OTP_RATE_LIMITED",
              );
            }
            nextWindowStartedAt = current.transferFinalizationWindowStartedAt;
            nextWindowCount = current.transferFinalizationWindowCount + 1;
          }
        }

        const claimId = randomUUID();
        const claimed = {
          ...current,
          id: requestId,
          providerStatus: "otp_processing",
          otpFinalizationClaimId: claimId,
          otpFinalizationClaimedAt: new Date(currentTimeMs),
          otpFinalizationOperatorUid: operatorUid.trim(),
          transferFinalizationWindowStartedAt: nextWindowStartedAt,
          transferFinalizationWindowCount: nextWindowCount,
        };
        transaction.update(ref, {
          providerStatus: "otp_processing",
          otpFinalizationClaimId: claimId,
          otpFinalizationClaimedAt: claimed.otpFinalizationClaimedAt,
          otpFinalizationOperatorUid: claimed.otpFinalizationOperatorUid,
          transferFinalizationWindowStartedAt: nextWindowStartedAt,
          transferFinalizationWindowCount: nextWindowCount,
          updatedAt: serverTimestamp(),
        });
        transaction.create(auditRef, createAdminAuditOutboxEvent({
          eventId,
          action: "withdrawal_otp_finalization_claimed",
          actorUid: operatorUid.trim(),
          resourceType: "withdrawalRequests",
          resourceId: requestId,
          changedFields: [
            "providerStatus", "transferFinalizationWindowCount",
            "transferFinalizationWindowStartedAt", "updatedAt",
          ],
          method: "POST",
          occurredAt,
          severity: "info",
        }));
        return Object.freeze(claimed);
      });
    },

    async releaseOtpFinalization({ ownerUid, requestId, claimId, restoreOtp = true }) {
      if (!validOwner(ownerUid) || !validId(requestId) || !validUuid(claimId)
        || typeof restoreOtp !== "boolean") {
        throw new TypeError("A valid transfer approval release is required.");
      }
      const ref = requestCollection.doc(requestId);
      const eventId = randomUUID();
      const auditRef = db.collection("adminAuditOutbox").doc(eventId);
      const occurredAt = new Date(now()).toISOString();
      return db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        if (!snapshot.exists || snapshot.data()?.ownerUid !== ownerUid.trim()) {
          return Object.freeze({ released: false });
        }
        const current = snapshot.data();
        // A delayed request may release only its original claim, never a newer
        // claim recovered by another operator.
        if (current.otpFinalizationClaimId !== claimId
          || current.status !== "pending" || current.providerStatus !== "otp_processing") {
          return Object.freeze({ released: false });
        }
        transaction.update(ref, {
          providerStatus: restoreOtp ? "otp" : "unknown",
          otpFinalizationClaimId: null,
          otpFinalizationClaimedAt: null,
          otpFinalizationOperatorUid: null,
          updatedAt: serverTimestamp(),
        });
        const operatorUid = validOwner(current.otpFinalizationOperatorUid)
          ? current.otpFinalizationOperatorUid.trim() : null;
        const auditEvent = operatorUid
          ? createAdminAuditOutboxEvent({
            eventId, action: "withdrawal_otp_finalization_released",
            actorUid: operatorUid, resourceType: "withdrawalRequests",
            resourceId: requestId, changedFields: ["providerStatus", "updatedAt"],
            method: "POST", occurredAt, severity: "warning",
          })
          : createWithdrawalServiceAuditOutboxEvent({
            eventId, action: "withdrawal_otp_finalization_released",
            resourceId: requestId, changedFields: ["providerStatus", "updatedAt"],
            occurredAt, severity: "warning",
          });
        transaction.create(auditRef, auditEvent);
        return Object.freeze({ released: true });
      });
    },

    async markPending({
      ownerUid, requestId, providerStatus, transferCode,
      verificationReason = null, providerReportedAmountMinor = null,
    }) {
      if (!validOwner(ownerUid) || !validId(requestId)
        || (verificationReason !== null && !PROVIDER_VERIFICATION_REASONS.has(verificationReason))
        || (providerReportedAmountMinor !== null
          && (!Number.isSafeInteger(providerReportedAmountMinor) || providerReportedAmountMinor < 0))) {
        throw new TypeError("A valid withdrawal request and provider verification summary are required.");
      }
      const ref = requestCollection.doc(requestId);
      const eventId = randomUUID();
      const auditRef = db.collection("adminAuditOutbox").doc(eventId);
      const occurredAt = new Date(now()).toISOString();
      return db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        if (!snapshot.exists || snapshot.data()?.ownerUid !== ownerUid.trim()) {
          throw fail("Withdrawal request was not found.", "WITHDRAWAL_NOT_FOUND");
        }
        const current = snapshot.data();
        if (current.status === "successful" || ["failed", "reversed"].includes(current.status)) {
          return Object.freeze({ status: current.status });
        }
        if (current.providerStatus === "otp_processing") {
          const claimStartedAtMs = timestampMillis(current.otpFinalizationClaimedAt);
          const currentTimeMs = now();
          if (!validUuid(current.otpFinalizationClaimId)
            || !Number.isSafeInteger(currentTimeMs) || !Number.isFinite(claimStartedAtMs)
            || claimStartedAtMs > currentTimeMs) {
            throw fail(
              "The existing OTP approval claim has invalid lease data. Keep the request on hold for manual review.",
              "OTP_APPROVAL_CLAIM_STATE_INVALID",
            );
          }
          if (currentTimeMs - claimStartedAtMs < 120_000) {
            // A webhook or separate status read must not clear an active
            // finalization claim while its provider command may still be running.
            return Object.freeze({ status: "pending", claimPreserved: true });
          }
        }
        const safeStatus = ["pending", "otp", "success", "unknown"].includes(providerStatus)
          ? providerStatus : "unknown";
        const meaningfulTransition = current.status !== "pending"
          || current.providerStatus !== safeStatus
          || current.providerVerificationReason !== verificationReason;
        transaction.update(ref, {
          status: "pending",
          providerStatus: safeStatus,
          providerVerificationReason: verificationReason,
          providerReportedAmountMinor,
          ...(validTransferCode(transferCode) ? { providerTransferCode: transferCode } : {}),
          otpFinalizationClaimId: null,
          otpFinalizationClaimedAt: null,
          otpFinalizationOperatorUid: null,
          updatedAt: serverTimestamp(),
        });
        if (meaningfulTransition) {
          transaction.create(auditRef, createWithdrawalServiceAuditOutboxEvent({
            eventId, action: "withdrawal_marked_pending",
            resourceId: requestId,
            changedFields: ["providerStatus", "providerVerificationReason", "status"],
            occurredAt, severity: "warning",
          }));
        }
        return Object.freeze({ status: "pending" });
      });
    },

    async settleSuccess({
      ownerUid, requestId, providerVerified, providerDomain, verifiedReference,
      verifiedAmountMinor, verifiedCurrency, verifiedRecipientCode, transferCode,
    }) {
      if (!validOwner(ownerUid) || !validId(requestId) || providerVerified !== true
        || providerDomain !== "test" || typeof verifiedReference !== "string"
        || (transferCode != null && !validTransferCode(transferCode))) {
        throw fail("A verified Paystack Test Mode transfer is required.", "WITHDRAWAL_PROVIDER_VERIFICATION_REQUIRED");
      }
      const normalizedOwner = ownerUid.trim();
      const requestRef = requestCollection.doc(requestId);
      const requestBefore = await requestRef.get();
      if (!requestBefore.exists || requestBefore.data()?.ownerUid !== normalizedOwner) {
        throw fail("Withdrawal request was not found.", "WITHDRAWAL_NOT_FOUND");
      }
      const initial = requestBefore.data();
      if (verifiedReference !== initial.reference || verifiedAmountMinor !== initial.transferAmountMinor
        || verifiedCurrency !== "NGN" || verifiedRecipientCode !== initial.recipientCode) {
        throw fail("The provider transfer does not match this withdrawal.", "WITHDRAWAL_PROVIDER_MISMATCH");
      }
      const idempotencyKey = "withdrawal:" + requestId;
      const ledgerId = buildLedgerDocumentId(normalizedOwner, idempotencyKey);
      const ledgerRef = db.collection("walletLedger").doc(ledgerId);
      const balanceRef = db.collection("walletAccounts")
        .doc(buildWalletBalanceDocumentId(normalizedOwner, "spend", "NGN"));
      const migrationRef = db.collection("walletBalanceMigrations")
        .doc(buildWalletBalanceMigrationDocumentId(normalizedOwner));
      const entries = [
        {
          accountKind: "wallet", accountId: "spend_NGN", ownerUid: normalizedOwner,
          walletType: "spend", currency: "NGN", direction: "debit", amountMinor: initial.amountMinor,
        },
        {
          accountKind: "system", systemAccount: "withdrawal_clearing",
          currency: "NGN", direction: "credit", amountMinor: initial.transferAmountMinor,
        },
        ...(initial.feeMinor > 0 ? [{
          accountKind: "system", systemAccount: "withdrawal_fee_revenue",
          currency: "NGN", direction: "credit", amountMinor: initial.feeMinor,
        }] : []),
      ];
      const ledgerRecord = createLedgerTransaction({
        ownerUid: normalizedOwner, transactionType: "wallet_withdrawal", idempotencyKey,
        currency: "NGN", createdAt: initial.createdAt, entries,
      });
      const fingerprint = hash(JSON.stringify(ledgerRecord));
      const auditEventId = randomUUID();
      const auditRef = db.collection("adminAuditOutbox").doc(auditEventId);
      const auditOccurredAt = new Date(now()).toISOString();

      return db.runTransaction(async (transaction) => {
        const [requestSnapshot, ledgerSnapshot, migrationSnapshot, balanceSnapshot] = await Promise.all([
          transaction.get(requestRef),
          transaction.get(ledgerRef),
          transaction.get(migrationRef),
          transaction.get(balanceRef),
        ]);
        if (!requestSnapshot.exists || requestSnapshot.data()?.ownerUid !== normalizedOwner) {
          throw fail("Withdrawal request was not found.", "WITHDRAWAL_NOT_FOUND");
        }
        const current = requestSnapshot.data();
        if (current.reference !== verifiedReference || current.amountMinor !== initial.amountMinor
          || current.feeMinor !== initial.feeMinor || current.transferAmountMinor !== initial.transferAmountMinor
          || current.recipientCode !== initial.recipientCode) {
          throw fail("The withdrawal changed during provider verification.", "WITHDRAWAL_PROVIDER_MISMATCH");
        }
        if (current.status === "successful") {
          if (!ledgerSnapshot.exists || ledgerSnapshot.data()?.fingerprint !== fingerprint
            || current.ledgerId !== ledgerId) {
            throw fail("The withdrawal ledger is inconsistent.", "WITHDRAWAL_LEDGER_CONFLICT");
          }
          return Object.freeze({ status: "already_settled", request: withdrawalView(requestId, current), ledgerId });
        }
        if (!["reserved", "pending"].includes(current.status)) {
          throw fail("This withdrawal cannot be settled from its current state.", "WITHDRAWAL_STATE_CONFLICT");
        }
        if (!migrationSnapshot.exists || migrationSnapshot.data()?.status !== "complete"
          || migrationSnapshot.data()?.version !== 1 || !balanceSnapshot.exists || ledgerSnapshot.exists) {
          throw fail("Wallet settlement records are unavailable or inconsistent.", "WITHDRAWAL_LEDGER_CONFLICT");
        }
        const wallet = balanceParts(balanceSnapshot.data(), normalizedOwner);
        if (wallet.reservedMinor < current.amountMinor || wallet.balanceMinor < current.amountMinor) {
          throw fail("The withdrawal reservation is inconsistent.", "WITHDRAWAL_RESERVATION_CONFLICT");
        }
        const nextBalanceMinor = wallet.balanceMinor - current.amountMinor;
        const nextReservedMinor = wallet.reservedMinor - current.amountMinor;
        transaction.create(ledgerRef, {
          ownerUid: normalizedOwner, idempotencyKey, fingerprint,
          transaction: ledgerRecord, postedAt: serverTimestamp(),
        });
        transaction.update(balanceRef, {
          balanceMinor: nextBalanceMinor, reservedMinor: nextReservedMinor, updatedAt: serverTimestamp(),
        });
        transaction.update(requestRef, {
          status: "successful", providerStatus: "success",
          providerVerificationReason: null,
          providerReportedAmountMinor: null,
          providerTransferCode: validTransferCode(transferCode) ? transferCode : current.providerTransferCode || null,
          otpFinalizationClaimId: null,
          otpFinalizationClaimedAt: null,
          otpFinalizationOperatorUid: null,
          ledgerId, settledAt: serverTimestamp(), updatedAt: serverTimestamp(),
        });
        transaction.create(auditRef, createWithdrawalServiceAuditOutboxEvent({
          eventId: auditEventId,
          action: "withdrawal_settled",
          resourceId: requestId,
          changedFields: ["ledgerId", "providerStatus", "settledAt", "status"],
          occurredAt: auditOccurredAt,
        }));
        return Object.freeze({
          status: "settled",
          request: withdrawalView(requestId, {
            ...current, status: "successful", providerStatus: "success", ledgerId,
          }),
          ledgerId,
        });
      });
    },

    async releaseReservation({ ownerUid, requestId, providerStatus = "failed" }) {
      if (!validOwner(ownerUid) || !validId(requestId) || !["failed", "reversed"].includes(providerStatus)) {
        throw new TypeError("A valid failed withdrawal state is required.");
      }
      const normalizedOwner = ownerUid.trim();
      const requestRef = requestCollection.doc(requestId);
      const balanceRef = db.collection("walletAccounts")
        .doc(buildWalletBalanceDocumentId(normalizedOwner, "spend", "NGN"));
      const auditEventId = randomUUID();
      const auditRef = db.collection("adminAuditOutbox").doc(auditEventId);
      const auditOccurredAt = new Date(now()).toISOString();
      return db.runTransaction(async (transaction) => {
        const [requestSnapshot, balanceSnapshot] = await Promise.all([
          transaction.get(requestRef), transaction.get(balanceRef),
        ]);
        if (!requestSnapshot.exists || requestSnapshot.data()?.ownerUid !== normalizedOwner) {
          throw fail("Withdrawal request was not found.", "WITHDRAWAL_NOT_FOUND");
        }
        const current = requestSnapshot.data();
        if (["failed", "reversed"].includes(current.status)) {
          return Object.freeze({ status: current.status, request: withdrawalView(requestId, current) });
        }
        if (current.status === "successful") {
          throw fail("A completed transfer needs a separately verified reversal process.", "WITHDRAWAL_REVERSAL_REVIEW_REQUIRED");
        }
        if (!["reserved", "pending"].includes(current.status) || !balanceSnapshot.exists) {
          throw fail("The withdrawal reservation cannot be released.", "WITHDRAWAL_RESERVATION_CONFLICT");
        }
        const wallet = balanceParts(balanceSnapshot.data(), normalizedOwner);
        if (wallet.reservedMinor < current.amountMinor) {
          throw fail("The withdrawal reservation is inconsistent.", "WITHDRAWAL_RESERVATION_CONFLICT");
        }
        const updated = {
          status: providerStatus,
          providerStatus,
          providerVerificationReason: null,
          providerReportedAmountMinor: null,
          otpFinalizationClaimId: null,
          otpFinalizationClaimedAt: null,
          otpFinalizationOperatorUid: null,
          updatedAt: serverTimestamp(),
        };
        transaction.update(balanceRef, {
          reservedMinor: wallet.reservedMinor - current.amountMinor, updatedAt: serverTimestamp(),
        });
        transaction.update(requestRef, updated);
        transaction.create(auditRef, createWithdrawalServiceAuditOutboxEvent({
          eventId: auditEventId,
          action: providerStatus === "reversed"
            ? "withdrawal_pre_settlement_reversal_released"
            : "withdrawal_failed_reservation_released",
          resourceId: requestId,
          changedFields: ["providerStatus", "status"],
          occurredAt: auditOccurredAt,
          severity: "warning",
        }));
        return Object.freeze({
          status: providerStatus,
          request: withdrawalView(requestId, { ...current, ...updated }),
        });
      });
    },
  });
}

import { createHash } from "node:crypto";
import { createLedgerTransaction } from "./ledgerModel.js";
import {
  buildWalletBalanceDocumentId,
  buildWalletBalanceMigrationDocumentId,
} from "./walletBalanceIds.js";

const REQUIRED_COLLECTIONS = Object.freeze([
  "users",
  "walletLedger",
  "walletAccounts",
  "walletPayments",
  "walletFundingRequests",
  "withdrawalRequests",
  "walletBalanceMigrations",
]);

const WALLET_DEFINITIONS = Object.freeze([
  ["spend", "NGN"],
  ["savings", "NGN"],
  ["savings", "USD"],
  ["savings", "GBP"],
]);

const ACTIVE_WITHDRAWAL_STATUSES = new Set(["reserved", "pending"]);
const KNOWN_WITHDRAWAL_STATUSES = new Set(["reserved", "pending", "successful", "failed", "reversed"]);
const KNOWN_FUNDING_REQUEST_STATUSES = new Set(["initializing", "ready", "uncertain"]);
const KNOWN_REFUND_STATUSES = new Set(["pending", "processing", "needs_attention", "failed", "processed", "partially_refunded"]);
const NO_REFUND_STATUSES = new Set(["none", "not_applicable", "not_required"]);
const KNOWN_PAYMENT_STATUSES = new Set([
  "pending", "processing", "failed", "abandoned", "cancelled",
  "initialization_failed", "credited", "refunded", "partially_refunded",
]);
const LEGACY_WALLET_FIELD_NAMES = new Set([
  "wallet", "wallets", "walletbalance", "walletbalances",
  "balance", "balances", "balanceminor", "accountbalance", "availablebalance",
  "spendbalance", "savingsbalance", "spendbalanceminor", "savingsbalanceminor",
]);

const hash = (value) => createHash("sha256").update(value).digest("hex");
const ledgerDocumentId = (ownerUid, idempotencyKey) => hash(ownerUid.trim() + "\0" + idempotencyKey.trim());
const validOwner = (value) => typeof value === "string" && value.trim().length > 0 && value.length <= 128;
const validMinor = (value, allowZero = false) =>
  Number.isSafeInteger(value) && (allowZero ? value >= 0 : value > 0);

function mask(value) {
  return hash(value).slice(0, 12);
}

function canonicalJson(value) {
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  if (value && typeof value === "object") {
    const keys = Object.keys(value).sort();
    return "{" + keys.map((key) => JSON.stringify(key) + ":" + canonicalJson(value[key])).join(",") + "}";
  }
  return JSON.stringify(value);
}

function timestampIsValid(value) {
  if (typeof value === "string") return Number.isFinite(Date.parse(value));
  if (value instanceof Date) return Number.isFinite(value.getTime());
  if (value && typeof value.toDate === "function") {
    try {
      const date = value.toDate();
      return date instanceof Date && Number.isFinite(date.getTime());
    } catch {
      return false;
    }
  }
  if (value && typeof value.toMillis === "function") {
    try {
      return Number.isFinite(value.toMillis());
    } catch {
      return false;
    }
  }
  return false;
}

function addIssue(issues, code, severity, collection) {
  const issue = { code, severity };
  if (collection) issue.collection = collection;
  if (!issues.some((item) => item.code === code && item.collection === collection)) issues.push(issue);
}

function outcomeFor(issues) {
  if (issues.some((item) => item.severity === "VERIFICATION_UNAVAILABLE")) return "VERIFICATION_UNAVAILABLE";
  if (issues.some((item) => item.severity === "BLOCKED")) return "BLOCKED";
  if (issues.some((item) => item.severity === "MANUAL_REVIEW_REQUIRED")) return "MANUAL_REVIEW_REQUIRED";
  return "READY_FOR_MANUAL_REVIEW";
}

function rowsFor(collections, name) {
  const snapshot = collections?.[name];
  if (!snapshot || snapshot.complete !== true || !Array.isArray(snapshot.documents)) return null;
  return snapshot.documents;
}

function containsLegacyWalletField(value, depth = 0) {
  if (depth > 6 || value === null || typeof value !== "object") return false;
  if (Array.isArray(value)) {
    return value.some((item) => containsLegacyWalletField(item, depth + 1));
  }
  return Object.entries(value).some(([key, nested]) => {
    const normalizedKey = key.toLowerCase().replace(/[^a-z0-9]/g, "");
    return LEGACY_WALLET_FIELD_NAMES.has(normalizedKey)
      || containsLegacyWalletField(nested, depth + 1);
  });
}

function readRecord(row) {
  if (!row || typeof row !== "object" || typeof row.id !== "string" || !row.id
    || !row.data || typeof row.data !== "object" || Array.isArray(row.data)) return null;
  return row;
}

function walletKey(walletType, currency) {
  return walletType + ":" + currency;
}

function exactPaymentJournal(ledger, payment, ownerUid) {
  if (!ledger || ledger.ownerUid !== ownerUid
    || ledger.idempotencyKey !== "payment:" + payment.reference) return false;
  const transaction = ledger.transaction;
  if (!transaction || transaction.transactionType !== "wallet_funding"
    || transaction.ownerUid !== ownerUid || transaction.currency !== "NGN"
    || transaction.idempotencyKey !== "payment:" + payment.reference
    || transaction.createdAt !== payment.createdAt
    || !Array.isArray(transaction.entries) || transaction.entries.length !== 2) return false;

  const walletCredits = transaction.entries.filter((entry) =>
    entry.accountKind === "wallet" && entry.direction === "credit"
    && entry.ownerUid === ownerUid && entry.walletType === "spend" && entry.currency === "NGN"
    && entry.accountId === "spend_NGN" && entry.amountMinor === payment.amountMinor);
  const clearingDebits = transaction.entries.filter((entry) =>
    entry.accountKind === "system" && entry.direction === "debit"
    && entry.systemAccount === "payment_clearing" && entry.currency === "NGN"
    && entry.amountMinor === payment.amountMinor);
  return walletCredits.length === 1 && clearingDebits.length === 1;
}

function expectedWithdrawalTransaction(ownerUid, requestId, request) {
  const idempotencyKey = "withdrawal:" + requestId;
  return createLedgerTransaction({
    ownerUid,
    transactionType: "wallet_withdrawal",
    idempotencyKey,
    currency: "NGN",
    createdAt: request.createdAt,
    entries: [
      {
        accountKind: "wallet",
        accountId: "spend_NGN",
        ownerUid,
        walletType: "spend",
        currency: "NGN",
        direction: "debit",
        amountMinor: request.amountMinor,
      },
      {
        accountKind: "system",
        systemAccount: "withdrawal_clearing",
        currency: "NGN",
        direction: "credit",
        amountMinor: request.transferAmountMinor,
      },
      ...(request.feeMinor > 0 ? [{
        accountKind: "system",
        systemAccount: "withdrawal_fee_revenue",
        currency: "NGN",
        direction: "credit",
        amountMinor: request.feeMinor,
      }] : []),
    ],
  });
}

function ledgerMatchesExpected(ledger, expected, ownerUid, expectedId) {
  if (!ledger || ledger.id !== expectedId || ledger.ownerUid !== ownerUid
    || ledger.idempotencyKey !== expected.idempotencyKey
    || ledger.fingerprint !== hash(JSON.stringify(expected))
    || canonicalJson(ledger.transaction) !== canonicalJson(expected)
    || !timestampIsValid(ledger.postedAt)) return false;
  return true;
}


function inspectRefundState(payment, issues) {
  const hasRefundStatus = Object.hasOwn(payment, "refundStatus") && payment.refundStatus != null;
  const refundMetadataFields = [
    "refundAmountMinor", "refundReference", "refundCurrency", "refundDomain",
    "refundUpdatedAt", "refundProcessedAt",
  ];
  const hasRefundMetadata = refundMetadataFields.some((field) => Object.hasOwn(payment, field));
  const settlementRequired = payment.refundSettlementRequired;

  if (settlementRequired !== undefined && typeof settlementRequired !== "boolean") {
    addIssue(issues, "REFUND_SETTLEMENT_FLAG_INVALID", "BLOCKED", "walletPayments");
    return;
  }

  if (!hasRefundStatus) {
    if (settlementRequired === true || hasRefundMetadata
      || ["refunded", "partially_refunded"].includes(payment.status)) {
      addIssue(issues, "REFUND_METADATA_WITHOUT_STATUS", "BLOCKED", "walletPayments");
    }
    return;
  }

  if (typeof payment.refundStatus !== "string" || !payment.refundStatus.trim()) {
    addIssue(issues, "REFUND_STATUS_INVALID", "BLOCKED", "walletPayments");
    return;
  }

  const refundStatus = payment.refundStatus;
  if (NO_REFUND_STATUSES.has(refundStatus)) {
    if (settlementRequired === true) {
      addIssue(issues, "REFUND_SETTLEMENT_FLAG_WITHOUT_REFUND", "BLOCKED", "walletPayments");
    }
    if (["refunded", "partially_refunded"].includes(payment.status)) {
      addIssue(issues, "REFUND_STATUS_CONTRADICTS_PAYMENT_STATE", "BLOCKED", "walletPayments");
    }
    if (hasRefundMetadata) {
      addIssue(issues, "REFUND_METADATA_WITH_NO_REFUND_STATUS", "BLOCKED", "walletPayments");
    }
    return;
  }

  if (!KNOWN_REFUND_STATUSES.has(refundStatus)) {
    addIssue(issues, "REFUND_STATUS_UNKNOWN", "MANUAL_REVIEW_REQUIRED", "walletPayments");
    return;
  }

  if (!validMinor(payment.refundAmountMinor, true)
    || payment.refundCurrency !== "NGN"
    || payment.refundDomain !== "test"
    || !timestampIsValid(payment.refundUpdatedAt)
    || (payment.refundReference != null
      && (typeof payment.refundReference !== "string"
        || !/^[A-Za-z0-9_-]{8,64}$/.test(payment.refundReference)))) {
    addIssue(issues, "REFUND_METADATA_INVALID", "BLOCKED", "walletPayments");
    return;
  }

  if (["processed", "partially_refunded"].includes(refundStatus)
    && !timestampIsValid(payment.refundProcessedAt)) {
    addIssue(issues, "REFUND_PROCESSED_TIMESTAMP_INVALID", "BLOCKED", "walletPayments");
    return;
  }

  if (["pending", "processing", "needs_attention"].includes(refundStatus)) {
    if (["refunded", "partially_refunded"].includes(payment.status)
      || settlementRequired === true) {
      addIssue(issues, "REFUND_PENDING_STATE_CONFLICT", "BLOCKED", "walletPayments");
      return;
    }
    addIssue(issues, "REFUND_ACCOUNTING_REQUIRES_MANUAL_REVIEW", "MANUAL_REVIEW_REQUIRED", "walletPayments");
    return;
  }

  if (refundStatus === "failed") {
    if (["refunded", "partially_refunded"].includes(payment.status)
      || settlementRequired === true) {
      addIssue(issues, "REFUND_FAILED_STATE_CONFLICT", "BLOCKED", "walletPayments");
      return;
    }
    addIssue(issues, "REFUND_ATTEMPT_FAILED_NO_POSTED_WALLET_EFFECT", "INFO", "walletPayments");
    return;
  }

  if (payment.status === "credited") {
    if (settlementRequired !== true) {
      addIssue(issues, "CREDITED_REFUND_SETTLEMENT_FLAG_MISSING", "BLOCKED", "walletPayments");
      return;
    }
    addIssue(issues, "REFUND_ACCOUNTING_REQUIRES_MANUAL_REVIEW", "MANUAL_REVIEW_REQUIRED", "walletPayments");
    return;
  }

  if (!["refunded", "partially_refunded"].includes(payment.status) || settlementRequired !== false) {
    addIssue(issues, "REFUND_PAYMENT_STATE_MISMATCH", "BLOCKED", "walletPayments");
    return;
  }

  if (refundStatus === "partially_refunded" || payment.status === "partially_refunded") {
    addIssue(issues, "PARTIAL_REFUND_REMAINDER_REQUIRES_MANUAL_REVIEW", "MANUAL_REVIEW_REQUIRED", "walletPayments");
  } else {
    addIssue(issues, "PROVIDER_REFUNDED_UNCREDITED_PAYMENT", "INFO", "walletPayments");
  }
}

/**
 * Pure, read-only analyzer for an already-collected Firestore snapshot.
 *
 * Input shape:
 * {
 *   collections: {
 *     walletLedger: { complete: true, documents: [{ id, data }] },
 *     ...all seven REQUIRED_COLLECTIONS
 *   }
 * }
 *
 * The caller must collect every page and set complete=true only after the
 * source confirms exhaustion. This function has no Firestore dependency,
 * performs no I/O, and cannot write or repair financial records.
 */
export function analyzeWalletBalancePreflight(input) {
  const collections = input?.collections || {};
  const grouped = new Map();
  const globalIssues = [];
  const orphanDocuments = [];
  const incompleteCollections = [];

  for (const collectionName of REQUIRED_COLLECTIONS) {
    const rows = rowsFor(collections, collectionName);
    if (!rows) {
      incompleteCollections.push(collectionName);
      addIssue(globalIssues, "COLLECTION_SCAN_INCOMPLETE", "VERIFICATION_UNAVAILABLE", collectionName);
      continue;
    }

    const seenIds = new Set();
    for (const rawRow of rows) {
      const row = readRecord(rawRow);
      if (!row) {
        orphanDocuments.push({ collection: collectionName, documentKeyHash: null });
        addIssue(globalIssues, "MALFORMED_DOCUMENT", "BLOCKED", collectionName);
        continue;
      }
      if (seenIds.has(row.id)) {
        addIssue(globalIssues, "DUPLICATE_DOCUMENT_IN_SNAPSHOT", "BLOCKED", collectionName);
      }
      seenIds.add(row.id);

      if (collectionName === "users") {
        if (!validOwner(row.id)) {
          orphanDocuments.push({ collection: collectionName, documentKeyHash: mask(row.id) });
          addIssue(globalIssues, "INVALID_USER_DOCUMENT_ID", "BLOCKED", collectionName);
          continue;
        }
        if (!grouped.has(row.id)) grouped.set(row.id, new Map());
        const userCollections = grouped.get(row.id);
        if (!userCollections.has("users")) userCollections.set("users", []);
        userCollections.get("users").push(row);
        continue;
      }

      const ownerUid = row.data.ownerUid;
      if (!validOwner(ownerUid)) {
        orphanDocuments.push({ collection: collectionName, documentKeyHash: mask(row.id) });
        addIssue(globalIssues, "ORPHAN_DOCUMENT_WITHOUT_OWNER", "BLOCKED", collectionName);
        continue;
      }
      const normalizedOwner = ownerUid.trim();
      if (normalizedOwner !== ownerUid) {
        addIssue(globalIssues, "NON_CANONICAL_OWNER_ID", "BLOCKED", collectionName);
      }
      if (!grouped.has(normalizedOwner)) grouped.set(normalizedOwner, new Map());
      const ownerCollections = grouped.get(normalizedOwner);
      if (!ownerCollections.has(collectionName)) ownerCollections.set(collectionName, []);
      ownerCollections.get(collectionName).push(row);
    }
  }

  const allRows = {};
  for (const collectionName of REQUIRED_COLLECTIONS) {
    allRows[collectionName] = rowsFor(collections, collectionName) || [];
  }

  const ledgerRowsByOwner = new Map();
  const ledgerById = new Map();
  const ledgerLogicalKeys = new Map();

  for (const row of allRows.walletLedger) {
    const ownerUid = row?.data?.ownerUid;
    if (!validOwner(ownerUid)) continue;
    if (!ledgerRowsByOwner.has(ownerUid.trim())) ledgerRowsByOwner.set(ownerUid.trim(), []);
    ledgerRowsByOwner.get(ownerUid.trim()).push(row);
  }

  const ownerResults = [];
  for (const ownerUid of grouped.keys()) {
    const issues = [];
    for (const collectionName of incompleteCollections) {
      addIssue(issues, "COLLECTION_SCAN_INCOMPLETE", "VERIFICATION_UNAVAILABLE", collectionName);
    }

    const ownerCollections = grouped.get(ownerUid);
    const records = (name) => ownerCollections.get(name) || [];
    const legacyUserWalletData = records("users").some((row) => containsLegacyWalletField(row.data));
    if (legacyUserWalletData) {
      addIssue(issues, "LEGACY_USER_WALLET_FIELDS_UNRECONCILED",
        "MANUAL_REVIEW_REQUIRED", "users");
    }
    const ownerLedgers = ledgerRowsByOwner.get(ownerUid) || [];
    const validatedLedgers = [];
    const calculatedBalances = new Map(WALLET_DEFINITIONS.map(([type, currency]) => [
      walletKey(type, currency), 0,
    ]));

    for (const row of ownerLedgers) {
      const record = row.data;
      let validated;
      try {
        if (record.ownerUid !== ownerUid || typeof record.idempotencyKey !== "string"
          || !record.transaction || record.transaction.ownerUid !== ownerUid
          || record.idempotencyKey !== record.transaction.idempotencyKey) {
          throw new TypeError("Ledger document identity is inconsistent.");
        }
        validated = createLedgerTransaction(record.transaction);
        if (canonicalJson(record.transaction) !== canonicalJson(validated)) {
          throw new TypeError("Ledger transaction is not stored in canonical form.");
        }
        const expectedId = ledgerDocumentId(ownerUid, validated.idempotencyKey);
        if (row.id !== expectedId) throw new TypeError("Ledger document ID is not deterministic.");
        if (record.fingerprint !== hash(JSON.stringify(validated))) {
          throw new TypeError("Ledger fingerprint does not match the canonical transaction.");
        }
        if (!timestampIsValid(record.postedAt)) {
          throw new TypeError("Ledger posted timestamp is missing or invalid.");
        }
      } catch {
        addIssue(issues, "LEDGER_RECORD_INVALID", "BLOCKED", "walletLedger");
        continue;
      }

      const logicalKey = ownerUid + "\0" + validated.idempotencyKey;
      if (ledgerLogicalKeys.has(logicalKey)) {
        addIssue(issues, "DUPLICATE_LEDGER_IDEMPOTENCY_IDENTITY", "BLOCKED", "walletLedger");
      }
      ledgerLogicalKeys.set(logicalKey, row.id);
      if (ledgerById.has(row.id)) {
        addIssue(issues, "DUPLICATE_LEDGER_DOCUMENT_ID", "BLOCKED", "walletLedger");
      }
      const normalized = { ...record, id: row.id, transaction: validated };
      ledgerById.set(row.id, normalized);
      validatedLedgers.push(normalized);

      for (const entry of validated.entries) {
        if (entry.accountKind !== "wallet") continue;
        const key = walletKey(entry.walletType, entry.currency);
        if (!calculatedBalances.has(key) || entry.ownerUid !== ownerUid) {
          addIssue(issues, "LEDGER_WALLET_ACCOUNT_UNSUPPORTED", "BLOCKED", "walletLedger");
          continue;
        }
        const previous = calculatedBalances.get(key);
        const next = previous + (entry.direction === "credit" ? entry.amountMinor : -entry.amountMinor);
        if (!Number.isSafeInteger(next)) {
          addIssue(issues, "LEDGER_BALANCE_EXCEEDS_SAFE_INTEGER", "BLOCKED", "walletLedger");
        } else {
          calculatedBalances.set(key, next);
        }
      }
    }

    for (const balance of calculatedBalances.values()) {
      if (!Number.isSafeInteger(balance) || balance < 0) {
        addIssue(issues, "LEDGER_DERIVED_BALANCE_NEGATIVE_OR_INVALID", "BLOCKED", "walletLedger");
      }
    }

    const summaries = records("walletAccounts");
    const markerRows = records("walletBalanceMigrations");
    const paymentRows = records("walletPayments");
    const fundingRows = records("walletFundingRequests");
    const withdrawalRows = records("withdrawalRequests");
    const hasFinancialHistory = legacyUserWalletData || ownerLedgers.length > 0 || summaries.length > 0
      || markerRows.length > 0 || paymentRows.length > 0
      || fundingRows.length > 0 || withdrawalRows.length > 0;
    const emptyUninitializedOwner = incompleteCollections.length === 0 && !hasFinancialHistory;
    const summaryById = new Map(summaries.map((row) => [row.id, row]));
    const expectedSummaryIds = new Set();

    if (emptyUninitializedOwner) {
      addIssue(issues, "EMPTY_WALLET_NOT_INITIALIZED", "INFO", "walletBalanceMigrations");
    } else {
      for (const [walletType, currency] of WALLET_DEFINITIONS) {
        const key = walletKey(walletType, currency);
        const expectedId = buildWalletBalanceDocumentId(ownerUid, walletType, currency);
        expectedSummaryIds.add(expectedId);
        const row = summaryById.get(expectedId);
        if (!row) {
          addIssue(issues, "WALLET_SUMMARY_MISSING", "BLOCKED", "walletAccounts");
          continue;
        }
        const summary = row.data;
        if (summary.ownerUid !== ownerUid || summary.walletType !== walletType || summary.currency !== currency
          || !validMinor(summary.balanceMinor, true)) {
          addIssue(issues, "WALLET_SUMMARY_IDENTITY_OR_BALANCE_INVALID", "BLOCKED", "walletAccounts");
          continue;
        }
        if (!Object.hasOwn(summary, "reservedMinor")) {
          // Older backfills omitted this field. Do not infer that a missing
          // reservation amount means zero; that requires independent review.
          addIssue(issues, "RESERVED_MINOR_FIELD_ABSENT", "MANUAL_REVIEW_REQUIRED", "walletAccounts");
        } else {
          const reservedMinor = summary.reservedMinor;
          if (!validMinor(reservedMinor, true) || reservedMinor > summary.balanceMinor) {
            addIssue(issues, "WALLET_SUMMARY_RESERVATION_INVALID", "BLOCKED", "walletAccounts");
          }
          if (walletType !== "spend" && reservedMinor !== 0) {
            addIssue(issues, "SAVINGS_WALLET_HAS_RESERVATION", "BLOCKED", "walletAccounts");
          }
        }
        if (summary.balanceMinor !== calculatedBalances.get(key)) {
          addIssue(issues, "LEDGER_AND_SUMMARY_BALANCE_MISMATCH", "BLOCKED", "walletAccounts");
        }
      }
    }

    for (const row of summaries) {
      if (!expectedSummaryIds.has(row.id)) {
        addIssue(issues, "UNEXPECTED_WALLET_SUMMARY", "BLOCKED", "walletAccounts");
      }
    }

    if (markerRows.length > 1) {
      addIssue(issues, "DUPLICATE_MIGRATION_MARKERS", "BLOCKED", "walletBalanceMigrations");
    }
    if (markerRows.length === 0) {
      if (!emptyUninitializedOwner && summaries.length > 0) {
        addIssue(issues, "SUMMARIES_PRESENT_WITHOUT_MIGRATION_MARKER", "MANUAL_REVIEW_REQUIRED", "walletBalanceMigrations");
      } else if (!emptyUninitializedOwner) {
        addIssue(issues, "MIGRATION_MARKER_MISSING_WITH_FINANCIAL_HISTORY", "MANUAL_REVIEW_REQUIRED", "walletBalanceMigrations");
      }
    } else {
      const marker = markerRows[0];
      if (marker.id !== buildWalletBalanceMigrationDocumentId(ownerUid)
        || marker.data.ownerUid !== ownerUid) {
        addIssue(issues, "MIGRATION_MARKER_IDENTITY_INVALID", "BLOCKED", "walletBalanceMigrations");
      } else if (marker.data.status === "running") {
        addIssue(issues, "MIGRATION_MARKER_STUCK_OR_IN_PROGRESS", "BLOCKED", "walletBalanceMigrations");
      } else if (marker.data.status === "complete" && marker.data.version === 1) {
        // ledgerRecords is the count observed when migration completed; new ledger
        // posts append after migration, so it must not be compared to today's count.
        if (!validMinor(marker.data.ledgerRecords, true)
          || !timestampIsValid(marker.data.completedAt)
          || !timestampIsValid(marker.data.updatedAt)
          || (marker.data.startedAt !== undefined && !timestampIsValid(marker.data.startedAt))) {
          addIssue(issues, "MIGRATION_MARKER_COMPLETION_METADATA_INVALID", "BLOCKED", "walletBalanceMigrations");
        }
        // A complete marker is only one input; the ledger and all summaries were checked above.
      } else if (marker.data.status === "complete" && marker.data.version !== 1) {
        addIssue(issues, "MIGRATION_MARKER_UNSUPPORTED_VERSION", "BLOCKED", "walletBalanceMigrations");
      } else {
        addIssue(issues, "MIGRATION_MARKER_INVALID", "BLOCKED", "walletBalanceMigrations");
      }
    }

    const paymentsByReference = new Map();
    const fundingById = new Map(fundingRows.map((row) => [row.id, row]));
    const fundingByReference = new Map();

    for (const row of paymentRows) {
      const payment = row.data;
      if (typeof payment.reference !== "string" || !/^kizzpay_[a-f0-9]{32}$/.test(payment.reference)
        || row.id !== hash(payment.reference) || payment.ownerUid !== ownerUid
        || !validMinor(payment.amountMinor) || payment.currency !== "NGN"
        || !timestampIsValid(payment.createdAt)) {
        addIssue(issues, "PAYMENT_RECORD_INVALID", "BLOCKED", "walletPayments");
        continue;
      }
      if (!paymentsByReference.has(payment.reference)) paymentsByReference.set(payment.reference, []);
      paymentsByReference.get(payment.reference).push({ ...payment, id: row.id });
      if (!KNOWN_PAYMENT_STATUSES.has(payment.status)) {
        addIssue(issues, "PAYMENT_STATUS_UNKNOWN", "MANUAL_REVIEW_REQUIRED", "walletPayments");
      }
      const expectedLedgerId = ledgerDocumentId(ownerUid, "payment:" + payment.reference);
      const expectedLedger = ledgerById.get(expectedLedgerId);
      if (payment.ledgerId && payment.ledgerId !== expectedLedgerId) {
        addIssue(issues, "PAYMENT_LEDGER_LINK_MISMATCH", "BLOCKED", "walletPayments");
      } else if (payment.ledgerId === expectedLedgerId && !expectedLedger) {
        addIssue(issues, "PAYMENT_LEDGER_LINK_POINTS_TO_MISSING_JOURNAL", "BLOCKED", "walletPayments");
      }
      if (payment.status === "credited") {
        if (!payment.ledgerId || !expectedLedger
          || !exactPaymentJournal(expectedLedger, payment, ownerUid)) {
          addIssue(issues, "CREDITED_PAYMENT_LEDGER_MISSING_OR_MISMATCHED", "BLOCKED", "walletPayments");
        }
      } else if (expectedLedger) {
        addIssue(issues, "PAYMENT_HAS_LEDGER_WITHOUT_CREDITED_STATUS", "BLOCKED", "walletPayments");
      }

      if (payment.idempotencyRequestId) {
        const requestRow = fundingById.get(payment.idempotencyRequestId);
        if (!requestRow) {
          addIssue(issues, "PAYMENT_FUNDING_REQUEST_MISSING", "BLOCKED", "walletFundingRequests");
        } else {
          const request = requestRow.data;
          if (request.ownerUid !== ownerUid || request.reference !== payment.reference
            || request.amountMinor !== payment.amountMinor || request.currency !== payment.currency) {
            addIssue(issues, "PAYMENT_FUNDING_REQUEST_MISMATCH", "BLOCKED", "walletFundingRequests");
          }
          if (!timestampIsValid(request.createdAt) || request.createdAt !== payment.createdAt) {
            addIssue(issues, "PAYMENT_FUNDING_INITIALIZATION_TIMESTAMP_MISMATCH", "BLOCKED", "walletFundingRequests");
          }
          if (!KNOWN_FUNDING_REQUEST_STATUSES.has(request.status)) {
            addIssue(issues, "FUNDING_REQUEST_STATUS_UNKNOWN", "MANUAL_REVIEW_REQUIRED", "walletFundingRequests");
          }
        }
      } else {
        addIssue(issues, "LEGACY_PAYMENT_WITHOUT_FUNDING_REQUEST_LINK", "MANUAL_REVIEW_REQUIRED", "walletPayments");
      }

      inspectRefundState(payment, issues);
    }

    for (const [reference, matching] of paymentsByReference) {
      if (matching.length > 1) addIssue(issues, "DUPLICATE_PAYMENT_REFERENCE", "BLOCKED", "walletPayments");
    }

    for (const row of fundingRows) {
      const request = row.data;
      if (!/^[a-f0-9]{64}$/.test(row.id)
        || typeof request.reference !== "string" || !/^kizzpay_[a-f0-9]{32}$/.test(request.reference)
        || request.ownerUid !== ownerUid || !validMinor(request.amountMinor) || request.currency !== "NGN") {
        addIssue(issues, "FUNDING_REQUEST_INVALID", "BLOCKED", "walletFundingRequests");
        continue;
      }
      if (!fundingByReference.has(request.reference)) fundingByReference.set(request.reference, []);
      fundingByReference.get(request.reference).push(row);
      const parents = paymentsByReference.get(request.reference) || [];
      if (parents.length !== 1) {
        addIssue(issues, parents.length === 0 ? "ORPHAN_FUNDING_REQUEST" : "AMBIGUOUS_FUNDING_REQUEST_PARENT",
          "BLOCKED", "walletFundingRequests");
        continue;
      }
      const parent = parents[0];
      if (parent.idempotencyRequestId !== row.id || parent.ownerUid !== request.ownerUid
        || parent.amountMinor !== request.amountMinor || parent.currency !== request.currency) {
        addIssue(issues, "FUNDING_REQUEST_BACK_POINTER_MISMATCH", "BLOCKED", "walletFundingRequests");
      }
    }
    for (const matches of fundingByReference.values()) {
      if (matches.length > 1) addIssue(issues, "DUPLICATE_FUNDING_REQUEST_REFERENCE", "BLOCKED", "walletFundingRequests");
    }

    let expectedReservedMinor = 0;
    const withdrawalById = new Map(withdrawalRows.map((row) => [row.id, row]));
    const withdrawalReferences = new Set();
    for (const row of withdrawalRows) {
      const request = row.data;
      if (!/^[a-f0-9]{64}$/.test(row.id)
        || request.ownerUid !== ownerUid
        || typeof request.reference !== "string" || !/^kizzpay_wd_[a-f0-9]{32}$/.test(request.reference)
        || request.currency !== "NGN"
        || !validMinor(request.amountMinor)
        || !validMinor(request.feeMinor, true)
        || !validMinor(request.transferAmountMinor)
        || !Number.isSafeInteger(request.feeMinor + request.transferAmountMinor)
        || request.amountMinor !== request.feeMinor + request.transferAmountMinor
        || typeof request.createdAt !== "string" || !timestampIsValid(request.createdAt)) {
        addIssue(issues, "WITHDRAWAL_REQUEST_INVALID", "BLOCKED", "withdrawalRequests");
        continue;
      }
      if (withdrawalReferences.has(request.reference)) {
        addIssue(issues, "DUPLICATE_WITHDRAWAL_REFERENCE", "BLOCKED", "withdrawalRequests");
      }
      withdrawalReferences.add(request.reference);
      if (!KNOWN_WITHDRAWAL_STATUSES.has(request.status)) {
        addIssue(issues, "WITHDRAWAL_STATUS_UNKNOWN", "MANUAL_REVIEW_REQUIRED", "withdrawalRequests");
      }
      if (ACTIVE_WITHDRAWAL_STATUSES.has(request.status)) {
        expectedReservedMinor += request.amountMinor;
        if (!Number.isSafeInteger(expectedReservedMinor)) {
          addIssue(issues, "ACTIVE_WITHDRAWAL_RESERVATION_EXCEEDS_SAFE_INTEGER", "BLOCKED", "withdrawalRequests");
        }
      }

      const idempotencyKey = "withdrawal:" + row.id;
      const expectedLedgerId = ledgerDocumentId(ownerUid, idempotencyKey);
      const linkedLedger = ledgerById.get(expectedLedgerId);
      if (request.ledgerId && request.ledgerId !== expectedLedgerId) {
        addIssue(issues, "WITHDRAWAL_LEDGER_LINK_MISMATCH", "BLOCKED", "withdrawalRequests");
      }
      if (request.status === "successful") {
        let expected;
        try {
          expected = expectedWithdrawalTransaction(ownerUid, row.id, request);
        } catch {
          addIssue(issues, "SUCCESSFUL_WITHDRAWAL_EXPECTED_JOURNAL_INVALID", "BLOCKED", "withdrawalRequests");
          continue;
        }
        if (!request.ledgerId
          || !ledgerMatchesExpected(linkedLedger, expected, ownerUid, expectedLedgerId)) {
          addIssue(issues, "SUCCESSFUL_WITHDRAWAL_LEDGER_MISSING_OR_MISMATCHED", "BLOCKED", "withdrawalRequests");
        }
      } else if (linkedLedger || request.ledgerId) {
        addIssue(issues, "WITHDRAWAL_LEDGER_WITHOUT_SUCCESSFUL_STATUS", "BLOCKED", "withdrawalRequests");
      }
    }

    const spendSummary = summaryById.get(buildWalletBalanceDocumentId(ownerUid, "spend", "NGN"));
    if (spendSummary && Object.hasOwn(spendSummary.data, "reservedMinor")) {
      const reservedMinor = spendSummary.data.reservedMinor;
      if (validMinor(reservedMinor, true) && reservedMinor !== expectedReservedMinor) {
        addIssue(issues, "ACTIVE_WITHDRAWAL_RESERVATION_MISMATCH", "BLOCKED", "walletAccounts");
      }
    }

    for (const ledger of validatedLedgers) {
      const key = ledger.idempotencyKey || "";
      const transactionType = ledger.transaction.transactionType;
      const isPaymentKey = key.startsWith("payment:");
      const isWithdrawalKey = key.startsWith("withdrawal:");

      // These transaction types have dedicated source records and reserved
      // idempotency namespaces. Checking only the key prefix is insufficient:
      // a wallet_funding / wallet_withdrawal journal with an arbitrary key
      // could otherwise contribute to a balance without a reverse-linked row.
      if ((transactionType === "wallet_funding") !== isPaymentKey
        || (transactionType === "wallet_withdrawal") !== isWithdrawalKey) {
        addIssue(issues, "FINANCIAL_LEDGER_TYPE_KEY_MISMATCH", "BLOCKED", "walletLedger");
      }

      if (transactionType === "wallet_funding" && !/^payment:kizzpay_[a-f0-9]{32}$/.test(key)) {
        addIssue(issues, "WALLET_FUNDING_LEDGER_KEY_INVALID", "BLOCKED", "walletLedger");
      }
      if (transactionType === "wallet_withdrawal" && !/^withdrawal:[a-f0-9]{64}$/.test(key)) {
        addIssue(issues, "WALLET_WITHDRAWAL_LEDGER_KEY_INVALID", "BLOCKED", "walletLedger");
      }
      if (transactionType === "wallet_refund") {
        addIssue(issues, "WALLET_REFUND_JOURNAL_UNVERIFIED", "MANUAL_REVIEW_REQUIRED", "walletLedger");
      } else if (transactionType !== "wallet_funding" && transactionType !== "wallet_withdrawal") {
        // The ledger model intentionally accepts extensible transaction types.
        // Only funding and withdrawal currently have source records reconciled
        // by this preflight. A balanced journal alone is not proof of origin.
        addIssue(issues, "LEDGER_TRANSACTION_TYPE_SOURCE_UNVERIFIED",
          "MANUAL_REVIEW_REQUIRED", "walletLedger");
      }

      if (isWithdrawalKey) {
        const requestId = key.slice("withdrawal:".length);
        if (!withdrawalById.has(requestId)) {
          addIssue(issues, "ORPHAN_WITHDRAWAL_LEDGER", "MANUAL_REVIEW_REQUIRED", "walletLedger");
        }
      }
      if (isPaymentKey) {
        const reference = key.slice("payment:".length);
        if (!paymentsByReference.has(reference)) {
          addIssue(issues, "ORPHAN_PAYMENT_LEDGER", "MANUAL_REVIEW_REQUIRED", "walletLedger");
        }
      }
    }

    const counts = {
      ledger: ownerLedgers.length,
      payments: paymentRows.length,
      fundingRequests: fundingRows.length,
      withdrawals: withdrawalRows.length,
      walletSummaries: summaries.length,
      migrationMarkers: markerRows.length,
    };

    ownerResults.push({
      ownerKey: mask(ownerUid),
      outcome: outcomeFor(issues),
      counts,
      findings: issues,
    });
  }

  const totals = {
    owners: ownerResults.length,
    BLOCKED: ownerResults.filter((item) => item.outcome === "BLOCKED").length,
    MANUAL_REVIEW_REQUIRED: ownerResults.filter((item) => item.outcome === "MANUAL_REVIEW_REQUIRED").length,
    VERIFICATION_UNAVAILABLE: ownerResults.filter((item) => item.outcome === "VERIFICATION_UNAVAILABLE").length,
    READY_FOR_MANUAL_REVIEW: ownerResults.filter((item) => item.outcome === "READY_FOR_MANUAL_REVIEW").length,
  };

  let overallOutcome;
  if (globalIssues.some((item) => item.severity === "VERIFICATION_UNAVAILABLE")
    || incompleteCollections.length > 0) {
    overallOutcome = "VERIFICATION_UNAVAILABLE";
  } else if (globalIssues.some((item) => item.severity === "BLOCKED")
    || ownerResults.some((item) => item.outcome === "BLOCKED")) {
    overallOutcome = "BLOCKED";
  } else if (globalIssues.some((item) => item.severity === "MANUAL_REVIEW_REQUIRED")
    || ownerResults.some((item) => item.outcome === "MANUAL_REVIEW_REQUIRED")) {
    overallOutcome = "MANUAL_REVIEW_REQUIRED";
  } else {
    overallOutcome = "READY_FOR_MANUAL_REVIEW";
  }

  return Object.freeze({
    outcome: overallOutcome,
    totals: Object.freeze(totals),
    incompleteCollections: Object.freeze(incompleteCollections),
    globalFindings: Object.freeze(globalIssues),
    orphanDocuments: Object.freeze(orphanDocuments),
    owners: Object.freeze(ownerResults),
    readOnly: true,
    migrationAuthorized: false,
  });
}

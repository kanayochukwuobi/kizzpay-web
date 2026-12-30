import { Router } from "express";
import { WALLET_TYPES, WALLET_CURRENCIES, createWalletAccountRecord } from "./walletModel.js";

const WALLET_DEFINITIONS = Object.freeze([
  { walletType: WALLET_TYPES.SPEND, currency: "NGN" },
  { walletType: WALLET_TYPES.SAVINGS, currency: "NGN" },
  { walletType: WALLET_TYPES.SAVINGS, currency: "USD" },
  { walletType: WALLET_TYPES.SAVINGS, currency: "GBP" },
]);

function safeTransactionSummary(record, walletType, currency) {
  const transaction = record.transaction;
  if (!transaction || !Array.isArray(transaction.entries)) return null;
  const walletEntry = transaction.entries.find((entry) =>
    entry.accountKind === "wallet"
    && entry.ownerUid === record.ownerUid
    && entry.walletType === walletType
    && entry.currency === currency
  );
  if (!walletEntry) return null;

  return {
    id: record.id,
    transactionType: transaction.transactionType,
    currency,
    direction: walletEntry.direction,
    amountMinor: walletEntry.amountMinor,
    createdAt: transaction.createdAt,
    status: "posted",
  };
}


function normalizeTransactionTimestamp(value) {
  if (typeof value === "string" && Number.isFinite(Date.parse(value))) {
    return new Date(value).toISOString();
  }
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    return value.toISOString();
  }
  if (value && typeof value === "object") {
    if (typeof value.toDate === "function") {
      const date = value.toDate();
      if (date instanceof Date && Number.isFinite(date.getTime())) return date.toISOString();
    }
    const seconds = typeof value.seconds === "number" ? value.seconds
      : typeof value._seconds === "number" ? value._seconds : null;
    if (seconds !== null && Number.isFinite(seconds)) {
      const date = new Date(seconds * 1000);
      if (Number.isFinite(date.getTime())) return date.toISOString();
    }
  }
  return null;
}

function safeUnifiedTransaction(record) {
  const transaction = record.transaction;
  if (!transaction || !Array.isArray(transaction.entries)) return null;
  const walletEntry = transaction.entries.find((entry) =>
    entry.accountKind === "wallet"
    && entry.ownerUid === record.ownerUid
    && typeof entry.walletType === "string"
    && typeof entry.currency === "string"
  );
  if (!walletEntry) return null;
  const paymentReference = typeof record.idempotencyKey === "string"
    && record.idempotencyKey.startsWith("payment:")
    ? record.idempotencyKey.slice("payment:".length)
    : null;
  return {
    id: record.id,
    ...(paymentReference ? { reference: paymentReference } : {}),
    type: transaction.transactionType,
    description: transaction.transactionType.replaceAll("_", " "),
    walletType: walletEntry.walletType,
    currency: walletEntry.currency,
    direction: walletEntry.direction,
    amountMinor: walletEntry.amountMinor,
    createdAt: normalizeTransactionTimestamp(transaction.createdAt) ?? normalizeTransactionTimestamp(record.postedAt),
    // A posted ledger entry is a successful customer-facing transaction.
    status: "successful",
  };
}

export function createWalletRouter({ requireFirebaseAuth, walletReadStore }) {
  if (typeof requireFirebaseAuth !== "function") {
    throw new TypeError("Wallet routes require Firebase authentication middleware.");
  }
  if (!walletReadStore || typeof walletReadStore.getOwnerWalletBalances !== "function"
    || typeof walletReadStore.listOwnerTransactionsPage !== "function"
    || typeof walletReadStore.getOwnerTransaction !== "function") {
    throw new TypeError("Wallet routes require a wallet read store.");
  }

  const router = Router();
  router.use(requireFirebaseAuth);

  router.get("/", async (req, res) => {
    try {
      const ownerUid = req.firebaseUser.uid;
      const balances = await walletReadStore.getOwnerWalletBalances(ownerUid);
      const wallets = WALLET_DEFINITIONS.map(({ walletType, currency }) => {
        const balance = balances.find((item) => item.walletType === walletType && item.currency === currency);
        if (!balance) throw new Error("A wallet balance summary is missing.");
        const account = createWalletAccountRecord({ userId: ownerUid, walletType, currency });
        return { ...account, balanceMinor: balance.balanceMinor };
      });

      return res.set("Cache-Control", "no-store").json({ wallets });
    } catch (error) {
      if (["WALLET_BALANCE_MIGRATION_REQUIRED", "WALLET_BALANCE_SUMMARY_INVALID",
        "WALLET_BALANCE_SUMMARY_MISSING"].includes(error.code)) {
        return res.status(503).set("Cache-Control", "no-store").json({
          error: "Your wallet history needs review before balances can be displayed. Please contact support.",
        });
      }
      console.error("Wallet summary request failed:", error);
      return res.status(500).json({ error: "Unable to load your wallets right now." });
    }
  });


  // Unified customer history: one row per posted ledger transaction, newest first.
  router.get("/history", async (req, res) => {
    try {
      const ownerUid = req.firebaseUser.uid;
      const requestedLimit = req.query.limit === undefined ? undefined : Number(req.query.limit);
      if (requestedLimit !== undefined
        && (!Number.isInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 100)) {
        return res.status(400).json({ error: "The history limit must be between 1 and 100." });
      }
      const cursor = req.query.cursor === undefined ? undefined : String(req.query.cursor);
      const page = await walletReadStore.listOwnerTransactionsPage(ownerUid, {
        limit: requestedLimit ?? 50,
        cursor,
      });
      const transactions = page.records
        .filter((record) => record.ownerUid === ownerUid)
        .map(safeUnifiedTransaction)
        .filter(Boolean);
      return res.set("Cache-Control", "no-store").json({
        transactions,
        nextCursor: page.nextCursor,
      });
    } catch (error) {
      if (error instanceof TypeError) {
        return res.status(400).json({ error: "The transaction history cursor is invalid." });
      }
      console.error("Unified transaction history request failed:", error);
      return res.status(500).json({ error: "Unable to load your transaction history right now." });
    }
  });

  router.get("/history/:id", async (req, res) => {
    try {
      const ownerUid = req.firebaseUser.uid;
      const record = await walletReadStore.getOwnerTransaction(ownerUid, req.params.id);
      if (!record) return res.status(404).json({ error: "Transaction not found." });
      const transaction = safeUnifiedTransaction(record);
      if (!transaction) return res.status(404).json({ error: "Transaction not found." });
      return res.set("Cache-Control", "no-store").json({ transaction });
    } catch (error) {
      console.error("Transaction detail request failed:", error);
      return res.status(500).json({ error: "Unable to load this transaction right now." });
    }
  });

  router.get("/:walletType/:currency/transactions", async (req, res) => {
    const { walletType } = req.params;
    const currency = String(req.params.currency || "").toUpperCase();
    if (!Object.values(WALLET_TYPES).includes(walletType)
      || !Object.hasOwn(WALLET_CURRENCIES, currency)
      || (walletType === WALLET_TYPES.SPEND && currency !== "NGN")) {
      return res.status(400).json({ error: "The requested wallet is not supported." });
    }

    try {
      const ownerUid = req.firebaseUser.uid;
      const cursor = req.query.cursor === undefined ? undefined : String(req.query.cursor);
      const page = await walletReadStore.listOwnerTransactionsPage(ownerUid, { limit: 100, cursor });
      const transactions = page.records
        .filter((record) => record.ownerUid === ownerUid)
        .map((record) => safeTransactionSummary(record, walletType, currency))
        .filter(Boolean);

      return res.set("Cache-Control", "no-store").json({
        wallet: { walletType, currency },
        transactions,
        nextCursor: page.nextCursor,
      });
    } catch (error) {
      if (error instanceof TypeError) {
        return res.status(400).json({ error: "The wallet transaction history cursor is invalid." });
      }
      console.error("Wallet transaction history request failed:", error);
      return res.status(500).json({ error: "Unable to load wallet transactions right now." });
    }
  });

  return router;
}

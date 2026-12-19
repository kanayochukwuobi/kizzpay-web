import { Router } from "express";
import { WALLET_TYPES, WALLET_CURRENCIES, createWalletAccountRecord } from "./walletModel.js";
import { calculateWalletBalance } from "./ledgerModel.js";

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

export function createWalletRouter({ requireFirebaseAuth, walletReadStore }) {
  if (typeof requireFirebaseAuth !== "function") {
    throw new TypeError("Wallet routes require Firebase authentication middleware.");
  }
  if (!walletReadStore || typeof walletReadStore.listOwnerTransactions !== "function") {
    throw new TypeError("Wallet routes require a wallet read store.");
  }

  const router = Router();
  router.use(requireFirebaseAuth);

  router.get("/", async (req, res) => {
    try {
      const ownerUid = req.firebaseUser.uid;
      const records = await walletReadStore.listOwnerTransactions(ownerUid);
      const transactions = records
        .filter((record) => record.ownerUid === ownerUid)
        .map((record) => record.transaction)
        .filter(Boolean);

      const wallets = WALLET_DEFINITIONS.map(({ walletType, currency }) => {
        const account = createWalletAccountRecord({ userId: ownerUid, walletType, currency });
        const balanceMinor = calculateWalletBalance({
          userId: ownerUid,
          walletType,
          currency,
          transactions,
        });
        return { ...account, balanceMinor };
      });

      return res.set("Cache-Control", "no-store").json({ wallets });
    } catch (error) {
      console.error("Wallet summary request failed:", error);
      return res.status(500).json({ error: "Unable to load your wallets right now." });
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
      const records = await walletReadStore.listOwnerTransactions(ownerUid);
      const transactions = records
        .filter((record) => record.ownerUid === ownerUid)
        .map((record) => safeTransactionSummary(record, walletType, currency))
        .filter(Boolean)
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
        .slice(0, 50);

      return res.set("Cache-Control", "no-store").json({
        wallet: { walletType, currency },
        transactions,
      });
    } catch (error) {
      console.error("Wallet transaction history request failed:", error);
      return res.status(500).json({ error: "Unable to load wallet transactions right now." });
    }
  });

  return router;
}

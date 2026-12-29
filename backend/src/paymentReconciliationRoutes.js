import express from "express";
import { buildLedgerDocumentId } from "./wallet/firestoreLedgerStore.js";
import { createDataPlanCursorCodec } from "./dataPlanCursor.js";

const PAGE_SIZE = 50;
const CURSOR_SCOPE = { networkId: "wallet_payments", category: "payment_reconciliation" };

function maskReference(reference) {
  return typeof reference === "string" && reference.length > 18
    ? `${reference.slice(0, 15)}…${reference.slice(-4)}`
    : "unavailable";
}

function maskOwnerUid(uid) {
  return typeof uid === "string" && uid.length > 10
    ? `${uid.slice(0, 4)}…${uid.slice(-4)}`
    : "unavailable";
}

function isMatchingFundingLedger(payment, ledger) {
  const transaction = ledger?.transaction;
  if (!transaction || ledger.ownerUid !== payment.ownerUid
    || transaction.ownerUid !== payment.ownerUid
    || transaction.idempotencyKey !== `payment:${payment.reference}`
    || transaction.transactionType !== "wallet_funding"
    || transaction.currency !== "NGN"
    || !Array.isArray(transaction.entries)) return false;

  const walletCredit = transaction.entries.some((entry) =>
    entry.accountKind === "wallet" && entry.walletType === "spend"
    && entry.currency === "NGN" && entry.direction === "credit"
    && entry.amountMinor === payment.amountMinor
    && entry.ownerUid === payment.ownerUid
  );
  const clearingDebit = transaction.entries.some((entry) =>
    entry.accountKind === "system" && entry.systemAccount === "payment_clearing"
    && entry.currency === "NGN" && entry.direction === "debit"
    && entry.amountMinor === payment.amountMinor
  );
  return walletCredit && clearingDebit;
}

function classifyPayment(payment, ledger) {
  const hasLedger = Boolean(ledger);
  const ledgerMatches = hasLedger && isMatchingFundingLedger(payment, ledger);

  if (hasLedger && !ledgerMatches) return "ledger_mismatch";
  if (payment.status === "abandoned") {
    return hasLedger ? "abandoned_payment_has_ledger" : "abandoned";
  }
  if (payment.status === "credited") return hasLedger ? "reconciled" : "credited_without_ledger";
  if (payment.status === "pending") return hasLedger ? "ledger_posted_payment_pending" : "pending";
  if (payment.status === "initialization_failed") return hasLedger ? "failed_payment_has_ledger" : "initialization_failed";
  return "unknown_payment_state";
}

/**
 * Read-only, owner-only payment reconciliation. It never calls the provider,
 * changes payment records, posts ledger entries, or adjusts wallet balances.
 */
export function createPaymentReconciliationRouter({
  getDb,
  readCollectionPage,
  requireFirebaseAuth,
  requireSuperAdmin,
  cursorSecret,
  pageSize = PAGE_SIZE,
}) {
  if (typeof getDb !== "function" || typeof readCollectionPage !== "function"
    || typeof requireFirebaseAuth !== "function" || typeof requireSuperAdmin !== "function") {
    throw new TypeError("Payment reconciliation requires Firestore, pagination and owner authorization.");
  }
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw new TypeError("Payment reconciliation page size must be between 1 and 100.");
  }

  const codec = typeof cursorSecret === "string" && Buffer.byteLength(cursorSecret, "utf8") >= 32
    ? createDataPlanCursorCodec({ secret: cursorSecret }) : null;
  const router = express.Router();

  router.get("/admin/payment-reconciliation/page", requireFirebaseAuth, requireSuperAdmin, async (req, res) => {
    if (!codec) return res.status(503).json({ error: "Payment reconciliation pagination is not configured." });
    const token = req.query.cursor === undefined ? "" : String(req.query.cursor);
    let startAfter = [];
    if (token) {
      const decoded = codec.decode(token, CURSOR_SCOPE);
      if (!decoded.ok) return res.status(400).json({ error: "The reconciliation cursor is invalid or expired. Reload the page." });
      startAfter = decoded.values;
    }

    try {
      const page = await readCollectionPage("walletPayments", {
        filters: [],
        orderBy: [
          { field: "createdAt", direction: "desc" },
          { field: "__name__", direction: "desc" },
        ],
        limit: pageSize,
        startAfter,
      });
      const db = getDb();
      const records = await Promise.all(page.documents.map(async ({ id, data = {} }) => {
        const payment = {
          reference: typeof data.reference === "string" ? data.reference : "",
          ownerUid: typeof data.ownerUid === "string" ? data.ownerUid : "",
          amountMinor: Number.isSafeInteger(data.amountMinor) && data.amountMinor > 0 ? data.amountMinor : null,
          currency: data.currency === "NGN" ? "NGN" : "unknown",
          status: typeof data.status === "string" ? data.status : "unknown",
        };
        let ledger = null;
        let ledgerId = null;
        if (payment.reference && payment.ownerUid) {
          ledgerId = buildLedgerDocumentId(payment.ownerUid, `payment:${payment.reference}`);
          const snapshot = await db.collection("walletLedger").doc(ledgerId).get();
          if (snapshot.exists) ledger = snapshot.data();
        }
        const classification = payment.amountMinor === null || payment.currency !== "NGN"
          ? "payment_record_invalid"
          : classifyPayment(payment, ledger);
        return {
          id,
          reference: maskReference(payment.reference),
          ownerUid: maskOwnerUid(payment.ownerUid),
          amountMinor: payment.amountMinor,
          currency: payment.currency,
          paymentStatus: payment.status,
          ledgerStatus: ledger ? (isMatchingFundingLedger(payment, ledger) ? "matching" : "mismatch") : "not_found",
          ledgerId: ledger ? ledgerId : null,
          classification,
          createdAt: typeof data.createdAt === "string" ? data.createdAt : null,
          updatedAt: data.updatedAt?.toDate instanceof Function
            ? data.updatedAt.toDate().toISOString()
            : (typeof data.updatedAt === "string" ? data.updatedAt : null),
        };
      }));
      const nextCursor = page.hasMore && page.nextCursor
        ? codec.encode({ ...CURSOR_SCOPE, values: page.nextCursor }) : null;
      return res.set("Cache-Control", "no-store").json({
        records,
        hasMore: page.hasMore === true,
        nextCursor,
        pageSize,
        readOnly: true,
      });
    } catch (error) {
      console.error("Payment reconciliation page read failed:", error?.code || "read_failed");
      return res.status(503).json({ error: "Payment reconciliation data is temporarily unavailable." });
    }
  });

  return router;
}

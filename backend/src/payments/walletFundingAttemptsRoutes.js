import { Router } from "express";
import { createBoundedUserRateLimiter } from "../security/boundedUserRateLimiter.js";

function createAttemptsRateLimiter({ windowMs, maxRequests }) {
  return createBoundedUserRateLimiter({
    windowMs, maxRequests,
    message: "Too many payment history requests. Please wait before trying again.",
    includeRateLimitHeaders: true,
  });
}

/**
 * Read-only customer funding history. Mounted independently of the payment
 * provider so customers can view previously saved attempts while processing is
 * disabled. This router exposes no initialize, verify, abandon, or reconcile API.
 */
export function createWalletFundingAttemptsRouter({ requireFirebaseAuth, paymentStore, reconciliationEnabled = false }) {
  if (typeof requireFirebaseAuth !== "function") {
    throw new TypeError("Funding-attempt history requires Firebase authentication middleware.");
  }

  const router = Router();
  router.use(requireFirebaseAuth);

  router.get("/attempts", createAttemptsRateLimiter({ windowMs: 60_000, maxRequests: 60 }), async (req, res) => {
    if (!paymentStore || typeof paymentStore.listForOwner !== "function") {
      return res.status(503).set("Cache-Control", "no-store").json({
        error: "Payment history is temporarily unavailable.",
      });
    }

    const parsedLimit = Number(req.query.limit || 50);
    const limit = Number.isInteger(parsedLimit) ? Math.min(100, Math.max(1, parsedLimit)) : 50;
    try {
      const ownerUid = req.firebaseUser.uid;
      const records = await paymentStore.listForOwner(ownerUid, limit);
      // Keep an API-boundary ownership check even though the Firestore adapter
      // already scopes its query. This prevents a misconfigured or substituted
      // read store from returning another customer's financial history.
      const ownedRecords = records.filter((record) => record?.ownerUid === ownerUid);
      return res.set("Cache-Control", "no-store").json({
        reconciliationEnabled: reconciliationEnabled === true,
        attempts: ownedRecords.map((record) => ({
          reference: record.reference,
          amountMinor: record.amountMinor,
          currency: record.currency,
          status: record.status !== "credited" && record.customerCheckoutState === "abandoned"
            ? "abandoned" : record.status,
          checkoutAbandoned: record.customerCheckoutState === "abandoned" && record.status !== "credited",
          providerStatus: record.providerStatus || null,
          providerVerificationReason: record.providerVerificationReason || null,
          providerReportedAmountMinor: Number.isSafeInteger(record.providerReportedAmountMinor) ? record.providerReportedAmountMinor : null,
          providerRequestedAmountMinor: Number.isSafeInteger(record.providerRequestedAmountMinor) ? record.providerRequestedAmountMinor : null,
          providerFeeMinor: Number.isSafeInteger(record.providerFeeMinor) ? record.providerFeeMinor : null,
          providerAmountMatchMode: record.providerAmountMatchMode || null,
          refundStatus: record.refundStatus || null,
          refundAmountMinor: Number.isSafeInteger(record.refundAmountMinor) ? record.refundAmountMinor : null,
          refundReference: typeof record.refundReference === "string" ? record.refundReference : null,
          refundSettlementRequired: record.refundSettlementRequired === true,
          refundUpdatedAt: record.refundUpdatedAt?.toDate instanceof Function
            ? record.refundUpdatedAt.toDate().toISOString()
            : (typeof record.refundUpdatedAt === "string" ? record.refundUpdatedAt : null),
          createdAt: record.createdAt,
          resolvedAt: record.resolvedAt || null,
        })),
      });
    } catch (error) {
      console.error("Wallet funding attempts read failed:", error?.code || "PAYMENT_HISTORY_READ_FAILED");
      return res.status(503).set("Cache-Control", "no-store").json({
        error: "Payment history is temporarily unavailable.",
      });
    }
  });

  return router;
}

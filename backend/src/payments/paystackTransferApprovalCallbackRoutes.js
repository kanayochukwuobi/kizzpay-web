import { Router } from "express";

const REFERENCE_PATTERN = /^kizzpay_wd_[a-f0-9]{32}$/;

export function createPaystackTransferApprovalCallbackRouter({ withdrawalService }) {
  if (!withdrawalService || typeof withdrawalService.validatePaystackTransferApproval !== "function") {
    throw new TypeError("Paystack transfer approval requires the withdrawal service.");
  }

  const router = Router();
  const buckets = new Map();

  router.post("/", async (req, res) => {
    const now = Date.now();
    const key = String(req.ip || req.socket?.remoteAddress || "unknown");
    let bucket = buckets.get(key);
    if (!bucket || now - bucket.startedAt >= 60_000) {
      bucket = { startedAt: now, count: 0 };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    if (bucket.count > 600) return res.status(429).json({});
    if (buckets.size > 10_000) {
      for (const [ip, value] of buckets) {
        if (now - value.startedAt >= 60_000) buckets.delete(ip);
      }
    }

    const body = req.body && typeof req.body === "object" ? req.body : {};
    const payload = body.data && typeof body.data === "object" ? body.data : body;
    const reference = payload.reference;
    const amountMinor = Number(payload.amount);
    const recipientCode = payload.recipient;
    const currency = payload.currency || "NGN";
    const source = payload.source;

    if (typeof reference !== "string" || !REFERENCE_PATTERN.test(reference)
      || !Number.isSafeInteger(amountMinor) || amountMinor <= 0
      || typeof recipientCode !== "string" || recipientCode.length < 1 || recipientCode.length > 128
      || currency !== "NGN" || source !== "balance"
      || (payload.domain !== undefined && payload.domain !== "test")) {
      return res.status(400).json({});
    }

    try {
      const approved = await withdrawalService.validatePaystackTransferApproval({
        reference, amountMinor, recipientCode, currency, source,
      });
      return res.status(approved === true ? 200 : 400).json({});
    } catch {
      return res.status(400).json({});
    }
  });

  return router;
}

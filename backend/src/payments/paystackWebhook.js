import { createHmac, timingSafeEqual } from "node:crypto";
import { Router } from "express";

export function getPaystackWebhookSecret(env = process.env) {
  const secret = typeof env.PAYSTACK_WEBHOOK_SECRET === "string"
    ? env.PAYSTACK_WEBHOOK_SECRET.trim()
    : "";
  if (!secret) return null;
  if (!secret.startsWith("whsec_") || Buffer.byteLength(secret, "utf8") < 32 || /\s/.test(secret)) {
    throw new Error("Paystack webhook signing secret must be a valid whsec_ secret.");
  }
  return secret;
}

/**
 * Verifies Paystack's timestamped Paystack-Signature header.
 * The exact raw request bytes are signed; parsed/re-serialized JSON is unsafe.
 */
export function verifyPaystackWebhookSignature({
  rawBody,
  signatureHeader,
  webhookSecret,
  now = () => Date.now(),
}) {
  if (!Buffer.isBuffer(rawBody) || typeof webhookSecret !== "string"
    || !webhookSecret.startsWith("whsec_") || Buffer.byteLength(webhookSecret, "utf8") < 32
    || typeof signatureHeader !== "string") {
    return false;
  }

  const fields = signatureHeader.split(",").map((part) => part.trim());
  const timestamps = [];
  const signatures = [];

  for (const field of fields) {
    const separator = field.indexOf("=");
    if (separator <= 0) continue;
    const name = field.slice(0, separator).trim();
    const value = field.slice(separator + 1).trim();

    if (name === "t") timestamps.push(value);
    if (name === "v1") {
      const colon = value.indexOf(":");
      if (colon <= 0) continue;
      const keyId = value.slice(0, colon);
      const hex = value.slice(colon + 1);
      if (/^whk_[A-Za-z0-9_-]+$/.test(keyId) && /^[a-f0-9]{128}$/.test(hex)) {
        signatures.push(hex);
      }
    }
  }

  if (timestamps.length !== 1 || signatures.length === 0 || !/^\d+$/.test(timestamps[0])) {
    return false;
  }

  const timestamp = Number(timestamps[0]);
  const nowSeconds = Math.floor(now() / 1000);
  if (!Number.isSafeInteger(timestamp) || !Number.isFinite(nowSeconds)
    || Math.abs(nowSeconds - timestamp) > 300) {
    return false;
  }

  const expected = createHmac("sha512", webhookSecret)
    .update(`${timestamps[0]}.`)
    .update(rawBody)
    .digest();

  return signatures.some((hex) => {
    const received = Buffer.from(hex, "hex");
    return received.length === expected.length && timingSafeEqual(expected, received);
  });
}

/**
 * Public Paystack webhook endpoint. Signature validation happens synchronously;
 * the signed event is durably enqueued before Paystack receives an acknowledgement.
 * Provider verification and settlement are performed by the background worker.
 */
export function createPaystackWebhookRouter({
  webhookSecret,
  eventStore,
  now,
}) {
  if (typeof webhookSecret !== "string" || !webhookSecret.startsWith("whsec_")
    || Buffer.byteLength(webhookSecret, "utf8") < 32) {
    throw new TypeError("A Paystack webhook signing secret is required.");
  }
  if (!eventStore || typeof eventStore.enqueue !== "function") {
    throw new TypeError("A durable webhook event store is required.");
  }

  const router = Router();

  router.post("/", async (req, res) => {
    const valid = verifyPaystackWebhookSignature({
      rawBody: req.rawBody,
      signatureHeader: req.get("paystack-signature"),
      webhookSecret,
      ...(now ? { now } : {}),
    });
    if (!valid) return res.status(401).json({ error: "Invalid webhook signature." });

    let event;
    try {
      if (!Buffer.isBuffer(req.rawBody)) return res.status(400).json({ error: "Invalid webhook body." });
      event = JSON.parse(req.rawBody.toString("utf8"));
    } catch {
      return res.status(400).json({ error: "Invalid webhook body." });
    }

    const eventType = event?.event;
    const chargeReference = event?.data?.reference;
    const refundTransactionReference = event?.data?.transaction_reference
      || event?.data?.transaction?.reference;
    const refundEvents = ["refund.pending", "refund.processing", "refund.needs-attention", "refund.failed", "refund.processed"];
    const isRefundEvent = refundEvents.includes(eventType) && event?.data?.domain === "test"
      && typeof refundTransactionReference === "string" && /^kizzpay_[a-f0-9]{32}$/.test(refundTransactionReference);
    const reference = isRefundEvent ? refundTransactionReference : chargeReference;
    const supportedCharge = eventType === "charge.success"
      && typeof chargeReference === "string" && /^kizzpay_[a-f0-9]{32}$/.test(chargeReference);
    const supportedTransfer = ["transfer.success", "transfer.failed", "transfer.reversed"].includes(eventType)
      && typeof chargeReference === "string" && /^kizzpay_wd_[a-f0-9]{32}$/.test(chargeReference);
    if (!supportedCharge && !supportedTransfer && !isRefundEvent) return res.sendStatus(200);

    try {
      const queued = await eventStore.enqueue({
        rawBody: req.rawBody,
        eventType: event.event,
        reference,
      });
      return res.status(200).json({
        received: true,
        queued: queued.created === true || queued.requeued === true,
        duplicate: queued.created !== true && queued.requeued !== true,
      });
    } catch (error) {
      console.error("Paystack webhook enqueue failed:", error?.code || "WEBHOOK_ENQUEUE_FAILED");
      return res.status(503).json({ error: "Webhook receipt is temporarily unavailable." });
    }
  });

  return router;
}

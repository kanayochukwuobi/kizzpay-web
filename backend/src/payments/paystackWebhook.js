import { createHmac, timingSafeEqual } from "node:crypto";
import { Router } from "express";

export function getPaystackWebhookSecret(env = process.env) {
  const secret = typeof env.PAYSTACK_WEBHOOK_SECRET === "string"
    ? env.PAYSTACK_WEBHOOK_SECRET.trim()
    : "";
  if (!secret) return null;
  if (!secret.startsWith("whsec_") || secret.length <= "whsec_".length || /\s/.test(secret)) {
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
    || !webhookSecret.startsWith("whsec_") || typeof signatureHeader !== "string") {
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
 * Public Paystack webhook endpoint. A valid event is only a notification:
 * the payment is loaded from trusted storage and independently verified with
 * the provider before the funding service can post a wallet ledger entry.
 */
export function createPaystackWebhookRouter({
  webhookSecret,
  paymentStore,
  fundingService,
  now,
}) {
  if (typeof webhookSecret !== "string" || !webhookSecret.startsWith("whsec_")) {
    throw new TypeError("A Paystack webhook signing secret is required.");
  }
  if (!paymentStore || typeof paymentStore.get !== "function") {
    throw new TypeError("A trusted payment store is required.");
  }
  if (!fundingService || typeof fundingService.verify !== "function") {
    throw new TypeError("A wallet funding verifier is required.");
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

    if (!event || event.event !== "charge.success") {
      return res.sendStatus(200);
    }

    const reference = event.data?.reference;
    if (typeof reference !== "string" || !/^kizzpay_[a-f0-9]{32}$/.test(reference)) {
      return res.sendStatus(200);
    }

    try {
      const payment = await paymentStore.get(reference);
      if (!payment) return res.sendStatus(200);

      const result = await fundingService.verify({
        ownerUid: payment.ownerUid,
        reference,
      });

      if (result.status !== "credited" || result.credited !== true) {
        // charge.success is not acknowledged until the owner-bound wallet
        // settlement is complete. Paystack may retry while verification catches up.
        return res.status(503).json({ error: "Payment settlement is not confirmed yet." });
      }
      return res.sendStatus(200);
    } catch (error) {
      console.error("Paystack webhook processing failed:", error?.code || "PAYMENT_WEBHOOK_ERROR");
      return res.status(503).json({ error: "Webhook processing is temporarily unavailable." });
    }
  });

  return router;
}

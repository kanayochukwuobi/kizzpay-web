import { Router } from "express";

const SAFE_CLIENT_ERRORS = new Map([
  ["PAYMENT_AMOUNT_TOO_SMALL", 400],
  ["PAYMENT_NOT_FOUND", 404],
  ["PAYMENT_STATE_CONFLICT", 409],
]);

export function createPaymentRouter({ requireFirebaseAuth, fundingService }) {
  if (typeof requireFirebaseAuth !== "function") {
    throw new TypeError("Payment routes require Firebase authentication middleware.");
  }
  if (!fundingService
    || typeof fundingService.initialize !== "function"
    || typeof fundingService.verify !== "function") {
    throw new TypeError("Payment routes require a wallet funding service.");
  }

  const router = Router();
  router.use(requireFirebaseAuth);

  router.post("/initialize", async (req, res) => {
    const amount = req.body?.amount;
    if (typeof amount !== "string") {
      return res.status(400).json({ error: "Amount must be supplied as a decimal string." });
    }

    try {
      const result = await fundingService.initialize({
        ownerUid: req.firebaseUser.uid,
        amount,
      });
      return res.set("Cache-Control", "no-store").status(201).json({ payment: result });
    } catch (error) {
      const status = SAFE_CLIENT_ERRORS.get(error?.code)
        || (error instanceof TypeError || error instanceof RangeError ? 400 : 500);
      if (status === 500) {
        console.error("Wallet funding initialization failed:", error?.code || error?.message);
        return res.status(500).json({ error: "Unable to initialize wallet funding right now." });
      }
      return res.status(status).json({ error: error.message });
    }
  });

  router.post("/verify", async (req, res) => {
    const reference = req.body?.reference;
    if (typeof reference !== "string") {
      return res.status(400).json({ error: "A payment reference is required." });
    }

    try {
      const result = await fundingService.verify({
        ownerUid: req.firebaseUser.uid,
        reference,
      });
      return res.set("Cache-Control", "no-store").json({ payment: result });
    } catch (error) {
      const status = SAFE_CLIENT_ERRORS.get(error?.code)
        || (error instanceof TypeError || error instanceof RangeError ? 400 : 500);
      if (status === 500) {
        console.error("Wallet funding verification failed:", error?.code || error?.message);
        return res.status(500).json({ error: "Unable to verify this payment right now." });
      }
      return res.status(status).json({ error: error.message });
    }
  });

  return router;
}

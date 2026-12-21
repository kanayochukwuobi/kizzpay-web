import { Router } from "express";

function statusForFundingError(error) {
  switch (error?.code) {
    case "PAYMENT_NOT_FOUND":
      return 404;
    case "PAYMENT_AMOUNT_TOO_SMALL":
      return 400;
    case "PAYMENT_STATE_CONFLICT":
    case "PAYMENT_LEDGER_CONFLICT":
    case "LEDGER_IDEMPOTENCY_CONFLICT":
      return 409;
    default:
      return error instanceof TypeError ? 400 : 500;
  }
}

/**
 * Customer funding routes. The owner UID is always taken from verified
 * Firebase middleware; request bodies never select an account owner.
 */
export function createWalletFundingRouter({ requireFirebaseAuth, fundingService }) {
  if (typeof requireFirebaseAuth !== "function") {
    throw new TypeError("Wallet funding routes require Firebase authentication middleware.");
  }
  if (!fundingService || typeof fundingService.initialize !== "function"
    || typeof fundingService.verify !== "function") {
    throw new TypeError("Wallet funding routes require a funding service.");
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
        customerEmail: req.firebaseUser.email,
      });
      return res.status(201).set("Cache-Control", "no-store").json(result);
    } catch (error) {
      console.error("Wallet funding initialization failed:", error?.code || error?.message);
      const status = statusForFundingError(error);
      return res.status(status).json({
        error: status === 400 ? error.message : "Unable to initialize wallet funding right now.",
      });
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
      const status = result.status === "pending" ? 202 : 200;
      return res.status(status).set("Cache-Control", "no-store").json(result);
    } catch (error) {
      console.error("Wallet funding verification failed:", error?.code || error?.message);
      const status = statusForFundingError(error);
      return res.status(status).json({
        error: status === 400 || status === 404
          ? error.message
          : "Unable to verify this payment right now.",
      });
    }
  });

  return router;
}

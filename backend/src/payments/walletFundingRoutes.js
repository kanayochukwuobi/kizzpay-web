import { Router } from "express";
import { createBoundedUserRateLimiter } from "../security/boundedUserRateLimiter.js";

function createUserRateLimiter({ windowMs, maxRequests, operation }) {
  return createBoundedUserRateLimiter({
    windowMs, maxRequests, keyFor: (req) => operation + ":" + (req.firebaseUser?.uid || ""),
    message: "Too many payment requests. Please wait before trying again.",
    includeRateLimitHeaders: true,
  });
}

function statusForFundingError(error) {
  switch (error?.code) {
    case "PAYMENT_NOT_FOUND":
      return 404;
    case "PAYMENT_AMOUNT_TOO_SMALL":
      return 400;
    case "PAYMENT_STATE_CONFLICT":
    case "PAYMENT_LEDGER_CONFLICT":
    case "LEDGER_IDEMPOTENCY_CONFLICT":
    case "IDEMPOTENCY_KEY_REUSED":
    case "PAYMENT_INITIALIZATION_CONFLICT":
      return 409;
    default:
      return error instanceof TypeError ? 400 : 500;
  }
}

/**
 * Customer funding routes. The owner UID is always taken from verified
 * Firebase middleware; request bodies never select an account owner.
 */
export function createWalletFundingRouter({ requireFirebaseAuth, fundingService, localMockPaymentProvider, paymentStore }) {
  if (typeof requireFirebaseAuth !== "function") {
    throw new TypeError("Wallet funding routes require Firebase authentication middleware.");
  }
  if (!fundingService || typeof fundingService.initialize !== "function"
    || typeof fundingService.verify !== "function"
    || typeof fundingService.abandonCheckout !== "function") {
    throw new TypeError("Wallet funding routes require a funding service.");
  }

  const router = Router();
  router.use(requireFirebaseAuth);

  router.post("/initialize", createUserRateLimiter({ windowMs: 60_000, maxRequests: 10, operation: "funding-initialize" }), async (req, res) => {
    const amount = req.body?.amount;
    const idempotencyKey = req.get("Idempotency-Key");
    if (typeof amount !== "string") {
      return res.status(400).json({ error: "Amount must be supplied as a decimal string." });
    }
    if (typeof idempotencyKey !== "string" || !/^[A-Za-z0-9_-]{20,128}$/.test(idempotencyKey)) {
      return res.status(400).set("Cache-Control", "no-store").json({
        error: "A valid Idempotency-Key header is required for wallet funding.",
      });
    }

    try {
      const result = await fundingService.initialize({
        ownerUid: req.firebaseUser.uid,
        amount,
        customerEmail: req.firebaseUser.email,
        idempotencyKey,
      });
      const responseStatus = result.status === "credited"
        ? 200
        : result.replayed
          ? (result.authorizationUrl ? 200 : 202)
          : 201;
      return res.status(responseStatus).set("Cache-Control", "no-store").json({
        reference: result.reference,
        amountMinor: result.amountMinor,
        currency: result.currency,
        status: result.status,
        authorizationUrl: result.authorizationUrl,
        replayed: result.replayed === true,
        message: result.message,
      });
    } catch (error) {
      console.error("Wallet funding initialization failed:", error?.code || error?.message);
      if (typeof error?.paymentReference === "string"
        && /^kizzpay_[a-f0-9]{32}$/.test(error.paymentReference)
        && error.paymentStatus === "pending"
        && Number.isSafeInteger(error.paymentAmountMinor)) {
        return res.status(202).set("Cache-Control", "no-store").json({
          reference: error.paymentReference,
          amountMinor: error.paymentAmountMinor,
          currency: "NGN",
          status: "pending",
          authorizationUrl: null,
          message: "The provider response was interrupted. This payment remains pending and can be checked safely.",
        });
      }
      const status = statusForFundingError(error);
      return res.status(status).set("Cache-Control", "no-store").json({
        error: status === 400 ? error.message : "Unable to initialize wallet funding right now.",
      });
    }
  });

  router.post("/reconcile", createUserRateLimiter({ windowMs: 60_000, maxRequests: 3, operation: "funding-reconcile" }), async (req, res) => {
    const references = req.body?.references;
    if (!Array.isArray(references) || references.length < 1 || references.length > 5
      || references.some((reference) => typeof reference !== "string"
        || !/^kizzpay_[a-f0-9]{32}$/.test(reference))) {
      return res.status(400).set("Cache-Control", "no-store").json({
        error: "Supply between 1 and 5 valid payment references.",
      });
    }

    const uniqueReferences = [...new Set(references)];
    const results = await Promise.all(uniqueReferences.map(async (reference) => {
      try {
        return await fundingService.verify({ ownerUid: req.firebaseUser.uid, reference });
      } catch {
        return { reference, status: "unavailable", credited: false };
      }
    }));
    return res.set("Cache-Control", "no-store").json({ results });
  });

  router.post("/abandon", createUserRateLimiter({ windowMs: 60_000, maxRequests: 6, operation: "funding-abandon" }), async (req, res) => {
    const reference = req.body?.reference;
    if (typeof reference !== "string" || !/^kizzpay_[a-f0-9]{32}$/.test(reference)) {
      return res.status(400).set("Cache-Control", "no-store").json({
        error: "A valid payment reference is required.",
      });
    }
    try {
      const result = await fundingService.abandonCheckout({
        ownerUid: req.firebaseUser.uid,
        reference,
      });
      return res.set("Cache-Control", "no-store").json(result);
    } catch (error) {
      console.error("Wallet funding checkout expiry failed:", error?.code || "CHECKOUT_ABANDON_FAILED");
      const status = statusForFundingError(error);
      return res.status(status).set("Cache-Control", "no-store").json({
        code: typeof error?.code === "string" ? error.code : "CHECKOUT_ABANDON_FAILED",
        error: status === 400 || status === 404
          ? error.message
          : "Unable to close this checkout session right now.",
      });
    }
  });

  // A successful-payment simulator is exposed only when the server has selected
  // the guarded local_mock provider. It marks the provider-side test payment as
  // successful; the normal /verify route remains responsible for wallet credit.
  if (localMockPaymentProvider?.name === "local_mock"
    && typeof localMockPaymentProvider.completeForTest === "function"
    && paymentStore && typeof paymentStore.get === "function") {
    router.post("/test/complete", createUserRateLimiter({
      windowMs: 60_000, maxRequests: 6, operation: "local-mock-funding-complete",
    }), async (req, res) => {
      const reference = req.body?.reference;
      if (typeof reference !== "string" || !/^kizzpay_[a-f0-9]{32}$/.test(reference)) {
        return res.status(400).set("Cache-Control", "no-store").json({
          code: "PAYMENT_REFERENCE_INVALID",
          error: "A valid local test payment reference is required.",
        });
      }

      try {
        const payment = await paymentStore.get(reference);
        if (!payment || payment.ownerUid !== req.firebaseUser.uid) {
          return res.status(404).set("Cache-Control", "no-store").json({
            code: "PAYMENT_NOT_FOUND",
            error: "Payment was not found.",
          });
        }
        if (payment.status !== "pending"
          || payment.initializationStatus !== "ready"
          || payment.customerCheckoutState === "abandoned") {
          return res.status(409).set("Cache-Control", "no-store").json({
            code: "PAYMENT_STATE_CONFLICT",
            error: "This local checkout can no longer be completed.",
          });
        }

        const completion = await localMockPaymentProvider.completeForTest(reference);
        if (!completion || completion.reference !== reference || completion.status !== "success"
          || completion.domain !== "test" || completion.amountMinor !== payment.amountMinor
          || completion.currency !== payment.currency) {
          const error = new Error("The local test provider returned an invalid completion result.");
          error.code = "PAYMENT_PROVIDER_RESPONSE_INVALID";
          throw error;
        }

        return res.status(200).set("Cache-Control", "no-store").json({
          reference,
          status: "success",
          credited: false,
          amountMinor: payment.amountMinor,
          currency: payment.currency,
          message: "The local simulator marked this payment successful. KizzPay will verify it before crediting the wallet.",
        });
      } catch (error) {
        const status = statusForFundingError(error);
        console.error("Local mock checkout completion failed:", error?.code || "LOCAL_MOCK_COMPLETION_FAILED");
        return res.status(status).set("Cache-Control", "no-store").json({
          code: typeof error?.code === "string" ? error.code : "LOCAL_MOCK_COMPLETION_FAILED",
          error: status === 409
            ? "This local checkout cannot be completed again."
            : "Unable to complete the local test checkout.",
        });
      }
    });
  }

  router.post("/verify", createUserRateLimiter({ windowMs: 60_000, maxRequests: 30, operation: "funding-verify" }), async (req, res) => {
    const reference = req.body?.reference;
    if (typeof reference !== "string") {
      return res.status(400).json({ error: "A payment reference is required." });
    }

    try {
      const result = await fundingService.verify({
        ownerUid: req.firebaseUser.uid,
        reference,
      });
      const status = ["pending", "refund_verification_unavailable"].includes(result.status) ? 202 : 200;
      return res.status(status).set("Cache-Control", "no-store").json(result);
    } catch (error) {
      console.error("Wallet funding verification failed:", error?.code || error?.message);
      const status = statusForFundingError(error);
      return res.status(status).set("Cache-Control", "no-store").json({
        code: typeof error?.code === "string" ? error.code : "PAYMENT_VERIFICATION_FAILED",
        error: status === 400 || status === 404
          ? error.message
          : "Unable to verify this payment right now.",
      });
    }
  });

  return router;
}

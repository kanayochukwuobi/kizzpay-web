/**
 * Paystack Test Mode adapter for KizzPay wallet funding.
 *
 * This adapter accepts Paystack Test Mode secret or restricted API keys only. It never logs credentials
 * or provider response bodies. Live payment processing is intentionally
 * unsupported by this module.
 */

const PAYSTACK_API = "https://api.paystack.co";

function providerError(code = "PAYMENT_PROVIDER_UNAVAILABLE") {
  const error = new Error("The payment provider is temporarily unavailable.");
  error.code = code;
  return error;
}

function requireTestSecret(secretKey) {
  if (typeof secretKey !== "string" || !/^(?:sk|rk)_test_[A-Za-z0-9]+$/.test(secretKey)) {
    throw new TypeError("A valid Paystack Test Mode API key is required.");
  }
}

function validEmail(email) {
  return typeof email === "string"
    && email.length <= 254
    && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

async function readPaystackResponse(response) {
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw providerError();
  }
  if (!response.ok || payload?.status !== true || !payload?.data) {
    const code = response.status === 401 || response.status === 403
      ? "PAYMENT_PROVIDER_AUTHORIZATION_FAILED"
      : response.status === 429
        ? "PAYMENT_PROVIDER_RATE_LIMITED"
        : "PAYMENT_PROVIDER_UNAVAILABLE";
    throw providerError(code);
  }
  return payload.data;
}

export function createPaystackTestProvider({ secretKey, callbackUrl, fetchImpl = globalThis.fetch }) {
  requireTestSecret(secretKey);
  if (typeof fetchImpl !== "function") {
    throw new TypeError("A fetch implementation is required.");
  }

  async function request(path, options = {}) {
    let response;
    try {
      response = await fetchImpl(`${PAYSTACK_API}${path}`, {
        ...options,
        headers: {
          Authorization: `Bearer ${secretKey}`,
          Accept: "application/json",
          ...(options.headers || {}),
        },
        signal: options.signal || AbortSignal.timeout(15000),
      });
    } catch {
      throw providerError();
    }
    return readPaystackResponse(response);
  }

  return Object.freeze({
    name: "paystack_test",

    async initialize({ reference, amountMinor, currency, customerUid, customerEmail }) {
      if (typeof reference !== "string" || !/^kizzpay_[a-f0-9]{32}$/.test(reference)) {
        throw new TypeError("A valid KizzPay payment reference is required.");
      }
      if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0 || currency !== "NGN") {
        throw new TypeError("Paystack Test Mode requires a positive NGN amount in minor units.");
      }
      if (typeof customerUid !== "string" || !customerUid.trim()) {
        throw new TypeError("An authenticated customer is required.");
      }
      if (!validEmail(customerEmail)) {
        throw new TypeError("A verified customer email is required for Paystack checkout.");
      }

      const data = await request("/transaction/initialize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: customerEmail,
          amount: amountMinor,
          currency: "NGN",
          reference,
          ...(callbackUrl ? { callback_url: callbackUrl } : {}),
          metadata: {
            customer_uid: customerUid.trim(),
            kizzpay_reference: reference,
            ...(callbackUrl ? {
              cancel_action: (() => {
                const cancelUrl = new URL(callbackUrl);
                cancelUrl.searchParams.set("cancelled", "1");
                cancelUrl.searchParams.set("reference", reference);
                return cancelUrl.toString();
              })(),
            } : {}),
          },
        }),
      });

      let checkoutUrl;
      try {
        checkoutUrl = new URL(data.authorization_url);
      } catch {
        throw providerError();
      }
      if (data.reference !== reference
        || typeof data.access_code !== "string" || !data.access_code.trim()
        || checkoutUrl.protocol !== "https:"
        || checkoutUrl.hostname !== "checkout.paystack.com"
        || (checkoutUrl.port && checkoutUrl.port !== "443")
        || checkoutUrl.username || checkoutUrl.password) {
        throw providerError();
      }

      return Object.freeze({
        reference,
        status: "pending",
        authorizationUrl: data.authorization_url,
        accessCode: typeof data.access_code === "string" && data.access_code.trim()
          ? data.access_code.trim() : null,
        message: "Continue to Paystack Test Mode checkout.",
      });
    },

    async verify({ reference, expectedAmountMinor, expectedCurrency, expectedCustomerUid }) {
      if (typeof reference !== "string" || !/^kizzpay_[a-f0-9]{32}$/.test(reference)) {
        throw new TypeError("A valid KizzPay payment reference is required.");
      }

      const data = await request(`/transaction/verify/${encodeURIComponent(reference)}`);
      const metadata = data.metadata && typeof data.metadata === "object" ? data.metadata : {};
      let reason = null;
      if (data.reference !== reference) reason = "reference_mismatch";
      else if (data.amount !== expectedAmountMinor) reason = "amount_mismatch";
      else if (data.currency !== expectedCurrency || expectedCurrency !== "NGN") reason = "currency_mismatch";
      else if (metadata.customer_uid !== expectedCustomerUid) reason = "owner_metadata_mismatch";
      else if (metadata.kizzpay_reference !== reference) reason = "kizzpay_reference_mismatch";
      else if (data.status !== "success") reason = "transaction_not_successful";

      const providerStatus = typeof data.status === "string" ? data.status.toLowerCase() : "unknown";
      // Only terminal provider outcomes become terminal KizzPay states.
      // Unknown/in-progress states remain pending until Paystack confirms.
      const terminalStatus = providerStatus === "failed" ? "failed"
        : providerStatus === "abandoned" ? "abandoned"
          : providerStatus === "success" && reason === null ? "successful"
            : "pending";

      return Object.freeze({
        verified: terminalStatus === "successful",
        status: terminalStatus,
        providerStatus,
        reason,
        reference: typeof data.reference === "string" ? data.reference : null,
        amountMinor: Number.isSafeInteger(data.amount) ? data.amount : null,
        currency: typeof data.currency === "string" ? data.currency : null,
      });
    },
  });
}

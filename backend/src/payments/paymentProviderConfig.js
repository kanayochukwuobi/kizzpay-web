import { createPaystackTestProvider } from "./paystackTestProvider.js";

/**
 * Explicit payment-provider selection.
 *
 * Payments default to disabled. This configuration intentionally supports
 * Paystack Test Mode only; live credentials and live provider modes are
 * rejected rather than silently accepted.
 */
export function createConfiguredPaymentProvider({
  env = process.env,
  fetchImpl = globalThis.fetch,
} = {}) {
  const selected = typeof env.PAYMENT_PROVIDER === "string"
    ? env.PAYMENT_PROVIDER.trim().toLowerCase()
    : "disabled";

  if (selected === "" || selected === "disabled") {
    return null;
  }

  if (selected !== "paystack_test") {
    throw new Error("Unsupported payment provider. Only disabled and paystack_test are allowed.");
  }

  const secretKey = env.PAYSTACK_SECRET_KEY;
  if (typeof secretKey !== "string" || !/^(?:sk|rk)_test_[A-Za-z0-9]+$/.test(secretKey)) {
    throw new Error("Paystack Test Mode requires a valid sk_test_ or rk_test_ API key.");
  }

  let callbackUrl;
  try {
    const configuredFrontend = String(env.FRONTEND_URL || (env.NODE_ENV !== "production" ? "http://localhost:3000" : ""));
    const frontend = new URL(configuredFrontend);
    const isLoopback = ["localhost", "127.0.0.1", "[::1]"].includes(frontend.hostname);
    // Paystack redirects the customer's browser, so a loopback callback is
    // valid for local testing even though Paystack cannot call localhost as a webhook.
    if ((frontend.protocol === "https:" && !isLoopback)
      || (frontend.protocol === "http:" && isLoopback)) {
      callbackUrl = new URL("/dashboard/fund-wallet", frontend.origin).toString();
    }
  } catch {
    callbackUrl = undefined;
  }

  return createPaystackTestProvider({ secretKey, callbackUrl, fetchImpl });
}

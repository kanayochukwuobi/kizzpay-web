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

  return createPaystackTestProvider({ secretKey, fetchImpl });
}

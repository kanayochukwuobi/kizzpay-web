import { createPaystackTestProvider } from "./paystackTestProvider.js";
import { createTestPaymentProvider } from "./testPaymentProvider.js";
import { assertLocalMockCheckoutEnvironment } from "./localMockCheckoutGuard.js";

/**
 * Payments default to disabled. Paystack Test Mode is the only hosted
 * provider. local_mock is an isolated browser acceptance adapter and is
 * accepted only with the fail-closed emulator guard.
 */
export function createConfiguredPaymentProvider({
  env = process.env,
  fetchImpl = globalThis.fetch,
} = {}) {
  const selected = typeof env.PAYMENT_PROVIDER === "string"
    ? env.PAYMENT_PROVIDER.trim().toLowerCase()
    : "disabled";

  if (selected === "" || selected === "disabled") return null;

  if (selected === "local_mock") {
    const safety = assertLocalMockCheckoutEnvironment(env);
    const frontend = new URL(String(env.FRONTEND_URL || "http://localhost:3000"));
    if (!["localhost", "127.0.0.1", "[::1]"].includes(frontend.hostname)
      || frontend.protocol !== "http:") {
      throw new Error("Local mock checkout requires an HTTP loopback frontend URL.");
    }
    const testProvider = createTestPaymentProvider();
    return Object.freeze({
      name: "local_mock",
      async initialize(input) {
        const result = await testProvider.initialize(input);
        return Object.freeze({
          ...result,
          authorizationUrl: new URL(
            "/__test/checkout/" + encodeURIComponent(result.reference),
            frontend.origin,
          ).toString(),
        });
      },
      verify: (input) => testProvider.verify(input),
      listRefundsForTransaction: (input) => testProvider.listRefundsForTransaction(input),
      completeForTest: (reference) => testProvider.completeForTest(reference),
      emulatorProjectId: safety.projectId,
    });
  }

  if (selected !== "paystack_test") {
    throw new Error("Unsupported payment provider. Only disabled, paystack_test, and guarded local_mock are allowed.");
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
    if ((frontend.protocol === "https:" && !isLoopback)
      || (frontend.protocol === "http:" && isLoopback)) {
      callbackUrl = new URL("/dashboard/fund-wallet", frontend.origin).toString();
    }
  } catch {
    callbackUrl = undefined;
  }

  return createPaystackTestProvider({ secretKey, callbackUrl, fetchImpl });
}

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isAllowedPaystackCheckoutUrl } from "../lib/paystackCheckoutUrl.mjs";

test("Paystack hosted checkout accepts only the official HTTPS checkout origin", () => {
  assert.equal(isAllowedPaystackCheckoutUrl("https://checkout.paystack.com/abc123"), true);
  assert.equal(isAllowedPaystackCheckoutUrl("https://checkout.paystack.com:443/abc123"), true);
});

test("Paystack hosted checkout rejects untrusted, insecure and malformed destinations", () => {
  for (const value of [
    "http://checkout.paystack.com/session",
    "https://checkout.paystack.com.evil.example/session",
    "https://evil.example/checkout",
    "https://checkout.paystack.com.evil.example@evil.example/session",
    "https://user@checkout.paystack.com/session",
    "https://checkout.paystack.com:444/session",
    "",
    null,
    undefined,
  ]) {
    assert.equal(isAllowedPaystackCheckoutUrl(value), false, String(value));
  }
});

test("wallet funding navigates to the hosted Paystack page and does not load InlineJS", () => {
  const source = readFileSync(new URL("../app/dashboard/fund-wallet/page.tsx", import.meta.url), "utf8");
  assert.match(source, /isAllowedPaystackCheckoutUrl\(result\.authorizationUrl, \{/);
  assert.match(source, /window\.location\.assign\(result\.authorizationUrl\)/);
  assert.doesNotMatch(source, /PaystackPop|resumeTransaction|js\.paystack\.co\/v2\/inline\.js/);
});

test("returning from hosted checkout records abandonment and releases the funding form", () => {
  const source = readFileSync(new URL("../app/dashboard/fund-wallet/page.tsx", import.meta.url), "utf8");
  assert.ok(source.includes('window.addEventListener("pageshow", inspectHostedCheckoutReturn)'));
  assert.ok(source.includes("kizzpay_funding_checkout_departed_reference"));
  assert.ok(source.includes("/api/wallet-funding/abandon"));
  assert.ok(source.includes("result.checkoutAbandoned === true"));
  assert.ok(source.includes("releaseAbandonedFundingAttempt(targetReference, true)"));
});

test("fund wallet Back action is non-blocking and returns to Dashboard", () => {
  const source = readFileSync(new URL("../app/dashboard/fund-wallet/page.tsx", import.meta.url), "utf8");
  assert.ok(source.includes("function requestLeaveFundingPage() {"));
  assert.ok(source.includes('router.push("/dashboard")'));
  assert.doesNotMatch(source, /showLeaveDialog|Leave payment page\?/);
});

test("local mock checkout URLs are accepted only for explicit same-origin loopback development", () => {
  const previousNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "development";
  try {
    const options = { allowLocalMock: true, expectedOrigin: "http://localhost:3000" };
    assert.equal(
      isAllowedPaystackCheckoutUrl(
        "http://localhost:3000/__test/checkout/kizzpay_0123456789abcdef0123456789abcdef",
        options,
      ),
      true,
    );
    for (const value of [
      "http://127.0.0.1:3000/__test/checkout/kizzpay_0123456789abcdef0123456789abcdef",
      "http://localhost:3001/__test/checkout/kizzpay_0123456789abcdef0123456789abcdef",
      "http://localhost:3000/__test/checkout/not-a-reference",
      "https://localhost:3000/__test/checkout/kizzpay_0123456789abcdef0123456789abcdef",
    ]) {
      assert.equal(isAllowedPaystackCheckoutUrl(value, options), false, value);
    }
    assert.equal(
      isAllowedPaystackCheckoutUrl(
        "http://localhost:3000/__test/checkout/kizzpay_0123456789abcdef0123456789abcdef",
        { allowLocalMock: false, expectedOrigin: "http://localhost:3000" },
      ),
      false,
    );
  } finally {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
  }
});
test("local mock checkout offers authenticated success simulation and returns through normal verification", () => {
  const client = readFileSync(
    new URL("../app/%255F_test/checkout/[reference]/LocalMockCheckoutClient.tsx", import.meta.url),
    "utf8",
  );
  assert.match(client, /useAuth/);
  assert.match(client, /Simulate successful payment/);
  assert.match(client, /\/api\/wallet-funding\/test\/complete/);
  assert.match(client, /window\.location\.replace\(/);
  assert.match(client, /dashboard\/fund-wallet\?reference=/);
  assert.match(client, /Return to KizzPay without paying/);
});

test("local checkout route is server-guarded and returns after ten minutes", () => {
  const source = readFileSync(
    new URL("../app/%255F_test/checkout/[reference]/page.tsx", import.meta.url),
    "utf8",
  );
  const client = readFileSync(
    new URL("../app/%255F_test/checkout/[reference]/LocalMockCheckoutClient.tsx", import.meta.url),
    "utf8",
  );
  assert.match(source, /process\.env\.NODE_ENV !== "development"/);
  assert.match(source, /ALLOW_LOCAL_MOCK_CHECKOUT/);
  assert.match(source, /NEXT_PUBLIC_USE_FIREBASE_EMULATORS/);
  assert.match(client, /10 \* 60 \* 1000/);
  assert.match(client, /cancelled=1/);
});

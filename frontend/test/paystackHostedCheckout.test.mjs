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
  assert.match(source, /isAllowedPaystackCheckoutUrl\(result\.authorizationUrl\)/);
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

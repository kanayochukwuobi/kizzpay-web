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

test("returning from hosted checkout without a callback keeps the same payment pending", () => {
  const source = readFileSync(new URL("../app/dashboard/fund-wallet/page.tsx", import.meta.url), "utf8");
  assert.match(source, /const returnedWithoutProviderCallback =/);
  assert.ok(source.includes("setReference(candidate)"));
  assert.match(source, /Do not start another funding attempt until its status is confirmed/);
  assert.doesNotMatch(source, /recordCheckoutAbandonment/);
});

import test from "node:test";
import assert from "node:assert/strict";
import { createProviderIngressRateLimiter } from "../src/providerIngressRateLimiter.js";

function makeLimiter(name, calls) {
  return (req, _res, next) => {
    calls.push({ name, method: req.method, path: req.path });
    next();
  };
}

function response() {
  return {
    statusCode: 200,
    headers: {},
    set(name, value) { this.headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
  };
}

test("only the exact Paystack webhook POST path uses the dedicated ingress limiter", () => {
  const calls = [];
  const middleware = createProviderIngressRateLimiter({
    customerLimiter: makeLimiter("customer", calls),
    webhookLimiter: makeLimiter("webhook", calls),
    transferCallbackLimiter: makeLimiter("callback", calls),
  });
  for (const [method, path, expected] of [
    ["POST", "/webhooks/paystack", "webhook"],
    ["POST", "/webhooks/paystack/", "webhook"],
    ["GET", "/webhooks/paystack", "customer"],
    ["POST", "/webhooks/paystack/extra", "customer"],
  ]) {
    let next = false;
    middleware({ method, path }, response(), () => { next = true; });
    assert.equal(next, true);
    assert.equal(calls.at(-1).name, expected);
  }
});

test("only the exact one-segment transfer callback POST uses its dedicated ingress limiter", () => {
  const calls = [];
  const middleware = createProviderIngressRateLimiter({
    customerLimiter: makeLimiter("customer", calls),
    webhookLimiter: makeLimiter("webhook", calls),
    transferCallbackLimiter: makeLimiter("callback", calls),
  });
  for (const [method, path, expected] of [
    ["POST", "/paystack/transfer-approval/secret-token", "callback"],
    ["GET", "/paystack/transfer-approval/secret-token", "customer"],
    ["POST", "/paystack/transfer-approval", "customer"],
    ["POST", "/paystack/transfer-approval/secret-token/extra", "customer"],
    ["POST", "/paystack/transfer-approval/secret-token/extra/", "customer"],
  ]) {
    let next = false;
    middleware({ method, path }, response(), () => { next = true; });
    assert.equal(next, true);
    assert.equal(calls.at(-1).name, expected);
  }
});

test("provider ingress middleware requires all three limiters", () => {
  assert.throws(() => createProviderIngressRateLimiter({
    customerLimiter: () => {},
    webhookLimiter: () => {},
  }), /rate limiters are required/);
});

import test from "node:test";
import assert from "node:assert/strict";
import { createBoundedUserRateLimiter } from "../src/security/boundedUserRateLimiter.js";

function response() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    set(name, value) { this.headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
  };
}

test("user limiter preserves active quotas at capacity and admits new users after expiry", () => {
  let time = 1_800_000_000_000;
  const limiter = createBoundedUserRateLimiter({
    windowMs: 1_000, maxRequests: 1, maxTrackedUsers: 2, clock: () => time,
    includeRateLimitHeaders: true,
  });
  for (const uid of ["customer-a", "customer-b"]) {
    const res = response();
    let next = false;
    limiter({ firebaseUser: { uid } }, res, () => { next = true; });
    assert.equal(res.statusCode, 200);
    assert.equal(next, true);
  }

  const overflow = response();
  let overflowNext = false;
  limiter({ firebaseUser: { uid: "customer-c" } }, overflow, () => { overflowNext = true; });
  assert.equal(overflow.statusCode, 429);
  assert.equal(overflowNext, false);
  assert.equal(overflow.headers["RateLimit-Remaining"], "0");
  assert.equal(overflow.headers["Retry-After"], "1");

  const stillLimited = response();
  let stillLimitedNext = false;
  limiter({ firebaseUser: { uid: "customer-a" } }, stillLimited, () => { stillLimitedNext = true; });
  assert.equal(stillLimited.statusCode, 429);
  assert.equal(stillLimitedNext, false);

  time += 1_000;
  const afterExpiry = response();
  let afterExpiryNext = false;
  limiter({ firebaseUser: { uid: "customer-c" } }, afterExpiry, () => { afterExpiryNext = true; });
  assert.equal(afterExpiry.statusCode, 200);
  assert.equal(afterExpiryNext, true);
});

test("user limiter scopes counters by caller-selected operation and rejects missing identity", () => {
  let time = 1_800_000_000_000;
  const limiter = createBoundedUserRateLimiter({
    windowMs: 60_000, maxRequests: 1, maxTrackedUsers: 5,
    keyFor: (req) => req.firebaseUser?.uid + ":" + req.operation,
    clock: () => time,
  });
  for (const operation of ["funding", "withdrawal"]) {
    const res = response();
    limiter({ firebaseUser: { uid: "customer-a" }, operation }, res, () => {});
    assert.equal(res.statusCode, 200);
  }
  const missing = response();
  limiter({ firebaseUser: {} }, missing, () => {});
  assert.equal(missing.statusCode, 401);
});

test("user limiter never grows beyond its configured tracking capacity", () => {
  const limiter = createBoundedUserRateLimiter({
    windowMs: 60_000, maxRequests: 1, maxTrackedUsers: 1,
  });
  const first = response();
  limiter({ firebaseUser: { uid: "one" } }, first, () => {});
  const second = response();
  limiter({ firebaseUser: { uid: "two" } }, second, () => {});
  assert.equal(first.statusCode, 200);
  assert.equal(second.statusCode, 429);
});

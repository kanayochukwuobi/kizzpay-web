import test from "node:test";
import assert from "node:assert/strict";
import { createIpRateLimiter } from "../src/apiRateLimiter.js";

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

test("token bucket allows a short burst then enforces the sustained per-IP rate", () => {
  let time = 1_800_000_000_000;
  const limiter = createIpRateLimiter({
    maxRequests: 2, windowMs: 60_000, burstCapacity: 2, clock: () => time,
  });
  const req = { ip: "192.0.2.1", socket: {} };
  let nextCount = 0;
  for (let i = 0; i < 2; i++) limiter(req, response(), () => nextCount++);
  const blocked = response();
  limiter(req, blocked, () => nextCount++);
  assert.equal(nextCount, 2);
  assert.equal(blocked.statusCode, 429);
  assert.equal(blocked.headers["RateLimit-Limit"], "2");
  assert.equal(blocked.headers["RateLimit-Remaining"], "0");
  assert.equal(blocked.headers["Retry-After"], "30");
  time += 30_000;
  const afterRefill = response();
  limiter(req, afterRefill, () => nextCount++);
  assert.equal(afterRefill.statusCode, 200);
  assert.equal(nextCount, 3);
});

test("per-IP token buckets are independent across different source addresses", () => {
  const limiter = createIpRateLimiter({ maxRequests: 1, burstCapacity: 1 });
  let nextCount = 0;
  for (const ip of ["192.0.2.1", "192.0.2.2"]) {
    limiter({ ip, socket: {} }, response(), () => nextCount++);
  }
  assert.equal(nextCount, 2);
});

test("per-IP tracking map evicts old entries when its memory bound is reached", () => {
  const limiter = createIpRateLimiter({ maxRequests: 1, burstCapacity: 1, maxTrackedIps: 2 });
  for (const ip of ["192.0.2.1", "192.0.2.2", "192.0.2.3"]) {
    limiter({ ip, socket: {} }, response(), () => {});
  }
  const reintroduced = response();
  let nextCalled = false;
  limiter({ ip: "192.0.2.1", socket: {} }, reintroduced, () => { nextCalled = true; });
  assert.equal(reintroduced.statusCode, 200);
  assert.equal(nextCalled, true);
});

test("invalid rate limiter configuration is rejected", () => {
  assert.throws(() => createIpRateLimiter({ maxRequests: 0 }), /configuration is invalid/i);
  assert.throws(() => createIpRateLimiter({ burstCapacity: 0 }), /configuration is invalid/i);
});

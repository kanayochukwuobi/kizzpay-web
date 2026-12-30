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

test("per-IP tracking capacity never evicts active buckets or resets their quotas", () => {
  let time = 1_800_000_000_000;
  const limiter = createIpRateLimiter({
    maxRequests: 1, windowMs: 1_000, burstCapacity: 1, maxTrackedIps: 2, clock: () => time,
  });
  const first = response();
  const second = response();
  limiter({ ip: "192.0.2.1", socket: {} }, first, () => {});
  limiter({ ip: "192.0.2.2", socket: {} }, second, () => {});
  assert.equal(first.statusCode, 200);
  assert.equal(second.statusCode, 200);

  const unknownSource = response();
  let unknownNext = false;
  limiter({ ip: "192.0.2.3", socket: {} }, unknownSource, () => { unknownNext = true; });
  assert.equal(unknownSource.statusCode, 429);
  assert.equal(unknownNext, false);

  const originalSource = response();
  let originalNext = false;
  limiter({ ip: "192.0.2.1", socket: {} }, originalSource, () => { originalNext = true; });
  assert.equal(originalSource.statusCode, 429);
  assert.equal(originalNext, false);

  time += 2_000;
  const afterExpiry = response();
  let afterExpiryNext = false;
  limiter({ ip: "192.0.2.3", socket: {} }, afterExpiry, () => { afterExpiryNext = true; });
  assert.equal(afterExpiry.statusCode, 200);
  assert.equal(afterExpiryNext, true);
});

test("invalid rate limiter configuration is rejected", () => {
  assert.throws(() => createIpRateLimiter({ maxRequests: 0 }), /configuration is invalid/i);
  assert.throws(() => createIpRateLimiter({ burstCapacity: 0 }), /configuration is invalid/i);
});

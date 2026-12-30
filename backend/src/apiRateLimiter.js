export function createIpRateLimiter({
  windowMs = 60_000,
  maxRequests = 120,
  burstCapacity = 30,
  maxTrackedIps = 10_000,
  clock = Date.now,
} = {}) {
  if (![windowMs, maxRequests, burstCapacity, maxTrackedIps].every(Number.isInteger)
    || windowMs < 1_000 || maxRequests < 1 || burstCapacity < 1 || maxTrackedIps < 1) {
    throw new TypeError("IP rate limiter configuration is invalid.");
  }

  const refillPerMs = maxRequests / windowMs;
  const buckets = new Map();

  return function ipRateLimiter(req, res, next) {
    const now = clock();
    const key = String(req.ip || req.socket?.remoteAddress || "unknown");
    let bucket = buckets.get(key);

    if (!bucket) {
      if (buckets.size >= maxTrackedIps) {
        for (const [knownIp, knownBucket] of buckets) {
          if (now - knownBucket.updatedAt >= windowMs * 2) buckets.delete(knownIp);
        }
        // Never evict an active source bucket: doing so would reset that
        // source's quota and let address rotation bypass the rate limiter.
        if (buckets.size >= maxTrackedIps) {
          const oldest = buckets.values().next().value;
          const retryAfterSeconds = oldest
            ? Math.max(1, Math.ceil((oldest.updatedAt + windowMs * 2 - now) / 1000))
            : Math.max(1, Math.ceil(windowMs / 1000));
          res.set("RateLimit-Limit", String(maxRequests));
          res.set("RateLimit-Remaining", "0");
          res.set("Retry-After", String(retryAfterSeconds));
          return res.status(429).json({ error: "Rate limit capacity is temporarily full. Please try again shortly." });
        }
      }
      bucket = { tokens: burstCapacity, updatedAt: now };
      buckets.set(key, bucket);
    } else {
      const elapsed = Math.max(0, now - bucket.updatedAt);
      bucket.tokens = Math.min(burstCapacity, bucket.tokens + elapsed * refillPerMs);
      bucket.updatedAt = now;
      // Keep recently active sources at the end of the bounded LRU map.
      buckets.delete(key);
      buckets.set(key, bucket);
    }

    const remainingBeforeRequest = Math.max(0, bucket.tokens);
    if (bucket.tokens < 1) {
      const retryAfterSeconds = Math.max(1, Math.ceil((1 - bucket.tokens) / refillPerMs / 1000));
      res.set("RateLimit-Limit", String(maxRequests));
      res.set("RateLimit-Remaining", String(Math.floor(remainingBeforeRequest)));
      res.set("RateLimit-Reset", String(Math.ceil((now + (burstCapacity - bucket.tokens) / refillPerMs) / 1000)));
      res.set("Retry-After", String(retryAfterSeconds));
      return res.status(429).json({ error: "Too many requests. Please try again shortly." });
    }

    bucket.tokens -= 1;
    res.set("RateLimit-Limit", String(maxRequests));
    res.set("RateLimit-Remaining", String(Math.floor(bucket.tokens)));
    res.set("RateLimit-Reset", String(Math.ceil((now + (burstCapacity - bucket.tokens) / refillPerMs) / 1000)));
    return next();
  };
}

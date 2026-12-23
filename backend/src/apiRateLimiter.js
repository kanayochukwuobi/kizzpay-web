export function createIpRateLimiter({
  windowMs = 60_000,
  maxRequests = 120,
  maxTrackedIps = 10_000,
  clock = Date.now,
} = {}) {
  if (![windowMs, maxRequests, maxTrackedIps].every(Number.isInteger)
    || windowMs < 1_000 || maxRequests < 1 || maxTrackedIps < 1) {
    throw new TypeError("IP rate limiter configuration is invalid.");
  }

  const buckets = new Map();

  return function ipRateLimiter(req, res, next) {
    const now = clock();
    const key = String(req.ip || req.socket?.remoteAddress || "unknown");
    let bucket = buckets.get(key);

    if (!bucket || now - bucket.startedAt >= windowMs) {
      buckets.delete(key);
      if (buckets.size >= maxTrackedIps) {
        for (const [knownIp, knownBucket] of buckets) {
          if (now - knownBucket.startedAt >= windowMs) buckets.delete(knownIp);
        }
        while (buckets.size >= maxTrackedIps) {
          const oldestKey = buckets.keys().next().value;
          if (oldestKey === undefined) break;
          buckets.delete(oldestKey);
        }
      }
      bucket = { startedAt: now, count: 0 };
      buckets.set(key, bucket);
    } else {
      // Keep recently active sources at the end of the bounded LRU map.
      buckets.delete(key);
      buckets.set(key, bucket);
    }

    bucket.count += 1;
    const remaining = Math.max(0, maxRequests - bucket.count);
    res.set("RateLimit-Limit", String(maxRequests));
    res.set("RateLimit-Remaining", String(remaining));
    res.set("RateLimit-Reset", String(Math.ceil((bucket.startedAt + windowMs) / 1000)));

    if (bucket.count > maxRequests) {
      res.set("Retry-After", String(Math.max(1, Math.ceil((bucket.startedAt + windowMs - now) / 1000))));
      return res.status(429).json({ error: "Too many requests. Please try again shortly." });
    }
    return next();
  };
}

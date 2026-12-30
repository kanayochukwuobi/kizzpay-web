export function createBoundedUserRateLimiter({
  windowMs,
  maxRequests,
  maxTrackedUsers = 10_000,
  keyFor = (req) => req.firebaseUser?.uid,
  message = "Too many requests. Please try again shortly.",
  code,
  noStore = false,
  includeRateLimitHeaders = false,
  clock = Date.now,
}) {
  if (![windowMs, maxRequests, maxTrackedUsers].every(Number.isSafeInteger)
    || windowMs < 1_000 || maxRequests < 1 || maxTrackedUsers < 1
    || typeof keyFor !== "function" || typeof clock !== "function") {
    throw new TypeError("User rate limiter configuration is invalid.");
  }

  const buckets = new Map();

  return function boundedUserRateLimiter(req, res, next) {
    const uid = req.firebaseUser?.uid;
    if (typeof uid !== "string" || !uid.trim()) {
      const response = res.status(401);
      if (noStore) response.set("Cache-Control", "no-store");
      return response.json({ error: "Authentication is required." });
    }
    const key = keyFor(req);
    if (typeof key !== "string" || !key.trim()) {
      const response = res.status(401);
      if (noStore) response.set("Cache-Control", "no-store");
      return response.json({ error: "Authentication is required." });
    }

    const now = clock();
    let bucket = buckets.get(key);

    if (!bucket) {
      // Reclaim only expired windows. Never evict an active user's counter:
      // doing so would reset their quota and let account rotation bypass it.
      for (const [knownKey, knownBucket] of buckets) {
        if (now - knownBucket.startedAt >= windowMs) buckets.delete(knownKey);
      }
      if (buckets.size >= maxTrackedUsers) {
        let earliestExpiry = Number.POSITIVE_INFINITY;
        for (const knownBucket of buckets.values()) {
          earliestExpiry = Math.min(earliestExpiry, knownBucket.startedAt + windowMs);
        }
        const retryAfterSeconds = Number.isFinite(earliestExpiry)
          ? Math.max(1, Math.ceil((earliestExpiry - now) / 1000))
          : Math.max(1, Math.ceil(windowMs / 1000));
        const response = res.status(429);
        if (includeRateLimitHeaders) {
          response.set("RateLimit-Limit", String(maxRequests));
          response.set("RateLimit-Remaining", "0");
        }
        response.set("Retry-After", String(retryAfterSeconds));
        if (noStore) response.set("Cache-Control", "no-store");
        return response.json({
          error: "Rate limit capacity is temporarily full. Please try again shortly.",
          ...(typeof code === "string" ? { code } : {}),
        });
      }
      bucket = { startedAt: now, count: 0 };
      buckets.set(key, bucket);
    } else if (now - bucket.startedAt >= windowMs) {
      bucket = { startedAt: now, count: 0 };
      buckets.set(key, bucket);
    }

    bucket.count += 1;
    const remaining = Math.max(0, maxRequests - bucket.count);
    if (includeRateLimitHeaders) {
      res.set("RateLimit-Limit", String(maxRequests));
      res.set("RateLimit-Remaining", String(remaining));
      res.set("RateLimit-Reset", String(Math.ceil((bucket.startedAt + windowMs) / 1000)));
    }

    if (bucket.count > maxRequests) {
      const retryAfterSeconds = Math.max(1, Math.ceil((bucket.startedAt + windowMs - now) / 1000));
      res.set("Retry-After", String(retryAfterSeconds));
      if (noStore) res.set("Cache-Control", "no-store");
      return res.status(429).json({
        error: message,
        ...(typeof code === "string" ? { code } : {}),
      });
    }
    return next();
  };
}

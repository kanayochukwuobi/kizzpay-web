export function createProviderIngressRateLimiter({
  customerLimiter,
  webhookLimiter,
  transferCallbackLimiter,
}) {
  if ([customerLimiter, webhookLimiter, transferCallbackLimiter]
    .some((limiter) => typeof limiter !== "function")) {
    throw new TypeError("Provider ingress rate limiters are required.");
  }

  return function providerIngressRateLimiter(req, res, next) {
    if (req.method === "POST" && /^\/webhooks\/paystack\/?$/.test(req.path)) {
      return webhookLimiter(req, res, next);
    }
    if (req.method === "POST" && /^\/paystack\/transfer-approval\/[^/]+$/.test(req.path)) {
      return transferCallbackLimiter(req, res, next);
    }
    return customerLimiter(req, res, next);
  };
}

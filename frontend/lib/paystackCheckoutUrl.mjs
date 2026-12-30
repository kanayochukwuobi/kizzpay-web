export function isAllowedPaystackCheckoutUrl(value, {
  allowLocalMock = false,
  expectedOrigin = typeof window !== "undefined" ? window.location.origin : "",
} = {}) {
  if (typeof value !== "string" || !value.trim()) return false;
  try {
    const url = new URL(value);
    const isPaystack = url.protocol === "https:"
      && url.hostname === "checkout.paystack.com"
      && !url.port
      && !url.username
      && !url.password;
    if (isPaystack) return true;

    // The local route is accepted only when explicitly enabled by a dev build,
    // and only as a same-origin, loopback, reference-shaped checkout URL.
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    return allowLocalMock
      && process.env.NODE_ENV === "development"
      && loopback
      && url.protocol === "http:"
      && !url.port
      && !url.username
      && !url.password
      && url.origin === expectedOrigin
      && /^\/__test\/checkout\/kizzpay_[a-f0-9]{32}$/.test(url.pathname)
      && !url.search
      && !url.hash;
  } catch {
    return false;
  }
}

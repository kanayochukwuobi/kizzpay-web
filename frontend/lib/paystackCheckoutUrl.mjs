export function isAllowedPaystackCheckoutUrl(value) {
  if (typeof value !== "string" || !value.trim()) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:"
      && url.hostname === "checkout.paystack.com"
      && !url.port
      && !url.username
      && !url.password;
  } catch {
    return false;
  }
}

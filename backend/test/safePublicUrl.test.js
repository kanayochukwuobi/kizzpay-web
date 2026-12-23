import test from "node:test";
import assert from "node:assert/strict";
import { safePublicUrl } from "../src/safePublicUrl.js";

test("public URL validation accepts HTTPS and safe relative paths", () => {
  assert.equal(safePublicUrl("https://example.com/offer"), "https://example.com/offer");
  assert.equal(safePublicUrl("/images/promo.webp"), "/images/promo.webp");
});

test("public URL validation rejects executable, insecure and ambiguous URLs", () => {
  for (const value of [
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "http://example.com/image.png",
    "//example.com/image.png",
    "https://user:password@example.com/image.png",
    "https://example.com\\\\path",
    "https://example.com/line\nbreak",
    "   ",
  ]) assert.equal(safePublicUrl(value), "", value);
});

test("public URL validation rejects oversized values", () => {
  assert.equal(safePublicUrl("https://example.com/" + "a".repeat(2_050)), "");
});

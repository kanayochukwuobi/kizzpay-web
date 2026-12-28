# Mock Funding Checkout Lifecycle

**Scope:** Test-only acceptance model and browser demonstration. These fixtures are disconnected from payment providers, network APIs, authentication, credentials, and wallet data. They do not change the live Fund Wallet page.

## Acceptance rules

1. Start the five-minute checkout window only when the mock checkout has loaded, not while the customer is still entering an amount or while a checkout session is initializing.
2. Treat five minutes as a fixed maximum checkout-session lifetime. It is not a reliable inactivity detector: KizzPay cannot inspect every interaction inside a cross-origin provider checkout window.
3. On timeout, browser Back, Leave Page, or checkout cancellation, return the foreground experience to the Fund Wallet form and mark that checkout as abandoned in the customer-facing lifecycle.
4. Retain the old reference and attempt history for reconciliation. Do not erase the provider transaction or claim that the provider itself reported failure merely because the customer left.
5. A new attempt must use a new reference. Do not allow another checkout while the abandonment marker for the previous attempt has not been durably recorded.
6. A late provider success for an abandoned attempt must reconcile against that original reference. Credit is idempotent and must happen no more than once.
7. A late result for an older reference must not interrupt a newer checkout currently in progress.
8. A provider-pending result must not silently reactivate an abandoned checkout in the foreground.

## Unit tests

```sh
node --test frontend/test/fundingAttemptState.test.mjs frontend/test/mockFundingLifecycle.test.mjs
```

These deterministic tests do not wait five real minutes and make no external requests.

## Browser tests

Install the pinned browser-test tooling without changing the frontend manifest or lockfile:

```sh
npm install --no-save --package-lock=false --prefix frontend playwright@1.66.1
```

Install Chromium once:

```sh
frontend/node_modules/.bin/playwright install chromium
```

Run the real-browser mock tests:

```sh
node --test frontend/test/mockFundingBrowser.test.mjs
```

On Windows CMD, the Playwright executable is `frontend\\node_modules\\.bin\\playwright.cmd`.

The browser fixture is a standalone simulated screen served only on loopback. It has no provider SDK, external requests, credentials, or connection to wallet records. The browser tests shorten the timer using an injected test-only value; production-like default fixture behaviour remains five minutes.

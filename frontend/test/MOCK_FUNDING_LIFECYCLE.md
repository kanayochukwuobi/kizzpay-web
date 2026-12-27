# Mock Funding Checkout Lifecycle

**Scope:** Test-only acceptance model. This fixture is disconnected from payment providers, network APIs, authentication, credentials, and wallet data. It does not change the live Fund Wallet page.

## Acceptance rules

1. Start the five-minute checkout window only when the mock checkout has loaded, not while the customer is still entering an amount or while a checkout session is initializing.
2. Treat five minutes as a fixed maximum checkout-session lifetime. It is not a reliable inactivity detector: KizzPay cannot inspect every interaction inside a cross-origin provider checkout window.
3. On timeout, browser Back, Leave Page, or checkout cancellation, return the foreground experience to the Fund Wallet form and mark that checkout as abandoned in the customer-facing lifecycle.
4. Retain the old reference and attempt history for reconciliation. Do not erase the provider transaction or claim that the provider itself reported failure merely because the customer left.
5. A new attempt must use a new reference. Do not allow another checkout while the abandonment marker for the previous attempt has not been durably recorded.
6. A late provider success for an abandoned attempt must reconcile against that original reference. Credit is idempotent and must happen no more than once.
7. A late result for an older reference must not interrupt a newer checkout currently in progress.
8. A provider-pending result must not silently reactivate an abandoned checkout in the foreground.

## Running the mock tests

```sh
node --test frontend/test/fundingAttemptState.test.mjs frontend/test/mockFundingLifecycle.test.mjs
```

The suite uses a deterministic clock. It does not wait five real minutes and makes no external requests.

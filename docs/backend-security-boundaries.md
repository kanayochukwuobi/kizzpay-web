# Backend Authorization, Secrets and Firestore Security Review

Review target: `financial-readonly-hardening`

This document records source-level findings. It does not certify deployed infrastructure, Firebase project settings, hosting configuration, secret-manager configuration, or production data.

## 1. Authorization controls confirmed in source

### Firebase authentication

- Bearer Firebase ID tokens are verified by the backend.
- Token revocation is checked during verification.
- Email verification is required before protected API routes proceed.
- Administrator role is re-read from `users/{uid}` for each protected request.

### Administrator roles

- General catalogue administration requires Firebase authentication and a current Firestore role of `admin`.
- Sensitive owner-only routes additionally require a configured super-admin UID, matching verified email, and the Firestore admin role.
- Payment reconciliation and security-event history are super-admin protected.
- Internal platform risk thresholds are now read from a super-admin-only endpoint; the public feature endpoint returns customer-facing settings only.
- High-value administrative approval routes have separate owner authorization and recent-authentication checks.

### Route authorization map

| Route group | Required authorization |
|---|---|
| Catalogue data plans, games, promotions, services and airtime networks | Verified admin |
| Service-product management | Super admin |
| Payment reconciliation | Super admin |
| Security-event history | Super admin |
| Internal platform settings | Super admin |
| Customer wallet and funding-attempt history | Firebase-authenticated owner |
| Withdrawal register | Verified admin |
| High-value withdrawal approval and Paystack transfer approvals | Super admin |
| Paystack transfer callback | High-entropy configured callback token |

Public catalogue and product read routes are intentional customer-facing reads; they do not expose private payment, wallet or provider records.

## 2. Firestore rules confirmed in source

The reviewed rules deny browser-client access to:

- `walletAccounts`
- `walletLedger`
- `walletPayments`
- `walletFundingRequests`
- `paystackWebhookEvents`
- `paystackTransferAttempts`
- `paystackTransferAttemptResults`
- `withdrawalBeneficiaries`
- `withdrawalRequests`
- `customerTransactionPins`
- `securityEvents`

Other backend-owned metadata collections are also explicitly denied. No broad catch-all client read/write allowance was found in the reviewed rules; unmatched paths default to denial.

The `users/{uid}` rules allow a customer to read their own profile, create only a customer-role profile, and update a small set of non-privileged profile fields. Role and verification changes are not customer-editable.

These rules do not constrain Firebase Admin SDK access. Backend routes must continue enforcing ownership and role checks.

## 3. Secret-handling controls confirmed in source

- Root Git ignore rules cover `.env`, `.env.*` (while allowing example files), and common Firebase service-account JSON naming patterns.
- The tracked backend environment example contains placeholders rather than actual credentials.
- Firebase Admin initialization requires a configured credentials path and explicit project ID, and rejects a mismatched existing default Admin app.
- Transaction PIN functionality fails closed unless its pepper is at least 32 bytes.
- Signed pagination routes fail closed when their cursor secret is absent or too short.
- Paystack provider selection defaults to disabled and permits only the Test Mode key format.
- The transfer-approval callback is mounted only when its configured path token is at least 32 bytes.
- The security-log HMAC secret is optional; without it, raw IP addresses are not stored and the event has no network hash.

A source review cannot establish whether any secret has ever been committed historically, whether current deployment values are strong, or whether Firebase IAM permissions are least-privilege. Those require repository secret scanning and deployment-side review.


### Transaction PIN record integrity

Transaction PIN records are validated before status is reported or verification proceeds. The backend checks the salt format, canonical 64-byte derived hash, failed-attempt counter and lock timestamp. Malformed or incomplete records fail closed with a service-unavailable response and require support review; they are not treated as an unset PIN or as an incorrect customer attempt. The same validation is repeated inside the verification transaction to detect corrupted or changed state. Regression coverage has been added for malformed salts, hashes and lockout fields. These tests are authored but have not been executed.

## 4. Deployment-dependent risks requiring verification

### Trusted proxy and client IP handling

The Express application does not currently configure `trust proxy`. The in-memory IP limiter relies on Express `req.ip`.

- Direct-to-Node deployments can use the direct client address.
- Behind a reverse proxy, the observed address may be the proxy address unless the exact trusted proxy topology is configured.
- Trusting arbitrary forwarded headers is unsafe because clients may spoof them.

Before deployment, configure an exact trusted proxy hop count or CIDR set based on the actual hosting topology, then verify observed client addresses using controlled requests.

### Multi-instance rate limiting

The current IP limiter is in-memory and single-instance. It is not a shared quota across multiple backend instances. Production deployments with multiple instances need edge throttling or a shared rate-limit store.

### Transfer-approval callback URL token

The machine callback uses a high-entropy secret in the URL path and is deliberately excluded from the general IP rate limiter to avoid interfering with provider callback bursts.

The application security-event recorder redacts this token path. The deployment must also ensure reverse-proxy, hosting, tracing and access logs do not retain the unredacted callback URL. The token must be rotated if exposure is suspected.

### Firebase credentials and IAM

Verify the deployed Admin credential belongs to the intended Firebase project and has only the IAM permissions required by the backend. Prefer managed workload identity/Application Default Credentials in supported hosting environments rather than distributing long-lived service-account JSON keys.

### Security-event retention

The application writes a 90-day `expiresAt` field. Firestore TTL requires a separately configured and verified TTL policy for the `securityEvents` collection group. See `docs/security-event-retention.md`.

## 5. Audit durability limitation

Admin, security and account-session event writers now use stable event IDs, bounded retries and create-only Firestore writes.

However, the global admin mutation recorder observes the response after the route has completed. It cannot make the business mutation and audit write atomic. If the process stops after the response but before the audit write commits, the audit record may be missing.

A stronger guarantee requires a durable audit outbox or an audit record written as part of the same Firestore transaction/batch as the relevant administrative mutation. That must be implemented at the individual mutation boundary; it should not be simulated by an unawaited global response hook.


### Audit coverage and event-loss boundaries

- The global admin recorder writes after the response finishes. Its bounded retries reduce transient loss but do not provide atomicity with the admin mutation; a process exit or exhausted retries can leave a successful mutation without a durable audit row. Do not treat the global hook as a tamper-proof or complete audit ledger.
- Security-event recording is intentionally bounded to 60 persisted events per process per minute in the current server configuration. Events beyond the cap are counted in process memory and the previous-window count is attached to a later event. If no later event is recorded, or the process restarts, that count is not durable. This is an observability trade-off, not evidence that no additional events occurred.
- The security-event deduplication, write cap and IP rate limiter are process-local. Multiple backend instances do not share those counters; deployment-wide enforcement requires a shared rate-limit/telemetry store or edge controls.
- Session events are authenticated client-submitted activity markers. `login_succeeded` records a client report after authentication; `logout_initiated` records a request to log out, not proof that every token or session has been revoked. The per-UID session-event limit is also process-local.
- Stable event IDs and create-only writes protect retries of one in-memory write attempt from creating duplicates. They do not deduplicate a client retry that creates a new event ID, and they do not make the business mutation and audit event atomic.
- The durable remediation is a transactional audit outbox or mutation-specific audit writes committed with each sensitive admin mutation, plus shared telemetry for dropped-event counts and cross-instance limits. Until that exists, sensitive administrative actions should also be observable through the underlying resource state and independent operational monitoring.

## 6. Financial record relationships and read-only reconciliation

The reviewed wallet and payment code uses deterministic identities for financial links:

- Wallet ledger records are keyed by a hash of the owner UID and idempotency key.
- Funding ledger records use the idempotency identity `payment:<payment-reference>`.
- Withdrawal ledger records use `withdrawal:<withdrawal-request-id>`.
- Wallet summaries are keyed by owner, wallet type and currency; owner, wallet type, currency and reserved amount are checked when summaries are read.

The inspected funding verification service builds a balanced NGN journal and calls the atomic ledger writer with the payment reference, authenticated owner and provider-verification context. The writer validates the payment owner, reference, amount and wallet/clearing entries before using one Firestore transaction for the payment link, ledger entry and materialized wallet balance.

The withdrawal settlement writer similarly stores its withdrawal ledger, updates the spend-wallet summary and links the request within one Firestore transaction. The admin withdrawal register now performs a separate read-only integrity check for each displayed request. It derives the expected ledger ID from the owner and request ID, reconstructs the expected journal from the recorded amount, fee and transfer amount, and checks the stored owner, idempotency identity, fingerprint and journal entries.

The admin register exposes these read-only outcomes:

- `verified`: successful withdrawal and ledger journal agree.
- `missing_ledger`, `request_link_mismatch` or `ledger_mismatch`: the successful request does not have the expected link or journal.
- `ledger_without_successful_status`: an expected ledger document exists while the request is not successful.
- `invalid_request_record`: the request fields needed to validate the journal are malformed or incomplete.
- `verification_unavailable`: the ledger read failed; the register remains visible and marks the check as unavailable.
- `not_applicable`: there is no ledger posting expected for the request's current state.

These checks report inconsistencies; they do not write to payment, withdrawal, ledger or wallet records.

The register also compares each customer's aggregate `reservedMinor` with the sum of their active withdrawal requests in `reserved` or `pending` state. It validates the spend-wallet summary identity and amount fields and reports mismatches, missing/invalid summaries, malformed active requests or unavailable reads. This is an aggregate owner-level check repeated on rows in the current admin page; it does not repair, release or debit any balance.

Payment reconciliation also validates refund metadata before classifying a payment as reconciled. Refund statuses must belong to the supported state set, a recorded refund status must have a valid refund amount, the reported total cannot exceed the original payment amount, and a credited payment with a processed or partially processed refund must have `refundSettlementRequired: true`. Missing, false or malformed settlement flags are reported as `refund_wallet_reconciliation_flag_missing`; invalid statuses and amounts receive separate review classifications. These are read-only diagnostics: they do not repair refund records, reverse a wallet credit or settle a refund.

Paystack refund lookup now reads every reported page using the provider's `perPage`/`page` parameters and validates `total`, `skipped`, `perPage`, `page` and `pageCount` before classifying refunds. The adapter is bounded to ten pages of 100 records (1,000 rows); an exceeded bound, incomplete page, inconsistent offset/metadata, duplicate refund ID, unsupported refund status, wrong transaction/domain/currency, unsafe total or refund sum greater than the charged amount is treated as an unavailable/invalid provider lookup, never as evidence that no refund exists.

Paystack documents that the List Refunds endpoint only returns refunds within its last three years (1,099-day window). The funding service therefore refuses to treat an empty refund result as conclusive when a payment's creation timestamp is missing, invalid, in the future or outside that supported window. It returns `refund_history_coverage_unavailable` for manual review rather than inferring that no older refund exists.

When a previously credited payment cannot be refund-verified, the service now returns `refund_verification_unavailable` with `credited: false` and `previouslyCredited: true`. It does not alter the existing payment status, ledger or wallet balance; the webhook worker reschedules the event rather than completing it as credited. A newly verified success with no valid provider transaction ID or no refund-lookup capability also remains pending and is not posted to the wallet. The customer funding page distinguishes this from a never-credited payment and states that an existing wallet entry is unchanged; out-of-window records are directed to manual support review.

Regression cases now cover multi-page collection, bounded pagination, inconsistent offsets, unsupported refund records, excessive refund totals, missing transaction IDs, unavailable lookups on an already-credited payment, webhook retry behavior, the provider history-window limit and the HTTP 202 response. These tests are authored but not executed in this environment.

Payment reconciliation now checks the payment record's saved `ledgerId` separately from the deterministic ledger document and journal. It can distinguish a missing saved link, a link to the wrong ID and a saved link whose expected ledger document is absent (orphaned link). A matching ledger document alone is no longer enough to show a fully reconciled payment.

The funding idempotency reservation and its parent payment are created in the same Firestore transaction under deterministic document IDs. The admin reconciliation view now checks this relationship in both directions: payment records are checked against their referenced reservation, and a separate paginated scan checks each reservation against its expected payment parent. Both directions compare owner, reference, amount, currency, creation timestamp and the payment's reservation pointer/status. They also detect duplicate payment references and duplicate reservation references, and verify that payment document IDs match the SHA-256 identity derived from the reference.

The funding-request scan exposes orphaned reservation documents that would not appear in a payment-only scan. Legacy payment records created without an idempotency reservation pointer are reported as `not_recorded`, not automatically treated as broken. The admin UI only labels a payment as matched when the ledger, payment-to-ledger link, reservation link, payment document identity and reference uniqueness checks agree.

Completed webhook inbox records must now contain a recognized worker outcome (`credited`, `refund_status_recorded`, a supported withdrawal result, or an explicit missing-parent outcome). Missing or unsupported outcomes are classified as `invalid_event_state` and require review instead of being presented as clean completions. This is a read-only classification rule; it does not replay or mutate the event.

The webhook inbox stores a deterministic event ID derived from the exact signed raw body and does not persist the raw payload. Identical byte-for-byte retries deduplicate, but a delivery with the same event type/reference and different raw bytes can create another inbox document. The super-admin payment reconciliation page now queries by event type plus reference and flags `multiple_deliveries` for review while keeping different event types for the same payment separate. This is diagnostic only; it does not merge, delete or replay events. The worker records `ignored_missing_payment` or `ignored_missing_withdrawal` when an event's referenced parent is absent. The paginated webhook inbox view distinguishes due, retry-scheduled, leased, expired-lease, dead-letter and completed-missing-parent states, and checks payment or withdrawal parent identity using bounded lookups. It masks event IDs and references and does not expose the signed payload or worker lease token. Parent read failures are shown as `verification_unavailable`; a completed event with an `ignored_missing_*` outcome remains flagged even if its parent has since appeared, preserving the historical evidence.

The separate payment-store `markCredited` method remains a legacy status-mutating interface. The inspected `walletFundingService.verify` path calls the atomic ledger writer instead. A targeted review of the main funding composition, webhook, wallet and route modules found no runtime call sites for `markCredited`; store tests still call it directly. This targeted review is not a full-repository proof, so keep the method isolated from the production funding path and verify all references before considering removal.

The withdrawal-history and reservation-history composite indexes, plus the `paystackWebhookEvents(eventType, reference)` composite index used for logical duplicate-delivery checks, are present in `firestore.indexes.json`; they still require deployment and confirmation in the target Firebase project. Regression tests cover owner isolation, newest-first history, withdrawal journal integrity, aggregate reservation consistency, payment and funding-request identity links, duplicate references, webhook dead-letter/parent consistency, worker lease visibility, logical duplicate-delivery detection, webhook timestamp-cursor round trips, per-record read failures and fail-closed wallet initialization when historical records exist. The previous successful CI run executed the backend suite and Firestore transaction integration tests; the new schema-v2 additions in the current head still require their own CI validation.

### Remaining orphan/migration concern

New-owner wallet initialization now checks for owner-scoped records in `walletPayments`, `walletFundingRequests` and `withdrawalRequests`, in addition to the wallet ledger, the authenticated owner's `users/{uid}` document, and all four wallet summary documents, before creating zero-balance summaries. The wallet reader also checks that profile when a migration marker already exists, while the ledger writer and new withdrawal-reservation path perform the same check inside their Firestore transactions before accepting a new wallet effect. The user document is checked for direct or nested legacy wallet/balance-like fields using the same conservative detector as the read-only preflight. A matching field—even with a zero value—blocks initialization with `WALLET_BALANCE_MIGRATION_REQUIRED`. If any historical financial record exists while the migration marker is absent, automatic zero-summary creation also stops. The guard is transactional and read-only with respect to those source collections; it does not derive balances, modify historical records, or attempt a repair. This prevents an absent ledger alone from being treated as proof that an account is new.

#### Wallet initialization guard and migration boundary

The initializer now checks the records below inside the same Firestore transaction, before it writes any zero-balance summary or migration marker:

1. The owner's `users/{uid}` document, for direct or nested legacy wallet/balance-like fields. A match requires manual review.
2. `walletPayments`, including pending, failed, abandoned and refunded payment records.
3. `walletFundingRequests`, regardless of initialization status.
4. `withdrawalRequests`, including terminal requests.
5. `walletLedger`, followed by the existing checks for all four expected `walletAccounts` summaries and `walletBalanceMigrations`.

If any of these historical records exists while the migration marker is absent, initialization stops with `WALLET_BALANCE_MIGRATION_REQUIRED`. Regression tests cover each historical collection, verify that no wallet summaries or migration marker are written, and confirm that another customer's records do not block a new owner.

This is a fail-closed initialization guard, not a migration or repair operation. It does not infer balances from payment amounts, provider event outcomes, funding-attempt counts or withdrawal request amounts. The wallet ledger remains the authoritative posted-balance history; active withdrawal requests are a separate reservation check against the spend-wallet `reservedMinor`. The customer wallet reader, general ledger writer and withdrawal store now all require an explicit valid `reservedMinor` before returning an available balance, posting a wallet journal or creating a withdrawal reservation. Missing values are rejected rather than treated as zero. Existing records are left unchanged and require a separate owner-by-owner migration/reconciliation procedure. The new webhook inbox panel is read-only and does not repair, requeue, complete or otherwise mutate webhook events.

#### Existing backfill script: do not treat as production-ready

A source review of `backend/scripts/backfillWalletBalances.js` found additional migration hazards that are not covered by the request-time initializer guard:

- `collectOwners` includes every user and wallet-ledger owner, but migration does not inspect that owner's `walletPayments`, `walletFundingRequests` or `withdrawalRequests` before proceeding. A user with payment/withdrawal history and no wallet-ledger rows can therefore be migrated to four zero balances.
- The script writes the migration marker as `running` before scanning and validating all ledger records. If a later read or validation fails, the marker can remain `running`, which blocks ordinary wallet reads until a deliberate recovery procedure handles it.
- The existing-summary conflict check compares `balanceMinor` but does not validate or preserve `reservedMinor`. The final summary writes omit `reservedMinor`, so an existing active withdrawal reservation can be lost when the summaries are replaced.
- It does not reconstruct or compare active withdrawal reservations against request records before marking migration complete.

The runtime paths are now fail-closed for this legacy shape: the customer wallet reader, general ledger writer and withdrawal store require an explicit `reservedMinor` field. The wallet API responds with its existing support-review `503` response for an invalid/missing summary, while new ledger posts and new withdrawal reservations are rejected. The admin withdrawal integrity reader classifies a missing field as an invalid wallet summary. This prevents the previous zero-default from being used to calculate available funds; it does not restore or infer any historical reservation value.

**Do not run this script against a live or production dataset until these issues have been addressed and covered by migration-specific tests.** A safe migration design must first reconcile historical ledger journals and payment/request links, preserve or independently verify each active withdrawal reservation, detect missing-parent records, and refuse ambiguous owners before writing a running/completed marker or replacing summaries. The script was only inspected; it was not executed or modified in this review.


### Read-only migration preflight specification

Added `docs/wallet-balance-migration-preflight.md` as a separate, read-only design specification. It defines exhaustive owner discovery, complete pagination, deterministic ledger identity and fingerprint checks, posted-balance comparisons, funding/payment parent-link checks, refund ambiguity handling, withdrawal journal verification, and exact comparison of active `reserved`/`pending` request totals with Spend Wallet `reservedMinor`.

The source review also found that the existing backfill's owner discovery omits `walletPayments`, `walletFundingRequests`, `withdrawalRequests`, `walletAccounts` and `walletBalanceMigrations`. This can leave owners and orphan financial records outside the migration loop. The specification requires an owner union across those collections and `users`, full pagination, fail-closed reads and masked reporting.

The document defines a human-review-only outcome and recovery handling for `running` markers. It does not authorize any migration. The existing balance-writing backfill remains unchanged and must not be run against live or production data. No production data was read, changed or deployed as part of this source-level review.

## 7. Review conclusion

No direct admin-route authorization bypass or broad client Firestore-rule allowance was identified in the reviewed files.

The main remaining work is deployment verification (proxy trust, distributed rate limiting, callback URL redaction, IAM and TTL), durable audit-outbox design, and a repository-wide historical secret scan. These are distinct from the source-level role and Firestore protections already present.

### Admin mutation inventory: transactional audit gap

A route-level review of the current admin mutation modules confirms that the global response recorder is not a transactional audit outbox. The following write patterns need mutation-boundary audit coverage:

- **Platform feature settings:** the super-admin route now reads the latest settings, normalizes the effective configuration, validates all cross-field fee and risk-threshold relationships, writes the complete effective settings patch and creates the audit outbox event in one Firestore transaction. This prevents concurrent partial updates from validating against a stale snapshot and prevents settings-only commits when the audit write fails.
- **Data plans:** create, update, status and delete use a Firestore transaction that also updates category counters. This is the clearest existing transaction boundary for an audit record to join without introducing a separate commit.
- **Service products:** create, update and delete now use a Firestore transaction that reads the target product where applicable and commits the public product, private metadata and successful audit outbox row together. Concurrent update/delete attempts are subject to Firestore transaction conflict detection and retry. The endpoint remains super-admin-only.
- **Promotions:** create, update, active-status change and delete now commit their promotion document and successful audit row in one transaction. **Service catalogue:** create/update/status/delete and starter seeding now use transactions and a deterministic name-claim collection to coordinate route-level creation and seed requests. **Games and game packs:** their create/update/delete mutations now commit their records and audit rows in transactions; game deletion also refuses to proceed while a pack references that game.
- **Legacy service-catalogue names:** the starter seed can claim a single exact-name legacy document, but old records with case-variant names and no claim may still need a controlled duplicate review. New mutations use normalized deterministic name claims; external Admin SDK writers must follow the same claim protocol to preserve uniqueness.
- **High-value withdrawal approval:** the `claimOwnerApproval`, `completeOwnerApproval` and `releaseOwnerApproval` store transactions now create their matching audit outbox records in the same transaction as the owner-approval state transition. The HTTP route suppresses the legacy generic success record only after the store-backed workflow returns successfully.

The audit outbox should be a dedicated, access-controlled collection with a bounded, schema-validated event shape. Each sensitive mutation should create a deterministic or transaction-scoped event record in the same Firestore transaction/batch as its state change. It must record actor UID, action, resource type/ID, safe changed-field names, outcome and timestamp, without submitted values, credentials, PINs, beneficiary details or raw IP. Retries must not duplicate the event. A separate worker/reader can deliver or expose outbox events, but the committed outbox row—not an asynchronous post-response callback—is the durability boundary.

Transactional audit coverage is now staged across data plans, airtime networks, service products, platform feature settings, promotions, service catalogue, games/game packs and high-value owner approval. This remains partial platform coverage; route families not listed in the dedicated sections still need review and implementation. Synthetic tests have been authored but have not been executed.
### Continuous-integration trigger coverage

The backend workflow previously limited pull-request runs to PRs targeting `main`, while the financial hardening PR targets `funding-history-abandoned-attempts`. That meant the PR could miss the repository's normal dependency audit, backend tests, Firestore rules emulator tests, transaction emulator tests and frontend checks. The pull-request trigger is now branch-agnostic, so all pull requests receive the configured workflow. This change does not itself prove the workflow passed; the checks must run on the updated PR commit and their results must be reviewed.


### Proxy trust, rate-limit scope and secret configuration review

A static review of `backend/src/server.js`, `apiRateLimiter.js`, the transfer-approval limiter, the cursor codec, transaction-PIN service, Firebase Admin bootstrap and environment example found the following deployment boundaries:

- **Proxy trust is deliberately not enabled in Express.** The server does not set `trust proxy`, so Express does not accept arbitrary client-supplied `X-Forwarded-For` values as the source address. This is the safer default when the proxy topology is unknown. However, behind a reverse proxy, requests may all appear to originate from the proxy address; the global IP token bucket and IP-derived security-event deduplication can then group unrelated users together. Do not fix this with `app.set("trust proxy", true)` or a guessed hop count. Before production, document the exact trusted ingress addresses/topology and configure only those trusted proxy ranges or a verified hop policy. Confirm the ingress strips untrusted forwarding headers and cannot be bypassed directly.
- **Rate limits are process-local.** The global IP token bucket, transfer-approval request buckets and session-event UID counters are in-memory maps. They are bounded, but each backend instance has an independent view and restarts reset the limits. They are useful single-instance safeguards, not deployment-wide enforcement. Sensitive endpoints need a shared atomic rate-limit store or equivalent edge enforcement with a defined failure policy. Keep the existing per-operation limits as defense in depth; do not describe them as globally effective.
- **The global IP limiter is not endpoint-specific.** It applies before JSON parsing across `/api`, with one broad 120/minute sustained rate and 30-request burst per apparent IP, while a transfer-approval callback path is excluded and has a separate high-entropy path token. Authentication-sensitive operations should retain dedicated per-account/per-operation controls, and the callback exception must remain narrowly scoped.
- **Secret-length checks exist but do not establish entropy or safe distribution.** Cursor secrets and the transaction-PIN pepper require at least 32 UTF-8 bytes; the transfer-approval path token is mounted only at 32 bytes or more; the optional security-log HMAC secret is used only when it reaches 32 bytes. These checks do not prove randomness, uniqueness, rotation, storage protection or consistency across instances. The webhook secret parser checks its `whsec_` shape but does not independently prove entropy. Generate each secret from a cryptographically secure source, use distinct values for distinct purposes, store them in a managed secret store, restrict read access, and rotate them through a planned procedure.
- **Firebase Admin credentials use Application Default Credentials.** The bootstrap requires both `GOOGLE_APPLICATION_CREDENTIALS` and an explicit project ID, then verifies that an existing default Admin app matches that project. This avoids accidental project mismatch but does not validate the credential file's filesystem permissions or prove that the deployed service identity has least privilege. Prefer workload identity/attached service identity in supported hosting environments over long-lived downloaded service-account keys; if a local key is necessary, keep it outside the repository with restrictive OS permissions.
- **Repository ignore rules cover common local secret files.** Root `.gitignore` ignores `.env`, `.env.*` except example files, and common Firebase service-account JSON patterns. Ignore rules do not remove secrets already committed, copied into build artifacts, or exposed in logs. A repository-wide historical secret scan and Git-history review remain outstanding; no secret values were printed or inspected in this review.
- **CORS is configured with one exact `FRONTEND_URL` origin string.** No wildcard origin or credentialed CORS mode is configured in the reviewed server setup. Production should use the exact HTTPS frontend origin, and operators should verify the deployed value rather than relying on the localhost fallback. CORS is not authentication and does not prevent non-browser clients from calling public endpoints.

No proxy setting, shared rate-limit backend, secret value, credential file, production environment or live service was changed or accessed. These findings are documented deployment requirements, not evidence that a production deployment has been configured correctly. No tests were run.


### Repository secret exposure and CI supply-chain review

A limited repository-state review was performed against this branch:

- The checked-in backend environment example contains empty secret fields or obvious replacement placeholders. It documents separate values for the Paystack Test Mode API key, webhook signing secret, catalogue cursor key, security-log HMAC key, security cursor key, transaction-PIN pepper and transfer-approval path token. The frontend environment example contains public Firebase configuration placeholders only. No real credential value was copied into this review.
- The root ignore file excludes `.env`, `.env.*` (while allowing the example files), common Firebase service-account JSON names and logs. There are no separate backend or frontend ignore files in the reviewed branch. Ignore rules only prevent future untracked files from being added by ordinary Git workflows; they do not remove previously tracked secrets or purge Git history.
- Targeted GitHub code searches for common private-key, live-key, webhook-secret and Firebase-key markers returned no indexed matches. This is **not a clean historical-secret-scan result**: the code-search endpoint searches the default branch, not every historical commit or every file in this feature branch, and zero indexed matches do not prove that a secret was never committed. The `.env` path history query returned no entries, but that single path query is not a repository-wide history audit. A full-history scan using a dedicated secret scanner, including all refs and reachable Git objects, remains required. Any confirmed exposed credential must be revoked/rotated; deleting the visible file alone is insufficient.
- The workflow declares repository permissions as `contents: read` and checkout uses `persist-credentials: false`, both useful least-privilege controls. No deployment credential or application secret is configured in the inspected workflow. The workflow installs dependencies and executes repository scripts/tests/builds from the checked-out revision, so it must continue to run without production secrets and with read-only token permissions for untrusted pull requests.
- Third-party actions are referenced by mutable major tags (`actions/checkout@v4`, `actions/setup-node@v4`, `actions/setup-java@v6`, and `actions/upload-artifact@v4`). Pin each action to a verified full commit SHA and retain a comment identifying the corresponding release. Review action updates deliberately. No Dependabot configuration or dedicated secret-scanning workflow was found in the reviewed branch paths; repository-level GitHub secret-scanning/push-protection availability and settings were not accessible in this source review.
- The workflow runs npm audit at the high-severity threshold for root, backend and frontend dependencies, which is a useful gate but does not replace lockfile review, transitive dependency provenance, action pinning or an explicit secret scan. The temporary dependency-override experiment changes only the runner workspace and uploads its generated lockfile as an artifact; it does not commit that generated lockfile. Its actions and dependencies still need the same provenance review as the main workflow.

**Recommended follow-up:** run a full-history secret scan locally or in a restricted security job with output configured to redact matched values; enable GitHub secret scanning and push protection where available; pin all third-party actions to verified full SHAs; and add Dependabot or an equivalent scheduled dependency-update process. Do not publish scanner output containing secret values in CI logs or artifacts.

This review did not retrieve, print, rotate or test any credential. It did not scan every historical Git object, and therefore makes no claim that the repository history is free of secrets. No tests or workflows were executed.


### Admin audit recorder: route-level precision and concurrency findings

- **New data-plan records are not explicitly linked to their audit row.** The data-plan create handler returns the generated document ID but does not assign req.adminAuditResourceId. The global recorder derives the resource ID from the URL, which is only the collection route for create requests, so the create event is recorded without the new plan ID. Update, status and delete routes do carry the ID in their URL. A transactional outbox implementation should use the generated planRef.id directly.
- **The generic recorder does not capture redirects.** It persists only 2xx and 4xx/5xx response classes; 3xx responses are skipped. This may be acceptable for the current JSON API, but it is another reason not to treat it as a complete record of every attempted admin request.
- **Resource identification is heuristic.** The recorder infers resource type and ID from URL segments, with a route-specific override for some create handlers. Route shapes that do not follow the same convention can produce a missing or misleading resource ID. Durable events should be constructed by mutation handlers from known typed resource identifiers, not inferred from a generic URL parser.
- **The current create-only event ID is random per HTTP request.** It makes retries of one in-memory Firestore write idempotent because the same event object is reused, but a client retry of the admin mutation can create a second resource and a second unrelated audit event. A durable outbox should use an operation/idempotency identity where the mutation itself supports one, and must not claim that random event IDs deduplicate repeated business requests.
- **Service-product existence is now checked inside the write transaction.** Update and delete read the product and stage public/private writes plus the audit row in that same transaction. This closes the reviewed check-then-write race for operations that use this route; external Admin SDK writers must still follow compatible transaction or precondition rules.
- **Platform-settings validation and persistence now share one transaction.** The update handler re-reads the current feature document inside the transaction, validates the merged effective settings, stages the setting update and audit outbox row together, and returns the transaction result without a follow-up read. This closes the reviewed stale-snapshot and post-validation interleaving gap for mutations using this route.
- **The high-value withdrawal approval audit belongs in the withdrawal state transition.** The HTTP route performs authentication, recent-authentication and rate-limit checks, then delegates to the service. The audit event should be committed alongside the authoritative approval transition in the withdrawal store transaction, with a stable request/transition identity. An HTTP response hook cannot prove that a provider or withdrawal state transition occurred.

The first implementation slice was data plans, followed by airtime networks and service products. Each covered family writes its audit event inside the same Firestore transaction as the authoritative mutation, and has synthetic cases for rollback and callback retry identity. This is still partial coverage: platform settings are covered in a later section; the withdrawal state transition remains separate work.

No route, Firestore record, payment or withdrawal state was changed. No tests were executed.


### First transactional admin-audit outbox slice: data plans

The data-plan mutation transaction now creates an adminAuditOutbox document in the same Firestore transaction as the plan and category-counter writes. Create, update, status-change and delete operations use an explicit resource type and the actual plan document ID, including generated IDs for creates. The event records the authenticated actor UID, operation, outcome, safe changed-field names and timestamps; submitted values, raw IP, email, credentials and PIN values are not stored.

The outbox event ID is generated once before entering the Firestore transaction callback, so Firestore callback retries reuse the same document identity. If the transaction cannot create the outbox row, the plan and category writes do not commit. The legacy post-response recorder skips successful data-plan mutations after the transaction reports success, avoiding a second success event for the same operation. Rejected/failed requests remain visible to the existing recorder.

Browser access to `adminAuditOutbox` is explicitly denied in Firestore rules. A dedicated super-admin reader now exposes validated events; the general security-event viewer does not aggregate these outbox rows. The repository declares a candidate TTL field policy, but no Firestore policy has been deployed or verified.

Synthetic regression cases have been authored for data-plan, airtime-network, service-product, platform-settings, promotion, service-catalogue, game/game-pack and owner-approval audit integration. The original data-plan tests and later route-family tests are documented in the sections below. No production Firestore data or deployed rules were accessed or changed.


### Admin audit outbox lifecycle and visibility review

A follow-up inspection of the outbox, security-event viewer, Firestore configuration and rules found these lifecycle boundaries:

- **The general security-event page does not aggregate the outbox.** It continues to read only `securityEvents`; the separate super-admin `adminAuditOutbox` viewer below reads transactional mutation events. The two pages intentionally retain distinct collection/read paths.
- **No downstream delivery consumer exists.** The committed row is durable and can be read through the dedicated super-admin viewer, but there is no worker, lease/claim state, retry state, dead-letter handling or external delivery acknowledgement. Do not describe an event as delivered to another sink or operationally monitored.
- **The declared 90-day TTL is not active until deployed and verified.** `firestore.indexes.json` declares `adminAuditOutbox.expiresAt` with `ttl: true` and `indexes: []`; the existing `securityEvents.expiresAt` entry remains an index exemption only. Repository configuration is not proof that the policy is active in a Firebase project. Before first deployment, approve the retention period and review existing outbox records because already-expired timestamps can become eligible for bulk deletion. See `docs/admin-audit-outbox-retention.md`. Firestore TTL deletion is asynchronous and is not an exact deletion deadline.
- **Client access is denied.** Firestore rules explicitly deny browser reads and writes to both `adminAuditOutbox` and `securityEvents`. Any future reader must use backend Admin SDK access behind explicit super-admin authorization; Admin SDK access is not constrained by these client rules.
- **The outbox event contract is now centralized.** `backend/src/adminAuditOutbox.js` builds version-1 events and validates actor/resource identity, UUID/document ID agreement, allowed action/method/severity values, safe unique changed-field names, canonical timestamps and the standard 90-day expiry. It accepts correctly shaped legacy records that predate `schemaVersion`; the viewer uses the same validator and rejects unexpected keys rather than silently filtering unsafe data.
- **Do not add a worker solely to make the collection look complete.** First decide whether the outbox is the audit system of record to be read directly, or whether it must deliver events to another sink. If a consumer is required, use transactional claiming/leases, bounded retries, dead-letter visibility and idempotent downstream handling. Delivery should be described as at-least-once unless the downstream sink provides a proven idempotency contract; exactly-once delivery must not be claimed.
- **The dedicated reader is separate and bounded.** It requires verified super-admin authorization, uses a signed cursor and stable ordering, caps page size, returns only the shared validated safe event projection, sets `Cache-Control: no-store`, and avoids arbitrary filters or unbounded collection scans. The general security-event page remains separate; merging both sources would require an explicit ordering and cursor strategy.

The repository declares an `adminAuditOutbox.expiresAt` TTL policy and CI validates the configuration, but no Firestore policy was deployed or verified. No production data was accessed, and no TTL deletion or downstream delivery operation was performed. See `docs/admin-audit-outbox-retention.md` for the approval and pre-deployment review gate.




### Shared admin audit outbox contract

The event envelope is now defined in `backend/src/adminAuditOutbox.js`. Mutation routes call `createAdminAuditOutboxEvent` from inside the same transaction as the authoritative resource change; the builder assigns `schemaVersion: 1`, `category: admin_audit`, `outcome: succeeded`, severity, canonical event identity, actor/resource identity, sorted safe field names, HTTP method, ISO occurrence time and a 90-day expiry. It rejects malformed UUIDs, actor/resource values, unsupported methods/actions/severities, sensitive or duplicate changed-field names, unexpected field counts, non-canonical timestamps and invalid expiry intervals.

The builder and `isValidAdminAuditOutboxEvent` share one contract. The bounded outbox viewer validates the stored event against the same module and confirms the document ID equals `eventId`. The validator accepts otherwise-correct historical events with no `schemaVersion` so records written before this change remain visible, but it rejects unexpected properties or unsafe changed fields rather than quietly stripping them. Administrator mutation writers continue to use schema version 1. The reversal webhook worker uses schema version 2 for exactly one fixed system action, with no human `actorUid` and no HTTP method; the v2 validator does not permit arbitrary system actions. Contract tests cover both versions, legacy records, safe-field handling, invalid identities/actions, extra properties and expiry validation.

This consolidates the record format and read-side validation; it does not configure Firestore TTL, add downstream delivery, or guarantee that every admin mutation route outside the covered families writes to the outbox. Those remain separate operational and coverage work items. The v1 contract and viewer tests passed in the previous CI run; the added v2 system-actor cases are awaiting CI for the current head.

### Read-only admin audit outbox viewer

A bounded `GET /api/admin/audit-outbox/page` route has been added for the transactional outbox. It requires Firebase authentication and super-admin authorization, uses the existing signed cursor codec and security cursor secret, orders by `occurredAt` and document ID, caps page size at 100, and sets `Cache-Control: no-store`. The reader uses the uncached Firestore page adapter and does not expose arbitrary filters or collection names to the caller.

The response is an allowlisted projection. It requires the stored event ID to match the document ID and checks the expected audit category, successful outcome, action shape, actor/resource identity and parseable timestamp. Changed field names are filtered again for sensitive-name patterns and bounded to 30. Submitted values, expiry metadata and unknown document fields are not returned. Malformed rows are omitted rather than rendered as trusted audit events.

This route makes the currently implemented data-plan, airtime-network and service-product outbox records readable through a dedicated super-admin endpoint; it does not merge them into the existing security-event feed. It is read-only and does not claim delivery, acknowledgement, retention enforcement or complete audit coverage for other mutation families. The new route tests are authored but have not been executed. No Firestore data or deployed configuration was accessed or changed.

### Transactional audit coverage: airtime network administration

A second admin mutation family now commits successful airtime-network changes and their corresponding `adminAuditOutbox` records in one Firestore transaction. Create, full update, status change and delete are covered. Update, status and delete now read the target network inside the same transaction that applies the mutation, avoiding the previous check-then-write gap where a concurrent delete could be followed by a merge-write that recreated a partial document.

Each request creates one outbox document identity before entering the transaction callback, so Firestore callback retries reuse that identity. The event records the verified actor UID, the actual network document ID, an explicit action and HTTP method, a timestamp and only an allowlisted set of field names. Submitted network values, URLs, prefixes and unrecognized request keys are not copied into the audit record. The event uses the shared 90-day `expiresAt` convention. The repository declares the matching TTL field override; automatic deletion remains inactive until the configuration is deployed and the policy is verified.

The route sets the existing durable-audit marker only after the transaction succeeds, allowing the legacy response recorder to continue recording rejected/failed attempts while avoiding a duplicate generic success event. The existing super-admin outbox reader can display these events because it validates the common event envelope and action format.

Synthetic route cases cover create, update, status change and delete, audit-write rollback, transaction-callback retry identity, missing resources, invalid input, authentication, actor UID requirements, and deletion rejection when a disabled data plan still references the network. The delete path performs a bounded `dataPlans.where("networkId", "==", networkId).limit(1)` read inside the same Firestore transaction as the network delete and returns HTTP 409 while any matching plan exists. Data-plan create/update already read the selected network document inside their own transaction, so a concurrent plan write conflicts with a network deletion; a retry then observes the missing network. This protects the repository's normal admin route path. Other Admin SDK writers or import processes that create data-plan references must use the same network-document read protocol; they can bypass application-level checks if they write out of band. Tests have been authored but not executed. No test execution, Firestore deployment, production data access or provider operation was performed for this change.

### Transactional audit coverage: service-product administration

Service-product create, update and delete operations now commit their public `serviceProducts` document, corresponding `privateServiceProductConfig` mutation and `adminAuditOutbox` event in one Firestore transaction. Create uses a generated document reference and a create precondition; update and delete read the current product inside the transaction before staging writes. This replaces the former preflight existence read followed by a separate write batch, so a concurrent delete cannot be followed by a successful merge-write that recreates a partial product document when all writers use the transactional path.

Each request creates its outbox event ID outside the transaction callback so a Firestore callback retry reuses the same identity. The event records the verified super-admin UID, actual product document ID, action, method, timestamp and safe field names. Public submitted values, image URLs, private provider metadata and unknown input keys are not copied into the event. Private metadata changes are represented only by the generic field name `privateConfiguration`. The route marks audit persistence as durable only after the transaction succeeds, so the legacy post-response recorder does not add a second success record.

The route continues to require both Firebase authentication and super-admin authorization. A malformed or missing document ID is rejected; missing update/delete targets return 404. Synthetic tests have been authored for public/private separation, all three mutation operations, outbox-write rollback, transaction callback retry identity, concurrent deletion between read and commit, missing records, input validation and authorization. They have not been executed. As with other Admin SDK transactions, correctness assumes external writers to these same documents respect compatible transaction or precondition boundaries. No Firestore deployment, production data access or live service operation was performed.

### Transactional audit coverage: platform feature settings

The super-admin `PUT /api/admin/platform/features` mutation now reads `platformSettings/features` inside a Firestore transaction, normalizes the current effective configuration, merges the requested allowlisted patch, validates fee/minimum and ordered risk-threshold relationships against that merged state, and commits the setting update with an `adminAuditOutbox` event. The route returns the committed effective settings from the transaction result rather than issuing an additional read after the write. Public reads continue to expose only customer-facing availability and pricing; internal risk thresholds remain restricted to the super-admin route.

The transaction writes the normalized known feature keys together with the incoming patch and the existing updater metadata. This preserves the prior effective defaults for omitted keys while ensuring that two concurrent partial updates cannot both validate against the same stale snapshot and then leave an invalid combined threshold order. Firestore transaction retries re-run the read and cross-field checks against the latest document state. The audit event ID is generated once per HTTP request outside the transaction callback, so retries reuse one outbox document identity.

The event records the verified super-admin UID, the fixed resource identity `platformSettings/features`, an explicit settings-update action, timestamp and the allowlisted names of requested fields. It does not copy setting values, thresholds, secrets or other request data. If the outbox create fails, the settings write does not commit. The legacy post-response success recorder is suppressed only after the transaction succeeds; rejected and failed requests remain eligible for the legacy recorder. Existing super-admin middleware and public/admin response boundaries are preserved.

Synthetic regression cases have been authored for ordinary-admin denial, authentication, field validation, fee/minimum ordering, threshold ordering, partial-update preservation, safe audit field names, outbox-write rollback, callback retry identity and competing threshold updates. They have not been executed. The concurrency fixture serializes synthetic transactions to model a fresh read at each commit boundary; it is not a substitute for a Firestore emulator contention test. No payment/withdrawal execution, production data access, Firestore deployment or live feature toggle was performed.

### Transactional audit coverage: promotions

Promotion create, full update, active-status change and delete now use a Firestore transaction. Update, status change and delete read the target promotion inside that transaction before staging the mutation. Each successful operation creates an `adminAuditOutbox` event with the verified administrator UID, actual promotion document ID, explicit action/method, timestamp and allowlisted field names. Submitted promotion text, URLs and other field values are not copied into the event. The event ID is created outside the transaction callback so Firestore retries reuse the same outbox document identity; the legacy post-response success recorder is suppressed only after commit. Synthetic tests cover all four operations, failed outbox-write rollback, retry identity, validation and authentication. Tests have not been executed.

### Transactional audit coverage: service catalogue and starter seeding

Service catalogue create, update, status change, delete and starter seed now commit their catalogue writes and audit event in one Firestore transaction. Update/status/delete verify the target service inside the transaction. The starter seed validates its complete bounded input before writing and rejects duplicate normalized names within one request.

A new backend-owned `serviceCatalogNameClaims` collection provides deterministic claims derived from a normalized service name. Normal create, rename/update, delete and starter seed use the same claim protocol, preventing two concurrent requests through these routes from creating two records for the same normalized name. Seed operations can attach a claim to one matching exact-name legacy record rather than creating a second record. A claim that points to a missing or name-mismatched service fails closed for manual review. Firestore client rules are deny-by-default for unspecified collections; this claim collection must remain server-only. Existing legacy records with case variants that have not yet received claims may still require a controlled duplicate review; non-route Admin SDK writers must use the claim protocol as well.

The starter seed emits one outbox event per affected service in the same transaction as the entire seed batch, with each event linked to the actual service document ID and only a generic `starterSeed` changed-field label. Tests have been authored for normal mutations, normalized duplicate rejection, concurrent create requests, idempotent repeated seed, claim acquisition for a legacy exact-name record, duplicate seed names, rollback and authentication. They have not been executed.

### Transactional audit coverage: games and game packs

Game and game-pack create, update and delete operations now commit the catalogue change and a matching outbox row inside one Firestore transaction. Game-pack create/update read the referenced game inside the same transaction before writing the pack, so a missing or concurrently removed parent fails closed. Game deletion reads the game and queries for a referencing pack inside the transaction; it returns a conflict instead of deleting a game that still has packs. Pack deletion must occur first. Events contain the verified administrator UID, resource type/ID, operation and safe field names only; submitted instructions, player-facing hints, image URLs and pack details are not copied into audit records. Synthetic tests cover the mutation families, parent validation, referential-integrity protection, outbox rollback, input validation and authentication. Tests have not been executed.

### Transactional audit coverage: high-value withdrawal owner approval

The durable owner-approval audit record is written in the authoritative Firestore withdrawal-store transaction, not inferred from the HTTP response. The `claimOwnerApproval` transaction records either `withdrawal_owner_approval_started` or `withdrawal_owner_approval_recovered` alongside the operator UID and owner-approval state fields. `completeOwnerApproval` and `releaseOwnerApproval` also write their corresponding outbox events inside the same transactions as their lease/completion or release transitions. Events contain only the operator UID, withdrawal request document ID, action/method, timestamp and safe changed-field names; no beneficiary details, customer profile values, provider transfer identifiers or wallet values are copied.

The admin route marks the successful approval response as durably audited only after the service returns from the store-backed workflow, preventing the legacy post-response admin recorder from producing a duplicate generic success record. The event indicates an owner-approval workflow state only; it does not mean a provider transfer was settled. Provider settlement remains a separately verified state transition.

Synthetic store tests cover start/completion/release events, privacy and rollback when outbox creation fails; the HTTP test covers suppression of the generic response audit. They have not been executed. A Firestore-emulator contention test is still required to validate the real transaction behavior. No provider call, withdrawal execution, live account access or production deployment was performed for this audit change.

### Financial audit boundary: Paystack transfer approval

The super-admin Paystack transfer-approval API exposes provider-status verification, OTP resend and OTP finalization actions. The route delegates to the withdrawal service and can cause local state transitions through `markPending`, `settleSuccess` or `releaseReservation`. The generic `createAdminAuditRecorder` writes an endpoint-level `securityEvents` record after the HTTP response, but that write is not atomic with those Firestore state changes. The shared `adminAuditOutbox` covers owner-approval started/recovered/completed/released events; v1 operator-attributed OTP finalization claim/recovery/release events; and v2 system-actor events for pending transitions, successful settlement, pre-settlement failure/reversal release and post-settlement reversal-signal intake. The v2 withdrawal-service events identify the fixed `withdrawal_service` actor, while the reversal event identifies `paystack_webhook_worker`.
The generic recorder still classifies all successful POST requests as `admin_resource_created`, which is misleading for the verify, resend and finalize command endpoints. The signed transfer webhook worker now passes the event type and stable inbox event ID to `reconcileTransferWebhook`. For a `transfer.reversed` signal whose trusted withdrawal is locally `successful`, the withdrawal store atomically creates/finds a deterministic `withdrawalReversalCases/{requestId}` record and a deduplicated `withdrawalReversalSignals/{signalId}` receipt. The worker completes that inbox item with `withdrawal_reversal_review_required`, not `withdrawal_successful`. Repeated delivery of the same inbox event does not increment the signal count twice.
A bounded, signed-cursor, super-admin-only read route at `GET /api/admin/withdrawal-reversal-cases/page` exposes a minimal allowlisted summary. Both review collections are denied to browser clients by Firestore rules, and a matching status/createdAt composite index is declared. The webhook intake does not verify returned funds, resolve the fee policy, alter the original withdrawal/ledger, change a wallet balance, release a reservation, or compensate the customer. It explicitly leaves the case in `review_required`.
The reversal signal path now writes a schema-version-2 system audit event in the same transaction as the review case and deduplicated signal receipt. It records `actorType: "system"` and the fixed worker identity `paystack_webhook_worker`, without inventing a human `actorUid`. The viewer validates v1/legacy records and the narrowly registered v2 event, while omitting the source inbox-event hash. Duplicate inbox delivery does not create duplicate outbox rows. The remaining transfer approval/settlement and OTP transitions still need separate transactional audit coverage. Provider evidence verification, actual returned-funds confirmation, fee treatment, maker/checker review and compensation remain unimplemented.
No provider calls, withdrawal execution, wallet mutation, production financial-data access, Firestore deployment or compensation operation was performed. The transfer approval/settlement outbox gap and post-settlement evidence review/compensation stages remain open; the v2 system-actor signal event is implemented.

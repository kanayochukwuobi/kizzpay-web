# KizzPay backend operations

## Wallet ledger and balances

The wallet ledger is the financial source of truth. Customer wallet balances are materialized in the private `walletAccounts` collection so normal balance reads do not scan a customer's full transaction history.

### Atomic posting rules

- Every new ledger posting is written with its wallet balance change in one Firestore transaction.
- Ledger IDs are deterministic per owner and idempotency key. A retry cannot apply the same balance change twice.
- A debit that would make a wallet balance negative is rejected.
- Wallet balance summaries and migration state are not accessible from client Firestore SDKs.
- The API reads the four supported account summaries directly: spend/NGN and savings/NGN, USD and GBP.

### Existing-account migration

Do not enable wallet funding or other ledger-writing services on a deployment until existing owners have completed the balance backfill.

1. Keep payment-provider processing disabled and wallet actions unavailable while preparing the migration.
2. Deploy the backend code and Firestore rules/index configuration for this version.
3. From the `backend` directory, configure `GOOGLE_APPLICATION_CREDENTIALS` and `FIREBASE_PROJECT_ID` using the deployment's protected Firebase Admin credentials.
4. Run:

   ```bash
   npm run wallet:backfill-balances
   ```

   To migrate one known owner only:

   ```bash
   npm run wallet:backfill-balances -- --owner=FIREBASE_UID
   ```

5. Confirm the command completes without errors and review the migrated account counts and scanned ledger-record count.
6. Only after migration is complete should wallet features be enabled for the relevant environment.

The script pages through ledger records, calculates each account from posted wallet entries, and writes all four balance documents plus the completion marker atomically. If historical records are malformed or calculate to a negative balance, it stops without marking that owner complete. Investigate the ledger discrepancy; do not manually force a balance to zero.

New accounts with no ledger history are initialized to four zero-balance summaries on their first balance read. If an account has historical ledger records but no completed migration marker, the API returns a temporary unavailable response and ledger posting is blocked until the backfill is completed.

### Verification and deployment

- Run the backend suite with `npm test` from this directory.
- Deploy Firestore rules and indexes through the Firebase CLI after reviewing the target project.
- The migration script requires trusted Firebase Admin credentials. Never commit service-account JSON files or paste credentials into chat.
- The backfill has not been run against a live Firestore project as part of this source change. It must be run and checked in the target environment before wallet balances are enabled.

## Catalogue field normalization

Before enabling cursor pagination on the public catalogue, legacy records need the
fields used by stable ordering and network filtering. The normalization script is
read-only by default:

```bash
npm run catalogue:normalize
```

Review the dry-run report, especially unresolved data-plan network matches,
plans missing a customer-visible name or data amount, invalid prices, and
category conflicts. The category metadata migration will remain blocked until
those source records are corrected. The script fills missing display-order values in `serviceCatalog`, `airtimeNetworks`,
`dataPlans`, `serviceProducts`, `games`, `gamePacks`, and `promotions`.
For data plans, it resolves legacy `code` / `networkCode` values against
`airtimeNetworks` and fills missing `networkId`, `networkCode`, and
`networkName` where a unique code match exists. It also normalizes each plan's
`category` field to the canonical category key used by the paginated query and copies a legacy `volume` value into `dataAmount` when needed.
Existing network references are repaired from a valid `networkId`; ambiguous
legacy network matches are not guessed.

Only after reviewing the report and taking an appropriate Firestore backup,
run the explicit write mode:

```bash
npm run catalogue:normalize -- --apply
```

The migration uses paged document-ID reads and batches writes below Firestore's
500-write batch limit. It does not delete records. Valid existing numeric display
orders are preserved; invalid or missing values are assigned new values after
the current maximum. Unresolved plans and duplicate network codes are reported
for manual review and are not assigned a guessed network. This migration is a
prerequisite only: public API pagination must remain disabled until the report
has been reviewed and the migration has been applied and verified in the target
Firestore project. Run this with trusted Firebase Admin credentials in the intended
environment; never commit credentials or share them in chat.


## Customer and admin data-plan pagination

The customer data-plan screen uses the paginated endpoints:

- `GET /api/admin/data-plans/` is restricted to verified administrators and returns 50 plans per page in stable sort-order/document-ID order.
- The admin screen uses the same signed, expiring cursor mechanism and a Load More control instead of downloading the full `dataPlans` collection.
- Both customer and admin paginated reads remain unavailable until category migration state is `ready` and the cursor secret is configured.

The customer data-plan screen uses the paginated endpoints:

- `GET /api/data-plan-categories?networkId=...` returns category metadata with active plans.
- `GET /api/data-plans/page?networkId=...&category=...` returns one bounded page (24 plans by default).
- A returned `nextCursor` is signed, expires after 30 minutes, and is bound to the requested network and category. Clients must pass it back unchanged.

The endpoints fail closed until the category metadata migration state is `ready` and
`CATALOGUE_CURSOR_SECRET` is configured with at least 32 random bytes. Use the same
protected secret on every backend instance. Do not commit the real value.

After reviewing and applying the catalogue normalization migration above, run the
category metadata migration in dry-run mode:

```bash
npm run catalogue:categories
```

Review invalid plans, missing network references, and conflicting category labels or
orders. Back up the target Firestore project before any write. Only after the dry-run
is clean and the project owner authorizes the write should the migration be applied:

```bash
npm run catalogue:categories -- --apply
```

Deploy the Firestore rules and `firestore.indexes.json` configuration before enabling
the customer page. The required composite index filters by network, category, and
active status, then orders featured plans, sort order, and price. Wait for the index
to finish building before making the paginated API available.

The migration and index have not been applied to a live Firestore project as part of
this source change. The endpoints remain unavailable until the migration is ready;
do not set the migration state manually or bypass the readiness check.


## Service-product pagination

The customer service-product pages now use:

- `GET /api/service-products/page?service=...` — returns up to 24 active products for one supported service.
- Pass the returned signed `nextCursor` back unchanged to load the next page.
- Ordering is stable by `sortOrder`, product name, then document ID. Cursors expire after 30 minutes and are bound to the selected service.
- The admin manager uses `GET /api/admin/service-products?service=...`, which requires a verified Firebase session and the trusted administrator role. It returns up to 50 products, including inactive records, and loads private metadata only for those page IDs.

Both endpoints require `CATALOGUE_CURSOR_SECRET` to be configured with at least 32 random bytes. They do not require the data-plan category migration state. The customer response is explicitly mapped to public product fields; provider metadata and private configuration are never included. The admin endpoint retrieves private configuration only for the current bounded page.

The admin list no longer performs an automatic metadata migration when opened. Legacy metadata is surfaced only to the authenticated administrator for the corresponding page; saving that product moves the value to `privateServiceProductConfig` and removes the legacy public-document field. Review and back up existing records before doing any separate bulk cleanup.

Two composite indexes are defined for `serviceProducts`: one for customer reads filtered by `service` and `active`, and one for admin reads filtered by `service`. Deploy `firestore.indexes.json` and wait for both indexes to finish building before relying on these endpoints.

The older `GET /api/service-products?service=...` compatibility endpoint remains in the catalogue router for clients not yet migrated. It still performs an unbounded read and must not be used by new clients; remove it only after all other clients (including any separate mobile app) have moved to the paginated endpoint.


## Game catalogue pagination

The Games customer page and administrator manager use bounded catalogue reads:

- `GET /api/games/page` returns up to 24 active games, ordered by display order, name and document ID.
- `GET /api/game-packs/page?gameId=...` returns up to 24 active packs for the selected game, ordered by display order, price, name and document ID.
- `GET /api/admin/games/page` and `GET /api/admin/game-packs/page` require a verified Firebase session and administrator role; each returns up to 50 records, including inactive records.
- Continuation cursors are signed, expire after 30 minutes and are bound to the selected game or admin catalogue.

These endpoints require the same protected `CATALOGUE_CURSOR_SECRET` used by the other catalogue pagination routes. Four composite indexes are defined for customer/admin game and game-pack queries in `firestore.indexes.json`; deploy them and wait for index creation before relying on the new endpoints.

The legacy `/api/games` and `/api/game-packs?gameId=...` endpoints remain for older clients and still perform unbounded reads. The current web customer and admin screens have moved to the paginated routes. Do not use the legacy endpoints in new clients, and remove them only after any separate mobile client has migrated.


## Promotion pagination

Customer carousel consumers now use `GET /api/promotions/page?placement=...`, which returns a bounded page of active promotions for the selected placement. Dashboard, More Services and Airtime also include the legacy `both` placement. Results use stable order, title and document-ID ordering with a signed, expiring cursor.

The administrator manager uses `GET /api/admin/promotions/page`, which requires a verified Firebase session and administrator role and returns up to 50 active or draft promotions per page. The admin placement filters operate over records loaded so far; the page no longer presents partial per-placement counts as collection totals.

Promotion pagination requires `CATALOGUE_CURSOR_SECRET` and the two promotion composite indexes in `firestore.indexes.json`. The catalogue normalization script now assigns missing or invalid legacy promotion placements to `dashboard`, preserving the previous customer API's default. Run its dry-run, review the report, take a Firestore backup, and only apply the normalization with explicit project-owner approval before relying on the indexed promotion route.

The older `GET /api/promotions?placement=...` compatibility endpoint remains unbounded for clients not yet migrated. The current web customer and admin screens use the paginated routes. Do not use the legacy endpoint in new clients, and remove it only after all other clients have moved.


## Remaining compatibility and reference catalogues

The current web Mobile Data screen and admin plan manager use paginated APIs. The older `GET /api/data-plans?networkId=...` route remains as an unbounded compatibility endpoint for clients not yet migrated. Do not use it in new clients; remove it after any separate mobile client has moved to the customer page API.

The `serviceCatalog` and `airtimeNetworks` collections remain on their simple list endpoints for now. They are curated reference lists (service definitions and network operators), not per-service product inventories; current expected growth is small. Revisit pagination if their record counts or admin loading times show material growth. The product-heavy service catalogue, game packs and promotion records have separate bounded page endpoints.


## Service catalogue pagination

The current customer Services page, service search, and administrator Services manager use bounded endpoints:

- `GET /api/services/page` returns up to 24 active or coming-soon services, ordered by category, sort order, name and document ID.
- `GET /api/admin/services/page` requires a verified Firebase session and administrator role and returns up to 50 records, including disabled and malformed-category records so administrators can review and correct them.
- Both endpoints use signed, expiring cursors. Customer and admin cursor scopes are separate.

The service catalogue uses the generic catalogue normalization script to populate missing or non-numeric `sortOrder` values. Review the script's dry-run output and take a Firestore backup before any explicitly approved `--apply` run. The two service-catalogue composite indexes are defined in `firestore.indexes.json`; deploy and wait for them before using the new endpoints.

The legacy `GET /api/services` endpoint remains for older clients. The current web customer and admin screens use the paginated routes. Do not use the legacy endpoint in new clients; remove it only after any separate mobile client has migrated.


## Airtime network administration pagination

The admin airtime-network manager now uses `GET /api/admin/airtime-networks/page`, protected by Firebase authentication and administrator authorization. It returns up to 50 records at a time with a signed, expiring document-ID cursor. Document-ID ordering intentionally includes older records that may not yet have a normalized `sortOrder`; the admin screen applies display ordering after loading each page.

The customer `GET /api/airtime-networks` endpoint remains a complete list because it supplies the small operator selector used by the data-plan purchase screen. Keep this collection curated and small; if it becomes a large or frequently changing catalogue, introduce customer pagination and update its selector contract together.

The older `GET /api/data-plans` endpoint remains an unbounded compatibility route. The current web customer screen uses the paginated data-plan endpoints. Keep the compatibility route until the separate mobile client has migrated; do not use it for new web features.


## Bounded service availability lookup

Airtime and Mobile Data purchase screens use `GET /api/services/status?name=Airtime` or `?name=Mobile%20Data` rather than downloading the full service catalogue. The endpoint accepts only those supported service names, performs an exact Firestore name lookup, returns only the service ID/name/status, and fails closed if duplicate catalogue entries make the result ambiguous. The paginated `/api/services/page` endpoint remains the customer-facing catalogue for browse/search pages; the older full-list `/api/services` route is retained only for compatibility.

The admin data-plan editor now obtains its network selector options from the authenticated `/api/admin/airtime-networks/page` endpoint instead of reading the `airtimeNetworks` collection directly from the browser.


## API abuse controls and security activity

The API currently applies a process-local token-bucket limit of 120 requests per source IP per
minute on average, with a maximum burst of 30 immediate requests. Payment funding routes have stricter per-authenticated-customer limits:
10 initialization attempts and 30 verification attempts per minute. These limits
are separate and currently use process-local in-memory counters too; a customer
routed across multiple backend instances can receive a separate allowance on
each instance until a shared store is configured. The IP limiter is a basic
traffic guard, not a complete DDoS defence:
distributed traffic from many IP addresses can bypass per-IP quotas. Its in-memory
tracking map is capped at 10,000 sources and is not shared across backend instances.
Use a shared rate-limit store and edge/WAF protection during the hosting stage.
When deployed behind a reverse proxy, configure Express to trust only the known
proxy addresses or hop count; do not blindly trust arbitrary X-Forwarded-For
headers, or clients may spoof the address used by the IP limiter.

Responses with HTTP 401, 403, 429 or 5xx are recorded in the backend-owned
securityEvents collection. Events are deduplicated to at most one record per
source, category and minute and capped at 60 event-write attempts per backend
instance per minute to limit log-write amplification. If that cap is reached,
additional unique events are counted in memory and the next recorded event reports
the previous window's dropped-event count. Raw IP addresses,
authorization headers and payment credentials are not stored. If
SECURITY_LOG_HMAC_SECRET is configured with at least 32 random bytes, the event
includes a keyed hash that helps correlate repeated source addresses without
storing the address itself.

The security activity page uses a separate SECURITY_LOG_CURSOR_SECRET for signed log pagination and is restricted by SUPER_ADMIN_UID, which must be set
to the owner's exact Firebase Authentication UID in the backend's local/protected
environment. The UID must also have the trusted users/{uid}.role value admin.
If the variable is blank, super-admin log access fails closed. Do not grant the
super-admin UID to anyone else. Keep the real .env file out of Git.

Each event receives an expiresAt timestamp 90 days after creation. The
firestore.indexes.json configuration now declares a TTL policy for
securityEvents.expiresAt and exempts that field from indexing because it is not
used in queries. The policy becomes active only after the updated Firestore
index configuration is deployed to the target project. Firestore TTL deletion
is asynchronous and may occur within 24 hours after the expiry time; it is not
an exact-to-the-second deletion guarantee.

These controls are source-code changes only. They do not configure a production
WAF, shared rate-limit store, Firebase environment, or Firestore TTL policy.

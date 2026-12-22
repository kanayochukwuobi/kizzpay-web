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

Review the dry-run report, especially unresolved data-plan network matches. The
script fills missing display-order values in `serviceCatalog`, `airtimeNetworks`,
`dataPlans`, `serviceProducts`, `games`, `gamePacks`, and `promotions`.
For data plans, it resolves legacy `code` / `networkCode` values against
`airtimeNetworks` and fills missing `networkId`, `networkCode`, and
`networkName` where a unique code match exists. Existing non-empty values are
not overwritten.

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

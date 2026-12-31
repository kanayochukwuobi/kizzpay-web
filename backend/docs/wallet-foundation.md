# KizzPay wallet foundation

## Product separation

KizzPay has two independent wallet domains under one authenticated customer:

- **Spend balance:** NGN only. Intended for purchases of enabled KizzPay services.
- **Savings wallet:** one independent balance per supported currency. Initial model currencies are NGN, USD, and GBP.

A spend-balance transaction must never debit or credit a savings-wallet account, and vice versa. A currency conversion, if introduced later, must be an explicit, separately confirmed transaction between two accounts.

## Initial account model

The pure domain model lives in `src/wallet/walletModel.js`.

Each account is identified by its owner, wallet type, and currency. The `createWalletAccountRecord` domain/API object shape is:

```js
{
  ownerUid: "firebase-user-id",
  walletType: "spend" | "savings",
  currency: "NGN" | "USD" | "GBP",
  balanceMinor: 0,
  status: "pending_provider_setup"
}
```

The account identifier is scoped to its owner and uses `spend_NGN`, `savings_NGN`, `savings_USD`, or `savings_GBP`. The spend account is restricted to NGN. This domain/API object is not the materialized `walletAccounts` summary document stored in Firestore; the persisted summary shape is described in the Firestore persistence section below.

All amounts must be supplied to the domain layer as decimal strings and stored as integer minor units. Do not use JavaScript floating-point values for monetary calculations.

## Ledger model

The pure journal model lives in `src/wallet/ledgerModel.js`.

Each journal transaction:

- Has an owner, transaction type, unique idempotency key, currency, and timestamp.
- Contains at least two entries, with positive integer minor-unit amounts.
- Uses debit and credit entries whose totals balance exactly.
- Is restricted to one currency per journal transaction.
- Cannot mix spend and savings wallet entries.
- Can include a customer wallet account and a corresponding system clearing account.

Wallet entries carry the wallet owner, wallet type, currency, and account ID. System entries identify a named system account and currency. The balance helper calculates a wallet balance from its matching credits and debits; entries for another wallet type or currency do not affect it.

The pure model freezes the returned transaction and entry objects to discourage accidental mutation in application code. This is not a substitute for database-level append-only permissions.

## Additional production safeguards

The ledger is now persisted through Firestore Admin transactions. These controls describe the required invariants and remaining production safeguards:

1. Write the journal transaction and its entries atomically in a Firestore transaction or equivalent.
2. Enforce idempotency with a unique, server-controlled document key or equivalent transaction-safe constraint. A check-then-write sequence outside an atomic transaction is not sufficient.
3. Only trusted backend code may create ledger entries or update any cached balance.
4. Never accept a client-supplied balance as authoritative. Derive balances from ledger entries or maintain a cached balance updated atomically with the journal.
5. Prevent updates and deletes to posted ledger entries. Corrections should be represented by new reversing/adjustment entries with an audit trail.
6. Verify provider events server-side and reconcile provider records against the internal ledger.
7. Keep spend and savings account types separate in every journal transaction.
8. A currency conversion must be represented as two separately balanced currency journals linked by one conversion reference, with the quoted rate, fees, expiry, and customer confirmation recorded.
9. Do not activate real-money deposits, withdrawals, custody, or transfers until the appropriate regulated provider, permissions, KYC/AML controls, and operational reconciliation are in place.

## Current implementation status

The original pure wallet model has since been integrated into the backend. The current source includes:
- A Firestore ledger writer that atomically creates journals and updates materialized wallet summaries.
- A Firestore wallet reader that returns four owner-scoped summary accounts and paginated ledger history.
- An authenticated customer wallet API mounted at `/api/wallets`.
- Wallet-funding and withdrawal stores, services and authenticated routes.
- Paystack Test Mode provider support only. Payment processing is disabled by default; configuration rejects provider modes other than `disabled` and `paystack_test`.

The source-level implementation is not proof of production readiness. The legacy wallet-balance backfill has been quarantined because it is unsafe for live data; historical ledger types and wallet schemas still require reconciliation, and missing `reservedMinor` fields are rejected by wallet reads and write paths. Do not use this document as authorization for a live-money launch or a balance migration. The production controls below remain requirements, not claims that those controls have been completed.


## Payment and refund verification

Wallet funding uses the configured Paystack Test Mode adapter only. A successful provider transaction is not posted to the wallet until the service has a valid provider transaction ID and a complete refund lookup. The refund adapter paginates the provider's List Refunds response (100 records per page, at most ten pages) and rejects inconsistent pagination, malformed refund records and refund totals above the charged amount. The funding service also holds records whose creation time falls outside Paystack's documented 1,099-day refund-history window, or whose creation timestamp cannot be validated.

A refund on a payment that has already been credited does not automatically debit the wallet. The payment remains credited and is flagged with `refundSettlementRequired` for independent wallet-side reconciliation. If refund lookup is unavailable for a previously credited payment, the verification result is `refund_verification_unavailable`; the existing ledger and wallet summary remain unchanged, and the webhook worker retries the event rather than completing it as credited. Out-of-window refund history requires manual review. There is no automatic refund-settlement journal in the current wallet implementation.

These safeguards do not activate live payment processing and do not establish that legacy refund history has been fully reconciled.

## Firestore persistence foundation

The Firestore ledger writer lives in `src/wallet/firestoreLedgerStore.js`. It creates deterministic, owner-scoped `walletLedger` entries and updates each affected `walletAccounts` summary in the same Firestore transaction. For wallet-funding settlement, the payment status and ledger link are also committed atomically. A repeated matching idempotency key returns the existing journal; reuse with different transaction contents is rejected.

The withdrawal store separately maintains the spend-wallet `reservedMinor` field and writes the successful withdrawal journal with the wallet debit and withdrawal request state. Funding and withdrawal are the two production transaction writers identified in the current backend source. Other ledger transaction types require source reconciliation before historical records of those types can be certified by the migration preflight.

The wallet summary document shape is distinct from the pure `createWalletAccountRecord` API/domain object. Persisted summaries include `ownerUid`, `walletType`, `currency`, `balanceMinor`, `reservedMinor` and `updatedAt`. The domain/API account object may also expose `status: "pending_provider_setup"`; that property is not a substitute for the persisted reservation total.

These stores are dependency-injected and have fake-Firestore unit tests. Those tests do not connect to the live Firebase project.

## Firestore client rules

The root `firestore.rules` explicitly denies browser/client reads and writes to `walletAccounts` and `walletLedger`. Trusted backend code uses the Firebase Admin SDK, which bypasses Firestore Security Rules. Customer wallet and history views must use the authenticated backend endpoints, not direct client Firestore access.

The customer wallet, funding-history, funding-processing and withdrawal routes are mounted in the Express server. Funding/withdrawal processing routes are mounted only when the validated Paystack Test Mode provider is enabled. The backend's default provider selection is disabled, and live provider modes are rejected.


## Authenticated customer wallet API

The backend mounts the customer wallet router at `/api/wallets`. Every route first passes Firebase ID-token authentication and email-verification checks. The owner UID is taken exclusively from `req.firebaseUser.uid`; request parameters cannot select another owner.

- `GET /api/wallets` returns four owner-scoped wallet summaries: Spend NGN and Savings NGN/USD/GBP. It reads the persisted `walletAccounts` documents and returns the available amount after subtracting the Spend NGN `reservedMinor`.
- Wallet transaction-history endpoints read owner-scoped, paginated `walletLedger` records. System-account entries and other customers' records are not returned.

The wallet API is a customer read interface, but the first request for a genuinely new owner can initialize four zero-balance summaries and a version-one migration marker. That transaction first checks the owner's `users/{uid}` document for wallet/balance-like fields, checks owner-scoped payment, funding-request, withdrawal-request and ledger history, and confirms that no expected summary already exists. Any legacy wallet field, history record, failed/incomplete history read or existing summary blocks initialization for manual review. It does not derive a legacy balance or repair existing data.

The wallet reader checks the owner's profile for legacy wallet/balance fields on every summary read, including when a migration marker already exists. The general ledger writer and new withdrawal-reservation path perform the same check inside their Firestore transactions before creating new wallet effects. The profile-field guard is not added to existing withdrawal completion or reservation-release paths; however, those paths still require a valid persisted `reservedMinor` and fail closed if it is missing or invalid. No reservation amount is inferred or automatically released. All new read/write paths also require an explicit valid `reservedMinor`; an absent field is not assumed to mean zero. This is important because the existing legacy backfill omits that field and must not be used on live data without a separately reviewed reservation-reconciliation plan. Firestore client access remains denied; only authenticated backend code uses the Admin SDK.

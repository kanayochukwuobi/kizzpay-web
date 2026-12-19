# KizzPay wallet foundation

## Product separation

KizzPay has two independent wallet domains under one authenticated customer:

- **Spend balance:** NGN only. Intended for purchases of enabled KizzPay services.
- **Savings wallet:** one independent balance per supported currency. Initial model currencies are NGN, USD, and GBP.

A spend-balance transaction must never debit or credit a savings-wallet account, and vice versa. A currency conversion, if introduced later, must be an explicit, separately confirmed transaction between two accounts.

## Initial account model

The pure domain model lives in `src/wallet/walletModel.js`.

Each account is identified by its owner, wallet type, and currency. The current account document shape is:

```js
{
  ownerUid: "firebase-user-id",
  walletType: "spend" | "savings",
  currency: "NGN" | "USD" | "GBP",
  balanceMinor: 0,
  status: "pending_provider_setup"
}
```

The account identifier is scoped to its owner and uses `spend_NGN`, `savings_NGN`, `savings_USD`, or `savings_GBP`. The spend account is restricted to NGN.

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

## Production persistence requirements

When the ledger is connected to Firestore:

1. Write the journal transaction and its entries atomically in a Firestore transaction or equivalent.
2. Enforce idempotency with a unique, server-controlled document key or equivalent transaction-safe constraint. A check-then-write sequence outside an atomic transaction is not sufficient.
3. Only trusted backend code may create ledger entries or update any cached balance.
4. Never accept a client-supplied balance as authoritative. Derive balances from ledger entries or maintain a cached balance updated atomically with the journal.
5. Prevent updates and deletes to posted ledger entries. Corrections should be represented by new reversing/adjustment entries with an audit trail.
6. Verify provider events server-side and reconcile provider records against the internal ledger.
7. Keep spend and savings account types separate in every journal transaction.
8. A currency conversion must be represented as two separately balanced currency journals linked by one conversion reference, with the quoted rate, fees, expiry, and customer confirmation recorded.
9. Do not activate real-money deposits, withdrawals, custody, or transfers until the appropriate regulated provider, permissions, KYC/AML controls, and operational reconciliation are in place.

## Current scope

The pure domain model and an isolated Firestore ledger writer are implemented. The writer has unit tests using a fake Firestore transaction, but it has not been connected to the live Firebase project or an Express route. It does not create wallet accounts, expose wallet APIs, accept deposits, process withdrawals, or move real funds. Production requirements below still need to be completed before any live financial operation.


## Firestore persistence foundation

The Firestore writer lives in `src/wallet/firestoreLedgerStore.js`. It writes a journal record to `walletLedger` inside a Firestore transaction. The document ID is a SHA-256 digest of the owner ID and idempotency key, so the same customer operation resolves to the same document path without exposing those values in the document ID.

Before writing, the store reconstructs and validates the journal using the ledger domain model. If the same idempotency key is retried with the same transaction, it returns the existing record. Reusing that key for a different transaction is rejected as an idempotency conflict.

The store is dependency-injected and has unit tests using a fake Firestore transaction. These tests do not connect to the live Firebase project. The backend must supply the Firebase Admin Firestore instance and server timestamp factory when the store is wired into an authenticated route.

## Firestore client rules

The root `firestore.rules` now explicitly denies browser/client reads and writes to `walletAccounts` and `walletLedger`. Trusted backend code uses the Firebase Admin SDK, which bypasses Firestore Security Rules. Any future customer wallet/history screen must read through authenticated backend endpoints, not direct client Firestore access.

No wallet route is wired into the Express server yet. No wallet account documents are created and no real funds are moved.


## Authenticated read-only wallet API

The backend mounts the customer wallet router at `/api/wallets`. Every route first passes through Firebase ID-token authentication and email-verification checks. The customer UID is taken exclusively from `req.firebaseUser.uid`; there is no request parameter for selecting another owner.

- `GET /api/wallets` returns the Spend NGN wallet and Savings NGN/USD/GBP wallets. Balances are calculated from the customer's posted ledger entries in integer minor units.
- `GET /api/wallets/:walletType/:currency/transactions` returns up to 50 recent summaries for the selected wallet. Internal system-account entries and other customers' records are not returned.

These endpoints are read-only. They do not create wallet account documents, post ledger entries, accept deposits, process withdrawals, or initiate transfers. The account status remains `pending_provider_setup`.

The current reader loads the authenticated customer's ledger records to calculate balances and select history. This is suitable for the development foundation and must be replaced with a paginated/aggregated read strategy before production-scale use. Firestore client access to wallet collections remains denied; only the authenticated backend uses the Admin SDK.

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

## Security and ledger rules for the next implementation stages

1. The client must never write wallet balances or ledger entries directly.
2. All balance-changing operations must be authenticated and authorized on the backend.
3. Use an append-only transaction ledger; do not treat a client-provided balance as authoritative.
4. Give each provider event and financial operation a unique idempotency/reference key so retries cannot credit or debit twice.
5. Verify provider transactions server-side and reconcile provider records against the internal ledger.
6. Keep spend and savings account types separate in every ledger entry.
7. Currency conversion must record both source and destination amounts, the quoted rate, fees, quote expiry, and customer confirmation.
8. Do not activate real-money deposits, withdrawals, custody, or transfers until the appropriate regulated provider, permissions, KYC/AML controls, and operational reconciliation are in place.

## Current scope

This is a domain-model foundation only. It does not create Firestore accounts, expose wallet APIs, accept deposits, process withdrawals, or move real funds. Provider integration and production ledger persistence are separate later stages.

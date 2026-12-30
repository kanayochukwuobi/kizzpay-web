# Wallet Balance Migration: Read-Only Preflight and Recovery Design

Status: design specification plus a pure fixture-tested analyzer. There is no Firestore collector or CLI yet. This document does not authorize a balance migration, a repair, or a production write.

Related source:
- `backend/scripts/backfillWalletBalances.js`
- `backend/src/wallet/ledgerModel.js`
- `backend/src/wallet/firestoreLedgerStore.js`
- `backend/src/wallet/firestoreWalletReadStore.js`
- `backend/src/payments/firestorePaymentStore.js`
- `backend/src/payments/firestoreWithdrawalStore.js`
- `backend/src/wallet/walletBalanceIds.js`

## 1. Purpose and safety boundary

The existing backfill is not safe to run against a live or production dataset. This specification defines the checks a separate, strictly read-only preflight must perform before any migration design is considered further.

The preflight must:
- Read data only. It must not create, update, delete, or transactionally write any Firestore document.
- Never call the existing backfill script or import its `migrateOwner` function.
- Never write or reset a `walletBalanceMigrations` marker.
- Never create, replace, or repair a `walletAccounts` summary.
- Never release, debit, credit, refund, reverse, or otherwise alter a balance or reservation.
- Fail closed when a query, page, identity check, or required relationship cannot be verified.
- Produce a report with masked owner identifiers and no names, phone numbers, bank details, raw payment references, provider tokens, or credentials.

A report outcome of `READY_FOR_MANUAL_REVIEW` means only that the read-only checks found no blocker. It is not approval to run a migration and is not a guarantee that a later write would be safe.

The report must be based on a complete, timestamped and stable data view supplied by an authorized maintainer. A scan of changing live data must not be represented as a final reconciliation.

## 2. Owner discovery must be exhaustive

The current `collectOwners` function scans only:
- `users` (using each user document ID); and
- `walletLedger` (using `ownerUid`).

That is incomplete. It can miss owners whose only remaining evidence is in another financial collection or whose summary exists without a corresponding user or ledger document.

The preflight owner set must be the union of:
- `users` document IDs;
- `walletLedger.ownerUid`;
- `walletAccounts.ownerUid`;
- `walletPayments.ownerUid`;
- `walletFundingRequests.ownerUid`;
- `withdrawalRequests.ownerUid`; and
- `walletBalanceMigrations.ownerUid`.

Every collection must be paginated to exhaustion. A failed query, missing page, malformed owner field, duplicate identity, or incomplete scan blocks the report from being considered complete. Orphan documents with no usable owner must be reported separately rather than silently omitted.

The preflight must not use a capped sample. The page size may be bounded, but the scan must continue until the source confirms there are no more documents.

## 3. Per-owner inventory

For each discovered owner, record counts and consistency outcomes for:
- ledger documents;
- payment documents;
- funding-request reservation documents;
- withdrawal-request documents;
- wallet summary documents (expected count: four); and
- migration marker state.

The four expected wallet summaries are:
- `spend / NGN`;
- `savings / NGN`;
- `savings / USD`; and
- `savings / GBP`.

Summary identity is deterministic: `buildWalletBalanceDocumentId(ownerUid, walletType, currency)`. The migration marker identity is `buildWalletBalanceMigrationDocumentId(ownerUid)`.

The output must use a masked owner key, such as a short prefix of a SHA-256 digest. It must not include the raw UID.

## 4. Migration marker checks

Read the owner's `walletBalanceMigrations` record without changing it.

Classify the marker as:
- `missing`;
- `complete_v1` only when `status === "complete"` and `version === 1`;
- `running`;
- `unsupported_version`; or
- `invalid_or_unavailable`.

Block the owner when the marker is `running`, has an unsupported version, has malformed fields, or cannot be read. Do not infer that a `running` marker is stale or safe to clear from its age.

A `complete_v1` marker with one or more missing or invalid summary documents is also a blocker. The marker must not be treated as proof that all balances are correct.

## 5. Ledger integrity and posted-balance calculation

The wallet ledger is the source of truth for posted wallet balances. Payment status, provider status, refund status, webhook deliveries, funding-request amounts, and withdrawal-request amounts must never be added to or subtracted from the posted balance calculation.

For every owner-scoped `walletLedger` document:

1. Validate the top-level `ownerUid` and `idempotencyKey`.
2. Validate that the nested `transaction` exists and can be passed through `createLedgerTransaction`.
3. Require the validated transaction owner to equal the document's top-level owner.
4. Require the top-level `idempotencyKey` to equal the nested transaction's `idempotencyKey`.
5. Require the document ID to equal `buildLedgerDocumentId(ownerUid, idempotencyKey)`.
6. Recompute the journal fingerprint as SHA-256 of the canonical validated transaction and compare it with the stored `fingerprint`.
7. Verify that the stored journal is already in canonical form; do not silently normalize corrupt data and accept it.
8. Verify the expected owner, wallet type, currency, account ID, entry directions and positive safe-integer minor-unit amounts.
9. Require the journal to balance and to use only wallet/account definitions supported by the current ledger model.
10. Check for missing or invalid `createdAt` / `postedAt` timestamps and duplicate logical idempotency identities.

For each supported wallet account, calculate:

```
postedBalanceMinor = sum(wallet credits) - sum(wallet debits)
```

Use only wallet entries belonging to the owner and exact wallet type/currency. Ignore system-side entries when calculating the customer's wallet balance, but validate them as part of the balanced journal.

Every page must be read successfully. A negative result, unsafe integer, malformed journal, wrong document ID, fingerprint mismatch, duplicate logical identity, cross-owner entry, or incomplete scan blocks that owner. A read failure is `verification_unavailable`, never a clean result.

Compare the calculated posted balance with the summary's gross `balanceMinor`. Do not compare it with `balanceMinor - reservedMinor`: reservations are held separately from posted balance.

## 6. Wallet summary checks

For each of the four expected `walletAccounts` documents, validate:
- document identity matches owner, wallet type and currency;
- stored `ownerUid`, `walletType` and `currency` exactly match the expected values;
- `balanceMinor` is a non-negative safe integer;
- `reservedMinor`, when present, is a non-negative safe integer no greater than `balanceMinor`; and
- the ledger-derived gross posted balance equals `balanceMinor`.

A missing summary, unexpected summary, identity mismatch, malformed number, or balance mismatch blocks the owner.

Withdrawal reservations are supported only on the Spend Wallet NGN summary. A non-zero `reservedMinor` on a savings wallet is a manual-review blocker. The runtime currently treats a missing `reservedMinor` field as zero; the preflight must still report the field as absent so historical shape differences remain visible.

## 7. Payment and funding-request relationship checks

Payment records in `walletPayments` are identified by SHA-256 of the payment reference. Validate that the document ID, `reference`, `ownerUid`, positive `amountMinor`, and NGN currency agree.

For every payment:
- If `ledgerId` is present, require it to equal the deterministic ledger ID for `payment:<reference>`.
- If the payment is `credited`, require a matching ledger document, owner, idempotency key, fingerprint and balanced wallet-credit journal for the exact payment amount.
- If a ledger exists while the payment is not in a state consistent with a posted credit, flag the record for manual review.
- If a credited payment has no saved ledger link, or its linked ledger is missing or mismatched, block the owner.
- Detect duplicate references and payment document IDs that do not match the reference-derived identity.

For each payment with `idempotencyRequestId`, read the linked `walletFundingRequests` document and compare:
- payment and reservation owner;
- payment reference;
- amount and currency;
- payment's saved reservation pointer; and
- request status and initialization history.

Also scan funding requests in the reverse direction. A reservation with no payment parent, a duplicate reservation reference, a wrong owner/reference/amount/currency, or a broken back-pointer is a blocker.

Legacy payment records without an `idempotencyRequestId` are classified as `legacy_not_recorded`, not silently declared valid or invalid. They require explicit manual review and must not be silently linked to an arbitrary reservation.

Refund fields such as `refundStatus`, `refundAmountMinor` and provider refund references are reconciliation evidence only. They must not be used to invent a wallet debit or to reduce the ledger-derived posted balance. Where a refund is pending, processing, needs attention, processed or partially processed and its accounting effect is not represented by an independently validated ledger journal, flag the owner for manual review. A payment status alone is not proof that the customer's wallet was debited or restored.

Funding-request states such as `initializing`, `ready` and `uncertain` do not themselves change the posted wallet balance. They must be reconciled to their parent payment, but their `amountMinor` must never be counted as a wallet credit.

## 8. Withdrawal and reservation checks

Validate each `withdrawalRequests` document's owner, request ID, reference, NGN currency and amount fields.

Require:
- `amountMinor` to be a positive safe integer;
- `feeMinor` to be a non-negative safe integer;
- `transferAmountMinor` to be a positive safe integer;
- `amountMinor === feeMinor + transferAmountMinor`; and
- `createdAt` to be a valid timestamp.

The currently implemented active-reservation statuses are exactly `reserved` and `pending`. Sum `amountMinor` for every owner-scoped request in either status and compare the result with the Spend Wallet NGN summary's `reservedMinor`.

```
expectedReservedMinor = sum(amountMinor for status in ["reserved", "pending"])
```

A mismatch, missing Spend Wallet summary, invalid active request, unsafe sum, unreadable page, or non-zero reservation with no corresponding active requests blocks the owner. Do not auto-release an apparently stale reservation.

For a `successful` withdrawal:
- require `amountMinor === feeMinor + transferAmountMinor`;
- require `ledgerId` to equal the deterministic ledger ID for `withdrawal:<requestDocumentId>`;
- require the ledger document to exist and belong to the same owner;
- reconstruct and compare the expected wallet debit, withdrawal-clearing credit and fee-revenue credit;
- compare the stored fingerprint and the full journal; and
- require that the request is not still included in the active reservation sum.

A `failed` or `reversed` request must not have a successful withdrawal debit journal. If such a journal exists, flag the owner because the request state and posted ledger disagree.

Unknown statuses, malformed reservation amounts, a missing ledger for a successful withdrawal, a ledger for a non-successful withdrawal, or a request-to-ledger link mismatch are manual-review blockers. The preflight must not infer that a provider status alone proves settlement or release.

## 9. Per-owner decision outcomes

Use explicit outcomes and retain the individual reason codes:

- `BLOCKED`: at least one invariant failed.
- `MANUAL_REVIEW_REQUIRED`: ambiguous legacy data, refund accounting, unsupported status, stale marker, or incomplete historical relationship needs an authorized human decision.
- `VERIFICATION_UNAVAILABLE`: any required read/page could not be completed.
- `READY_FOR_MANUAL_REVIEW`: all specified read-only checks completed and no discrepancy was found. This is not migration authorization.

The overall run is not complete if any owner or collection is `VERIFICATION_UNAVAILABLE`, any page is missing, or any orphan document cannot be assigned to an owner. Show aggregate totals by outcome, but do not expose raw financial identifiers in ordinary logs.

## 10. Recovery handling for a `running` marker

A marker left at `running` may indicate that the old script started and then failed during ledger scanning, summary validation, or a later write. Its presence alone does not reveal which writes committed.

The preflight must:
- preserve the current marker unchanged;
- report its version and timestamps;
- inspect the owner's ledger and all four summaries read-only;
- compare the actual summaries with ledger-derived balances and active reservations;
- list any partial or conflicting state as a blocker; and
- require a human review of the relevant execution history before a separate recovery plan is approved.

It must not clear, delete, reset, or complete a marker, and must not retry the old backfill as a recovery technique.

## 11. Fixture-based test coverage

The fixture suite in `backend/test/walletBalancePreflight.test.js` currently exercises 23 test cases covering:

1. A consistent snapshot is reported as `READY_FOR_MANUAL_REVIEW`, with a masked owner key and `migrationAuthorized: false`.
2. Owner discovery includes users and owners found only in ledger, payment, funding-request, withdrawal-request, wallet-summary, and migration-marker collections.
3. A collection that is missing or not marked complete produces `VERIFICATION_UNAVAILABLE`.
4. Invalid ledger document identity and fingerprint are rejected.
5. A ledger whose nested transaction belongs to a different owner is rejected.
6. A gross wallet-summary balance mismatch is rejected.
7. A missing wallet summary is rejected rather than treated as a zero balance.
8. A credited payment without its matching ledger journal is rejected.
9. A legacy payment without a funding-request pointer is sent to manual review.
10. Refund status does not alter the ledger-derived posted balance and does require manual accounting review.
11. Funding-request owner/reference/amount/currency and initialization timestamp mismatches are rejected.
12. Multiple active `reserved` and `pending` withdrawals are summed against `reservedMinor`.
13. An active-withdrawal reservation mismatch is rejected.
14. A successful withdrawal must match its exact deterministic ledger journal and fingerprint.
15. Duplicate withdrawal references are rejected.
16. A `running` migration marker is blocked and remains unchanged.
17. Orphan documents are reported without exposing their raw document IDs.
18. Negative ledger-derived balances are blocked.
19. Cumulative ledger totals that exceed JavaScript safe-integer bounds are blocked.
20. Unsupported migration-marker versions are blocked without being changed.
21. Unknown payment and withdrawal statuses are classified for manual review.
22. A failed withdrawal with an unexpected deterministic ledger journal is blocked.
23. A reversed withdrawal with an unexpected deterministic ledger journal is blocked.

The suite is automatically included by `backend/scripts/runUnitTests.js`, which discovers `*.test.js` files. It has not been executed in this work session. Pagination and Firestore read failures belong to the future collector and are not exercised by this pure analyzer suite.

These tests use static fixture data only. They do not initialize a provider, create checkout sessions, post ledger entries, mutate wallet balances, or call any payment/withdrawal settlement path.

## 12. Current conclusion

The current backfill script has four confirmed design gaps:
- owner discovery omits `walletPayments`, `walletFundingRequests`, `withdrawalRequests`, `walletAccounts` and migration-marker owners;
- the `running` marker is written before the ledger scan and validation finish;
- existing `reservedMinor` values are neither validated nor preserved in the final wallet summary writes; and
- active withdrawal requests are not reconciled against the held reservation total before completion.

Do not run `backend/scripts/backfillWalletBalances.js` against a live or production dataset. The pure analyzer now exists at `backend/src/wallet/walletBalancePreflight.js`, with fixture-only tests at `backend/test/walletBalancePreflight.test.js`. It accepts seven fully collected collection snapshots (`users`, `walletLedger`, `walletAccounts`, `walletPayments`, `walletFundingRequests`, `withdrawalRequests`, and `walletBalanceMigrations`) and returns masked per-owner findings. Its input must mark a collection `complete: true` only after pagination is exhausted. An incomplete or missing collection yields `VERIFICATION_UNAVAILABLE`.

The analyzer deliberately has no Firestore import, query adapter, CLI entry point, environment loading, provider dependency, or write capability. It does not fetch a snapshot itself and currently holds the supplied arrays in memory. A separate read-only collector, bounded-memory strategy, and consistent-snapshot procedure are still required before any dataset can be assessed. The current fixture suite has not been run in this work session. The existing balance-writing script remains unchanged and outside this read-only work.


## 13. Pure analyzer implementation boundary

The analyzer is a deterministic function over already-read documents. Each of the seven required collections must be supplied as:

```js
{
  complete: true,
  documents: [{ id: "document-id", data: { /* document fields */ } }]
}
```

The analyzer checks:
- owner discovery across users, ledger, summaries, payments, funding requests, withdrawal requests, and migration markers;
- ledger normalization, canonical stored shape, deterministic identity, fingerprint, posted timestamp, safe balance totals, and cross-owner consistency;
- all four summary identities, gross balance equality, reservation field validity, and savings reservation restrictions;
- payment/ledger and payment/funding-request links, including initialization timestamps and reverse reservation-parent checks;
- refund-accounting ambiguity without changing the ledger-derived posted balance;
- active withdrawal reservation totals and exact successful-withdrawal journals; and
- migration-marker identity and state without clearing or changing it.

The report sets `readOnly: true` and `migrationAuthorized: false` unconditionally. `READY_FOR_MANUAL_REVIEW` is a diagnostic outcome only. It is not a migration approval or a recommendation to run the existing backfill.

The analyzer currently expects complete arrays in memory. It is not a Firestore scanner and must not be presented as a production preflight command. A future collector must use bounded pagination, fail closed on page/query errors, record the source snapshot interval, and define how concurrent writes are excluded or reconciled. Until that is independently designed and reviewed, no real customer dataset should be passed into the analyzer.

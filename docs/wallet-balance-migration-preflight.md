# Wallet Balance Migration: Read-Only Preflight and Recovery Design

Status: design specification, pure fixture-tested analyzer, bounded snapshot-collection core, Firestore Admin read-only transaction adapter, operator-supplied snapshot-time validator, and fixture-only CLI. There is no Firebase credential/bootstrap workflow or production-data CLI. This document does not authorize a balance migration, a repair, or a production write.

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

The report must be based on a complete, timestamped and stable data view supplied by an authorized maintainer. A scan of changing live data must not be represented as a final reconciliation. Snapshot time must be selected by the operator and validated before any Firestore transaction is opened; the collector must never silently substitute the current time.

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

Every collection must be paginated to exhaustion. A failed query, missing page, malformed owner field, duplicate identity, or incomplete scan blocks the report from being considered complete. Orphan documents with no usable owner must be reported separately rather than silently omitted. A user document with no ledger, payment, funding, withdrawal, summary or migration-marker history is classified as `EMPTY_WALLET_NOT_INITIALIZED`; it is not treated as a migrated wallet with four missing summaries. User-document data is also inspected recursively for field names containing `wallet` or `balance` after case/punctuation normalization. If any such field exists—including a zero-valued field—the owner receives `LEGACY_USER_WALLET_FIELDS_UNRECONCILED` and is not classified as empty. This intentionally conservative rule can flag unrelated profile fields and requires a human to classify them. The runtime empty-wallet initializer uses the same detector against `users/{uid}` inside its Firestore transaction before it creates any zero summaries or marker. The regular wallet-summary reader also checks the profile when a migration marker already exists; the general ledger writer and new withdrawal-reservation path check it inside their Firestore transactions before accepting new wallet changes. A match blocks these paths with `WALLET_BALANCE_MIGRATION_REQUIRED`; it does not attempt to interpret or migrate the embedded value. Existing withdrawal completion and reservation-release paths remain available to resolve requests already recorded.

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

Block the owner when the marker is `running`, has an unsupported version, has malformed fields, or cannot be read. A `complete_v1` marker must also contain a non-negative safe-integer `ledgerRecords` count and valid `completedAt` and `updatedAt` timestamps. `startedAt` is optional because the first-use empty-wallet initializer does not write it; when present, it must be a valid timestamp. `ledgerRecords` records the count seen during migration, so it is type-checked but not compared with the current ledger count: valid ledger posts may have been appended since migration completed. Do not infer that a `running` marker is stale or safe to clear from its age.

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

An unversioned or non-canonical historical journal is blocked rather than being silently promoted to the current `schemaVersion: 1` shape. A future compatibility adapter must be separately specified and tested against a known historical schema before such records can be classified.

The ledger model accepts extensible `transactionType` values, so a structurally balanced journal is not automatically reconciled. In this preflight, only `wallet_funding` and `wallet_withdrawal` have source-record checks against the complete payment/funding and withdrawal collections. A `wallet_refund` journal remains manual review until a canonical refund-posting contract exists. Other types—including `service_purchase`, `wallet_adjustment`, and any future or unknown type—also require manual review because the relevant source records and posting contract are not independently checked in this snapshot. These journal entries still contribute to the arithmetic ledger total, but they cannot produce a clean `READY_FOR_MANUAL_REVIEW` result.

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
- `reservedMinor` is present and is a non-negative safe integer no greater than `balanceMinor`; and
- the ledger-derived gross posted balance equals `balanceMinor`.

A missing summary, unexpected summary, identity mismatch, malformed number, or balance mismatch blocks the owner. A missing `reservedMinor` is a manual-review finding, not an inferred zero. The preflight does not compare active withdrawals to an absent field because that would manufacture a stored reservation value.

Withdrawal reservations are supported only on the Spend Wallet NGN summary. A non-zero `reservedMinor` on a savings wallet is blocked. The legacy backfill writes summaries without this field, so those historical summaries must remain in manual review until the reservation amount is independently established. The customer wallet reader and withdrawal reservation validator now fail closed when `reservedMinor` is absent; the wallet API returns a support-review response rather than displaying an available balance. The preflight does not treat the old zero-default behavior as proof that no funds were reserved.

## 7. Payment and funding-request relationship checks

Payment records in `walletPayments` are identified by SHA-256 of the payment reference. Validate that the document ID, `reference`, `ownerUid`, positive `amountMinor`, and NGN currency agree.

For every payment:
- If `ledgerId` is present, require it to equal the deterministic ledger ID for `payment:<reference>`.
- If the payment is `credited`, require a matching ledger document, owner, idempotency key, fingerprint and balanced wallet-credit journal for the exact payment amount.
- If a ledger exists while the payment is not `credited`, block the owner: the current settlement path commits the payment status and journal atomically.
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

Refund fields such as `refundStatus`, `refundAmountMinor` and provider refund references are reconciliation evidence only. They must not be used to invent a wallet debit or to reduce the ledger-derived posted balance. Validate the stored refund amount, NGN currency, Test Mode domain, update timestamp, optional reference and processed timestamp against the refund-store schema. A pending, processing or needs-attention refund requires manual review. A processed or partially-refunded provider refund on a payment that is already `credited` must have `refundSettlementRequired === true` and remains a manual-review item because the wallet-side accounting has no independently validated refund journal. A fully refunded payment that was never credited is represented by payment status `refunded` with `refundSettlementRequired === false`; after metadata validation this is informational and does not reduce any wallet balance. A partial refund on an uncredited payment remains manual review because the unrefunded remainder is unresolved. A failed refund attempt is informational and does not imply a wallet debit. Contradictory flags, statuses or malformed metadata block the owner. A payment status alone is not proof that the customer's wallet was debited or restored.

Funding-request states such as `initializing`, `ready` and `uncertain` do not themselves change the posted wallet balance. They must be reconciled to their parent payment, but their `amountMinor` must never be counted as a wallet credit.

## 8. Withdrawal and reservation checks

Validate each `withdrawalRequests` document's owner, request ID, reference, NGN currency and amount fields.

Require:
- `amountMinor` to be a positive safe integer;
- `feeMinor` to be a non-negative safe integer;
- `transferAmountMinor` to be a positive safe integer;
- `amountMinor === feeMinor + transferAmountMinor`; and
- `createdAt` to be a valid timestamp.

The currently implemented active-reservation statuses are exactly `reserved` and `pending`. Sum `amountMinor` for every owner-scoped request in either status and compare the result with the Spend Wallet NGN summary's `reservedMinor` only when that field is present and valid. If the field is absent, require manual review rather than comparing the requests to an assumed zero.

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

The fixture suite in `backend/test/walletBalancePreflight.test.js` currently exercises 47 fixture cases covering:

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
24. A `wallet_funding` ledger journal without the reserved payment-reference idempotency key is blocked.
25. A `wallet_withdrawal` ledger journal without the deterministic withdrawal-request key is blocked.
26. A credited payment journal whose normalized creation timestamp differs from the payment record is blocked.
27. A non-credited payment whose saved ledger pointer has no corresponding journal is blocked.
28. A funding-request document ID that is not a 64-character lowercase hexadecimal digest is blocked.
29. A genuinely new owner with no financial history or marker is classified as uninitialized rather than as a migrated wallet with missing summaries.
30. A fully refunded payment that was never credited is accepted as informational without changing the ledger-derived balance.
31. A processed refund on a credited payment is blocked when `refundSettlementRequired` is missing or false.
32. A failed provider refund attempt is informational and is not treated as a wallet debit.
33. Refund metadata outside the payment store's NGN Test Mode schema is blocked.
34. A refund settlement flag without a refund state is blocked.
35. An uncredited partial refund with an unresolved remainder requires manual review.
36. A processed refund without `refundProcessedAt` is blocked.
37. A non-credited payment with an existing funding journal is blocked.
38. A complete migration marker with an invalid ledger count or missing/invalid lifecycle timestamps is blocked.
39. A `wallet_refund` journal without a validated refund-posting contract requires manual review.
40. A payment marked refunded while also claiming `refundStatus: none` is blocked.
41. Balanced `service_purchase`, `wallet_adjustment`, and future/unknown ledger transaction types require source reconciliation and manual review.
42. A legacy summary with an absent `reservedMinor` does not imply zero reservations, including when active withdrawal requests are present.
43. An unversioned historical ledger journal is blocked rather than normalized into the current schema.
44. User documents containing direct or nested legacy wallet/balance fields are not classified as empty owners, even when the value is zero.

The suite is automatically included by `backend/scripts/runUnitTests.js`, which discovers `*.test.js` files. The analyzer, collector, Firestore Admin adapter, timestamp-policy and fixture-CLI test files were executed by the Backend test suite job in GitHub Actions for PR #12 (workflow run `52945866715`, commit `d60a19b2d4b881489e8e0dd6a131ebeb9163291b`); that job completed successfully. Pagination and Firestore read failures are covered by the collector and adapter fixture suites. These are fixture and mocked-adapter checks, not reads from a real Firestore service or customer dataset.

These tests use static fixture data only. They do not initialize a provider, create checkout sessions, post ledger entries, mutate wallet balances, or call any payment/withdrawal settlement path.

## 12. Current conclusion

The current backfill script has four confirmed design gaps:
- owner discovery omits `walletPayments`, `walletFundingRequests`, `withdrawalRequests`, `walletAccounts` and migration-marker owners;
- the `running` marker is written before the ledger scan and validation finish;
- existing `reservedMinor` values are neither validated nor preserved in the final wallet summary writes; and
- active withdrawal requests are not reconciled against the held reservation total before completion.

The legacy entry point `backend/scripts/backfillWalletBalances.js` has been quarantined: every invocation now exits with code 2 before importing Firebase Admin, reading credentials, opening a database connection, or changing data. The historical write implementation remains available in Git history for audit only. The retained `wallet:backfill-balances` npm command is now a safe refusal message, not a migration operation. Do not restore the write implementation. The pure analyzer exists at `backend/src/wallet/walletBalancePreflight.js`, with fixture-only tests at `backend/test/walletBalancePreflight.test.js`. It accepts seven fully collected collection snapshots (`users`, `walletLedger`, `walletAccounts`, `walletPayments`, `walletFundingRequests`, `withdrawalRequests`, and `walletBalanceMigrations`) and returns masked per-owner findings. Its input must mark a collection `complete: true` only after pagination is exhausted. An incomplete or missing collection yields `VERIFICATION_UNAVAILABLE`.

The pure analyzer has no Firestore import, CLI entry point, environment loading, provider dependency, or write capability. The collector core paginates complete snapshots with a fixed read time and hard document/page/serialized-size limits. A separate Firestore Admin adapter now runs it inside one read-only transaction at the requested readTime. No credentials were loaded, no database connection was opened, and no customer dataset was read in this work session. The analyzer, collector, adapter, timestamp-policy and fixture-CLI test files passed in the Backend test suite job for PR #12 (workflow run `52945866715`). That run validates the fixture and mocked-adapter tests only; it does not validate access to a real Firestore database. A real-data operator runbook, Firebase credential/bootstrap process, and authorized production snapshot workflow remain intentionally unimplemented. The fixture-only CLI is not a substitute for those controls. The legacy balance-writing entry point remains disabled and outside this read-only work.


## 13. Pure analyzer implementation boundary

The analyzer is a deterministic function over already-read documents. Each of the seven required collections must be supplied as:

```js
{
  complete: true,
  documents: [{ id: "document-id", data: { /* document fields */ } }]
}
```

The analyzer checks:
- reserved financial transaction-type/idempotency-key namespaces and exact payment journal creation-time agreement;
- owner discovery across users, ledger, summaries, payments, funding requests, withdrawal requests, and migration markers;
- ledger normalization, canonical stored shape, deterministic identity, fingerprint, posted timestamp, safe balance totals, and cross-owner consistency;
- all four summary identities, gross balance equality, reservation field validity, and savings reservation restrictions;
- payment/ledger and payment/funding-request links, including missing-ledger-pointer detection, journal creation-time agreement, funding-request ID-shape validation, and reverse reservation-parent checks;
- refund-accounting ambiguity without changing the ledger-derived posted balance;
- active withdrawal reservation totals and exact successful-withdrawal journals; and
- migration-marker identity and state without clearing or changing it.

The report sets `readOnly: true` and `migrationAuthorized: false` unconditionally. `READY_FOR_MANUAL_REVIEW` is a diagnostic outcome only. It is not a migration approval or a recommendation to run the existing backfill.

The analyzer expects complete arrays in memory. The new collector core at backend/src/wallet/walletBalancePreflightCollector.js orchestrates an injected page reader but does not itself connect to Firestore. It requires one exact read time for every page, ascending document-name order, a continuation cursor equal to the last document ID in the page, and an exclusive continuation on the next read. It rejects page errors, repeated or duplicate documents, inconsistent read times, incomplete continuation pages, and configured bound breaches without returning a partial snapshot.

Default limits are 200 documents per page, 25,000 total documents, 6 MiB total serialized document data, 250 pages per collection, and 300 pages overall. Hard ceilings are 200 per page, 50,000 total documents, 8 MiB serialized data, 250 pages per collection, and 300 pages overall. The serialized byte budget is a payload-size proxy, not an exact Node.js heap/RSS limit; object and runtime overhead will be higher. The collector holds documents in memory and does not write a temporary file. It has a 3.5-minute default elapsed-time budget and a four-minute hard cap inside the Firestore read-only transaction deadline. Elapsed time uses Node's monotonic performance clock rather than the wall clock. If any bound is reached, the run aborts rather than returning an incomplete snapshot. Do not raise the limits for large datasets; use a reviewed streaming/offline process instead.

The concrete adapter in backend/src/wallet/firestoreWalletBalancePreflightSource.js uses the Firestore Admin SDK. It invokes db.runTransaction with readOnly: true and the parsed Timestamp, and performs every page query through transaction.get(query) inside that same transaction. Each query orders by FieldPath.documentId() ascending, requests one look-ahead document, and uses startAfter(cursor) with the preceding page's final document ID for the next page. It validates each QuerySnapshot.readTime against the requested time. The separate REST runQuery API also supports explicit readTime, but this implementation does not use the REST wire format.

Firestore documents a microsecond-precision readTime within the previous hour; with PITR enabled, a whole-minute read time can be used within the previous seven days, subject to earliestVersionTime. See the Firestore point-in-time recovery documentation. The adapter validates the operator-supplied timestamp before opening a transaction: recent mode requires microsecond or coarser precision within the preceding hour; PITR mode requires explicit opt-in, whole-minute precision within seven days, and a supplied earliestVersionTime bound. These checks validate the supplied values but do not prove PITR is enabled or independently verify the origin of earliestVersionTime. Record the requested snapshot time, collection names, run start/end, counts and adapter version in the report, without logging document bodies or identifiers.

The Admin SDK adapter exists, but the credential/bootstrap path, approved live-data operator workflow, secure report handling, and real Firestore integration tests remain unimplemented. A fixture-only CLI exists for synthetic in-memory data; it is not a production-data CLI. The adapter accepts an existing db instance; it does not initialize Firebase Admin or read credentials. Read-only transactions do not lock documents and are not retried. Firestore transactions time out after 270 seconds and after 60 seconds with no reads. Any timeout or failed page rejects the complete scan; no partial snapshot is returned. Until the live-data workflow and adapter are independently reviewed and tested, do not point it at customer or production data. The legacy balance-writing entry point is now quarantined and cannot connect to Firebase or mutate wallet data; it remains outside this read-only work.

## 14. Bounded Firestore snapshot collection

The collector core at backend/src/wallet/walletBalancePreflightCollector.js accepts a readPage function. The concrete source at backend/src/wallet/firestoreWalletBalancePreflightSource.js supplies that function from inside a Firestore Admin read-only transaction. This separation keeps the pagination/failure rules testable without credentials or live data.

Required adapter request semantics:

- Use the same explicitly selected readTime for every request and every collection.
- Query each required top-level collection in document-name ascending order.
- Return at most the requested pageSize documents.
- Return the exact last document ID as nextCursor when more documents remain.
- Use an exclusive start-after cursor for the next page.
- Return the actual response readTime; never simply echo the requested value without checking the service response.
- Do not use offsets, a capped sample, or a per-page latest view.
- Do not log page payloads, UIDs, payment references, withdrawal references, or provider data.

The core checks that IDs remain strictly increasing, the cursor identifies the final item in the page, no ID appears twice, and every page reports the same snapshot time. The complete snapshot is returned only after all seven collections have reached an unambiguous end-of-results response.

The collector defaults and hard ceilings are enforced in code. A limit breach, adapter exception, mismatched read time, invalid page, repeated document, or cursor inconsistency rejects the whole run. It never returns the successfully collected prefix as a usable snapshot. The output is in-memory and should be passed directly to the pure analyzer in the same process; do not persist it in plaintext logs, issue trackers, or ordinary local files.

### Snapshot consistency and large datasets

A normal sequence of independent live queries can observe different database states as records are added or updated. The Admin SDK adapter pins every paged read to one Firestore ReadOnly transaction and supplied readTime. Firestore documents that read-only transactions provide a consistent snapshot, are not retried, and have a finite lifetime. With PITR enabled, whole-minute timestamps are available within the supported recovery window and not earlier than earliestVersionTime.

For a dataset that exceeds the collector memory caps, do not raise the in-memory limits or split the scan across different snapshot times. Use a separately reviewed offline/streaming workflow based on a consistent PITR export or another explicitly versioned snapshot. Firestore managed export supports export from PITR data at a specified snapshot time; export incurs a read operation per document.


### Collector fixture tests

The new collector test file at backend/test/walletBalancePreflightCollector.test.js contains 12 fixture cases: complete multi-page reads across all seven collections, one fixed read time, read-time mismatch, read failure, continuation-cursor mismatch, duplicate IDs across pages, empty continuation pages, oversized pages, document-count exhaustion, serialized-size exhaustion, and total-page-budget exhaustion, and monotonic runtime-budget exhaustion. The separate configuration test covers a missing adapter and invalid read time. The backend test runner discovers it automatically. These cases passed in the Backend test suite job for PR #12 (workflow run `52945866715`). They validate the injected adapter contract only; they do not contact a live Firestore service or validate a production REST adapter.


### Firestore Admin source adapter tests

The adapter fixture suite at backend/test/firestoreWalletBalancePreflightSource.test.js contains nine cases: one read-only transaction covers all seven collections and multiple pages; a projection test asserts the exact allowlist for all six financial collections and confirms the `users` query remains unprojected; a collection read failure aborts the result; a mismatched QuerySnapshot.readTime is rejected; a database without transaction support is rejected; a timestamp finer than microsecond precision is rejected; an out-of-window recent timestamp is rejected; and a PITR request without explicit confirmation is rejected. These tests use a mocked database and do not contact a live Firestore service or load credentials. They passed in the Backend test suite job for PR #12 (workflow run `52945866715`).


The core fixture set is documented as 40 pure-analyzer cases, 12 generic collector cases and eight mocked Firestore Admin adapter cases (60 total core cases). Timestamp-policy and fixture-only CLI coverage is listed in the later operations sections. The corresponding test files were executed by the successful Backend test suite job for PR #12 (workflow run `52945866715`); these checks remain fixture-based and do not prove live Firestore behavior.


## 14. Operator-selected snapshot time

The Firestore adapter now requires a caller-supplied RFC 3339 `readTime`. It does not select `Date.now()` as the snapshot time. It separately uses a local clock only to check that the selected timestamp is still inside Firestore's supported historical-read window.

Two explicit modes are represented:

- **Recent read:** the timestamp must be no more than one hour old and must have microsecond precision or coarser.
- **PITR read:** the caller must explicitly select `snapshotMode: "pitr"`, confirm `pitrEnabled: true`, supply the database's `earliestVersionTime`, and select a whole-minute timestamp no more than seven days old and not earlier than that earliest version time.

These are validation checks on operator-provided inputs; they do not discover or prove that PITR is enabled or that a supplied earliest-version value is authentic. A future operator workflow must obtain and independently verify the relevant database metadata before selecting PITR mode. Timestamp policy is implemented in `backend/src/wallet/walletPreflightReadTime.js` and is applied before the adapter calls `db.runTransaction`.

The collector enforces a 3.5-minute default monotonic elapsed-time budget and a four-minute hard maximum. This is below Firestore's documented 270-second transaction deadline. It checks the budget between page reads; it does not guarantee that an individual in-flight page query can be cancelled at the exact deadline. The collector rejects the complete run on timeout; it does not return a partial snapshot.

## 15. Fixture-only CLI workflow

The only runnable command added at this stage is:

```sh
npm run wallet:preflight:fixture -- --self-test --read-time 2026-12-30T09:59:30.123456Z
```

It builds an in-memory synthetic owner with four zero-balance wallet summaries and a complete version-one marker, routes the synthetic pages through the real bounded collector, and passes the result through the pure analyzer. The selected read time is also used for synthetic document timestamps to keep the fixture internally consistent.

The CLI:
- requires `--self-test` and an explicit `--read-time`;
- supports an explicit `--pitr` plus `--earliest-version-time` for exercising the PITR timestamp validator;
- rejects unknown arguments, including Firebase project and credential options;
- imports no Firebase SDK, does not read environment configuration or credentials, and does not contact any service;
- prints aggregate counts only, never a raw owner identifier or payment/bank information; and
- always reports `readOnly: true` and `migrationAuthorized: false`.

This command is a local integration fixture only. It does not prove that the Firestore adapter can read a live database and must not be pointed at customer data. A separate production-data workflow would require a reviewed access policy, explicit project/database identity verification, least-privilege read access, auditable operator approval, secure report storage, retention limits, and independent review. None of that infrastructure is part of this change.

## 16. Updated fixture coverage

The added tests increase the documented fixture-only coverage to 86 cases across five files:

- Analyzer: 48 fixture cases in `backend/test/walletBalancePreflight.test.js`.
- Collector: 12 cases in `backend/test/walletBalancePreflightCollector.test.js`, including the time-budget abort.
- Firestore adapter: 9 mocked cases in `backend/test/firestoreWalletBalancePreflightSource.test.js`, including recent-read age, PITR confirmation and the boolean-only user-scan verdict.
- Timestamp policy: 13 cases in `backend/test/walletPreflightReadTime.test.js`.
- CLI integration: 4 cases in `backend/test/walletBalancePreflightCli.test.js`.

These are fixture-based test cases, and the corresponding test files passed in the Backend test suite job for PR #12 (workflow run `52945866715`). Passing fixture tests does not establish that the adapter can read customer data or that a production migration is authorized.

Eleven additional focused runtime regression scenarios cover missing `reservedMinor` rejection in the customer wallet reader, general ledger writer and withdrawal validator; the wallet API's support-review response; four direct/nested legacy wallet or balance field-name variants; and legacy profile data blocking reads, new ledger posts and new withdrawal reservations even when a migration marker exists. This brings the documented hardening coverage to 97 authored scenarios across nine test files (86 preflight/collector/time/CLI cases plus eleven runtime regression scenarios). The related test files are included in the backend test runner and were executed by the successful Backend test suite job for PR #12 (workflow run `52945866715`).


Funding-reservation document IDs are generated as SHA-256 digests of the owner UID and the original idempotency key. The original idempotency key is not stored in the reservation document, so the preflight can validate only the digest's 64-character lowercase hexadecimal shape and the bidirectional payment/reference links; it cannot independently recompute the digest from the reservation record.

## 17. Production read-only execution gate — NOT IMPLEMENTED

The Firestore Emulator integration test exercises the actual Admin SDK adapter against a disposable `demo-*` project. In workflow run `52945866715`, its 10 tests passed with zero failures and zero skips. The preflight test verifies one explicitly selected snapshot across all seven collections, page-by-page continuation, query-time field projection for the six financial collections, exclusion of decoy fields from the collected result, preservation of the legacy-user detector verdict without profile values in the collected snapshot, and unchanged source documents. Later documentation-only CI reruns exposed an intermittent fixture timestamp/count failure; the test now anchors its read time to the newest committed Firestore fixture update time rather than the runner wall clock, and that correction is being revalidated. The fixture snapshot time is derived from the latest committed Firestore `updateTime` plus a small precision margin, rather than the runner wall clock, so local clock skew cannot put an acknowledged fixture write after the requested snapshot. This is useful integration evidence, but it does not establish production IAM, credential identity, database identity, PITR configuration, or authorization to read customer data. The emulator job must not be described as production authorization or a production-data test.

No real-data preflight may be added or run until every gate below has an independently reviewable result. Passing fixture tests, a Draft PR, and a caller-supplied `readOnly: true` flag are not substitutes.

### 17.1 Exact project and database identity

The current adapter accepts any object with `collection()` and `runTransaction()`. It does not prove that the supplied object targets the approved project or database.

Before any real-data adapter entry point is designed, it must require and verify:
- one explicitly approved Google Cloud/Firebase project ID;
- one explicitly approved Firestore database ID (including whether it is `(default)`);
- the database type and expected environment;
- the actual project and database selected by the credential/client configuration; and
- a fail-closed mismatch response before the first collection query.

The approved identifiers must be reviewed out of band and supplied as explicit operator-approved configuration. They must not be inferred from whichever Firebase project happens to be active in a developer's CLI, `.firebaserc`, environment, or default Admin app. The application backend's ordinary Admin credentials must not be reused by default.

### 17.2 Dedicated read-only identity and IAM

Firebase Admin/server client libraries bypass Firestore Security Rules and authenticate through Google Application Default Credentials (ADC). The browser-facing rules that deny wallet collections therefore do not restrict this adapter. Its authority comes from Google Cloud IAM, which must be reviewed separately.

Use a dedicated identity for this diagnostic workload, not the normal KizzPay backend service account if that identity has broader application privileges. Prefer an attached service account in a controlled Google Cloud runtime or Workload Identity Federation where supported. Do not create or distribute a long-lived service-account private-key JSON file for this task. ADC checks `GOOGLE_APPLICATION_CREDENTIALS` before local ADC credentials and an attached service account, so the runtime must explicitly verify which principal actually authenticated.

The candidate Firestore read permission set to validate is:
- `datastore.entities.get`;
- `datastore.entities.list`; and
- `datastore.databases.get` when the workflow must read database metadata/PITR state.

For PITR reads, Google's Firestore documentation lists `datastore.databases.get`, `datastore.entities.get`, and `datastore.entities.list` as required permissions. A custom role should omit entity create/update/delete, database create/update/delete, import/export, and other write or administration permissions. Validate the actual API calls and role support with the Google Cloud IAM Policy Simulator and a disposable test project before any production grant.

Do not use `roles/datastore.user` for this read-only task: Google describes it as read/write access. Do not assume `roles/datastore.viewer` restricts access to these seven collection names; treat entity get/list permissions as broad data-read powers over the IAM scope to which they are granted. If the required role would expose more data than the approved diagnostic scope, stop and redesign the execution boundary rather than accepting broader access for convenience.

A successful emulator run cannot verify the effective principal, IAM bindings, permission denials, or the absence of write permissions in the real project.

### 17.3 Database metadata and snapshot-time evidence

The current adapter receives `pitrEnabled` and `earliestVersionTime` as caller-supplied values. Its validator checks their format and consistency, but that does not prove either value came from the target database.

A future operator workflow must obtain database metadata from the exact approved database immediately before selecting the snapshot. It must independently check:
- the database's `pointInTimeRecoveryEnablement`;
- the database's `versionRetentionPeriod`;
- the current `earliestVersionTime`; and
- the exact database resource name returned by the metadata service.

For a recent read, the explicit Firestore `readTime` must use microsecond precision and fall within the supported recent-read window. For PITR, the database must report PITR enabled and the read must use a whole-minute timestamp within the supported seven-day window and not earlier than the database's earliest retained version. The earliest-version timestamp continuously advances and can be stale immediately after it is queried; the workflow must account for that movement with a conservative safety margin and re-check metadata if the run is delayed. It must never promote a caller's `--pitr` flag or manually typed timestamp into proof that PITR is enabled.

Any absent, stale, ambiguous, or mismatched metadata must abort the entire run before collection. Preserve the actual query response read time checks for every page and every collection. Do not substitute a new timestamp after a failure or continue a partial scan at another snapshot.

### 17.4 Sensitive-field minimization

The current Firestore source uses explicit Firestore field projections and a second in-memory allowlist for the six financial collections. For `users`, it still reads the complete document because the recursive legacy-field detector must inspect arbitrary nested key names. The adapter now runs that same detector immediately and retains only one boolean verdict on the normalized snapshot row; no profile values or field names are passed into the collector or analyzer. This reduces in-process data retention, but it does **not** reduce the Firestore fields read or transferred and does not remove the broad read-permission blocker.

#### Field-dependency review and implemented projection

A source review of `walletBalancePreflight.js`, `ledgerModel.js`, and `legacyWalletFieldDetector.js` identifies the allowlist implemented in `WALLET_PREFLIGHT_FIELD_PROJECTIONS` in `firestoreWalletBalancePreflightSource.js`. These are analyzer dependencies, not permission to run against real data. The source selects these fields at query time and constructs a fresh object containing only selected keys before passing data to the collector.

| Collection | Candidate fields needed by the analyzer (document ID is also required) |
| --- | --- |
| `walletLedger` | Top level: `ownerUid`, `idempotencyKey`, `transaction`, `fingerprint`, `postedAt`. Preserve the complete canonical `transaction` object and its `entries`; the ledger model validates and canonicalizes the journal rather than merely reading its total. |
| `walletAccounts` | `ownerUid`, `walletType`, `currency`, `balanceMinor`, `reservedMinor`. |
| `walletPayments` | `ownerUid`, `reference`, `amountMinor`, `currency`, `createdAt`, `status`, `ledgerId`, `idempotencyRequestId`, `refundStatus`, `refundAmountMinor`, `refundReference`, `refundCurrency`, `refundDomain`, `refundUpdatedAt`, `refundProcessedAt`, `refundSettlementRequired`. |
| `walletFundingRequests` | `ownerUid`, `reference`, `amountMinor`, `currency`, `createdAt`, `status`. |
| `withdrawalRequests` | `ownerUid`, `reference`, `currency`, `amountMinor`, `feeMinor`, `transferAmountMinor`, `createdAt`, `status`, `ledgerId`. |
| `walletBalanceMigrations` | `ownerUid`, `status`, `version`, `ledgerRecords`, `completedAt`, `updatedAt`, and optional `startedAt`. |
| `users` | Document ID plus one boolean `legacyWalletFieldDetected` verdict. The source evaluates the full profile using the existing recursive detector, but no profile field values or keys are retained in the collected snapshot. |

For the six financial collections, the adapter now applies `Query.select(...fields)` and independently drops any unlisted top-level fields from the object passed to the collector. The mocked adapter test asserts the exact selected field paths and proves that contact, beneficiary, provider and profile decoys are not retained. The Firestore Emulator integration test verifies the actual Admin SDK projection behavior, confirms the `users` exception remains unprojected, and re-reads the seeded source documents to prove the read-only transaction made no changes. Any future change to this allowlist must compare analyzer outcomes and findings against the unprojected fixture path; missing required fields, unsupported schema versions, or projection mismatches must fail closed.

The `users` collection remains the important exception. `containsLegacyWalletField` normalizes every encountered key and recursively walks objects and arrays to depth six; it does not interpret profile values as balances. The adapter applies this exact detector immediately after reading each user document and places only `legacyWalletFieldDetected: true|false` on the normalized row, with `data: {}`. The analyzer uses that boolean verdict; fixture-only inputs without the verdict continue to use the recursive detector directly. A missing or non-boolean verdict is `VERIFICATION_UNAVAILABLE`, never a clean result. Tests cover unknown nested keys in arrays, false/no-match results, and malformed verdicts. This preserves the detector's existing depth and key-normalization behavior while preventing profile values and key names from being retained in the preflight collector. It does not prevent Firestore from reading or transferring the complete source document to the adapter, so it does not narrow the IAM permission required for the source read.

Two paths require an explicit architecture decision before any real-data run:

1. Retain the detector's existing coverage and obtain a documented, narrowly scoped approval for full user-document reads in a dedicated, isolated diagnostic runtime, with no body logging or persistence. The adapter's boolean-only handoff reduces in-process retention but does not change the required Firestore read permission; or
2. Build and independently review an exhaustive historical user-field/path inventory, change the detector to a versioned explicit-path policy, and document that this is a deliberate change from arbitrary-key detection. The test corpus must include every known legacy field variant and nested shape, plus unknown-field and schema-drift cases that force manual review rather than a clean result.

Do not silently adopt option 2 or remove the recursive detector to make projection easier. A partial allowlist that weakens legacy detection is not acceptable.

This remains a real production data-access blocker, not just a logging concern, because `users` still requires a full-document Firestore read under the current arbitrary-key detector. The adapter now passes only a boolean verdict into the snapshot, but that is in-process minimization—not query-time field minimization. Before any real-data run, the user-profile read must either be explicitly approved for an isolated diagnostic runtime or the detector must be replaced by a separately reviewed, versioned historical-field inventory with documented coverage limits. The six financial-collection projections and boolean-only user handoff reduce unnecessary data retrieval/retention at different stages, but do not resolve the required broad read permission or the other production gates.

The raw collected snapshot must remain in process memory only. Never print or persist document bodies, raw UIDs, payment/withdrawal references, bank data, profile fields, provider metadata, or credentials. A hashed owner key is pseudonymous data, not anonymous data.

### 17.5 Report handling, audit and two-person approval

Before any real-data run is authorized, define:
- the named operator and independent approver;
- a reviewed purpose, exact project/database, collection scope, snapshot time and maximum read/cost/runtime limits;
- an access-controlled execution environment with no unrelated application workloads;
- a report format limited to aggregate counts, masked owner keys, finding codes, snapshot metadata and tool/version identifiers;
- encrypted, access-restricted report storage with a defined retention/deletion schedule, or an explicitly approved no-persistence process;
- an append-only run audit record that excludes document bodies, raw identifiers, credentials and provider/bank details; and
- a documented stop/escalation path for any incomplete, blocked, manual-review, or verification-unavailable result.

The report must never be emailed, pasted into tickets, committed to Git, written to ordinary application logs, or uploaded to an unapproved storage location. Access to any owner-level report must be treated as sensitive financial-data access even where owner IDs are hashed.

### 17.6 Mandatory stop conditions

Abort without returning a usable report if any of the following occurs:
- project, database, authenticated principal, IAM policy, or PITR metadata does not match the approved run sheet;
- the identity has any unnecessary write or administrative permission, or its effective scope is broader than the approved access decision;
- the snapshot time is unsupported, stale, or outside retention;
- any collection/page fails, changes snapshot time, exceeds a configured bound, repeats an ID/cursor, or cannot prove exhaustion;
- full-document access has not been justified and minimized;
- the transaction reaches its time limit or is otherwise interrupted;
- the report cannot be protected according to the approved handling policy; or
- any manual approval or independent review is missing.

A failed run must not return its partial prefix as a report and must not retry at a newer snapshot while preserving the old run's identity. Any retry is a new, separately approved run with a new run record and a newly verified snapshot time.

**Current status:** all of the production execution gates in this section remain unimplemented. The emulator-tested adapter now projects six financial collections and retains only a boolean verdict after reading each complete `users` document. It still needs explicit approval for that full-profile read or a separately reviewed replacement detector, and it has no credential/bootstrap workflow, IAM verification, project/database identity guard, database-metadata reader, secure report handler, or two-person operator approval flow. The only runnable CLI remains fixture-only. Do not point the adapter at customer or production data.

### 17.7 Repository governance is a separate release gate

At the time of this review (31 December 2026), GitHub reports `main`, `main-integration-preflight`, and `wallet-backfill-quarantine` as not protected by branch protection rules, with no required status-check contexts in the branch-protection response. The repository rulesets endpoint returned no active rulesets. Passing CI therefore demonstrates that a workflow ran successfully; it does not currently prove that GitHub will prevent an unreviewed or failing change from being merged.

Before any production-data workflow or migration-related code can be considered for release, a repository administrator must configure and verify governance controls for `main` (and the integration branch used to prepare it), including required pull-request review, required CI checks, and restrictions on force-push and branch deletion. Those controls have not been changed by this PR. The GitHub connection used in this review did not provide a branch-protection write capability, so no claim is made that repository protection has been enabled. A ruleset or branch-protection check must be repeated after an administrator applies the settings.

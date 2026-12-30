# Paystack transfer approval and settlement audit matrix

## Scope and method

This document maps the existing source-level transfer approval and withdrawal settlement paths. It is a static review of the application routes, service, Firestore store, provider adapter, webhook inbox/worker and shared audit-event contract. No provider request, transfer, withdrawal, wallet mutation, settlement test, production-data read or Firestore deployment was performed for this review.

The workflow is restricted by the repository to Paystack Test Mode. That provider restriction does not remove the need to distinguish an operator action, a provider response and a locally committed financial state transition.

## State layers that must not be conflated

| Layer | Representative states | Meaning |
|---|---|---|
| Local withdrawal request | `reserved`, `pending`, `successful`, `failed`, `reversed` | KizzPay's authoritative withdrawal lifecycle and reservation/settlement state |
| Provider status | `null`, `pending`, `otp`, `otp_processing`, `success`, `failed`, `reversed`, `unknown` | The latest normalized provider/verification state; it does not alone prove local settlement |
| Owner approval | `pending_owner`, `approved` plus processing/completion timestamps | Approval gate for high-value withdrawals |
| OTP finalization lease | `otp_processing` plus claimant UID and claim timestamp | A short-lived in-progress lock; it is not an approved or settled transfer |
| Webhook inbox | `pending`, `completed`, `failed` | Delivery/retry state for a signed provider event; it is not the withdrawal's settlement state |

The provider adapter normalizes a provider `abandoned` result to a local `failed` result. For mismatched environment, reference, amount, currency or recipient details, it returns a pending/unverified result rather than accepting provider success.

## Endpoint and worker map

| Entry point | Current behavior | Persistent state effect | Current audit coverage |
|---|---|---|---|
| `GET /admin/paystack-transfer-approvals` | Lists a bounded queue of OTP/unknown requests | Read-only | No mutation audit required |
| `POST .../:requestId/verify` | Reads the request, verifies the same provider reference, then calls the shared reconciliation logic | May mark pending, settle successful, or release a still-reserved request as failed/reversed | Route-aware `securityEvents` command record (`admin_command_accepted/rejected/error`); each committed pending, settlement or reservation-release transition has its own transactional `adminAuditOutbox` row |
| `POST .../:requestId/resend-otp` | Creates an immutable attempt-intent record before calling the provider, then creates a separate immutable result receipt; on unknown provider outcome, verifies the same reference before returning | A successful resend makes no local withdrawal-state change; fallback verification may transition request state | Route-aware `securityEvents` command record plus append-only `paystackTransferAttempts` / `paystackTransferAttemptResults` journal. Missing result receipt means unknown; the records contain only request ID, authenticated operator UID, operation, generated attempt ID, outcome and timestamps |
| `POST .../:requestId/finalize` | Claims OTP finalization, sends the submitted OTP to the provider, verifies the same reference, then releases the local lease in `finally` | OTP claim/recovery/release and any committed pending, settlement or reservation-release transition are separately audited in the same Firestore transactions | Route-aware `securityEvents` command record plus transactional outbox rows for the local transitions; neither record stores the submitted OTP |
| Signed `transfer.success/failed/reversed` webhook | Worker passes reference, event type and stable inbox event ID to reconciliation | A `transfer.reversed` signal for locally successful withdrawal creates/finds a deterministic review case and signal receipt; pre-settlement states continue through provider verification | Inbox completes with `withdrawal_reversal_review_required` only after case intake commits; review case and signal are durable, but no shared admin outbox row or compensation exists |

The route requires Firebase authentication and super-admin authorization and applies per-user rate limits to the transfer actions. Its generic `securityEvents` record is explicitly classified as a command request (`paystack_transfer_verify`, `paystack_transfer_otp_resend` or `paystack_transfer_otp_finalize`), with an accepted/rejected/error disposition based only on the HTTP response. Command records carry no `changedFields`, and the route body, OTP and provider response are not copied into the log. This telemetry is not a provider result or a transactionally authoritative state-transition record. The resend service separately creates a durable intent record before contacting the provider and a create-only outcome receipt afterward. A provider exception is conservatively recorded as `provider_outcome_unknown`; the same withdrawal reference is then verified. Failure to persist the intent prevents the provider call, while failure to persist the receipt returns an error and leaves the intent without a result so it must be reconciled rather than resent blindly. Both journal collections are explicitly denied to browser clients; there is not yet a dedicated read-only viewer.

### Generic recorder command classification

`createAdminAuditRecorder` now recognizes the transfer `verify`, `resend-otp` and `finalize` routes, as well as withdrawal owner `approve`, as commands rather than resource creation. It records `admin_command_accepted`, `admin_command_rejected` or `admin_command_error` and a fixed `attemptedAction` for the endpoint. Command entries do not copy request fields into `changedFields`.

These post-response entries describe only whether the HTTP command request was accepted, rejected or errored. They do not prove Paystack accepted a request, that a transfer settled, or that a wallet/ledger state changed. Those local state transitions are represented by the transactional `adminAuditOutbox` events listed above. The resend request itself still has no separate durable provider-attempt journal; that remains a distinct follow-up gap.

## Authoritative Firestore transitions

### OTP resend attempt journal

The resend path creates two separate documents with the same generated attempt ID:

- `paystackTransferAttempts/{attemptId}` is created before the provider call and contains only the schema version, attempt ID, internal request document ID, authenticated operator UID, operation name, `started` status and start timestamp.
- `paystackTransferAttemptResults/{attemptId}` is created after the provider call and contains the same identifiers plus one allowlisted outcome: `provider_acknowledged` or `provider_outcome_unknown`, and a completion timestamp.

Both writes are create-only. An identical result replay is idempotent; a conflicting result is rejected. If a process stops after creating the intent but before the result receipt, the missing receipt means the provider outcome is unknown—not failed. The service records an unknown result for any provider exception because a timeout or interrupted response cannot establish that the remote action did not occur. It then verifies the existing transfer reference rather than initiating another transfer. If the intent cannot be persisted, no provider call is made. If the receipt cannot be persisted, the service reports an audit-recording failure and does not automatically retry the resend.

The records never include the transfer code, OTP, provider payload/error, external payment reference, amount, bank/account data or beneficiary information. The collections are backend-only under Firestore rules; Admin SDK access is still a privileged trust boundary. No viewer or deployed retention/TTL policy exists for these two collections yet, so retention must be reviewed before enabling automated deletion.

### OTP finalization claim and release

- `claimOtpFinalization` transactionally verifies that the request is pending and OTP-eligible, then changes `providerStatus` to `otp_processing` and stores the operator UID and claim time.
- A recent claim blocks another attempt; stale claims can be recovered after the two-minute guard.
- `releaseOtpFinalization` clears the claim and restores `otp` (or `unknown` when requested) only while the request remains pending and in `otp_processing`.
- Both transitions now create schema-v1 administrator outbox rows in the same Firestore transaction. The event records the verified operator UID, internal request ID and safe changed-field names only. A legacy claim without a valid persisted operator UID uses the explicitly identified `withdrawal_service` v2 event for release rather than inventing a human actor.

### Pending/uncertain result

`markPending` updates the request to local `pending`, records a normalized provider status and safe verification reason, stores a bounded provider-reported amount when available, and clears the OTP claim. It does not change the wallet balance or reservation. A schema-v2 `withdrawal_service` event is now written in the same transaction when the local/provider status or safe verification reason meaningfully changes; identical repeated checks do not create another event.

This path covers ordinary provider-pending responses, verification mismatches, provider/network errors and interrupted OTP finalization. The code intentionally keeps the amount reserved while the provider result is uncertain. Repeated verification can rewrite the pending record; an audit design should avoid emitting indistinguishable duplicate transition events when no meaningful state changed.

### Confirmed successful settlement

`settleSuccess` performs the authoritative settlement in one Firestore transaction. It validates the exact Test Mode provider domain, reference, amount, currency and recipient against the stored withdrawal. It then:

1. Creates the idempotent `walletLedger` withdrawal entry.
2. Decreases the wallet balance.
3. Decreases the reserved balance.
4. Changes the withdrawal request to `successful` and records its ledger ID and settlement timestamp.

The transaction checks for an existing settlement and validates the ledger fingerprint on an idempotent replay. A schema-v2 `withdrawal_settled` event is now created in the same transaction as the ledger, balance and request updates, and only for the first committed settlement. A replay that returns `already_settled` does not create a duplicate settlement event.

### Explicit failure or reversal before settlement

`releaseReservation` accepts only `failed` or `reversed`. For a still-`reserved` or `pending` withdrawal, one transaction decreases the reserved balance and changes the request to the matching terminal status. Replays of an already failed/reversed request return its current status. The first committed release now writes a schema-v2 system event in the same transaction. Replays of an already failed/reversed request do not create another event.

A successful withdrawal cannot use the pre-settlement `releaseReservation` path. That store method explicitly rejects a successful request with `WITHDRAWAL_REVERSAL_REVIEW_REQUIRED`. The webhook terminal shortcut has now been corrected: `reconcileTransferWebhook` receives `eventType` and `eventId` and handles `transfer.reversed` before the ordinary terminal-state return. For a locally successful request, the Firestore store creates or finds an idempotent review case and a deduplicated signal receipt; it does not call `releaseReservation`, change the withdrawal, or mutate the wallet.

### Webhook consequence for post-settlement reversal

The current worker no longer completes this case as `withdrawal_successful`. It completes the inbox event with `withdrawal_reversal_review_required` only after the case and signal receipt have committed. A failure before that commit leaves the inbox item eligible for retry. Duplicate delivery finds the same signal/case and does not increment the signal count twice.

The first-stage correction includes event-aware handling, transactional case/signal intake, a distinct webhook outcome and a bounded super-admin-only read queue at `GET /api/admin/withdrawal-reversal-cases/page`. The queue returns an allowlisted summary and explicitly indicates that compensation is disabled. The system-actor signal is now recorded through a narrowly scoped v2 `adminAuditOutbox` event in the same transaction as the case and signal receipt; the viewer accepts v1/legacy and that fixed v2 event without exposing the source-event hash. See `docs/withdrawal-reversal-review-design.md` for the remaining evidence review, fee policy, authorization and compensation design.

## What is already durably audited

The high-value owner-approval workflow already writes `adminAuditOutbox` rows in the same Firestore transactions as:
- owner approval started or stale approval recovered;
- owner approval completed; and
- owner approval released.

Those events describe the approval workflow only. They do not mean Paystack accepted the transfer, a transfer is successful, or a wallet ledger entry was posted. The `withdrawalRequests` registry has the owner-approval actions. A separate v2 `withdrawalReversalCases.withdrawal_reversal_signal_received` event records the post-settlement webhook signal. Transfer settlement, failure, pending, pre-settlement release and OTP-finalization transitions now have matching transactional outbox events.

## Recommended audit design before implementation

### 1. Keep authoritative state-transition events in the same transaction

Extend the explicit `withdrawalRequests` action registry and use shared event construction for committed transitions such as:
- `withdrawal_transfer_marked_pending` — emit only when the normalized state/reason meaningfully changes, not on an unchanged polling refresh.
- `withdrawal_transfer_settled` — create beside the first ledger/balance/request settlement transaction.
- `withdrawal_transfer_failed` — create beside the reservation release and request failure transition.
- `withdrawal_transfer_reversed_before_settlement` — create beside the reservation release for a reversal while the withdrawal remains reserved/pending.
- `withdrawal_otp_finalization_claimed` and `withdrawal_otp_finalization_released` — if the project decides that operator attempt leases belong in the durable audit history, append them in the same transactions as those lease changes and include the operator UID.

The event action must express the transition; do not infer provider success from an HTTP status or from `outcome: succeeded` alone. The administrator event builder remains schema v1 and hardcodes `outcome: succeeded`. The narrowly scoped system schema v2 uses that outcome to mean only that the local Firestore case, signal receipt and audit row committed; it does not imply the provider transfer was successful or funds were returned. Before adding other terminal failure, settlement or compensation events, define their outcome semantics and use a separately reviewed versioned schema if needed.

### 2. Treat provider commands as attempts, not atomic Firestore transitions

OTP resend now uses an append-only two-document journal with a generated attempt ID: intent is created before the provider call, and a separate allowlisted result receipt records either `provider_acknowledged` or `provider_outcome_unknown`. An absent receipt remains unknown. The same-reference verification fallback is retained, and failure to create the intent prevents the remote call. OTP finalization already has transactional local claim/release events; it still relies on same-reference verification after an interrupted provider response. Neither operation may persist an OTP, provider transfer code, API credential or raw provider response.

Verification is a provider read, but its resulting local state change must still be audited in the `markPending`, `settleSuccess` or `releaseReservation` transaction. Keep generic request-attempt telemetry separate from those authoritative state-change records.

### 3. Add an explicit post-settlement reversal process

A reversal after local settlement must not decrement the reservation a second time or reuse the pre-settlement `releaseReservation` path. It needs a separately authorized review/compensation process with verified provider evidence, an idempotent compensating ledger entry, matching balance updates, and an outbox event in the same Firestore transaction. A raw `transfer.reversed` webhook or provider status alone must not silently credit or debit the wallet.

### 4. Keep audit payloads minimal

Use the internal withdrawal request document ID as `resourceId`. Retain only the verified operator UID (when applicable), action, severity, HTTP method, timestamp, and allowlisted field names. Do not copy external references, amounts, account numbers, recipient codes, transfer codes, OTPs, secrets, raw webhook bodies, provider response payloads or customer profile details into the audit outbox. The state transition itself remains in the authoritative withdrawal/ledger records.

### 5. Required synthetic validation before any future merge

Tests should use fake Firestore transactions and synthetic provider responses only. They should prove:
- outbox-write failure rolls back each matching local transition (pending, settlement, failure/reversal, OTP claim/release);
- the first successful settlement creates one ledger, one wallet update and one settlement audit event atomically;
- idempotent settlement replay creates no extra ledger or audit event;
- failure/reversal before settlement releases the reservation once and emits one event;
- post-settlement reversal enters an explicit review state and never reuses the pre-settlement release path;
- an OTP claim is attributed to the correct super-admin and a stale lease cannot cause a duplicate provider initiation;
- resend intent is durably recorded before the provider call; provider exceptions create an `unknown` result receipt and trigger same-reference verification; missing result receipts remain unknown after process interruption;
- no OTP, transfer code, provider secret, bank/account detail, amount or raw provider payload appears in audit records;
- webhook duplicate delivery, expired lease, max-attempt exhaustion and post-settlement reversal remain distinguishable.

A Firestore emulator test should validate the real transaction contention/rollback behavior for the non-provider store transactions. Do not use live provider calls or real financial records for these tests.

## Current conclusion

The owner-approval audit, OTP claim/release, pending/settlement/pre-settlement release transitions, and OTP resend attempt journal are now covered by explicit transactional or create-only records. The two resend journal collections are backend-only and currently have no dedicated viewer or deployed TTL policy. Post-settlement reversal has a confirmed terminal-webhook blind spot: a reversal signal can be completed as `withdrawal_successful` without verification. The required correction is an idempotent review case, followed by a separately authorized and balanced compensation only after returned funds and fee treatment are confirmed. See `docs/withdrawal-reversal-review-design.md`.

This is a source-only design review. No financial workflow or production configuration was changed or executed.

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
| `POST .../:requestId/verify` | Reads the request, verifies the same provider reference, then calls the shared reconciliation logic | May mark pending, settle successful, or release a still-reserved request as failed/reversed | Generic post-response `securityEvents` record only; no transactional outbox event for the resulting transition |
| `POST .../:requestId/resend-otp` | Creates an immutable attempt record before the provider call and a separate immutable result receipt afterward; unknown responses trigger same-reference transfer verification | A known provider acknowledgement makes no local withdrawal-state change; an unknown result sets a durable no-further-resend flag, while transfer verification may independently update the withdrawal state | Route-aware command telemetry plus the append-only `paystackTransferAttempts` / `paystackTransferAttemptResults` journal. Missing result receipt is treated as unknown |
| `POST .../:requestId/finalize` | Claims OTP finalization, sends the submitted OTP to the provider, verifies the same reference, then releases the local lease in `finally` | Moves provider state to `otp_processing`; reconciliation may then persist pending/successful/failed/reversed | Generic post-response `securityEvents` record only; OTP lease and settlement writes have no matching outbox event |
| Signed `transfer.success/failed/reversed` webhook | Worker passes reference, event type and stable inbox event ID to reconciliation | A `transfer.reversed` signal for locally successful withdrawal creates/finds a deterministic review case and signal receipt; pre-settlement states continue through provider verification | Inbox completes with `withdrawal_reversal_review_required` only after case intake commits; review case and signal are durable, but no shared admin outbox row or compensation exists |

The route requires Firebase authentication and super-admin authorization, applies per-user rate limits, and passes the authenticated UID to the resend service. The resend lease also serializes resend against OTP finalization for the same withdrawal. OTP finalization claims also persist a per-withdrawal five-attempt ten-minute quota transactionally, shared across backend instances; the in-memory route limiter remains an additional fast-path control. Its generic `securityEvents` record distinguishes accepted, rejected and errored command requests without implying provider acceptance or settlement. Command records omit changed-field names and request-body values. The resend service additionally creates a durable intent before the provider call and a separate allowlisted outcome receipt afterward.

### Generic recorder command classification

`createAdminAuditRecorder` now classifies transfer `verify`, `resend-otp`, `finalize` and withdrawal owner approval routes as command requests rather than resource creation. It records `admin_command_accepted`, `admin_command_rejected` or `admin_command_error` and does not copy request body fields into the changed-field list. This is post-response telemetry, not proof of a provider outcome or a financial state transition.

## Authoritative Firestore transitions

### OTP finalization claim and release

- `claimOtpFinalization` transactionally verifies that the request is pending and OTP-eligible, then changes `providerStatus` to `otp_processing` and stores the operator UID and claim time.
- A recent claim blocks another attempt. An expired claim remains visible after the two-minute guard but cannot be reclaimed by submitting another OTP; the separate verify endpoint must reconcile the existing provider reference first. Only a verified response that restores the request to OTP state permits a new claim. Each claim carries a unique fencing ID, so delayed cleanup can release only its own claim. Malformed active-claim timestamps fail closed and remain visible in the owner-only approval queue for manual review.
- `releaseOtpFinalization` clears the claim and restores `otp` only after a verified path has established that the request is safely retryable. Any ambiguous finalization outcome is released as `unknown`, requiring a separate status verification before another OTP command can be claimed.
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

## OTP resend attempt journal and read-only viewer

The resend service writes the `paystackTransferAttempts/{attemptId}` intent document before contacting the provider, then writes a separate create-only result receipt in `paystackTransferAttemptResults/{attemptId}`. The journal contains only the internal withdrawal request ID, generated attempt ID, authenticated super-admin UID, operation, timestamps and an allowlisted outcome. It does not store OTPs, transfer codes, external references, provider response bodies, bank details or amounts.

A transaction-backed lease on the withdrawal request permits only one resend attempt at a time and prevents OTP finalization from claiming the same request while the command is actively unresolved. The lease can be reconciled after 120 seconds only after verifying the exact existing Test Mode reference, amount, currency and recipient. That transfer verification does **not** prove whether the resend notification was accepted or delivered. Therefore, when a resend outcome is unknown (including stale-lease recovery), the transaction writes a create-only `provider_outcome_unknown` receipt, clears the active lease, and sets a durable `otpResendOutcomeUnknown` flag. Further resend commands are blocked for that withdrawal, even after the rate-limit window expires. OTP finalization may still be attempted with a code already received; if no usable code exists, the case requires manual review. This avoids turning a transfer-status check into permission to issue a possibly duplicate resend. The resend route attributes the operation to the UID supplied by verified Firebase authentication.

A bounded, signed-cursor API at `GET /admin/paystack-transfer-attempts/page` is restricted to super-admins. The desktop-only page at `/admin/paystack-resend-attempts` displays the safe projection and has no mutation controls. Missing receipts and malformed result receipts are surfaced as unknown/review states; a provider acknowledgement is not evidence of SMS delivery or OTP receipt. Both journal collections are denied to browser clients by Firestore rules.

There is no deployed TTL policy for these two collections. Retention must be reviewed and approved before any automated deletion is enabled. The current viewer is read-only and has no export, edit, retry or resend action.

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

OTP resend and OTP finalization call an external provider, so Firestore cannot atomically commit the remote provider action. Use a durable attempt/journal record with a generated attempt ID:
- write the attempt intent and actor before the provider call;
- record a bounded result classification after the call;
- preserve an `unknown` result when a response is interrupted and reconcile the same provider reference before another attempt;
- never persist the OTP, provider transfer code, API credential or raw provider response.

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
- resend/finalize interrupted responses remain `unknown` until the same reference is reconciled;
- no OTP, transfer code, provider secret, bank/account detail, amount or raw provider payload appears in audit records;
- webhook duplicate delivery, expired lease, max-attempt exhaustion and post-settlement reversal remain distinguishable.

A Firestore emulator test should validate the real transaction contention/rollback behavior for the non-provider store transactions. Do not use live provider calls or real financial records for these tests.

## Current conclusion

The owner-approval audit, OTP claim/release, pending/settlement/pre-settlement release transitions and OTP resend attempt journal now have transactional or create-only records. The read-only journal viewer is available only through the super-admin backend route and does not expose any provider mutation controls. No retention/TTL policy is deployed for the resend collections. Post-settlement reversal has a confirmed terminal-webhook blind spot: a reversal signal can be completed as `withdrawal_successful` without verification. The required correction is an idempotent review case, followed by a separately authorized and balanced compensation only after returned funds and fee treatment are confirmed. See `docs/withdrawal-reversal-review-design.md`.

This is a source-only design review. No financial workflow or production configuration was changed or executed.

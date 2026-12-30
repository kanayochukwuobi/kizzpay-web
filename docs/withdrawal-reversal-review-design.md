# Post-settlement withdrawal reversal review design

## Status and scope

**Partially implemented: signal intake and read-only queue only.** The source now detects a signed `transfer.reversed` event for a locally successful withdrawal, transactionally records a deterministic review case plus a deduplicated signal receipt, and exposes a bounded super-admin-only read queue. Provider evidence review, case resolution, returned-funds confirmation, fee treatment and wallet compensation remain unimplemented and disabled.

It is not the ordinary pre-settlement failure/reversal path. It must not reuse `releaseReservation`, which is designed to release a still-held reservation and explicitly rejects a request already marked successful.

This design is based on repository source inspection only. No Paystack call, wallet mutation, transfer, withdrawal, production data read, emulator settlement test or deployment was performed.

## Terminal webhook bug found and corrected

Before this implementation:
1. The webhook endpoint accepted signed `transfer.success`, `transfer.failed` and `transfer.reversed` events and stored the event type and withdrawal reference in the durable `paystackWebhookEvents` inbox.
2. `paystackWebhookWorker` called `withdrawalService.reconcileTransferWebhook({ reference })` without passing the webhook event type or event ID.
3. `reconcileTransferWebhook` returned immediately when the local request status was already `successful`, `failed` or `reversed`.
4. A `transfer.reversed` event for a locally `successful` withdrawal could therefore be completed as `withdrawal_successful` without opening a review case.

That terminal shortcut is corrected in the current source. The webhook worker now passes `eventType` and the stable inbox `eventId` to `reconcileTransferWebhook`. Before the terminal-state shortcut, a `transfer.reversed` event invokes `recordPostSettlementReversalSignal`. If the trusted withdrawal is locally successful, one Firestore transaction creates the deterministic case and a separate deduplicated signal receipt, or records a new distinct signal against the existing open case. The worker then completes the inbox event with `withdrawal_reversal_review_required`; it does not label it `withdrawal_successful` and does not query/credit the wallet.

The existing transfer-approval `verify` route still returns immediately for terminal request states and is not used as the post-settlement reversal review mechanism. The new review queue is a separate bounded read-only endpoint.

## Non-negotiable invariants

1. **Preserve the original settlement.** The original withdrawal remains historically recorded as successfully settled. Do not rewrite or delete the original `wallet_withdrawal` ledger entry.
2. **No automatic wallet credit on a webhook signal.** A signed webhook is a durable trigger to investigate, not by itself proof that the exact funds were returned and are available to KizzPay.
3. **No reservation release after settlement.** The original reservation was already reduced as part of settlement. Never decrement `reservedMinor` a second time or use `releaseReservation` for a post-settlement reversal.
4. **Use a compensating journal, never an edit.** If compensation is approved, append a new balanced `wallet_withdrawal_reversal` ledger transaction. Do not mutate the original ledger document.
5. **One reversal, one compensation.** A stable case identity and deterministic ledger idempotency key must make duplicate webhooks, retries and repeated admin submissions safe.
6. **Atomic local accounting.** The compensation ledger entry, wallet balance increment, case resolution and audit event must commit in one Firestore transaction.
7. **Uncertainty must remain visible.** Provider mismatch, missing evidence, returned-funds uncertainty, partial reversal or ledger inconsistency stays in review. It must never be converted to a successful wallet credit by fallback logic.

## Proposed data model

Use a separate server-owned `withdrawalReversalCases` collection. Keep the original `withdrawalRequests/{requestId}.status` as `successful`; the separate case represents the later reversal investigation and its disposition.

For the first implementation, support **one full post-settlement reversal case per withdrawal**. Use the existing 64-character withdrawal request ID as the deterministic case document ID. A partial reversal, multiple distinct transfer reversals, duplicate/ambiguous provider references or any non-standard scenario must remain manual-review-only until a separately designed partial-reversal ledger model exists.

Suggested case fields (bounded, sanitized and typed):
- `requestId`: internal withdrawal document ID.
- `ownerUid`: owner identity used only for backend reconciliation and ownership verification.
- `status`: one of the explicit states below.
- `source`: `paystack_webhook` or `admin_reverification`.
- `firstWebhookEventId` and `lastWebhookEventId`: inbox event document IDs where available; do not store raw webhook bodies.
- `signalCount`: bounded integer for repeated reversal signals.
- `createdAt`, `updatedAt`, `firstSignalAt`, `lastSignalAt`, `providerVerifiedAt`, `fundsConfirmedAt`, `reviewedAt`, `compensatedAt`: canonical ISO timestamps for ordered/cursor-safe queue fields, or server timestamps for future review transitions where they are not used as signed cursor values.
- `evidence`: only normalized assertions such as provider domain, normalized status, exact-reference match, exact-amount match, currency match, recipient match and verification timestamp. Do not persist raw provider JSON, secrets or OTP data.
- `reviewedBy`, `compensationApprovedBy`, `dispositionCode`: verified operator identity and a small allowlisted enum; no free-form sensitive narrative.
- `compensationLedgerId` and `compensationFingerprint`: present only after a committed compensation.

Do not copy account details, customer profile values, provider transfer codes, OTPs, API secrets or raw provider responses into this case or the audit outbox. The source withdrawal and original ledger remain the authoritative records for the amount and original destination.

### Case state machine

| State | Meaning | Wallet effect |
|---|---|---|
| `review_required` | Signed reversal signal was received for a locally successful withdrawal | None |
| `provider_reversed_verified` | A fresh, trusted Test Mode verification matches the original reference, amount, currency and recipient and reports reversal | None |
| `funds_return_confirmed` | An authorized reviewer has verified that the corresponding funds are actually returned/available and the fee treatment is approved | None |
| `compensated` | The approved compensating journal and wallet update committed | One approved wallet credit, once |
| `evidence_conflict` | Provider status or transaction attributes conflict with the original local settlement | None; hold for manual investigation |
| `closed_no_compensation` | Review concludes no wallet compensation is due, with a controlled disposition code | None |

Only allow these transitions:
- `review_required` → `provider_reversed_verified`, `evidence_conflict` or `closed_no_compensation`.
- `provider_reversed_verified` → `funds_return_confirmed`, `evidence_conflict` or `closed_no_compensation`.
- `funds_return_confirmed` → `compensated` or `closed_no_compensation`.

Do not reopen a `compensated` case. A later contradictory signal requires a new incident/reconciliation record and human investigation, not a second credit.

## Detection and webhook handling

### Event-aware reconciliation

Pass `eventType` and `eventId` from the claimed webhook inbox record into the withdrawal reconciliation service. The reconciliation function must branch on the event type **before** the current terminal-state shortcut.

For `transfer.reversed` on a locally successful request, the first-stage implementation now:
- Resolves the withdrawal by the provider reference stored in the trusted request collection, then re-reads the matching request inside a Firestore transaction.
- Uses the internal withdrawal request document ID as the deterministic `withdrawalReversalCases/{requestId}` case ID.
- Creates `withdrawalReversalSignals/{sha256(requestId + eventId)}` and the case in the same transaction. Repeated delivery of the same inbox event ID is a no-op; a distinct signed event increments the bounded signal count and updates the latest signal metadata.
- Keeps the case in `review_required`. The case and signal records contain no raw webhook body, amount, bank details, OTP, transfer code, provider secret or external reference.
- Returns the distinct `reversal_review_required` reconciliation result. The webhook inbox accepts and records `withdrawal_reversal_review_required` as its completion outcome.
- Leaves the original withdrawal, ledger, wallet balance and reservation untouched.

If case/signal persistence fails, the transaction fails and the worker reschedules the inbox item. If the worker crashes after case creation but before inbox completion, a retry finds the same signal and case and can safely complete the inbox. The review queue at `GET /api/admin/withdrawal-reversal-cases/page` is bounded, cursor-signed, super-admin-only and returns an allowlisted summary. Its response explicitly reports `compensationEnabled: false`.

The reversal intake now also writes a schema-version-2 `adminAuditOutbox` event in the same Firestore transaction as the case and deduplicated signal receipt. The event identifies `actorType: "system"` and the bounded `actorSystem: "paystack_webhook_worker"`; it never fabricates a human `actorUid`. The source inbox event ID is retained as an internal SHA-256 identifier for audit correlation but omitted from the viewer projection. Duplicate delivery of the same signal creates neither a second receipt nor a second audit row. Schema v1 administrator events and legacy rows remain supported.

For `transfer.reversed` when the local withdrawal is still `reserved` or `pending`, use the separate pre-settlement verification/release path. That may release the reservation exactly once and should receive its own transactional audit coverage. For already failed/reversed requests with no settlement ledger, duplicates can be acknowledged idempotently without compensation.

For `transfer.success` or `transfer.failed` after a terminal local state, do not reinterpret the state solely from the event type. Reconcile against the trusted provider record and original ledger according to explicit transition rules. A terminal local status should not cause an unrelated signed event to be relabeled as a different event outcome.

## Review and evidence requirements

The implemented review queue is a bounded, super-admin-only backend read at `GET /api/admin/withdrawal-reversal-cases/page`. It uses the signed security cursor, filters only `review_required`, orders by `createdAt` and document ID, sets `Cache-Control: no-store`, and exposes only internal request ID, status, source, signal count, timestamps and a boolean indicating whether the original settlement ledger link existed. It does not expose owner UID, external reference, transfer code, amount, account information, provider payload or event IDs. Client Firestore rules explicitly deny client reads/writes to both `withdrawalReversalCases` and `withdrawalReversalSignals`; the Admin SDK endpoint enforces super-admin authorization.

Before a case can reach `funds_return_confirmed`, the reviewer must verify all of the following against trusted source data:
- the local withdrawal request is still linked to its original `wallet_withdrawal` ledger entry;
- the ledger fingerprint and entry structure match the expected original withdrawal;
- the provider environment is Test Mode;
- the provider's current verification is for the same reference, exact transfer amount, NGN currency and exact recipient;
- the provider reports the reversal for that same transfer; and
- there is independent evidence that the funds have actually returned and are available to the platform, not merely an event notification or a transient provider status.

If any detail is unavailable or conflicts, set `evidence_conflict` or leave the case in `review_required`. Never infer a returned-funds amount from the webhook body.

The review and compensation endpoints should require super-admin authorization, recent authentication and explicit confirmation tied to the internal request/case identity. A maker-checker separation (a different approver from the person who initiated the review) should be required where the business control framework supports it. An ordinary admin must not approve compensation.

## Accounting design and unresolved fee policy

The original `wallet_withdrawal` transaction debits the customer's wallet by `amountMinor`, credits `withdrawal_clearing` by `transferAmountMinor`, and credits `withdrawal_fee_revenue` by `feeMinor`.

The code does **not** define whether a post-settlement provider reversal should return:
- only the net transfer amount to the customer's wallet, leaving the fee charged; or
- the full original wallet debit, including a reversal/refund of the fee.

That decision must be approved by the business/accounting owner before implementation. Do not guess. The balancing system-account debits in the compensating journal must reflect the actual returned amount and the approved fee policy. The journal must balance exactly in NGN minor units, and the returned amount must be backed by independent evidence.

At compensation time, the transaction should:
1. Read the reversal case, original withdrawal request, original ledger entry, wallet-balance migration marker, current wallet balance and deterministic compensation-ledger document.
2. Verify the original request is still historically successful, the original ledger link/fingerprint is correct, the case is `funds_return_confirmed`, and no incompatible reversal/compensation is already recorded.
3. Recompute the exact approved compensating `createLedgerTransaction` from trusted stored values and the approved fee policy. Never accept a credit amount or system-account mapping from the HTTP request.
4. Use a deterministic idempotency key such as `withdrawal-reversal:<requestId>` and a stable ledger document ID derived from the owner and key.
5. If that ledger already exists, compare its fingerprint and case link. Return an idempotent already-compensated result only on an exact match; otherwise fail closed with a ledger conflict.
6. For a first compensation, create the append-only reversal ledger entry, increase `balanceMinor` by the approved credit and leave `reservedMinor` unchanged, mark the case `compensated`, store the ledger ID/fingerprint, and create the audit outbox event in the same Firestore transaction.
7. Ensure the resulting balance remains a safe non-negative integer and `reservedMinor <= balanceMinor`.

The original withdrawal record should remain historically successful with the reversal case linked for display. Customer history should show a separate reversal/credit entry; do not rewrite the original withdrawal journal or make it appear that the original settlement never occurred.

## Audit event design

The shared audit contract continues to treat schema v1 events as human administrator actions. Schema v2 is narrowly scoped to the webhook worker's post-settlement reversal-signal action, with explicit `actorType: "system"`, the fixed system identity `paystack_webhook_worker`, and a 64-character source inbox-event hash. It has no `actorUid` and no HTTP method. The audit viewer accepts v1, legacy v1 and this registered v2 event, but does not expose the source-event hash. A v2 `outcome: "succeeded"` means only that the local Firestore case, signal receipt and audit row committed together; it does not mean provider funds were returned or wallet compensation occurred.

Implemented reversal-case audit action:
- `withdrawal_reversal_signal_received` — system actor; committed atomically with the case and deduplicated signal receipt.

Future actions still require separate implementation and authorization:
- `withdrawal_reversal_evidence_verified` — authorized reviewer/system evidence transition.
- `withdrawal_reversal_evidence_conflict` — review state records a mismatch.
- `withdrawal_reversal_compensated` — human approver; same transaction as the compensating ledger and wallet update.
- `withdrawal_reversal_closed` — authorized reviewer closes without compensation.

Audit only the internal case/request ID, action, actor identity/type, safe changed-field names, method/source and timestamps. Never include amount, external reference, transfer code, OTP, account data, provider payload or secret. An audit row for a compensation must never be emitted separately after the financial transaction.

## Retention, indexing and access

- Keep reversal cases server-only and explicitly deny client access in Firestore rules.
- Add a bounded index for the review queue only when its exact query/order is implemented (for example, status plus created time).
- Do not apply the 90-day `adminAuditOutbox` TTL to the case collection or reversal ledger. Financial/reconciliation evidence needs a separately approved retention policy.
- Keep original withdrawal ledger and all compensation ledger entries append-only.
- Avoid unbounded scans, arrays of webhook payloads or unbounded per-case event lists. Use bounded pages and deterministic references.

## Required synthetic verification before implementation can be considered ready

Use only fake Firestore documents and synthetic provider responses. Do not call a provider or use real customer/financial records.

- A signed reversal signal for a locally successful withdrawal creates one case and a distinct webhook completion outcome; it is never labeled `withdrawal_successful`.
- Duplicate inbox delivery and worker retry find the same case, do not create duplicate case/outbox rows and can complete the inbox safely after case persistence.
- If case/audit creation fails, no inbox completion is written; the event remains retryable.
- Provider response unavailable, wrong domain, reference mismatch, amount mismatch, currency mismatch or recipient mismatch leaves the case uncredited and visible for review.
- A pre-settlement reversal uses the reservation release path once and cannot use the post-settlement compensation path.
- Post-settlement detection never calls `releaseReservation` and never changes the original ledger or reservation amount.
- Only a `funds_return_confirmed` case with approved fee treatment can be compensated.
- Compensation creates one balanced append-only ledger entry, one wallet-balance increment, one case resolution and one outbox event in a single transaction.
- Idempotent compensation replay returns the same result with no second credit; mismatched existing ledger fingerprint fails closed.
- Concurrent compensation requests, stale reviewers, outbox-write failure, ledger mismatch, insufficient returned-funds evidence and partial reversal all fail closed without a wallet credit.
- A partial reversal remains a manual-review case; no partial amount is inferred or automatically applied.
- The event projection contains no OTP, transfer code, reference, amount, bank/account detail, provider secret or raw response.
- Firestore emulator contention tests verify that concurrent case creation and compensation cannot double-credit.

## Decisions required before any implementation

1. **Fee policy:** is the customer credited the net transfer amount or the full original wallet debit when Paystack reverses a completed transfer?
2. **Returned-funds evidence:** what trusted internal settlement/bank evidence proves that the reversed funds are available to KizzPay?
3. **Approval control:** is one re-authenticated super-admin sufficient, or must the reviewer and compensation approver be separate people?
4. **Retention:** how long must reversal cases and their evidence be retained?
5. **Customer presentation:** should the customer see a separate “Withdrawal reversal” credit entry while the original withdrawal remains marked successful? The accounting design strongly favors preserving the original entry and showing the compensation as a separate event.

Until these decisions are approved, the safe behavior is the current implemented first stage: record the signed reversal signal, preserve the original settled records, make the case visible to the authorized reviewer, and do not mutate the wallet. No case-resolution or compensation endpoint exists.

# Refund-history access audit

## What is recorded

Each request that passes Firebase authentication and the configured super-administrator check must create an access-audit event **before** the payment or refund collections are read.

The event contains only:

- A random event ID and schema version.
- The fixed action `refund_history_read_attempt` and outcome `authorized`.
- The trusted Firebase UID supplied by verified server authentication.
- The SHA-256 hash of the KizzPay payment reference's deterministic payment-document ID, or `null` for a malformed reference.
- The UTC occurrence time and a 90-day expiry timestamp.

The event does not contain a raw payment reference, refund ID, amount, refund status, provider payload, IP address, browser user-agent, customer profile, or email address.

The hash is a pseudonymous correlation identifier, **not anonymization**. A trusted backend administrator with access to payment records can correlate it to its payment document.

## Authorization and failure behavior

The access recorder runs after `requireFirebaseAuth` and `requireSuperAdmin`. A 401 or 403 is rejected before the refund-specific audit write and is captured by the existing general `securityEvents` recorder. The refund-specific audit list therefore represents authorized read attempts, not every incoming HTTP request.

The audit event is written using Firestore `create` with its random event ID. Transient write failures are retried up to three times with the same event identity. If all attempts fail, the refund-history API returns HTTP 503 and does not read or return payment/refund data. The audit-list endpoint is itself read-only and super-admin-only.

## Retention

New access events receive `expiresAt = occurredAt + 90 days`. `firestore.indexes.json` declares a TTL policy for `refundHistoryAccessEvents.expiresAt`, with single-field indexing disabled, and a composite index for the bounded audit listing.

The policy is **not deployed by this change**. Automatic deletion does not begin until the TTL configuration is deployed and verified in the target Firestore project. Firestore TTL cleanup is asynchronous, so deletion may occur after the expiry timestamp rather than at an exact instant. Existing general `securityEvents` retention is unchanged.

## Operational boundary

This feature only records and displays access metadata. It cannot issue refunds, change refund/payment states, update wallet balances, post ledger entries, or compensate transactions. No production provider calls or Firestore configuration deployments are part of the implementation.

# Security Event Retention

## Scope

The `securityEvents` collection stores administrative audit events, security events, and authenticated account-session activity. Current event writers assign an `expiresAt` timestamp 90 days after the event's `occurredAt` time.

## Important: an expiry field is not a retention policy

Writing `expiresAt` into a Firestore document does not enable automatic deletion. Firestore TTL must be configured separately for the collection group.

The repository's `firebase.json` deploys Firestore security rules and indexes; it does not declare a TTL policy for `securityEvents`. Therefore, the presence of `expiresAt` in code must not be treated as proof that automatic deletion is enabled.

## Required deployment check

Before relying on 90-day expiry:

1. Open the Firebase Console for the KizzPay project.
2. Open Firestore Database and its Time-to-live policies.
3. Confirm whether a TTL policy exists for collection group `securityEvents`.
4. Confirm the TTL field is exactly `expiresAt`.
5. If no policy exists, review the organisation's retention and privacy requirements before enabling one.
6. After configuration, verify that the policy is enabled and monitor its operational state.

Firestore TTL deletion is asynchronous. Application behaviour and audit investigations must not depend on a document disappearing at an exact timestamp.

## Retention boundaries

- This policy applies only to `securityEvents`.
- Do not apply this TTL policy to `walletLedger`, `walletPayments`, `transactions`, refunds, reversals, or other financial source records.
- Financial and accounting records need a separately approved retention policy.
- Before enabling automatic deletion, confirm that the proposed 90-day period satisfies applicable legal, accounting, privacy, fraud-investigation, and dispute-resolution requirements.
- If a longer retention period is required, update the event writers and the Firestore TTL policy together.

## Verification evidence

A deployment review should record:

- Firebase project and Firestore database checked.
- Collection group and TTL field.
- Policy state.
- Date and reviewer.
- Approved retention period.
- Any exception or migration plan.

Until this verification is recorded, describe the 90-day value as an application-assigned expiry timestamp, not an enforced retention guarantee.

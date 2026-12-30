# Admin audit outbox retention

## Proposed policy

The repository now declares a Firestore TTL field override for:

- Collection group: `adminAuditOutbox`
- TTL field: `expiresAt`
- TTL enabled: `true`
- Single-field index override: empty (`indexes: []`)

The administrator event builder (schema v1) and the narrowly scoped system webhook event builder (schema v2) set `expiresAt` to exactly 90 days after `occurredAt`. Both store the expiry field as a Firestore timestamp (the builder supplies a JavaScript `Date`). The v2 schema currently permits only the Paystack webhook worker's reversal-signal action; it does not loosen the actor or action allowlists for administrator events. The audit viewer orders by `occurredAt` and document ID; it does not query `expiresAt`, so the expiry field does not need a single-field index. Google recommends considering an index exemption for timestamp TTL fields to avoid index hotspots.

This is a repository configuration proposal until it is deployed and the Firestore policy is verified. A field in `firestore.indexes.json` does not prove that the policy is active in any Firebase project.

## Retention approval gate

A 90-day expiry is not automatically an appropriate retention period for an administrative audit trail associated with a financial application. Before deploying the TTL policy, the project owner should approve the period against applicable accounting, privacy, fraud-investigation, complaint, dispute and legal requirements. Use an appropriately qualified adult/professional reviewer for those retention decisions; this document is an engineering runbook, not legal advice.

**Do not deploy this field override until the 90-day period is explicitly approved.** Changing the TTL field to a longer date, disabling TTL, or changing the application builder must be coordinated. TTL uses the timestamp actually stored on each document; the index configuration does not itself add a 90-day offset.

## Existing-record review before first enablement

Enabling TTL on an existing collection group can make all documents with an already-expired timestamp eligible for deletion. Before first deployment, an authorized maintainer must review the existing `adminAuditOutbox` records using a separately approved, bounded read-only inventory:

1. Confirm every existing record that should be retained has a valid Firestore timestamp in `expiresAt`.
2. Identify records whose `expiresAt` is already in the past. These may become eligible for deletion after the policy becomes active.
3. Investigate malformed, missing or unexpected expiry values rather than backfilling or changing them automatically.
4. Confirm that no other document type has been written into this collection group with an unintended `expiresAt` timestamp.
5. Preserve any records subject to an investigation, complaint, dispute, legal hold or other retention exception. Do not rely on TTL for records that must be retained longer.

TTL deletion is asynchronous and is not a transaction with the original event. Firestore documents that deletion is typically completed within 24 hours after expiration, but it is not an exact deadline. Applying a policy to a collection group can cause bulk expiry of older records. TTL deletes also count as document deletes for billing and can invoke Firestore delete triggers/listeners.

## Deployment and verification

The Firebase configuration references `firestore.indexes.json`. The project repository does not track a `.firebaserc` target, so a maintainer must explicitly confirm the intended Firebase project and Firestore database before deploying. Do not infer the target project from a local environment file.

After retention approval and the existing-record review, an authorized project maintainer can deploy the reviewed Firestore index configuration using the repository's normal Firebase deployment process. Firebase documents `firebase deploy --only firestore:indexes` for index configuration deployment. This deployment is intentionally not performed as part of this source change.

Verify the actual TTL state in the Firebase/Google Cloud Console or with:

```sh
gcloud firestore fields ttls list --collection-group=adminAuditOutbox
```

Record the project, database, collection group, field name, policy state, approved retention period, reviewer and verification date. Wait for the policy operation to complete before describing TTL as active. Google notes that policy enablement can take ten minutes or more.

## Monitoring and scope boundaries

Cloud Monitoring exposes TTL deletion count and expiration-to-deletion-delay metrics. Review them after activation so unexpected deletion volume or delays are visible.

This policy applies only to `adminAuditOutbox.expiresAt`. It does not enable TTL for `securityEvents`, wallet balances, wallet ledger entries, payment records, withdrawal records, refunds, reversals or other financial source-of-truth collections. The existing `securityEvents.expiresAt` entry in `firestore.indexes.json` remains an index exemption only, not a TTL policy.

The CI validator checks that exactly one outbox TTL declaration exists, its timestamp field remains unindexed, no duplicate field override is present, and this change does not silently enable TTL for `securityEvents`. CI validation checks repository configuration only; it cannot prove that a deployed Firestore policy is active.

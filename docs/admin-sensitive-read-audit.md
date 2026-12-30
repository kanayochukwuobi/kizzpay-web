# Administrator sensitive-read audit

Successful authenticated reads of payment reconciliation (payments, funding requests and webhook events), admin audit outbox, security events, withdrawal reversal cases, Paystack transfer attempts, the administrator withdrawal register and Paystack transfer approvals are recorded before their data readers execute. Refund history has a separate payment-specific audit. The internal platform-feature settings read (including withdrawal risk thresholds) and the super-admin service-product read (including private provider metadata) are also covered.

Each event contains a random ID, allow-listed action, fixed resource type and API path, trusted Firebase UID, UTC timestamp and 90-day expiry. Query parameters, cursors, references, request bodies, bank details, provider payloads, IP addresses and browser user-agent strings are excluded.

The recorder runs after endpoint authentication and authorization. It retries a failed Firestore create up to three times with the same event ID. If persistence still fails, the endpoint returns HTTP 503 and does not execute its protected data read. Unauthorized requests are captured by the existing general security event recorder.

A 90-day TTL declaration and ordered composite index are included in repository configuration and CI validation. They are not deployed by this change. Automatic deletion is not active until deployment and verification; Firestore TTL cleanup is asynchronous. The read-access audit viewer is super-admin-only and excluded from self-auditing to avoid recursive entries.

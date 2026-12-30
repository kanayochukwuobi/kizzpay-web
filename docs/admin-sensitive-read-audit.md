# Administrator sensitive-read audit

Successful authenticated reads of payment reconciliation (payments, funding requests and webhook events), admin audit outbox, security events, withdrawal reversal cases, Paystack transfer attempts, the administrator withdrawal register and Paystack transfer approvals are recorded before their data readers execute. Refund history has a separate payment-specific audit. The internal platform-feature settings read (including withdrawal risk thresholds), the super-admin service-product read (including private provider metadata), and admin reads of airtime networks, data plans, games, game packs, promotions and the service catalogue are also covered.

Each event contains a random ID, allow-listed action, fixed resource type and API path, trusted Firebase UID, UTC timestamp and 90-day expiry. Query parameters, cursors, references, request bodies, bank details, provider payloads, IP addresses and browser user-agent strings are excluded.

The recorder runs after endpoint authentication and authorization. It retries a failed Firestore create up to three times with the same event ID. If persistence still fails, the endpoint returns HTTP 503 and does not execute its protected data read. Unauthorized requests are captured by the existing general security event recorder.

A 90-day TTL declaration and ordered composite index are included in repository configuration and CI validation. They are not deployed by this change. Automatic deletion is not active until deployment and verification; Firestore TTL cleanup is asynchronous. The read-access audit viewer is super-admin-only and excluded from self-auditing to avoid recursive entries.

## Reviewed exclusions

The admin overview is deliberately excluded from this financial/security read journal. Its endpoint uses aggregate count queries for `serviceCatalog` and `promotions` and returns only those counts plus a boolean indicating whether the verified account matches the configured super-admin identity. It does not fetch customer rows, payment balances, transactions or withdrawal records. The admin auth-check endpoint returns only a role/authorization result.

Admin catalogue listing endpoints now write the same minimal read-access event before querying their configuration records. These are configuration-read records, not customer or wallet source records. The data-plan admin list uses an explicit response projection containing only editor fields; unexpected Firestore properties such as owner IDs, emails or provider configuration are omitted. Airtime network admin records normalize status, prefix arrays, order values and artwork URLs instead of echoing arbitrary stored values.

Customer wallet, transaction-history and funding-attempt endpoints are authenticated and owner-scoped using the UID from verified Firebase authentication. They do not accept a client-selected owner UID as the source of authority, so they are not part of this admin read journal.

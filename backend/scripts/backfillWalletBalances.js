/**
 * SAFETY QUARANTINE
 *
 * The former implementation of this script is unsafe for live wallet data:
 * it does not reconcile all financial owner records and overwrites wallet
 * summaries without preserving withdrawal reservations. Do not restore the
 * write path until a separately reviewed migration and recovery plan exists.
 *
 * This entry point intentionally has no Firebase imports, credential loading,
 * database initialization, or Firestore write capability.
 */
const message = [
  "BLOCKED: the legacy wallet balance backfill is disabled.",
  "It did not preserve reservedMinor or reconcile all active withdrawal reservations.",
  "No Firebase credentials were loaded, no Firestore connection was opened, and no data was changed.",
  "Use the read-only wallet migration preflight design for investigation only; it does not authorize a migration.",
  "Do not restore a wallet-writing migration until snapshot completeness, reservation reconciliation, recovery, approval, and rollback have been independently reviewed.",
].join("\n");

process.stderr.write(message + "\n");
process.exitCode = 2;

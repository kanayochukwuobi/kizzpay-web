import "dotenv/config";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import { getFirebaseAdminApp } from "../src/firebaseAdmin.js";
import { createLedgerTransaction } from "../src/wallet/ledgerModel.js";
import {
  buildWalletBalanceDocumentId,
  buildWalletBalanceMigrationDocumentId,
} from "../src/wallet/walletBalanceIds.js";

const PAGE_SIZE = 500;
const WALLET_DEFINITIONS = [
  ["spend", "NGN"],
  ["savings", "NGN"],
  ["savings", "USD"],
  ["savings", "GBP"],
];

function addWalletEntry(balances, ownerUid, entry) {
  if (!entry || entry.accountKind !== "wallet") return;
  if (entry.ownerUid !== ownerUid) {
    throw new Error("A ledger entry contains a mismatched wallet owner.");
  }
  const key = `${entry.walletType}:${entry.currency}`;
  if (!balances.has(key)) throw new Error("A ledger entry references an unsupported wallet.");
  if (!Number.isSafeInteger(entry.amountMinor) || entry.amountMinor <= 0) {
    throw new Error("A ledger entry contains an invalid amount.");
  }
  if (entry.direction !== "credit" && entry.direction !== "debit") {
    throw new Error("A ledger entry contains an invalid direction.");
  }
  const delta = entry.direction === "credit" ? entry.amountMinor : -entry.amountMinor;
  const next = balances.get(key) + delta;
  if (!Number.isSafeInteger(next)) throw new Error("A migrated wallet balance exceeds the safe integer limit.");
  balances.set(key, next);
}

async function collectOwners(db) {
  const owners = new Set();
  let usersQuery = db.collection("users").select("uid").limit(PAGE_SIZE);
  while (true) {
    const users = await usersQuery.get();
    for (const user of users.docs) owners.add(user.id);
    if (users.docs.length < PAGE_SIZE) break;
    usersQuery = usersQuery.startAfter(users.docs[users.docs.length - 1]);
  }

  let query = db.collection("walletLedger").select("ownerUid").limit(PAGE_SIZE);
  while (true) {
    const page = await query.get();
    for (const document of page.docs) {
      const ownerUid = document.data().ownerUid;
      if (typeof ownerUid === "string" && ownerUid.trim()) owners.add(ownerUid.trim());
    }
    if (page.docs.length < PAGE_SIZE) break;
    query = query.startAfter(page.docs[page.docs.length - 1]);
  }
  return [...owners];
}

async function migrateOwner(db, ownerUid) {
  const migrationRef = db.collection("walletBalanceMigrations")
    .doc(buildWalletBalanceMigrationDocumentId(ownerUid));
  const shouldRun = await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(migrationRef);
    if (snapshot.exists && snapshot.data()?.status === "complete"
      && snapshot.data()?.version === 1) return false;
    transaction.set(migrationRef, {
      ownerUid,
      status: "running",
      version: 1,
      startedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    return true;
  });
  if (!shouldRun) return { status: "already_complete", ledgerRecords: 0 };

  const balances = new Map(WALLET_DEFINITIONS.map(([walletType, currency]) => [
    `${walletType}:${currency}`,
    0,
  ]));
  let ledgerRecords = 0;
  let query = db.collection("walletLedger")
    .where("ownerUid", "==", ownerUid)
    .limit(PAGE_SIZE);

  while (true) {
    const page = await query.get();
    for (const document of page.docs) {
      const record = document.data();
      if (record.ownerUid !== ownerUid || !record.transaction
        || !Array.isArray(record.transaction.entries)) {
        throw new Error("A wallet ledger record is malformed; migration was not completed.");
      }
      let validated;
      try {
        validated = createLedgerTransaction(record.transaction);
      } catch {
        throw new Error("A wallet ledger journal failed validation; migration was not completed.");
      }
      if (validated.ownerUid !== ownerUid) {
        throw new Error("A wallet ledger journal has a mismatched owner.");
      }
      for (const entry of validated.entries) {
        addWalletEntry(balances, ownerUid, entry);
      }
      ledgerRecords += 1;
    }
    if (page.docs.length < PAGE_SIZE) break;
    query = query.startAfter(page.docs[page.docs.length - 1]);
  }

  for (const balance of balances.values()) {
    if (!Number.isSafeInteger(balance) || balance < 0) {
      throw new Error("Historical ledger activity produces a negative or invalid wallet balance.");
    }
  }

  // If a summary already exists, never silently replace a conflicting balance.
  for (const [walletType, currency] of WALLET_DEFINITIONS) {
    const ref = db.collection("walletAccounts")
      .doc(buildWalletBalanceDocumentId(ownerUid, walletType, currency));
    const snapshot = await ref.get();
    if (!snapshot.exists) continue;
    const existing = snapshot.data();
    if (existing.ownerUid !== ownerUid || existing.walletType !== walletType
      || existing.currency !== currency
      || !Number.isSafeInteger(existing.balanceMinor)
      || existing.balanceMinor !== balances.get(`${walletType}:${currency}`)) {
      throw new Error("An existing wallet summary conflicts with the ledger; migration stopped for manual review.");
    }
  }

  await db.runTransaction(async (transaction) => {
    const migration = await transaction.get(migrationRef);
    if (!migration.exists || migration.data()?.status !== "running") {
      throw new Error("Wallet balance migration state changed unexpectedly.");
    }
    for (const [walletType, currency] of WALLET_DEFINITIONS) {
      const balanceMinor = balances.get(`${walletType}:${currency}`);
      const ref = db.collection("walletAccounts")
        .doc(buildWalletBalanceDocumentId(ownerUid, walletType, currency));
      transaction.set(ref, {
        ownerUid,
        walletType,
        currency,
        balanceMinor,
        updatedAt: FieldValue.serverTimestamp(),
      });
    }
    transaction.set(migrationRef, {
      ownerUid,
      status: "complete",
      version: 1,
      ledgerRecords,
      completedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
  });

  return { status: "migrated", ledgerRecords };
}

async function main() {
  if (!process.env.GOOGLE_APPLICATION_CREDENTIALS) {
    throw new Error("Set GOOGLE_APPLICATION_CREDENTIALS to your Firebase Admin service-account file.");
  }
  const db = getFirestore(getFirebaseAdminApp());
  const requestedOwner = process.argv.find((argument) => argument.startsWith("--owner="))
    ?.slice("--owner=".length).trim();
  const owners = requestedOwner ? [requestedOwner] : await collectOwners(db);
  let migrated = 0;
  let skipped = 0;
  let scannedRecords = 0;

  for (const ownerUid of owners) {
    const result = await migrateOwner(db, ownerUid);
    if (result.status === "migrated") migrated += 1;
    else skipped += 1;
    scannedRecords += result.ledgerRecords;
  }

  process.stdout.write(
    `Wallet balance migration finished. Migrated: ${migrated}; already complete: ${skipped}; ledger records scanned: ${scannedRecords}.\n`,
  );
}

main().catch((error) => {
  process.stderr.write(`Wallet balance migration failed: ${error.message}\n`);
  process.exitCode = 1;
});

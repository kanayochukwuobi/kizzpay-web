#!/usr/bin/env node
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import {
  buildWalletBalanceDocumentId,
  buildWalletBalanceMigrationDocumentId,
} from "../src/wallet/walletBalanceIds.js";
import { analyzeWalletBalancePreflight } from "../src/wallet/walletBalancePreflight.js";
import {
  collectWalletBalancePreflightSnapshot,
  WALLET_PREFLIGHT_COLLECTIONS,
} from "../src/wallet/walletBalancePreflightCollector.js";
import { validateWalletPreflightReadTime } from "../src/wallet/walletPreflightReadTime.js";

const OWNER = "wallet-preflight-fixture-owner";
const WALLET_DEFINITIONS = Object.freeze([
  ["spend", "NGN"],
  ["savings", "NGN"],
  ["savings", "USD"],
  ["savings", "GBP"],
]);

function usage() {
  return [
    "Wallet balance preflight (fixture-only mode)",
    "",
    "Usage:",
    "  node scripts/walletBalancePreflight.js --self-test --read-time <RFC3339>",
    "  node scripts/walletBalancePreflight.js --self-test --pitr --read-time <whole-minute-RFC3339> --earliest-version-time <RFC3339>",
    "",
    "This command only builds an in-memory synthetic fixture. It does not connect",
    "to Firebase, load credentials, read project configuration, or inspect customer data.",
    "A live Firestore CLI mode is intentionally not implemented.",
  ].join("\n");
}

function readFlagValue(args, index, flag) {
  const current = args[index];
  const prefix = flag + "=";
  if (current.startsWith(prefix)) {
    const value = current.slice(prefix.length);
    if (!value) throw new Error(flag + " requires a value.");
    return { value, nextIndex: index };
  }
  const value = args[index + 1];
  if (!value || value.startsWith("--")) throw new Error(flag + " requires a value.");
  return { value, nextIndex: index + 1 };
}

function parseArguments(args) {
  const options = {
    selfTest: false,
    pitr: false,
    readTime: null,
    earliestVersionTime: null,
    help: false,
  };
  const seen = new Set();

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--help" || arg === "-h") {
      options.help = true;
      continue;
    }
    if (arg === "--self-test") {
      if (seen.has(arg)) throw new Error("Duplicate --self-test flag.");
      seen.add(arg);
      options.selfTest = true;
      continue;
    }
    if (arg === "--pitr") {
      if (seen.has(arg)) throw new Error("Duplicate --pitr flag.");
      seen.add(arg);
      options.pitr = true;
      continue;
    }
    if (arg === "--read-time" || arg.startsWith("--read-time=")) {
      if (seen.has("--read-time")) throw new Error("Duplicate --read-time flag.");
      seen.add("--read-time");
      const parsed = readFlagValue(args, index, "--read-time");
      options.readTime = parsed.value;
      index = parsed.nextIndex;
      continue;
    }
    if (arg === "--earliest-version-time" || arg.startsWith("--earliest-version-time=")) {
      if (seen.has("--earliest-version-time")) throw new Error("Duplicate --earliest-version-time flag.");
      seen.add("--earliest-version-time");
      const parsed = readFlagValue(args, index, "--earliest-version-time");
      options.earliestVersionTime = parsed.value;
      index = parsed.nextIndex;
      continue;
    }
    throw new Error("Unsupported option: " + arg);
  }

  return options;
}

function buildSyntheticCollections(snapshotTime) {
  const nowIso = snapshotTime;
  const hash = (value) => createHash("sha256").update(value).digest("hex");
  const walletAccounts = WALLET_DEFINITIONS.map(([walletType, currency]) => ({
    id: buildWalletBalanceDocumentId(OWNER, walletType, currency),
    data: {
      ownerUid: OWNER,
      walletType,
      currency,
      balanceMinor: 0,
      reservedMinor: 0,
      updatedAt: nowIso,
    },
  }));

  return {
    users: [{ id: OWNER, data: { uid: OWNER } }],
    walletLedger: [],
    walletAccounts,
    walletPayments: [],
    walletFundingRequests: [],
    withdrawalRequests: [],
    walletBalanceMigrations: [{
      id: buildWalletBalanceMigrationDocumentId(OWNER),
      data: {
        ownerUid: OWNER,
        status: "complete",
        version: 1,
        ledgerRecords: 0,
        completedAt: nowIso,
        updatedAt: nowIso,
      },
    }],
  };
}

async function runFixtureSelfTest(options) {
  if (!options.readTime) {
    throw new Error("--read-time is required. The command never chooses a snapshot time automatically.");
  }
  if (!options.pitr && options.earliestVersionTime) {
    throw new Error("--earliest-version-time is only valid together with --pitr.");
  }

  const snapshotMode = options.pitr ? "pitr" : "recent";
  const validatedTime = validateWalletPreflightReadTime({
    readTime: options.readTime,
    mode: snapshotMode,
    pitrEnabled: options.pitr,
    earliestVersionTime: options.earliestVersionTime,
  });
  const rows = buildSyntheticCollections(validatedTime.canonicalReadTime);

  const snapshot = await collectWalletBalancePreflightSnapshot({
    readTime: validatedTime.canonicalReadTime,
    readPage: async ({ collection, pageSize, cursor, readTime }) => {
      const documents = [...rows[collection]].sort((left, right) =>
        Buffer.compare(Buffer.from(left.id, "utf8"), Buffer.from(right.id, "utf8")));
      const cursorIndex = cursor === null
        ? -1 : documents.findIndex((document) => document.id === cursor);
      if (cursor !== null && cursorIndex < 0) {
        throw new Error("The synthetic fixture cursor is invalid.");
      }
      const offset = cursorIndex + 1;
      const pageDocuments = documents.slice(offset, offset + pageSize);
      const hasMore = offset + pageDocuments.length < documents.length;
      return {
        documents: pageDocuments,
        hasMore,
        nextCursor: hasMore ? pageDocuments[pageDocuments.length - 1].id : null,
        readTime,
      };
    },
  });

  const report = analyzeWalletBalancePreflight(snapshot);
  const safeOutput = {
    executionMode: "mock_fixture_only",
    snapshotMode,
    snapshotTime: snapshot.snapshotTime,
    collectionsRead: snapshot.totals.collections,
    documentsRead: snapshot.totals.documents,
    pageCount: snapshot.totals.pages,
    outcome: report.outcome,
    totals: report.totals,
    readOnly: true,
    migrationAuthorized: false,
  };
  process.stdout.write(JSON.stringify(safeOutput, null, 2) + "\n");
  if (report.outcome !== "READY_FOR_MANUAL_REVIEW") {
    process.exitCode = 2;
  }
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(usage() + "\n");
    return;
  }
  if (!options.selfTest) {
    throw new Error("Only --self-test is enabled. Live Firestore access is not available in this CLI.");
  }
  await runFixtureSelfTest(options);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    process.stderr.write(JSON.stringify({
      error: {
        code: error.code || "PREFLIGHT_CLI_ERROR",
        message: error.message,
      },
      readOnly: true,
      migrationAuthorized: false,
    }) + "\n");
    process.exitCode = 1;
  });
}

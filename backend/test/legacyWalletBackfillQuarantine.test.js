import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

const backendRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const scriptPath = resolve(backendRoot, "scripts", "backfillWalletBalances.js");
const packagePath = resolve(backendRoot, "package.json");

function runLegacyBackfill(args = []) {
  const env = {
    NODE_ENV: "production",
    FIREBASE_PROJECT_ID: "kizzpay-production-placeholder",
    GOOGLE_APPLICATION_CREDENTIALS: "C:/must-not-be-opened/firebase-admin.json",
  };
  for (const key of ["PATH", "PATHEXT", "SystemRoot", "WINDIR", "TEMP", "TMP"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: backendRoot,
    encoding: "utf8",
    env,
  });
}

test("legacy wallet backfill refuses every invocation without connecting to Firebase", () => {
  for (const args of [[], ["--owner=customer-a"], ["--apply"], ["--apply", "--owner=customer-a"]]) {
    const result = runLegacyBackfill(args);
    assert.equal(result.error, undefined);
    assert.equal(result.status, 2, result.stderr);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /BLOCKED: the legacy wallet balance backfill is disabled/);
    assert.match(result.stderr, /No Firebase credentials were loaded/);
    assert.match(result.stderr, /no data was changed/);
  }
});

test("quarantined backfill entry point has no Firebase or Firestore access imports", () => {
  const source = readFileSync(scriptPath, "utf8");
  assert.doesNotMatch(source, /firebase-admin|dotenv\/config|getFirestore|runTransaction|transaction\.set|transaction\.update/);
});

test("the existing npm command remains a safe refusal entry point", () => {
  const packageJson = JSON.parse(readFileSync(packagePath, "utf8"));
  assert.equal(packageJson.scripts["wallet:backfill-balances"], "node scripts/backfillWalletBalances.js");
});

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const backendRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const scriptPath = resolve(backendRoot, "scripts", "walletBalancePreflight.js");

function runCli(args) {
  const env = { NODE_ENV: "test" };
  for (const key of ["PATH", "PATHEXT", "SystemRoot", "WINDIR", "TEMP", "TMP"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: backendRoot,
    encoding: "utf8",
    env,
  });
}

test("fixture-only CLI wires snapshot collection and analysis without Firebase credentials", () => {
  const readTime = new Date(Date.now() - 10_000).toISOString();
  const result = runCli(["--self-test", "--read-time", readTime]);

  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.executionMode, "mock_fixture_only");
  assert.equal(output.snapshotMode, "recent");
  assert.equal(output.outcome, "READY_FOR_MANUAL_REVIEW");
  assert.equal(output.collectionsRead, 7);
  assert.equal(output.documentsRead, 6);
  assert.equal(output.readOnly, true);
  assert.equal(output.migrationAuthorized, false);
  assert.equal(result.stdout.includes("wallet-preflight-fixture-owner"), false);
});

test("CLI refuses to run without explicit fixture-only mode", () => {
  const readTime = new Date(Date.now() - 10_000).toISOString();
  const result = runCli(["--read-time", readTime]);

  assert.equal(result.status, 1);
  const output = JSON.parse(result.stderr);
  assert.equal(output.error.code, "PREFLIGHT_CLI_ERROR");
  assert.match(output.error.message, /Only --self-test is enabled/);
  assert.equal(output.readOnly, true);
  assert.equal(output.migrationAuthorized, false);
});

test("CLI rejects project and credential options instead of opening a real database", () => {
  const result = runCli(["--self-test", "--project-id", "not-a-real-project"]);

  assert.equal(result.status, 1);
  const output = JSON.parse(result.stderr);
  assert.match(output.error.message, /Unsupported option/);
  assert.equal(output.readOnly, true);
});

test("CLI requires the operator to provide a read time", () => {
  const result = runCli(["--self-test"]);

  assert.equal(result.status, 1);
  const output = JSON.parse(result.stderr);
  assert.match(output.error.message, /--read-time is required/);
});

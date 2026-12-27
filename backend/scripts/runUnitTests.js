import { readdir } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const backendRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const testDirectory = resolve(backendRoot, "test");
const emulatorIntegrationFile = "firestore-emulator.integration.test.js";
const entries = await readdir(testDirectory, { withFileTypes: true });
const fileNames = entries
  .filter((entry) => entry.isFile() && entry.name.endsWith(".test.js"))
  .map((entry) => entry.name)
  .sort();

if (!fileNames.includes(emulatorIntegrationFile)) {
  throw new Error("The required Firestore Emulator integration test file is missing.");
}

const unitFiles = fileNames
  .filter((name) => name !== emulatorIntegrationFile)
  .map((name) => resolve(testDirectory, name));

if (unitFiles.length === 0) {
  throw new Error("No backend unit test files were discovered.");
}

console.log(
  "Running " + unitFiles.length
  + " backend unit test files. Firestore Emulator integration tests run separately with npm run test:firestore-emulator.",
);

const result = spawnSync(process.execPath, ["--test", ...unitFiles], {
  cwd: backendRoot,
  stdio: "inherit",
});

if (result.error) throw result.error;
process.exit(result.status ?? 1);

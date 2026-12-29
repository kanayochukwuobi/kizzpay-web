import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const historyPage = await readFile(
  new URL("../app/dashboard/history/page.tsx", import.meta.url),
  "utf8",
);

test("history reconciles unresolved attempts only when the backend explicitly enables it", () => {
  assert.match(
    historyPage,
    /const reconciliationEnabled = initialAttemptsData\.reconciliationEnabled === true;/,
  );
  assert.match(
    historyPage,
    /if \(reconciliationEnabled && references\.length && claimFundingReconcileSlot\(user!\.uid\)\)/,
  );
});

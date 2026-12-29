import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const [servicesPage, settingsPage] = await Promise.all([
  readFile(new URL("../app/dashboard/services/page.tsx", import.meta.url), "utf8"),
  readFile(new URL("../app/dashboard/settings/page.tsx", import.meta.url), "utf8"),
]);

test("Services bottom navigation opens Settings directly", () => {
  assert.match(
    servicesPage,
    /<Link href="\/dashboard\/settings"><Settings size=\{21\} strokeWidth=\{2\} \/><span>Settings<\/span><\/Link>/,
  );
  assert.doesNotMatch(servicesPage, /href="\/dashboard#settings"/);
});

test("main Settings header returns to Dashboard and displays the current page title", () => {
  assert.match(
    settingsPage,
    /view === "main" \? \(\s*<Link href="\/dashboard" aria-label="Back to dashboard">/,
  );
  assert.match(settingsPage, /<h1>\{titleForView\[view\]\}<\/h1>/);
});

test("Settings subpage header returns to the Settings list", () => {
  assert.match(
    settingsPage,
    /<button type="button" aria-label="Back to Settings" onClick=\{\(\) => openView\("main"\)\}>/,
  );
});

test("Settings no longer renders the separate KizzPay Account Settings topbar", () => {
  assert.doesNotMatch(settingsPage, /kp-settings-topbar|Account Settings<\/div>|kp-settings-page-heading/);
});

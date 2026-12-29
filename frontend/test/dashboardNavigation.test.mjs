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


const [transactionHistoryPage, dashboardServicesPage, dashboardStyles, withdrawalPage, withdrawalHistoryPage] = await Promise.all([
  readFile(new URL("../app/dashboard/history/page.tsx", import.meta.url), "utf8"),
  readFile(new URL("../app/dashboard/page.tsx", import.meta.url), "utf8"),
  readFile(new URL("../app/dashboard.css", import.meta.url), "utf8"),
  readFile(new URL("../app/dashboard/withdraw/page.tsx", import.meta.url), "utf8"),
  readFile(new URL("../app/dashboard/withdraw/history/page.tsx", import.meta.url), "utf8"),
]);

test("transaction history explains pagination only when another page exists", () => {
  assert.match(transactionHistoryPage, /nextCursor\s*\?/);
  assert.match(transactionHistoryPage, /All available activity is loaded/);
  assert.match(transactionHistoryPage, /Load more to include older activity in your download/);
  assert.doesNotMatch(transactionHistoryPage, /Load more before downloading older activity\./);
});

test("dashboard service editor uses recognizable Internet, Insurance and Social Media icons", () => {
  assert.match(dashboardServicesPage, /name\.includes\("internet"\).*return Wifi/s);
  assert.match(dashboardServicesPage, /name\.includes\("insurance"\).*return ShieldCheck/s);
  assert.match(dashboardServicesPage, /name\.includes\("social"\).*return Megaphone/s);
  assert.match(dashboardStyles, /\.kp-preferred-tile\.selected\s*\{[^}]*padding:\s*27px/s);
  assert.match(dashboardStyles, /\.kp-preferred-tile\.selected\s*>\s*strong\s*\{[^}]*font-size:\s*11px/s);
});

test("withdrawal page uses Spending Wallet copy and clear read-only beneficiary labels", () => {
  assert.match(withdrawalPage, /<strong>Spending Wallet<\/strong>/);
  assert.match(withdrawalPage, /<small>Account name<\/small>/);
  assert.match(withdrawalPage, /<small>Bank<\/small>/);
  assert.match(withdrawalPage, /<small>Account number<\/small>/);
  assert.doesNotMatch(withdrawalPage, /The fee is deducted from the amount you enter/);
  assert.doesNotMatch(withdrawalPage, /Only the official Paystack Test Mode bank account is available while testing/);
  assert.doesNotMatch(withdrawalPage, /This is a simulated Paystack test beneficiary/);
});

test("withdrawal history uses the service-history header and flat blue-accented list", () => {
  assert.match(withdrawalHistoryPage, /<span>WITHDRAWAL<\/span>/);
  assert.match(withdrawalHistoryPage, /<h1>Withdrawal history<\/h1>/);
  assert.match(withdrawalHistoryPage, /kp-withdrawal-history-list/);
  assert.match(dashboardStyles, /\.kp-withdrawal-history-amount\s*>\s*strong\s*\{[^}]*color:\s*var\(--withdraw-history-blue\)/s);
  assert.match(dashboardStyles, /\.kp-withdrawal-history-item\s*\{[^}]*border-bottom:\s*1px solid/s);
});

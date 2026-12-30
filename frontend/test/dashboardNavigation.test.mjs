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

test("transaction history only offers Load more when an older-page cursor exists", () => {
  assert.match(transactionHistoryPage, /nextCursor\s*&&\s*!busy/);
  assert.match(transactionHistoryPage, /Load more transactions/);
  assert.doesNotMatch(transactionHistoryPage, /kp-history-footer|All available activity is loaded|Load more before downloading older activity/);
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


const [transactionHistorySource, preferenceStyles, fundingPageSource, fundingAttemptsSource] = await Promise.all([
  readFile(new URL("../app/dashboard/history/page.tsx", import.meta.url), "utf8"),
  readFile(new URL("../app/dashboard.css", import.meta.url), "utf8"),
  readFile(new URL("../app/dashboard/fund-wallet/page.tsx", import.meta.url), "utf8"),
  readFile(new URL("../app/dashboard/fund-wallet/attempts/page.tsx", import.meta.url), "utf8"),
]);

test("transaction history has no explanatory loaded-count/download footer", () => {
  assert.doesNotMatch(transactionHistorySource, /kp-history-footer/);
});

test("abandoned wallet-funding records are excluded from every transaction-history page", () => {
  assert.ok(transactionHistorySource.includes("function isAbandonedFundingTransaction(item: Transaction)"));
  assert.equal(transactionHistorySource.split(".filter((item) => !isAbandonedFundingTransaction(item))").length - 1, 2);
  assert.ok(transactionHistorySource.includes('["pending", "failed", "abandoned", "cancelled", "initialization_failed"].includes(attempt.status)'));
  assert.equal(transactionHistorySource.split('.filter((item) => !isAbandonedFundingTransaction(item))').length - 1, 2);
  assert.ok(transactionHistorySource.includes('const displayStatus = attempt.status === "abandoned" ? "abandoned"'));
  assert.ok(transactionHistorySource.includes('if (displayStatus === "abandoned") {'));
  assert.ok(transactionHistorySource.includes("records.splice(existingIndex, 1)"));
});

test("dashboard personalisation labels are larger and use three columns on mobile", () => {
  assert.match(preferenceStyles, /\.kp-preferred-tile\.selected\s*>\s*strong\s*\{[^}]*font-size:\s*13px/s);
  assert.match(preferenceStyles, /@media\s*\(max-width:\s*600px\)\s*\{[^}]*\.kp-preferred-dashboard-grid\s*\{[^}]*repeat\(3,\s*minmax\(0,\s*1fr\)\)/s);
  assert.match(preferenceStyles, /\.kp-preferred-tile-copy strong\s*\{[^}]*font-size:\s*12px/s);
});

test("abandoned attempts link appears only when an abandoned funding attempt exists", () => {
  assert.match(fundingPageSource, /href="\/dashboard\/fund-wallet\/attempts" className="kp-fund-attempts-link"/);
  assert.ok(fundingPageSource.includes('recentFundingAttempts.some((attempt) => attempt.status === "abandoned")'));
  assert.ok(fundingPageSource.includes("<span>Abandoned attempts</span>"));
  assert.match(preferenceStyles, /\.kp-fund-attempts-link[\s\S]*background:\s*var\(--kp-surface\)/);
});

test("abandoned attempts page inherits KizzPay theme and lists only abandoned funding requests", () => {
  assert.ok(fundingAttemptsSource.includes('className="kp-dashboard kp-wallet-flow-page kp-funding-attempts-page"'));
  assert.ok(fundingAttemptsSource.includes('.filter((item: FundingAttempt) => item.status.toLowerCase() === "abandoned")'));
  assert.ok(fundingAttemptsSource.includes("No abandoned attempts."));
  assert.ok(fundingAttemptsSource.includes("<h1>Abandoned attempts</h1>"));
  assert.ok(fundingAttemptsSource.includes("kp-customer-page-header"));
  assert.ok(preferenceStyles.includes(".kp-funding-attempts-header.kp-customer-page-header"));
});

test("abandoned attempts page is read-only and uses the owner-authenticated GET route", () => {
  assert.match(fundingAttemptsSource, /wallet-funding\/attempts\?limit=100/);
  assert.match(fundingAttemptsSource, /Authorization: "Bearer " \+ token/);
  assert.doesNotMatch(fundingAttemptsSource, /method:\s*["']POST["']/);
  assert.doesNotMatch(fundingAttemptsSource, /\/api\/wallet-funding\/(?:initialize|verify|reconcile)/);
});

test("wallet funding uses a standalone hosted Paystack checkout page", () => {
  assert.match(fundingPageSource, /You will continue on Paystack&apos;s secure checkout page and return to KizzPay for payment verification\./);
  assert.match(fundingPageSource, /window\.location\.assign\(result\.authorizationUrl\)/);
  assert.doesNotMatch(fundingPageSource, /PaystackPop|resumeTransaction|js\.paystack\.co\/v2\/inline\.js/);
});

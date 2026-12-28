import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";

const html = await readFile(
  new URL("./fixtures/mock-funding-checkout.html", import.meta.url),
  "utf8",
);

let browser;
let server;
let origin;

before(async () => {
  browser = await chromium.launch({ headless: true });
  server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(html);
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  origin = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await browser?.close();
  if (server?.listening) {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
});

async function openMockPage(timeoutMs = 350) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.addInitScript((timeout) => {
    window.__MOCK_CHECKOUT_TIMEOUT_MS = timeout;
  }, timeoutMs);
  await page.goto(origin);
  return page;
}

async function beginCheckout(page) {
  await page.getByTestId("continue").click();
  await page.getByTestId("checkout").waitFor({ state: "visible" });
  await page.waitForFunction(() => {
    return window.__mockFundingDemo?.snapshot().attempts[0]?.checkoutLoadedAt !== null;
  });
}

async function snapshot(page) {
  return page.evaluate(() => window.__mockFundingDemo.snapshot());
}

test("browser opens the mock checkout and starts its countdown after checkout loads", async () => {
  const page = await openMockPage(900);
  try {
    assert.equal(await page.getByTestId("fund-form").isVisible(), true);
    assert.equal(await page.getByTestId("checkout").isVisible(), false);
    await page.getByTestId("continue").click();
    await page.getByTestId("checkout").waitFor({ state: "visible" });
    const initial = await snapshot(page);
    assert.equal(initial.attempts[0].status, "pending");
    assert.equal(typeof initial.attempts[0].checkoutLoadedAt, "number");
    assert.equal(initial.attempts[0].checkoutDeadline - initial.attempts[0].checkoutLoadedAt, 900);
    assert.match(await page.getByTestId("countdown").textContent(), /^00:0[0-1]$/);
  } finally {
    await page.close();
  }
});

test("browser automatically returns to Fund Wallet when the checkout window expires", async () => {
  const page = await openMockPage(350);
  try {
    await beginCheckout(page);
    await page.getByTestId("fund-form").waitFor({ state: "visible", timeout: 5000 });
    await page.getByText(/Checkout abandoned \(timeout\)/).waitFor({ state: "visible" });
    const state = await snapshot(page);
    assert.equal(state.activeReference, null);
    assert.equal(state.isFundFormVisible, true);
    assert.equal(state.isCheckoutVisible, false);
    assert.equal(state.attempts[0].status, "abandoned");
    assert.equal(state.attempts[0].abandonmentReason, "timeout");
  } finally {
    await page.close();
  }
});

test("browser Back closes checkout and marks the attempt abandoned", async () => {
  const page = await openMockPage(5000);
  try {
    await beginCheckout(page);
    await page.getByTestId("browser-back").click();
    await page.getByTestId("fund-form").waitFor({ state: "visible" });
    const state = await snapshot(page);
    assert.equal(state.attempts[0].status, "abandoned");
    assert.equal(state.attempts[0].abandonmentReason, "browser_back");
    assert.equal(state.activeReference, null);
  } finally {
    await page.close();
  }
});

test("Cancel checkout returns the user to the form and retains the old attempt", async () => {
  const page = await openMockPage(5000);
  try {
    await beginCheckout(page);
    await page.getByTestId("cancel").click();
    await page.getByTestId("fund-form").waitFor({ state: "visible" });
    const state = await snapshot(page);
    assert.equal(state.attempts[0].status, "abandoned");
    assert.equal(state.attempts[0].abandonmentReason, "cancelled");
    assert.equal(state.attempts[0].reference, "mock_attempt_1");
  } finally {
    await page.close();
  }
});

test("Leave checkout returns the user to the form", async () => {
  const page = await openMockPage(5000);
  try {
    await beginCheckout(page);
    await page.getByTestId("leave").click();
    await page.getByTestId("fund-form").waitFor({ state: "visible" });
    const state = await snapshot(page);
    assert.equal(state.attempts[0].status, "abandoned");
    assert.equal(state.attempts[0].abandonmentReason, "leave_page");
  } finally {
    await page.close();
  }
});

test("a fresh browser attempt receives a new reference after cancellation", async () => {
  const page = await openMockPage(5000);
  try {
    await beginCheckout(page);
    await page.getByTestId("cancel").click();
    await page.getByTestId("continue").click();
    await page.getByTestId("checkout").waitFor({ state: "visible" });
    const state = await snapshot(page);
    assert.equal(state.activeReference, "mock_attempt_2");
    assert.deepEqual(state.attempts.map((attempt) => [attempt.reference, attempt.status]), [
      ["mock_attempt_1", "abandoned"],
      ["mock_attempt_2", "pending"],
    ]);
  } finally {
    await page.close();
  }
});

test("late success for an abandoned attempt does not interrupt a newer checkout or double-credit", async () => {
  const page = await openMockPage(5000);
  try {
    await beginCheckout(page);
    await page.getByTestId("cancel").click();
    await beginCheckout(page);
    await page.getByRole("button", { name: "Simulate late success for mock_attempt_1" }).click();

    let state = await snapshot(page);
    assert.equal(state.activeReference, "mock_attempt_2");
    assert.equal(state.isCheckoutVisible, true);
    assert.equal(state.attempts[0].status, "credited");
    assert.equal(state.attempts[1].status, "pending");
    assert.equal(state.creditCount, 1);

    const duplicate = await page.evaluate(() => {
      return window.__mockFundingDemo.providerResult("mock_attempt_1", "success");
    });
    state = await snapshot(page);
    assert.equal(duplicate, false);
    assert.equal(state.creditCount, 1);
    assert.equal(state.activeReference, "mock_attempt_2");
  } finally {
    await page.close();
  }
});

test("a successful mock result closes its own checkout and records one simulated credit", async () => {
  const page = await openMockPage(5000);
  try {
    await beginCheckout(page);
    await page.getByTestId("complete").click();
    await page.getByTestId("fund-form").waitFor({ state: "visible" });
    const state = await snapshot(page);
    assert.equal(state.attempts[0].status, "credited");
    assert.equal(state.creditCount, 1);
    assert.equal(state.activeReference, null);
  } finally {
    await page.close();
  }
});

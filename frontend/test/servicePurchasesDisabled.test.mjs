import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const [dataPage, gamesPage, productPage, airtimePage] = await Promise.all([
  readFile(new URL("../app/dashboard/services/data/page.tsx", import.meta.url), "utf8"),
  readFile(new URL("../app/dashboard/services/games/page.tsx", import.meta.url), "utf8"),
  readFile(new URL("../app/dashboard/services/_components/ServiceProductPage.tsx", import.meta.url), "utf8"),
  readFile(new URL("../app/dashboard/services/airtime/page.tsx", import.meta.url), "utf8"),
]);

test("Data, Games, product and Airtime purchase actions stay disabled until backend purchase flows exist", () => {
  assert.match(dataPage, /className="kp-data-continue" type="button" disabled>/);
  assert.match(gamesPage, /className="kp-games-submit" disabled>/);
  assert.match(productPage, /className="kp-sp-submit" disabled>/);
  assert.match(airtimePage, /className="kp-airtime-buy" type="button" disabled>/);
  assert.match(dataPage, /Purchases are not available yet\./);
  assert.match(gamesPage, /Purchases are not available yet\./);
  assert.match(productPage, /Transactions will be enabled after the relevant provider integration and verification are completed\./);
});

test("no customer catalogue page enables a purchase through an onClick shortcut", () => {
  const purchaseLines = [
    dataPage.split("\n").find((line) => line.includes("kp-data-continue")),
    gamesPage.split("\n").find((line) => line.includes("kp-games-submit")),
    productPage.split("\n").find((line) => line.includes("kp-sp-submit")),
    airtimePage.split("\n").find((line) => line.includes("kp-airtime-buy")),
  ];
  assert.ok(purchaseLines.every((line) => typeof line === "string"));
  assert.ok(purchaseLines.every((line) => !/onClick\s*=/.test(line)));
});

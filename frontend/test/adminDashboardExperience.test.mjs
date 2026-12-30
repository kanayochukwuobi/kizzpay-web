import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const [layout, dashboard, styles] = await Promise.all([
  readFile(new URL("../app/admin/layout.tsx", import.meta.url), "utf8"),
  readFile(new URL("../app/admin/page.tsx", import.meta.url), "utf8"),
  readFile(new URL("../app/admin/admin-workspace.css", import.meta.url), "utf8"),
]);

test("admin subpages share a labelled navigation shell and hide privileged links unless owner access is confirmed", () => {
  assert.match(layout, /Administrator navigation/);
  assert.match(layout, /aria-current=\{active \? "page" : undefined\}/);
  assert.match(layout, /item\.superAdminOnly \|\| superAdminAccess/);
  assert.match(layout, /cache: "no-store"/);
  assert.match(layout, /pathname === "\/admin\/login"/);
});

test("admin overview groups tasks and displays only server-provided catalogue and promotion totals", () => {
  assert.match(dashboard, /Catalogue & content/);
  assert.match(dashboard, /Financial operations/);
  assert.match(dashboard, /Security & audit/);
  assert.match(dashboard, /overview\.services/);
  assert.match(dashboard, /overview\.activeServices/);
  assert.match(dashboard, /overview\.promotions/);
  assert.match(dashboard, /overview\.activePromotions/);
  assert.doesNotMatch(dashboard, /<strong>Operational<\/strong>/);
});

test("admin workspace uses a clear navy navigation rail and a responsive soft-surface dashboard", () => {
  assert.match(styles, /\.kp-admin-frame-rail/);
  assert.match(styles, /\.kp-portal-welcome/);
  assert.match(styles, /grid-template-columns:repeat\(4,minmax\(0,1fr\)\)/);
  assert.match(styles, /@media\(max-width:820px\)/);
  assert.match(styles, /:focus-visible/);
});

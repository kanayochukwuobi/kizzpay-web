import test from "node:test";
import assert from "node:assert/strict";
import { normalizeDataPlanCategoryLabel, resolveDataPlanNetworkFields } from "../src/normalizeCatalogueModel.js";

const lookups = {
  byId: new Map([
    ["mtn-id", { id: "mtn-id", code: "MTN", name: "MTN Nigeria" }],
    ["airtel-id", { id: "airtel-id", code: "AIRTEL", name: "Airtel" }],
  ]),
  byCode: new Map([
    ["MTN", { id: "mtn-id", code: "MTN", name: "MTN Nigeria" }],
    ["AIRTEL", { id: "airtel-id", code: "AIRTEL", name: "Airtel" }],
  ]),
};

test("valid networkId is authoritative and repairs stale denormalized fields", () => {
  assert.deepEqual(resolveDataPlanNetworkFields({
    networkId: "mtn-id", networkCode: "OLD", networkName: "Old network name", code: "OLD",
  }, lookups), {
    patch: { networkCode: "MTN", networkName: "MTN Nigeria" }, unresolved: false,
  });
});

test("stale networkId is recovered from a unique legacy networkCode", () => {
  assert.deepEqual(resolveDataPlanNetworkFields({
    networkId: "deleted-id", networkCode: "MTN",
  }, lookups), {
    patch: { networkId: "mtn-id", networkCode: "MTN", networkName: "MTN Nigeria" },
    unresolved: false,
  });
});

test("legacy code is used when networkCode cannot resolve", () => {
  assert.deepEqual(resolveDataPlanNetworkFields({ networkCode: "OLD", code: "AIRTEL" }, lookups), {
    patch: { networkId: "airtel-id", networkCode: "AIRTEL", networkName: "Airtel" },
    unresolved: false,
  });
});

test("conflicting legacy codes are left unresolved instead of guessing", () => {
  assert.deepEqual(resolveDataPlanNetworkFields({ networkCode: "MTN", code: "AIRTEL" }, lookups), {
    patch: {}, unresolved: true,
  });
});

test("unknown codes remain unresolved", () => {
  assert.deepEqual(resolveDataPlanNetworkFields({ networkId: "missing", networkCode: "UNKNOWN" }, lookups), {
    patch: {}, unresolved: true,
  });
});

test("duplicate network codes remain unresolved when the migration omits ambiguous codes", () => {
  const ambiguousLookups = {
    byId: lookups.byId,
    // buildNetworkLookups removes a code from byCode when a duplicate is found.
    byCode: new Map(lookups.byCode),
  };
  ambiguousLookups.byCode.delete("AIRTEL");
  assert.deepEqual(resolveDataPlanNetworkFields({ networkCode: "AIRTEL" }, ambiguousLookups), {
    patch: {}, unresolved: true,
  });
});


test("pagination audit reports per-network counts, categories, and normalizable ordering fields", async () => {
  const { buildDataPlanPaginationAudit } = await import("../src/normalizeCatalogueModel.js");
  const audit = buildDataPlanPaginationAudit({
    lookups,
    networks: [...lookups.byId.values()],
    plans: [
      { id: "p1", data: { name: "Plan", dataAmount: "1GB", networkId: "mtn-id", category: "daily", categoryLabel: "Daily", categoryOrder: 1, sortOrder: 2, featured: false, price: 100 } },
      { id: "p2", data: { name: "Plan", dataAmount: "1GB", networkCode: "MTN", category: "weekly", categoryLabel: "Weekly", categoryOrder: 2, featured: true, price: "200" } },
      { id: "p3", data: { name: "Plan", dataAmount: "1GB", networkId: "airtel-id", category: "daily", categoryLabel: "Daily", categoryOrder: 1, sortOrder: 1, featured: false, price: 50 } },
    ],
  });

  const mtn = audit.networks.find((network) => network.networkId === "mtn-id");
  const airtel = audit.networks.find((network) => network.networkId === "airtel-id");
  assert.equal(audit.totalPlans, 3);
  assert.equal(audit.unresolvedNetworkPlans, 0);
  assert.equal(mtn.planCount, 2);
  assert.deepEqual(mtn.categories.map((category) => category.label), ["Daily", "Weekly"]);
  assert.equal(mtn.invalidOrderFields.sortOrder, 1);
  assert.equal(mtn.paginationReadyAfterNormalization, true);
  assert.equal(airtel.planCount, 1);
  assert.equal(airtel.paginationReadyAfterNormalization, true);
});

test("pagination audit blocks a network with conflicting category ordering", async () => {
  const { buildDataPlanPaginationAudit } = await import("../src/normalizeCatalogueModel.js");
  const audit = buildDataPlanPaginationAudit({
    lookups,
    networks: [lookups.byId.get("mtn-id")],
    plans: [
      { id: "p1", data: { name: "Plan", dataAmount: "1GB", networkId: "mtn-id", category: "Daily", categoryOrder: 1, sortOrder: 1, featured: false, price: 100 } },
      { id: "p2", data: { name: "Plan", dataAmount: "1GB", networkId: "mtn-id", category: "Daily", categoryOrder: 3, sortOrder: 2, featured: false, price: 120 } },
    ],
  });

  assert.equal(audit.networks[0].categoryOrderConflicts, 1);
  assert.equal(audit.networks[0].paginationReadyAfterNormalization, false);
});

test("unattributed unresolved plans prevent any network from being marked ready", async () => {
  const { buildDataPlanPaginationAudit } = await import("../src/normalizeCatalogueModel.js");
  const audit = buildDataPlanPaginationAudit({
    lookups,
    networks: [...lookups.byId.values()],
    plans: [
      { id: "p1", data: { name: "Plan", dataAmount: "1GB", networkId: "missing", networkCode: "UNKNOWN", category: "Daily" } },
    ],
  });

  assert.equal(audit.unresolvedNetworkPlans, 1);
  assert.equal(audit.unattributedUnresolvedNetworkPlans, 1);
  assert.ok(audit.networks.every((network) => network.paginationReadyAfterNormalization === false));
});


test("pagination audit preserves category slugs and customer-facing labels separately", async () => {
  const { buildDataPlanPaginationAudit } = await import("../src/normalizeCatalogueModel.js");
  const audit = buildDataPlanPaginationAudit({
    lookups,
    networks: [lookups.byId.get("mtn-id")],
    plans: [
      { id: "p1", data: { name: "Plan", dataAmount: "1GB", networkId: "mtn-id", category: "three_months", categoryLabel: "Three Months", categoryOrder: 1, sortOrder: 1, featured: false, price: 100 } },
      { id: "p2", data: { name: "Plan", dataAmount: "1GB", networkId: "mtn-id", category: "three_months", categoryLabel: "3 Months", categoryOrder: 1, sortOrder: 2, featured: false, price: 120 } },
    ],
  });

  const category = audit.networks[0].categories[0];
  assert.equal(category.key, "three_months");
  assert.equal(category.conflictingLabels, true);
  assert.equal(audit.networks[0].categoryLabelConflicts, 1);
  assert.equal(audit.networks[0].paginationReadyAfterNormalization, false);
});


test("derives readable legacy category labels from slugs", () => {
  assert.equal(normalizeDataPlanCategoryLabel("three_months-social"), "Three Months Social");
  assert.equal(normalizeDataPlanCategoryLabel("daily"), "Daily");
});


test("pagination audit bounds per-category conflict tracking for many distinct values", async () => {
  const { buildDataPlanPaginationAudit } = await import("../src/normalizeCatalogueModel.js");
  const plans = Array.from({ length: 5000 }, (_, index) => ({
    id: `p${index}`,
    data: {
      networkId: "mtn-id",
      category: "daily",
      categoryLabel: `Daily ${index}`,
      categoryOrder: index,
      sortOrder: index,
      featured: false,
      price: 100 + index,
    },
  }));
  const audit = buildDataPlanPaginationAudit({
    lookups,
    networks: [lookups.byId.get("mtn-id")],
    plans,
  });
  const category = audit.networks[0].categories[0];
  assert.equal(category.planCount, 5000);
  assert.equal(category.conflictingLabels, true);
  assert.equal(category.conflictingSortOrder, true);
  assert.equal(category.sortOrder, 0);
  assert.equal(audit.networks[0].paginationReadyAfterNormalization, false);
});


test("pagination audit blocks plans missing customer-visible fields or a valid price", async () => {
  const { buildDataPlanPaginationAudit } = await import("../src/normalizeCatalogueModel.js");
  const audit = buildDataPlanPaginationAudit({
    lookups,
    networks: [lookups.byId.get("mtn-id")],
    plans: [
      { id: "incomplete", data: { networkId: "mtn-id", category: "monthly", categoryLabel: "Monthly", categoryOrder: 1, sortOrder: 1, featured: false, price: 0 } },
    ],
  });
  const network = audit.networks[0];
  assert.deepEqual(network.invalidPlanFields, { name: 1, dataAmount: 1, price: 1 });
  assert.equal(network.invalidPlanFieldCount, 3);
  assert.equal(network.paginationReadyAfterNormalization, false);
});

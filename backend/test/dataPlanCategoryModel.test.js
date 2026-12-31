import test from "node:test";
import assert from "node:assert/strict";
import {
  buildDataPlanCategoryMetadata,
  dataPlanCategoryDocumentId,
  normalizeDataPlanCategoryKey,
} from "../src/dataPlanCategoryModel.js";

test("normalizes category keys and creates stable network-scoped document IDs", () => {
  assert.equal(normalizeDataPlanCategoryKey(" Three Months / Social "), "three_months_social");
  assert.equal(normalizeDataPlanCategoryKey("Monthly"), "monthly");
  assert.equal(normalizeDataPlanCategoryKey("three_months-social"), "three_months_social");
  assert.equal(dataPlanCategoryDocumentId("mtn-id", "three_months"), "mtn-id__three_months");
  assert.notEqual(
    dataPlanCategoryDocumentId("mtn-id", "daily"),
    dataPlanCategoryDocumentId("airtel-id", "daily"),
  );
  assert.throws(() => dataPlanCategoryDocumentId("", "daily"), /network ID/);
});

test("builds category metadata per network and counts disabled plans too", () => {
  const result = buildDataPlanCategoryMetadata([
    { id: "p1", data: { name: "Plan", dataAmount: "1GB", price: 500, networkId: "mtn-id", category: "daily", categoryLabel: "Daily", categoryOrder: 1, status: "active" } },
    { id: "p2", data: { name: "Plan", dataAmount: "1GB", price: 500, networkId: "mtn-id", category: "daily", categoryLabel: "Daily", categoryOrder: 1, status: "disabled" } },
    { id: "p3", data: { name: "Plan", dataAmount: "1GB", price: 500, networkId: "airtel-id", category: "daily", categoryLabel: "Daily", categoryOrder: 2, status: "active" } },
  ]);

  assert.equal(result.ready, true);
  assert.equal(result.categories.length, 2);
  const mtn = result.categories.find((item) => item.networkId === "mtn-id");
  assert.deepEqual(
    { planCount: mtn.planCount, activePlanCount: mtn.activePlanCount, disabledPlanCount: mtn.disabledPlanCount },
    { planCount: 2, activePlanCount: 1, disabledPlanCount: 1 },
  );
});

test("blocks metadata migration when plans disagree on label or category order", () => {
  const result = buildDataPlanCategoryMetadata([
    { id: "p1", data: { name: "Plan", dataAmount: "1GB", price: 500, networkId: "mtn-id", category: "daily", categoryLabel: "Daily", categoryOrder: 1, status: "active" } },
    { id: "p2", data: { name: "Plan", dataAmount: "1GB", price: 500, networkId: "mtn-id", category: "daily", categoryLabel: "Every Day", categoryOrder: 2, status: "disabled" } },
  ]);

  assert.equal(result.ready, false);
  assert.equal(result.categories[0].conflictingLabels, true);
  assert.equal(result.categories[0].conflictingSortOrder, true);
  assert.equal(result.categories[0].planCount, 2);
});

test("reports plans that cannot safely contribute to category metadata", () => {
  const result = buildDataPlanCategoryMetadata([
    { id: "legacy-plan", data: { name: "Plan", dataAmount: "1GB", price: 500, networkCode: "MTN", category: "daily", categoryLabel: "Daily" } },
    { id: "bad-order", data: { name: "Plan", dataAmount: "1GB", price: 500, networkId: "mtn-id", category: "weekly", categoryLabel: "Weekly", categoryOrder: -1 } },
  ]);

  assert.equal(result.ready, false);
  assert.equal(result.invalidPlanCount, 2);
  assert.deepEqual(result.invalidPlans, [
    { planId: "legacy-plan", missing: ["networkId"] },
    { planId: "bad-order", missing: ["validCategoryOrder"] },
  ]);
});

test("incremental category aggregation matches the in-memory builder across batches", async () => {
  const { createDataPlanCategoryMetadataAccumulator } = await import("../src/dataPlanCategoryModel.js");
  const plans = [
    { id: "p1", data: { name: "Plan", dataAmount: "1GB", price: 500, networkId: "n1", category: "daily", categoryLabel: "Daily", categoryOrder: 1, status: "active" } },
    { id: "p2", data: { name: "Plan", dataAmount: "1GB", price: 500, networkId: "n1", category: "daily", categoryLabel: "Daily", categoryOrder: 1, status: "disabled" } },
    { id: "p3", data: { name: "Plan", dataAmount: "1GB", price: 500, networkId: "n2", category: "weekly", categoryLabel: "Weekly", categoryOrder: 2, status: "active" } },
  ];
  const accumulator = createDataPlanCategoryMetadataAccumulator();
  accumulator.add(plans[0]);
  accumulator.add(plans[1]);
  accumulator.add(plans[2]);
  assert.deepEqual(accumulator.finish(), buildDataPlanCategoryMetadata(plans));
});


test("bounds invalid-plan diagnostics while preserving the total invalid count", async () => {
  const { createDataPlanCategoryMetadataAccumulator } = await import("../src/dataPlanCategoryModel.js");
  const accumulator = createDataPlanCategoryMetadataAccumulator({ invalidSampleLimit: 2 });
  for (let index = 0; index < 5; index += 1) {
    accumulator.add({ id: `bad-${index}`, data: { category: "daily", categoryLabel: "Daily" } });
  }
  const result = accumulator.finish();
  assert.equal(result.ready, false);
  assert.equal(result.invalidPlanCount, 5);
  assert.deepEqual(result.invalidPlans.map((item) => item.planId), ["bad-0", "bad-1"]);
});

test("incremental aggregation flags conflicts without retaining every distinct label or order", async () => {
  const { createDataPlanCategoryMetadataAccumulator } = await import("../src/dataPlanCategoryModel.js");
  const accumulator = createDataPlanCategoryMetadataAccumulator();
  accumulator.add({ id: "one", data: { name: "Plan", dataAmount: "1GB", price: 500, networkId: "n1", category: "daily", categoryLabel: "Daily", categoryOrder: 1, status: "active" } });
  accumulator.add({ id: "two", data: { name: "Plan", dataAmount: "1GB", price: 500, networkId: "n1", category: "daily", categoryLabel: "Every Day", categoryOrder: 2, status: "active" } });
  accumulator.add({ id: "three", data: { name: "Plan", dataAmount: "1GB", price: 500, networkId: "n1", category: "daily", categoryLabel: "Daily", categoryOrder: 1, status: "active" } });
  const category = accumulator.finish().categories[0];
  assert.equal(category.conflictingLabels, true);
  assert.equal(category.conflictingSortOrder, true);
  assert.equal(category.planCount, 3);
});


test("blocks category migration when a plan lacks customer-visible name, data amount or valid price", () => {
  const result = buildDataPlanCategoryMetadata([
    { id: "incomplete", data: { networkId: "n1", category: "monthly", categoryLabel: "Monthly", categoryOrder: 1, status: "active" } },
  ]);
  assert.equal(result.ready, false);
  assert.deepEqual(result.invalidPlans, [{
    planId: "incomplete",
    missing: ["name", "dataAmount", "validPrice"],
  }]);
});

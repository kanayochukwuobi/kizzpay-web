export function normalizeDataPlanCategoryKey(value) {
  return String(value || "")
    .trim()
    .toLocaleLowerCase("en")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

export function dataPlanCategoryDocumentId(networkId, categoryKey) {
  const safeNetworkId = String(networkId || "").trim();
  const safeCategoryKey = normalizeDataPlanCategoryKey(categoryKey);
  if (!safeNetworkId || !safeCategoryKey) {
    throw new TypeError("A network ID and valid category key are required.");
  }
  return `${encodeURIComponent(safeNetworkId)}__${safeCategoryKey}`;
}

/**
 * Incrementally builds deterministic per-network category metadata.
 * Keeping only category aggregates in memory makes the one-time migration
 * independent of the total number of plan documents.
 */
export function createDataPlanCategoryMetadataAccumulator() {
  const categories = new Map();
  const invalidPlans = [];
  let planCount = 0;

  return {
    add(plan) {
      planCount += 1;
      const data = plan?.data || plan || {};
      const planId = String(plan?.id || "");
      const networkId = String(data.networkId || "").trim();
      const categoryKey = normalizeDataPlanCategoryKey(data.category);
      const label = String(data.categoryLabel || "").trim();
      if (!networkId || !categoryKey || !label) {
        invalidPlans.push({ planId, missing: [
          ...(!networkId ? ["networkId"] : []),
          ...(!categoryKey ? ["category"] : []),
          ...(!label ? ["categoryLabel"] : []),
        ] });
        return;
      }

      const order = Number(data.categoryOrder ?? 0);
      if (!Number.isFinite(order) || order < 0) {
        invalidPlans.push({ planId, missing: ["validCategoryOrder"] });
        return;
      }

      const key = `${networkId}::${categoryKey}`;
      let category = categories.get(key);
      if (!category) {
        category = {
          id: dataPlanCategoryDocumentId(networkId, categoryKey),
          networkId,
          categoryKey,
          labelValues: new Set(),
          orderValues: new Set(),
          planCount: 0,
          activePlanCount: 0,
          disabledPlanCount: 0,
        };
        categories.set(key, category);
      }

      category.labelValues.add(label);
      category.orderValues.add(order);
      category.planCount += 1;
      if ((data.status || "disabled") === "active") category.activePlanCount += 1;
      else category.disabledPlanCount += 1;
    },

    finish() {
      const records = [...categories.values()].map((category) => {
        const labels = [...category.labelValues].sort((a, b) => a.localeCompare(b));
        const orders = [...category.orderValues].sort((a, b) => a - b);
        return {
          id: category.id,
          networkId: category.networkId,
          categoryKey: category.categoryKey,
          label: labels[0],
          sortOrder: orders[0],
          planCount: category.planCount,
          activePlanCount: category.activePlanCount,
          disabledPlanCount: category.disabledPlanCount,
          conflictingLabels: labels.length > 1,
          conflictingSortOrder: orders.length > 1,
        };
      }).sort((a, b) =>
        a.networkId.localeCompare(b.networkId)
        || a.sortOrder - b.sortOrder
        || a.label.localeCompare(b.label)
      );

      return {
        planCount,
        categories: records,
        invalidPlans,
        ready: invalidPlans.length === 0
          && records.every((record) => !record.conflictingLabels && !record.conflictingSortOrder),
      };
    },
  };
}

/** Convenience wrapper retained for callers and unit tests with in-memory data. */
export function buildDataPlanCategoryMetadata(plans) {
  if (!Array.isArray(plans)) throw new TypeError("Data plans must be an array.");
  const accumulator = createDataPlanCategoryMetadataAccumulator();
  for (const plan of plans) accumulator.add(plan);
  return accumulator.finish();
}

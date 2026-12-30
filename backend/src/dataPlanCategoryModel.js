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
 * Memory use is proportional to distinct categories, not the number of plans.
 * Invalid-plan diagnostics are capped to keep damaged catalogues bounded too.
 */
export function createDataPlanCategoryMetadataAccumulator({ invalidSampleLimit = 100 } = {}) {
  if (!Number.isInteger(invalidSampleLimit) || invalidSampleLimit < 0) {
    throw new TypeError("Invalid-plan sample limit must be a non-negative integer.");
  }
  const categories = new Map();
  const invalidPlans = [];
  let invalidPlanCount = 0;
  let planCount = 0;

  function recordInvalid(planId, missing) {
    invalidPlanCount += 1;
    if (invalidPlans.length < invalidSampleLimit) invalidPlans.push({ planId, missing });
  }

  return {
    add(plan) {
      planCount += 1;
      const data = plan?.data || plan || {};
      const planId = String(plan?.id || "");
      const networkId = String(data.networkId || "").trim();
      const categoryKey = normalizeDataPlanCategoryKey(data.category);
      const label = String(data.categoryLabel || "").trim();
      const name = String(data.name || "").trim();
      const dataAmount = String(data.dataAmount || data.volume || "").trim();
      const price = Number(data.price);
      const order = Number(data.categoryOrder ?? 0);
      const missing = [
        ...(!networkId ? ["networkId"] : []),
        ...(!categoryKey ? ["category"] : []),
        ...(!label ? ["categoryLabel"] : []),
        ...(!name ? ["name"] : []),
        ...(!dataAmount ? ["dataAmount"] : []),
        ...(!Number.isFinite(price) || price <= 0 ? ["validPrice"] : []),
        ...(!Number.isFinite(order) || order < 0 ? ["validCategoryOrder"] : []),
      ];
      if (missing.length) {
        recordInvalid(planId, missing);
        return;
      }

      const key = `${networkId}::${categoryKey}`;
      let category = categories.get(key);
      if (!category) {
        category = {
          id: dataPlanCategoryDocumentId(networkId, categoryKey),
          networkId,
          categoryKey,
          label,
          sortOrder: order,
          conflictingLabels: false,
          conflictingSortOrder: false,
          planCount: 0,
          activePlanCount: 0,
          disabledPlanCount: 0,
        };
        categories.set(key, category);
      } else {
        if (category.label !== label) {
          category.conflictingLabels = true;
          if (label.localeCompare(category.label) < 0) category.label = label;
        }
        if (category.sortOrder !== order) {
          category.conflictingSortOrder = true;
          category.sortOrder = Math.min(category.sortOrder, order);
        }
      }

      category.planCount += 1;
      if ((data.status || "disabled") === "active") category.activePlanCount += 1;
      else category.disabledPlanCount += 1;
    },

    finish() {
      const records = [...categories.values()].map((category) => ({ ...category }))
        .sort((a, b) =>
          a.networkId.localeCompare(b.networkId)
          || a.sortOrder - b.sortOrder
          || a.label.localeCompare(b.label)
        );

      return {
        planCount,
        categories: records,
        invalidPlans,
        invalidPlanCount,
        ready: invalidPlanCount === 0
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

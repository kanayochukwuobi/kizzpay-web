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
 * Builds a deterministic per-network category migration preview.
 * All plans are counted, including disabled plans, so temporary status changes
 * cannot remove category metadata from the customer catalogue.
 */
export function buildDataPlanCategoryMetadata(plans) {
  if (!Array.isArray(plans)) throw new TypeError("Data plans must be an array.");

  const categories = new Map();
  const invalidPlans = [];

  for (const plan of plans) {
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
      continue;
    }

    const order = Number(data.categoryOrder ?? 0);
    if (!Number.isFinite(order) || order < 0) {
      invalidPlans.push({ planId, missing: ["validCategoryOrder"] });
      continue;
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
  }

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
    categories: records,
    invalidPlans,
    ready: invalidPlans.length === 0
      && records.every((record) => !record.conflictingLabels && !record.conflictingSortOrder),
  };
}

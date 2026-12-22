export function normalizeDataPlanCategoryLabel(value) {
  return String(value || "").trim().replace(/[_-]+/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export function resolveDataPlanNetworkFields(data, lookups) {
  const existingId = typeof data.networkId === "string" ? data.networkId.trim() : "";
  const existingNetwork = existingId ? lookups.byId.get(existingId) : null;

  // A valid document reference is authoritative. Repair stale denormalized
  // code/name values from that network rather than preserving contradictions.
  if (existingNetwork) {
    const patch = {};
    if (existingNetwork.code && data.networkCode !== existingNetwork.code) patch.networkCode = existingNetwork.code;
    if (existingNetwork.name && data.networkName !== existingNetwork.name) patch.networkName = existingNetwork.name;
    return { patch, unresolved: false };
  }

  const candidateCodes = [...new Set([
    String(data.networkCode || "").trim().toUpperCase(),
    String(data.code || "").trim().toUpperCase(),
  ].filter(Boolean))];
  const matches = candidateCodes.map((code) => lookups.byCode.get(code)).filter(Boolean);
  const uniqueMatches = [...new Map(matches.map((network) => [network.id, network])).values()];

  // Do not infer a network when the legacy fields point to different networks.
  if (uniqueMatches.length !== 1) return { patch: {}, unresolved: true };

  const matched = uniqueMatches[0];
  return {
    patch: {
      networkId: matched.id,
      ...(matched.code ? { networkCode: matched.code } : {}),
      ...(matched.name ? { networkName: matched.name } : {}),
    },
    unresolved: false,
  };
}


function effectiveDataPlanOrderFields(data) {
  const sortOrder = Number(data.sortOrder);
  const categoryOrder = Number(data.categoryOrder ?? 0);
  const price = Number(data.price || 0);
  return {
    sortOrderValid: Number.isFinite(sortOrder) && sortOrder >= 0,
    featuredValid: typeof data.featured === "boolean",
    priceValid: Number.isFinite(price) && price >= 0,
    categoryOrderValid: Number.isFinite(categoryOrder) && categoryOrder >= 0,
  };
}

/**
 * Build a read-only, per-network readiness report using the same network
 * resolution rules as the normalizer. This does not write readiness markers.
 */
export function createDataPlanPaginationAuditAccumulator({ networks, lookups }) {
  const byNetwork = new Map();
  const networksByCode = new Map();
  let totalPlans = 0;
  let unresolvedNetworkPlans = 0;
  let unattributedUnresolvedNetworkPlans = 0;

  for (const network of networks) {
    const code = String(network.code || "").trim().toUpperCase();
    if (code) networksByCode.set(code, [...(networksByCode.get(code) || []), network]);
    byNetwork.set(network.id, {
      networkId: network.id,
      networkName: network.name || "",
      networkCode: network.code || "",
      planCount: 0,
      unresolvedNetworkPlans: 0,
      invalidOrderFields: { sortOrder: 0, featured: 0, price: 0, categoryOrder: 0 },
      invalidPlanFields: { name: 0, dataAmount: 0, price: 0 },
      missingCategoryPlans: 0,
      categories: new Map(),
    });
  }

  function addPlan(plan) {
    totalPlans += 1;
    const resolution = resolveDataPlanNetworkFields(plan.data, lookups);
    const networkId = resolution.patch.networkId || plan.data.networkId;
    const report = typeof networkId === "string" ? byNetwork.get(networkId) : null;
    if (resolution.unresolved) {
      unresolvedNetworkPlans += 1;
      const candidateCodes = [...new Set([
        String(plan.data.networkCode || "").trim().toUpperCase(),
        String(plan.data.code || "").trim().toUpperCase(),
      ].filter(Boolean))];
      const candidates = [...new Map(candidateCodes.flatMap((code) => networksByCode.get(code) || [])
        .map((network) => [network.id, network])).values()];
      if (candidates.length) {
        for (const candidate of candidates) {
          const candidateReport = byNetwork.get(candidate.id);
          if (candidateReport) candidateReport.unresolvedNetworkPlans += 1;
        }
      } else {
        unattributedUnresolvedNetworkPlans += 1;
      }
      return;
    }
    if (!report) {
      unresolvedNetworkPlans += 1;
      unattributedUnresolvedNetworkPlans += 1;
      return;
    }

    report.planCount += 1;
    if (!String(plan.data.name || "").trim()) report.invalidPlanFields.name += 1;
    if (!String(plan.data.dataAmount || plan.data.volume || "").trim()) report.invalidPlanFields.dataAmount += 1;
    const publicPrice = Number(plan.data.price);
    if (!Number.isFinite(publicPrice) || publicPrice <= 0) report.invalidPlanFields.price += 1;
    const fields = effectiveDataPlanOrderFields(plan.data);
    for (const [field, valid] of Object.entries(fields)) {
      if (!valid) report.invalidOrderFields[field.replace(/Valid$/, "")] += 1;
    }

    const rawCategory = typeof plan.data.category === "string" ? plan.data.category.trim() : "";
    const rawLabel = typeof plan.data.categoryLabel === "string" && plan.data.categoryLabel.trim()
      ? plan.data.categoryLabel.trim()
      : normalizeDataPlanCategoryLabel(rawCategory);
    if (!rawCategory || !rawLabel) {
      report.missingCategoryPlans += 1;
      return;
    }

    // Admin writes a stable slug to category and the customer-facing label to
    // categoryLabel. Keep those concepts separate in the migration audit.
    const categoryKey = rawCategory.toLocaleLowerCase("en").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
    if (!categoryKey) {
      report.missingCategoryPlans += 1;
      return;
    }
    const categoryOrder = Number(plan.data.categoryOrder ?? 0);
    const safeCategoryOrder = Number.isFinite(categoryOrder) && categoryOrder >= 0 ? categoryOrder : 0;
    const existing = report.categories.get(categoryKey) || {
      key: categoryKey,
      label: rawLabel,
      sortOrder: safeCategoryOrder,
      conflictingLabels: false,
      conflictingSortOrder: false,
      planCount: 0,
    };
    if (existing.label !== rawLabel) {
      existing.conflictingLabels = true;
      if (rawLabel.localeCompare(existing.label) < 0) existing.label = rawLabel;
    }
    if (existing.sortOrder !== safeCategoryOrder) {
      existing.conflictingSortOrder = true;
      existing.sortOrder = Math.min(existing.sortOrder, safeCategoryOrder);
    }
    existing.planCount += 1;
    report.categories.set(categoryKey, existing);
  }

  function finish() {
    const reportNetworks = [...byNetwork.values()].map((network) => {
      const categories = [...network.categories.values()]
        .map((category) => ({
          key: category.key,
          label: category.label,
          sortOrder: category.sortOrder,
          planCount: category.planCount,
          conflictingSortOrder: category.conflictingSortOrder,
          conflictingLabels: category.conflictingLabels,
        }))
        .sort((a, b) => a.sortOrder - b.sortOrder || a.label.localeCompare(b.label));
      const categoryOrderConflicts = categories.filter((category) => category.conflictingSortOrder).length;
      const categoryLabelConflicts = categories.filter((category) => category.conflictingLabels).length;
      const invalidOrderFieldCount = Object.values(network.invalidOrderFields).reduce((sum, count) => sum + count, 0);
      const invalidPlanFieldCount = Object.values(network.invalidPlanFields).reduce((sum, count) => sum + count, 0);
      const paginationReadyAfterNormalization =
        network.unresolvedNetworkPlans === 0 &&
        unattributedUnresolvedNetworkPlans === 0 &&
        network.missingCategoryPlans === 0 &&
        categoryOrderConflicts === 0 &&
        categoryLabelConflicts === 0 &&
        invalidPlanFieldCount === 0;
      return {
        networkId: network.networkId,
        networkName: network.networkName,
        networkCode: network.networkCode,
        planCount: network.planCount,
        unresolvedNetworkPlans: network.unresolvedNetworkPlans,
        invalidOrderFields: network.invalidOrderFields,
        invalidOrderFieldCount,
        invalidPlanFields: network.invalidPlanFields,
        invalidPlanFieldCount,
        missingCategoryPlans: network.missingCategoryPlans,
        categories,
        categoryOrderConflicts,
        categoryLabelConflicts,
        paginationReadyAfterNormalization,
      };
    }).sort((a, b) => a.networkName.localeCompare(b.networkName) || a.networkId.localeCompare(b.networkId));

    return {
      totalPlans,
      unresolvedNetworkPlans,
      unattributedUnresolvedNetworkPlans,
      networks: reportNetworks,
    };
  }

  return { addPlan, finish };
}

export function buildDataPlanPaginationAudit({ plans, networks, lookups }) {
  const audit = createDataPlanPaginationAuditAccumulator({ networks, lookups });
  for (const plan of plans) audit.addPlan(plan);
  return audit.finish();
}

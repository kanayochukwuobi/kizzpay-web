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

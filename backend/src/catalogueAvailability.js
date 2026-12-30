export async function inspectServiceAvailability(readCollectionPage, serviceName) {
  if (typeof readCollectionPage !== "function" || typeof serviceName !== "string" || !serviceName.trim()) {
    throw new TypeError("A service catalogue reader and service name are required.");
  }
  const page = await readCollectionPage("serviceCatalog", {
    filters: [["name", "==", serviceName]],
    orderBy: [{ field: "__name__", direction: "asc" }],
    limit: 2,
    startAfter: [],
  });
  if (!page || !Array.isArray(page.documents) || page.documents.length > 1 || page.hasMore === true) {
    return { active: false, inconsistent: true };
  }
  if (page.documents.length === 0) return { active: false, inconsistent: false };
  const record = page.documents[0];
  if (!record?.id || record.data?.name !== serviceName) {
    return { active: false, inconsistent: true };
  }
  return { active: record.data.status === "active", inconsistent: false };
}

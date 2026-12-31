import express from "express";

export function createCatalogueRouter({ readCollectionPage, projectId }) {
  if (typeof readCollectionPage !== "function") throw new TypeError("A paginated catalogue reader is required.");
  const router = express.Router();

  router.get("/services/status", async (req, res) => {
    if (!projectId) return res.status(503).json({ error: "Service catalogue is not configured." });
    const requestedName = String(req.query.name || "").trim();
    if (!["Airtime", "Mobile Data"].includes(requestedName)) {
      return res.status(400).json({ error: "A supported service name is required." });
    }
    try {
      const page = await readCollectionPage("serviceCatalog", {
        filters: [["name", "==", requestedName]],
        orderBy: [{ field: "__name__", direction: "asc" }],
        limit: 2,
        startAfter: [],
      });
      if (page.hasMore || page.documents.length > 1) {
        return res.status(409).json({ error: "The service catalogue contains duplicate entries for this service." });
      }
      const document = page.documents[0];
      const status = document ? String(document.data.status || "coming_soon") : "disabled";
      if (!["active", "coming_soon", "disabled"].includes(status)) {
        return res.status(503).json({ error: "The service status is invalid. Contact an administrator." });
      }
      return res.set("Cache-Control", "no-store").json({
        service: document ? { id: document.id, name: requestedName, status } : null,
      });
    } catch (error) {
      console.error("Service status endpoint error:", error?.code || "read_failed");
      return res.status(503).json({ error: "Service availability is temporarily unavailable." });
    }
  });

  // These collection-wide routes have been retired after customer/admin
  // clients moved to cursor-based endpoints. Never read whole collections
  // into memory just to preserve an unbounded legacy response.
  const retiredRoutes = [
    ["/promotions", "/promotions/page"],
    ["/services", "/services/page"],
    ["/service-products", "/service-products/page"],
    ["/games", "/games/page"],
    ["/game-packs", "/game-packs/page"],
    ["/airtime-networks", "/airtime-networks/page"],
    ["/data-plans", "/data-plans/page"],
  ];
  for (const [legacyPath, replacementPath] of retiredRoutes) {
    router.get(legacyPath, (_req, res) => res.status(410).json({
      error: "This unpaginated catalogue endpoint has been retired.",
      replacement: replacementPath,
    }));
  }
  return router;
}

import "dotenv/config";
import express from "express";
import cors from "cors";
import helmet from "helmet";

const app = express();
const PORT = process.env.PORT || 5000;
const FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID;

app.use(helmet());
app.use(cors({ origin: process.env.FRONTEND_URL || "http://localhost:3000" }));
app.use(express.json({ limit: "1mb" }));

app.get("/api/health", (_req, res) => {
  res.json({ status: "ok", service: "KizzPay API", timestamp: new Date().toISOString() });
});

function readFirestoreValue(value) {
  if (!value) return null;
  if ("stringValue" in value) return value.stringValue;
  if ("integerValue" in value) return Number(value.integerValue);
  if ("doubleValue" in value) return value.doubleValue;
  if ("booleanValue" in value) return value.booleanValue;
  if ("timestampValue" in value) return value.timestampValue;
  return null;
}

app.get("/api/promotions", async (_req, res) => {
  if (!FIREBASE_PROJECT_ID) {
    return res.status(503).json({ error: "Promotions are not configured." });
  }

  try {
    const endpoint = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents/promotions`;
    const documents = [];
    let pageToken = "";
    do {
      const url = new URL(endpoint);
      url.searchParams.set("pageSize", "100");
      if (pageToken) url.searchParams.set("pageToken", pageToken);
      const response = await fetch(url, { headers: { Accept: "application/json" } });
      if (!response.ok) {
        const detail = await response.text();
        console.error("Firestore promotions request failed:", response.status, detail);
        return res.status(502).json({ error: "Promotions are temporarily unavailable." });
      }
      const payload = await response.json();
      documents.push(...(payload.documents || []));
      pageToken = payload.nextPageToken || "";
    } while (pageToken);

    const promotions = documents
      .map((document) => {
        const fields = document.fields || {};
        const value = (key) => readFirestoreValue(fields[key]);
        return {
          id: document.name.split("/").pop(),
          label: value("label") || "KIZZPAY OFFER",
          title: value("title") || "",
          description: value("description") || "",
          action: value("action") || "Explore offer",
          imageUrl: value("imageUrl") || "",
          linkUrl: value("linkUrl") || "",
          placement: value("placement") || "dashboard",
          order: Number(value("order") ?? 0),
          active: value("active") === true,
        };
      })
      .filter((promotion) => {
        const placements = promotion.placement === "both"
          ? ["dashboard", "more_services", "airtime"]
          : [promotion.placement];
        return promotion.active && promotion.title
          && placements.includes(String(_req.query.placement || "dashboard"));
      })
      .sort((a, b) => a.order - b.order)
      .map(({ active, ...promotion }) => promotion);

    return res.set("Cache-Control", "no-store").json({ promotions });
  } catch (error) {
    console.error("Promotions endpoint error:", error);
    return res.status(500).json({ error: "Unable to load promotions." });
  }
});


app.get("/api/services", async (_req, res) => {
  if (!FIREBASE_PROJECT_ID) {
    return res.status(503).json({ error: "Service catalogue is not configured." });
  }
  try {
    const endpoint = "https://firestore.googleapis.com/v1/projects/" + FIREBASE_PROJECT_ID + "/databases/(default)/documents/serviceCatalog";
    const response = await fetch(endpoint, { headers: { Accept: "application/json" } });
    if (!response.ok) {
      const detail = await response.text();
      console.error("Firestore service catalogue request failed:", response.status, detail);
      return res.status(502).json({ error: "Service catalogue is temporarily unavailable." });
    }
    const payload = await response.json();
    const categoryOrder = ["Airtime & Data", "Bills & Utilities", "Digital & Fun", "More"];
    const services = (payload.documents || []).map((document) => {
      const fields = document.fields || {};
      const value = (key) => readFirestoreValue(fields[key]);
      return {
        id: document.name.split("/").pop(),
        name: value("name") || "",
        category: value("category") || "",
        description: value("description") || "",
        icon: value("icon") || "Smartphone",
        keywords: value("keywords") || "",
        status: value("status") || "coming_soon",
        sortOrder: Number(value("sortOrder") ?? 0),
      };
    }).filter((service) =>
      service.name && categoryOrder.includes(service.category)
      && ["active", "coming_soon"].includes(service.status)
    ).sort((a, b) =>
      categoryOrder.indexOf(a.category) - categoryOrder.indexOf(b.category)
      || a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)
    );
    return res.set("Cache-Control", "no-store").json({ services });
  } catch (error) {
    console.error("Service catalogue endpoint error:", error);
    return res.status(500).json({ error: "Unable to load service catalogue." });
  }
});


app.get("/api/airtime-networks", async (_req, res) => {
  if (!FIREBASE_PROJECT_ID) return res.status(503).json({ error: "Airtime networks are not configured." });
  try {
    const endpoint = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents/airtimeNetworks`;
    const response = await fetch(endpoint, { headers: { Accept: "application/json" } });
    if (!response.ok) return res.status(502).json({ error: "Airtime networks are temporarily unavailable." });
    const payload = await response.json();
    const networks = (payload.documents || []).map((document) => {
      const fields = document.fields || {};
      const value = (key) => readFirestoreValue(fields[key]);
      const status = value("status") || (value("active") === true ? "active" : "disabled");
      return {
        id: document.name.split("/").pop(),
        name: value("name") || "",
        code: value("code") || "",
        logoUrl: value("logoUrl") || "",
        prefixes: Array.isArray(fields.prefixes?.arrayValue?.values)
          ? fields.prefixes.arrayValue.values.map((item) => readFirestoreValue(item))
          : [],
        status,
        active: status === "active",
        sortOrder: Number(value("sortOrder") ?? 0),
      };
    }).filter((network) => network.name && ["active", "coming_soon", "disabled"].includes(network.status)).sort((a,b) => a.sortOrder-b.sortOrder);
    return res.set("Cache-Control", "no-store").json({ networks });
  } catch (error) {
    console.error("Airtime networks endpoint error:", error);
    return res.status(500).json({ error: "Unable to load airtime networks." });
  }
});

app.use((req, res) => res.status(404).json({ error: "Route not found" }));
app.listen(PORT, () => console.log(`KizzPay API running at http://localhost:${PORT}`));

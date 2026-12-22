"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Search, X, Smartphone, Wifi, Zap, Tv, Globe, ShieldCheck, Gift, LayoutDashboard, Wallet, History, Settings, Users, Gamepad2, GraduationCap, MessageSquareText, Plane, Store, ArrowLeftRight, Phone, RadioTower, ReceiptText, Grid2X2, Layers3, ChevronRight } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";

type CatalogueService = {
  id: string; name: string; category: string; icon: string; keywords?: string;
  description?: string; status: "active" | "coming_soon" | "disabled";
};
const iconMap: Record<string, typeof Smartphone> = {
  Smartphone, Wifi, Zap, Tv, Globe, ShieldCheck, Gift, Users, Gamepad2,
  GraduationCap, MessageSquareText, Plane, Store, ArrowLeftRight, Phone,
  RadioTower, ReceiptText, Grid2X2, Layers3,
};
const categoryIcons = {
  "Airtime & Data": RadioTower,
  "Bills & Utilities": ReceiptText,
  "Digital & Fun": Grid2X2,
  "More": Layers3,
};

export default function SearchServicesPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [query, setQuery] = useState("");
  const [services, setServices] = useState<CatalogueService[]>([]);
  const [catalogueLoading, setCatalogueLoading] = useState(true);
  const [servicesCursor, setServicesCursor] = useState<string | null>(null);
  const [hasMoreServices, setHasMoreServices] = useState(false);
  const [loadingMoreServices, setLoadingMoreServices] = useState(false);

  useEffect(() => {
    const syncTheme = () => setTheme(localStorage.getItem("kizzpay-dashboard-theme") === "dark" ? "dark" : "light");
    syncTheme();
    window.addEventListener("storage", syncTheme);
    window.addEventListener("kizzpay-theme-change", syncTheme);
    return () => {
      window.removeEventListener("storage", syncTheme);
      window.removeEventListener("kizzpay-theme-change", syncTheme);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function loadServices() {
      try {
        const apiBase = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
        const response = await fetch(apiBase + "/api/services/page", { cache: "no-store" });
        if (!response.ok) throw new Error("Unable to load services");
        const data = await response.json();
        if (!cancelled) { setServices(Array.isArray(data.services) ? data.services.filter((item: CatalogueService) => item.status !== "disabled") : []); setServicesCursor(typeof data.nextCursor === "string" ? data.nextCursor : null); setHasMoreServices(data.hasMore === true); }
      } catch (error) {
        console.error("Service search could not load catalogue:", error);
        if (!cancelled) setServices([]);
      } finally {
        if (!cancelled) setCatalogueLoading(false);
      }
    }
    loadServices();
    return () => { cancelled = true; };
  }, []);

  async function loadMoreServices() {
    if (!servicesCursor || loadingMoreServices) return;
    setLoadingMoreServices(true);
    try {
      const apiBase = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
      const response = await fetch(apiBase + "/api/services/page?cursor=" + encodeURIComponent(servicesCursor), { cache: "no-store" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "More services could not be loaded.");
      const incoming = Array.isArray(data.services) ? data.services.filter((item: CatalogueService) => item.status !== "disabled") : [];
      setServices((current) => {
        const known = new Set(current.map((item) => item.id));
        return [...current, ...incoming.filter((item: CatalogueService) => !known.has(item.id))];
      });
      setServicesCursor(typeof data.nextCursor === "string" ? data.nextCursor : null);
      setHasMoreServices(data.hasMore === true);
    } catch (error) {
      console.error("Could not load more searchable services:", error);
    } finally {
      setLoadingMoreServices(false);
    }
  }

  useEffect(() => {
    if (!loading && !user) router.replace("/login");
  }, [loading, user, router]);

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    if (!term) return [];
    return services.filter((service) =>
      (service.name + " " + service.category + " " + (service.keywords || "") + " " + (service.description || "")).toLowerCase().includes(term)
    );
  }, [query, services]);

  if (loading || !user) {
    return <main className="kp-services-loading"><span className="kp-services-loader" />Loading service search...</main>;
  }

  return (
    <main className="kp-catalogue kp-service-search-page" data-theme={theme}>
      <header className="kp-catalogue-topbar">
        <div className="kp-catalogue-nav-left">
          <Link href="/dashboard/services" className="kp-catalogue-back" aria-label="Back to all services"><ArrowLeft size={19} /></Link>
          <span className="kp-catalogue-nav-title">Search services</span>
        </div>
        <span className="kp-catalogue-search-button is-static"><Search size={19} /></span>
      </header>
      <div className="kp-catalogue-content kp-service-search-content">
        <div className="kp-service-search-field">
          <Search size={20} />
          <input autoFocus type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search airtime, data, bills..." aria-label="Search all services" />
          {query && <button type="button" onClick={() => setQuery("")} aria-label="Clear search"><X size={18} /></button>}
        </div>
        <div className="kp-service-search-heading">
          <span>{query.trim() ? "SEARCH RESULTS" : "FIND A SERVICE"}</span>
          <h1>{query.trim() ? (filtered.length ? "Matching services" : "No services found") : "What are you looking for?"}</h1>
          <p>{catalogueLoading ? "Loading the latest service list..." : query.trim() ? (filtered.length ? "Results matching “" + query.trim() + "”" : "Try another name or a related keyword.") : "Type a service name or keyword to find it quickly."}</p>
        </div>
        {query.trim() && filtered.length > 0 && (
          <div className="kp-service-search-results">
            {filtered.map((service) => {
              const Icon = iconMap[service.icon] || Smartphone;
              const CategoryIcon = categoryIcons[service.category as keyof typeof categoryIcons] || Layers3;
              const target = service.name === "Airtime" && service.status === "active"
                ? "/dashboard/services/airtime"
                : service.name === "Mobile Data" && service.status === "active"
                  ? "/dashboard/services/data"
                  : `/dashboard/services/unavailable?name=${encodeURIComponent(service.name)}&status=${service.status}`;
              return (
                <Link href={target} className={"kp-service-search-result " + (service.status !== "active" ? "is-unavailable" : "")} key={service.id}>
                  <span className="kp-catalogue-icon"><Icon size={20} /></span>
                  <span className="kp-service-search-result-copy">
                    <b>{service.name}</b>
                    <small><CategoryIcon size={12} /> {service.category}</small>
                  </span>
                  {service.status === "coming_soon" ? <span className="kp-catalogue-status">Coming soon</span> : service.status === "disabled" ? <span className="kp-catalogue-status">Unavailable</span> : <ChevronRight size={17} className="kp-catalogue-chevron" />}
                </Link>
              );
            })}
          </div>
        )}
        {hasMoreServices && <button type="button" onClick={loadMoreServices} disabled={loadingMoreServices} style={{display:"block",margin:"16px auto",padding:"10px 18px",borderRadius:12,border:"1px solid #8da9dc",background:"transparent",color:"inherit",fontWeight:700}}>{loadingMoreServices ? "Loading..." : "Load more services"}</button>}
        {!query.trim() && (
          <div className="kp-service-search-suggestions">
            <span>POPULAR SEARCHES</span>
            <div>{["Airtime", "Mobile Data", "Electricity", "Gift Cards", "Cable TV"].map((term) => (
              <button type="button" key={term} onClick={() => setQuery(term)}>{term}</button>
            ))}</div>
          </div>
        )}
      </div>
      <nav className="kp-bottom-nav kp-catalogue-bottom-nav" aria-label="Main navigation">
        <Link href="/dashboard"><LayoutDashboard size={21} strokeWidth={2} /><span>Home</span></Link>
        <Link href="/dashboard#wallet"><Wallet size={21} strokeWidth={2} /><span>Wallet</span></Link>
        <Link href="/dashboard/services" className="kp-bottom-services active" aria-current="page">
          <span className="kp-bottom-services-icon"><Grid2X2 size={25} strokeWidth={2.2} /></span>
          <small>Services</small>
        </Link>
        <Link href="/dashboard#activity"><History size={21} strokeWidth={2} /><span>History</span></Link>
        <Link href="/dashboard#settings"><Settings size={21} strokeWidth={2} /><span>Settings</span></Link>
      </nav>
    </main>
  );
}

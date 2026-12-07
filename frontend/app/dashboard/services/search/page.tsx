"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Search, X, Smartphone, Wifi, Zap, Tv, Globe, ShieldCheck, Gift, Users, Gamepad2, GraduationCap, MessageSquareText, Plane, Store, ArrowLeftRight, Phone, RadioTower, ReceiptText, Grid2X2, Layers3, ChevronRight } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";

const services = [
  { name: "Airtime", category: "Airtime & Data", icon: Smartphone, keywords: "mobile recharge top up" },
  { name: "Mobile Data", category: "Airtime & Data", icon: Wifi, keywords: "internet data bundle" },
  { name: "Electricity", category: "Bills & Utilities", icon: Zap, keywords: "power bill prepaid meter" },
  { name: "Cable TV", category: "Bills & Utilities", icon: Tv, keywords: "television subscription dstv gotv startimes" },
  { name: "Internet", category: "Bills & Utilities", icon: Globe, keywords: "broadband wifi subscription" },
  { name: "Insurance", category: "Bills & Utilities", icon: ShieldCheck, keywords: "cover policy" },
  { name: "Foreign Numbers", category: "Digital & Fun", icon: Phone, keywords: "virtual international phone number" },
  { name: "Data-only eSIM", category: "Digital & Fun", icon: Smartphone, keywords: "travel esim mobile data" },
  { name: "Proxies", category: "Digital & Fun", icon: Globe, keywords: "proxy" },
  { name: "Gift Cards", category: "Digital & Fun", icon: Gift, keywords: "voucher digital gift" },
  { name: "Social Media Accounts", category: "Digital & Fun", icon: Users, keywords: "social profiles" },
  { name: "Games", category: "Digital & Fun", icon: Gamepad2, keywords: "gaming" },
  { name: "Betting", category: "Digital & Fun", icon: Layers3, keywords: "unavailable" , unavailable: true },
  { name: "Exam PINs", category: "More", icon: GraduationCap, keywords: "waec neco jamb education" },
  { name: "Bulk SMS", category: "More", icon: MessageSquareText, keywords: "text messaging" },
  { name: "Flights", category: "More", icon: Plane, keywords: "air travel booking" },
  { name: "Reseller Services", category: "More", icon: Store, keywords: "resell business" },
  { name: "Crypto-to-Naira", category: "More", icon: ArrowLeftRight, keywords: "cryptocurrency exchange conversion" },
];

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
    if (!loading && !user) router.replace("/login");
  }, [loading, user, router]);

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    if (!term) return [];
    return services.filter((service) =>
      `${service.name} ${service.category} ${service.keywords}`.toLowerCase().includes(term)
    );
  }, [query]);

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
          <input
            autoFocus
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search airtime, data, bills..."
            aria-label="Search all services"
          />
          {query && <button type="button" onClick={() => setQuery("")} aria-label="Clear search"><X size={18} /></button>}
        </div>

        <div className="kp-service-search-heading">
          <span>{query.trim() ? "SEARCH RESULTS" : "FIND A SERVICE"}</span>
          <h1>{query.trim() ? (filtered.length ? "Matching services" : "No services found") : "What are you looking for?"}</h1>
          <p>{query.trim() ? (filtered.length ? `Results matching “${query.trim()}”` : "Try another name or a related keyword.") : "Type a service name or keyword to find it quickly."}</p>
        </div>

        {query.trim() && filtered.length > 0 && (
          <div className="kp-service-search-results">
            {filtered.map((service) => {
              const Icon = service.icon;
              const CategoryIcon = categoryIcons[service.category as keyof typeof categoryIcons];
              return (
                <article className={`kp-service-search-result ${service.unavailable ? "is-unavailable" : ""}`} key={service.name}>
                  <span className="kp-catalogue-icon"><Icon size={20} /></span>
                  <span className="kp-service-search-result-copy">
                    <b>{service.name}</b>
                    <small><CategoryIcon size={12} /> {service.category}</small>
                  </span>
                  {service.unavailable ? <span className="kp-catalogue-status">Unavailable</span> : <ChevronRight size={17} className="kp-catalogue-chevron" />}
                </article>
              );
            })}
          </div>
        )}

        {!query.trim() && (
          <div className="kp-service-search-suggestions">
            <span>POPULAR SEARCHES</span>
            <div>
              {["Airtime", "Mobile Data", "Electricity", "Gift Cards", "Cable TV"].map((term) => (
                <button type="button" key={term} onClick={() => setQuery(term)}>{term}</button>
              ))}
            </div>
          </div>
        )}
      </div>

      <nav className="kp-catalogue-bottom-nav" aria-label="Main navigation">
        <Link href="/dashboard"><span>Home</span></Link>
        <Link href="/dashboard#wallet"><span>Wallet</span></Link>
        <Link href="/dashboard/services" className="active"><span>Services</span></Link>
        <Link href="/dashboard#activity"><span>History</span></Link>
        <Link href="/dashboard#settings"><span>Settings</span></Link>
      </nav>
    </main>
  );
}

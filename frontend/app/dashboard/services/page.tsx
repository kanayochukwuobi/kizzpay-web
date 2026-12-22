"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft, Search, Smartphone, Wifi, Zap, Tv, Globe, ShieldCheck, Gift, LayoutDashboard,
  Users, Gamepad2, GraduationCap, MessageSquareText, Plane, Store,
  ArrowLeftRight, Phone, Grid2X2, Wallet, History, Settings,
  ChevronRight, RadioTower, ReceiptText, Sparkles, Layers3, ArrowRight
} from "lucide-react";
import { useAuth } from "@/components/AuthProvider";

type Service = { id: string; name: string; icon: string; note?: string; status: "active" | "coming_soon" | "disabled"; category: string };
type Promotion = {
  id: string; label: string; title: string; description: string;
  action: string; imageUrl: string; linkUrl: string; order: number;
};
const iconMap: Record<string, typeof Smartphone> = {
  Smartphone, Wifi, Zap, Tv, Globe, ShieldCheck, Gift, Users, Gamepad2,
  GraduationCap, MessageSquareText, Plane, Store, ArrowLeftRight, Phone,
  RadioTower, ReceiptText, Grid2X2, Layers3,
};
const categoryOrder = ["Airtime & Data", "Bills & Utilities", "Digital & Fun", "More"];
const categoryDetails: Record<string, { description: string; icon: typeof Smartphone }> = {
  "Airtime & Data": { description: "Stay connected, wherever life takes you.", icon: RadioTower },
  "Bills & Utilities": { description: "Take care of everyday bills in one place.", icon: ReceiptText },
  "Digital & Fun": { description: "Discover digital products and experiences.", icon: Grid2X2 },
  "More": { description: "More ways to get things done with KizzPay.", icon: Layers3 },
};
export default function MoreServicesPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [promotions, setPromotions] = useState<Promotion[]>([]);
  const [groups, setGroups] = useState<{ title: string; description: string; icon: typeof Smartphone; services: Service[] }[]>([]);
  const [catalogueLoading, setCatalogueLoading] = useState(true);
  const [servicesCursor, setServicesCursor] = useState<string | null>(null);
  const [hasMoreServices, setHasMoreServices] = useState(false);
  const [loadingMoreServices, setLoadingMoreServices] = useState(false);
  const [activePromotion, setActivePromotion] = useState(0);
  const touchStartX = useRef<number | null>(null);

  useEffect(() => {
    const syncTheme = () => {
      const saved = localStorage.getItem("kizzpay-dashboard-theme");
      setTheme(saved === "dark" ? "dark" : "light");
    };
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
        const response = await fetch(`${apiBase}/api/services/page`, { cache: "no-store" });
        if (!response.ok) throw new Error("Unable to load service catalogue");
        const data = await response.json();
        const available = (Array.isArray(data.services) ? data.services : [])
          .filter((item: Service) => item.status === "active" || item.status === "coming_soon");
        const nextGroups = categoryOrder.map((title) => ({
          title,
          description: categoryDetails[title].description,
          icon: categoryDetails[title].icon,
          services: available.filter((item: Service) => item.category === title),
        })).filter((group) => group.services.length > 0);
        if (!cancelled) { setGroups(nextGroups); setServicesCursor(typeof data.nextCursor === "string" ? data.nextCursor : null); setHasMoreServices(data.hasMore === true); }
      } catch (error) {
        console.error("KizzPay service catalogue could not be loaded:", error);
        if (!cancelled) setGroups([]);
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
      const response = await fetch(`${apiBase}/api/services/page?cursor=${encodeURIComponent(servicesCursor)}`, { cache: "no-store" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "More services could not be loaded.");
      const incoming = Array.isArray(data.services) ? data.services.filter((item: Service) => item.status === "active" || item.status === "coming_soon") : [];
      setGroups((current) => categoryOrder.map((title) => {
        const existing = current.find((group) => group.title === title);
        const additions = incoming.filter((item: Service) => item.category === title);
        return { title, description: categoryDetails[title].description, icon: categoryDetails[title].icon, services: [...(existing?.services || []), ...additions] };
      }).filter((group) => group.services.length > 0));
      setServicesCursor(typeof data.nextCursor === "string" ? data.nextCursor : null);
      setHasMoreServices(data.hasMore === true);
    } catch (error) {
      console.error("Could not load more services:", error);
    } finally {
      setLoadingMoreServices(false);
    }
  }

  useEffect(() => {
    let cancelled = false;
    async function loadPromotions() {
      try {
        const apiBase = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
        const response = await fetch(`${apiBase}/api/promotions/page?placement=more_services`, { cache: "no-store" });
        if (!response.ok) throw new Error("Unable to load promotions");
        const data = await response.json();
        if (!cancelled) {
          setPromotions(Array.isArray(data.promotions) ? data.promotions : []);
          setActivePromotion(0);
        }
      } catch (error) {
        console.warn("KizzPay promotions could not be loaded:", error);
        if (!cancelled) setPromotions([]);
      }
    }
    loadPromotions();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (promotions.length < 2) return;
    const timer = window.setInterval(() => {
      setActivePromotion((current) => (current + 1) % promotions.length);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [promotions.length]);

  useEffect(() => {
    if (!loading && !user) router.replace("/login");
  }, [loading, user, router]);

  function movePromotion(direction: number) {
    if (promotions.length < 2) return;
    setActivePromotion((current) => (current + direction + promotions.length) % promotions.length);
  }

  function handleTouchStart(event: React.TouchEvent<HTMLElement>) {
    touchStartX.current = event.touches[0]?.clientX ?? null;
  }

  function handleTouchEnd(event: React.TouchEvent<HTMLElement>) {
    if (touchStartX.current === null) return;
    const delta = (event.changedTouches[0]?.clientX ?? touchStartX.current) - touchStartX.current;
    touchStartX.current = null;
    if (Math.abs(delta) > 45) movePromotion(delta < 0 ? 1 : -1);
  }

  if (loading || !user) {
    return <main className="kp-services-loading" style={{ background: "#f3f6ff", color: "#65718a", minHeight: "100vh", display: "grid", placeContent: "center", justifyItems: "center", gap: 12, fontSize: 13, fontWeight: 650 }}><span className="kp-services-loader" style={{ borderColor: "#d8e3fb", borderTopColor: "#1749c9" }} />Loading your services...</main>;
  }

  const currentPromotion = promotions[activePromotion] ?? null;

  return (
    <main className="kp-catalogue" data-theme={theme}>
      <header className="kp-catalogue-topbar">
        <div className="kp-catalogue-nav-left">
          <Link href="/dashboard" className="kp-catalogue-back" aria-label="Back to dashboard"><ArrowLeft size={19} /></Link>
          <span className="kp-catalogue-nav-title">All services</span>
        </div>
        <Link href="/dashboard/services/search" className="kp-catalogue-search-button" aria-label="Search services"><Search size={19} /></Link>
      </header>

      <div className="kp-catalogue-content">
        <section
          className="kp-catalogue-hero kp-catalogue-carousel"
          aria-label="KizzPay promotions"
          onTouchStart={handleTouchStart}
          onTouchEnd={handleTouchEnd}
          style={currentPromotion?.imageUrl ? { backgroundImage: `linear-gradient(90deg, rgba(4,18,54,.94), rgba(5,30,78,.42)), url("${currentPromotion.imageUrl}")` } : undefined}
        >
          {currentPromotion ? (
            <div className="kp-catalogue-hero-copy">
              <span className="kp-catalogue-eyebrow"><Sparkles size={13} /> {currentPromotion.label}</span>
              <h1>{currentPromotion.title}</h1>
              <p>{currentPromotion.description}</p>
              {currentPromotion.linkUrl && (
                <a className="kp-catalogue-promo-action" href={currentPromotion.linkUrl}>
                  {currentPromotion.action || "Explore offer"} <ArrowRight size={15} />
                </a>
              )}
            </div>
          ) : (
            <p className="kp-catalogue-promo-empty">New KizzPay offers will appear here.</p>
          )}
          {promotions.length > 1 && (
            <div className="kp-catalogue-promo-dots" aria-label={`Promotion ${activePromotion + 1} of ${promotions.length}`}>
              {promotions.map((promotion, index) => (
                <button
                  key={promotion.id}
                  type="button"
                  className={index === activePromotion ? "active" : ""}
                  onClick={() => setActivePromotion(index)}
                  aria-label={`Show promotion ${index + 1}`}
                  aria-current={index === activePromotion ? "true" : undefined}
                />
              ))}
            </div>
          )}
        </section>

        <div className="kp-catalogue-intro">
          <div><span>EXPLORE</span><h2>All services</h2></div>
        </div>

        {catalogueLoading ? (
          <div className="kp-catalogue-promo-empty" role="status" aria-live="polite" style={{ color: theme === "dark" ? "#a4b0c7" : "#65718a", background: theme === "dark" ? "#101d34" : "#ffffff", padding: "22px 16px", borderRadius: 16, textAlign: "center", fontSize: 13, fontWeight: 650 }}>Loading services...</div>
        ) : groups.length === 0 ? (
          <div className="kp-catalogue-promo-empty">The service catalogue is being prepared. Please check back soon.</div>
        ) : <div className="kp-catalogue-groups">
          {groups.map((group) => {
            const GroupIcon = group.icon;
            return (
              <section className="kp-catalogue-group" key={group.title}>
                <div className="kp-catalogue-group-heading">
                  <span className="kp-catalogue-group-icon"><GroupIcon size={20} strokeWidth={1.9} /></span>
                  <div><h3>{group.title}</h3><p>{group.description}</p></div>
                </div>
                <div className="kp-catalogue-grid">
                  {group.services.map((service) => {
                    const Icon = iconMap[service.icon] || Smartphone;
                    return (
                      (["Airtime", "Mobile Data", "Games", "Gift Cards", "Foreign Numbers", "Cable TV", "Electricity"].includes(service.name)) && service.status === "active" ? (
                        <Link href={service.name === "Airtime" ? "/dashboard/services/airtime" : service.name === "Mobile Data" ? "/dashboard/services/data" : service.name === "Games" ? "/dashboard/services/games" : service.name === "Gift Cards" ? "/dashboard/services/gift-cards" : service.name === "Foreign Numbers" ? "/dashboard/services/foreign-numbers" : service.name === "Cable TV" ? "/dashboard/services/cable-tv" : "/dashboard/services/electricity"} className="kp-catalogue-card" key={service.id}>
                          <span className="kp-catalogue-icon"><Icon size={21} strokeWidth={1.9} /></span>
                          <span className="kp-catalogue-service-name">{service.name}</span>
                          <ChevronRight className="kp-catalogue-chevron" size={16} />
                        </Link>
                      ) : (
                        <Link href={`/dashboard/services/unavailable?name=${encodeURIComponent(service.name)}&status=${service.status}`} className={`kp-catalogue-card ${service.status !== "active" ? "is-unavailable" : ""}`} key={service.id}>
                          <span className="kp-catalogue-icon"><Icon size={21} strokeWidth={1.9} /></span>
                          <span className="kp-catalogue-service-name">{service.name}</span>
                          {service.status === "coming_soon" ? <span className="kp-catalogue-status">Coming soon</span> : service.status === "disabled" ? <span className="kp-catalogue-status">Unavailable</span> : <ChevronRight className="kp-catalogue-chevron" size={16} />}
                        </Link>
                      )
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>}
        {hasMoreServices && <button type="button" onClick={loadMoreServices} disabled={loadingMoreServices} style={{display:"block",margin:"16px auto",padding:"10px 18px",borderRadius:12,border:"1px solid #8da9dc",background:"transparent",color:"inherit",fontWeight:700}}>{loadingMoreServices ? "Loading..." : "Load more services"}</button>}
        <p className="kp-catalogue-footnote">Service availability depends on provider connections and account eligibility. Some services are still being prepared.</p>
      </div>

      <nav className="kp-bottom-nav kp-catalogue-bottom-nav" aria-label="Main navigation">
        <Link href="/dashboard" className=""><LayoutDashboard size={21} strokeWidth={2} /><span>Home</span></Link>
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

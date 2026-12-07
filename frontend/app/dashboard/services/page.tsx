"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft, Smartphone, Wifi, Zap, Tv, Globe, ShieldCheck, Gift,
  Users, Gamepad2, GraduationCap, MessageSquareText, Plane, Store,
  ArrowLeftRight, Phone, Grid2X2, Wallet, History, Settings,
  ChevronRight, RadioTower, ReceiptText, Sparkles, Layers3, ArrowRight
} from "lucide-react";
import { useAuth } from "@/components/AuthProvider";

type Service = { name: string; icon: typeof Smartphone; note?: string; restricted?: boolean };
type ServiceGroup = { title: string; description: string; icon: typeof Smartphone; services: Service[] };
type Promotion = {
  id: string;
  label: string;
  title: string;
  description: string;
  action: string;
  imageUrl: string;
  linkUrl: string;
  order: number;
};

const groups: ServiceGroup[] = [
  {
    title: "Airtime & Data",
    description: "Stay connected, wherever life takes you.",
    icon: RadioTower,
    services: [
      { name: "Airtime", icon: Smartphone },
      { name: "Mobile Data", icon: Wifi },
    ],
  },
  {
    title: "Bills & Utilities",
    description: "Take care of everyday bills in one place.",
    icon: ReceiptText,
    services: [
      { name: "Electricity", icon: Zap },
      { name: "Cable TV", icon: Tv },
      { name: "Internet", icon: Globe },
      { name: "Insurance", icon: ShieldCheck },
    ],
  },
  {
    title: "Digital & Fun",
    description: "Discover digital products and experiences.",
    icon: Grid2X2,
    services: [
      { name: "Foreign Numbers", icon: Phone },
      { name: "Data-only eSIM", icon: Smartphone },
      { name: "Proxies", icon: Globe },
      { name: "Gift Cards", icon: Gift },
      { name: "Social Media Accounts", icon: Users },
      { name: "Games", icon: Gamepad2 },
      { name: "Betting", icon: Layers3, note: "Unavailable", restricted: true },
    ],
  },
  {
    title: "More",
    description: "More ways to get things done with KizzPay.",
    icon: Layers3,
    services: [
      { name: "Exam PINs", icon: GraduationCap },
      { name: "Bulk SMS", icon: MessageSquareText },
      { name: "Flights", icon: Plane },
      { name: "Reseller Services", icon: Store },
      { name: "Crypto-to-Naira", icon: ArrowLeftRight },
    ],
  },
];

export default function MoreServicesPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [promotions, setPromotions] = useState<Promotion[]>([]);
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
    async function loadPromotions() {
      try {
        const apiBase = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
        const response = await fetch(`${apiBase}/api/promotions`, { cache: "no-store" });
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
    return <main className="kp-services-loading"><span className="kp-services-loader" />Loading your services...</main>;
  }

  const currentPromotion = promotions[activePromotion] ?? null;

  return (
    <main className="kp-catalogue" data-theme={theme}>
      <header className="kp-catalogue-topbar">
        <Link href="/dashboard" className="kp-catalogue-back" aria-label="Back to dashboard"><ArrowLeft size={19} /></Link>
        <Link href="/dashboard" className="kp-catalogue-brand"><span className="kp-catalogue-logo">K</span><b>KizzPay</b></Link>
        <span className="kp-catalogue-topbar-spacer" aria-hidden="true" />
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
          <p>{groups.reduce((sum, group) => sum + group.services.length, 0)} services across 4 categories</p>
        </div>

        <div className="kp-catalogue-groups">
          {groups.map((group) => {
            const GroupIcon = group.icon;
            return (
              <section className="kp-catalogue-group" key={group.title}>
                <div className="kp-catalogue-group-heading">
                  <span className="kp-catalogue-group-icon"><GroupIcon size={20} strokeWidth={1.9} /></span>
                  <div><h3>{group.title}</h3><p>{group.description}</p></div>
                  <span className="kp-catalogue-group-count">{group.services.length.toString().padStart(2, "0")}</span>
                </div>
                <div className="kp-catalogue-grid">
                  {group.services.map((service) => {
                    const Icon = service.icon;
                    return (
                      <article className={`kp-catalogue-card ${service.restricted ? "is-unavailable" : ""}`} key={service.name} aria-disabled={service.restricted || undefined}>
                        <span className="kp-catalogue-icon"><Icon size={21} strokeWidth={1.9} /></span>
                        <span className="kp-catalogue-service-name">{service.name}</span>
                        {service.restricted ? <span className="kp-catalogue-status">{service.note}</span> : <ChevronRight className="kp-catalogue-chevron" size={16} />}
                      </article>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
        <p className="kp-catalogue-footnote">Service availability depends on provider connections and account eligibility. Some services are still being prepared.</p>
      </div>

      <nav className="kp-catalogue-bottom-nav" aria-label="Main navigation">
        <Link href="/dashboard"><Wallet size={19} /><span>Home</span></Link>
        <Link href="/dashboard#wallet"><Wallet size={19} /><span>Wallet</span></Link>
        <Link href="/dashboard/services" className="active"><Grid2X2 size={20} /><span>Services</span></Link>
        <Link href="/dashboard#activity"><History size={19} /><span>History</span></Link>
        <Link href="/dashboard#settings"><Settings size={19} /><span>Settings</span></Link>
      </nav>
    </main>
  );
}

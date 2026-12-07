"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft, Smartphone, Wifi, Zap, Tv, Globe, ShieldCheck, Gift,
  Users, Gamepad2, GraduationCap, MessageSquareText, Plane, Store,
  ArrowLeftRight, Phone, Moon, Sun, Grid2X2, Wallet, History, Settings,
  ChevronRight, Sparkles, LockKeyhole
} from "lucide-react";
import { useAuth } from "@/components/AuthProvider";

type Service = { name: string; icon: typeof Smartphone; note?: string; restricted?: boolean };
type ServiceGroup = { title: string; description: string; number: string; services: Service[] };

const groups: ServiceGroup[] = [
  {
    number: "01",
    title: "Airtime & Data",
    description: "Stay connected, wherever life takes you.",
    services: [
      { name: "Airtime", icon: Smartphone },
      { name: "Mobile Data", icon: Wifi },
    ],
  },
  {
    number: "02",
    title: "Bills & Utilities",
    description: "Take care of everyday bills in one place.",
    services: [
      { name: "Electricity", icon: Zap },
      { name: "Cable TV", icon: Tv },
      { name: "Internet", icon: Globe },
      { name: "Insurance", icon: ShieldCheck },
    ],
  },
  {
    number: "03",
    title: "Digital & Fun",
    description: "Discover digital products and experiences.",
    services: [
      { name: "Foreign Numbers", icon: Phone },
      { name: "Data-only eSIM", icon: Smartphone },
      { name: "Proxies", icon: Globe },
      { name: "Gift Cards", icon: Gift },
      { name: "Social Media Accounts", icon: Users },
      { name: "Games", icon: Gamepad2 },
      { name: "Betting", icon: LockKeyhole, note: "Unavailable", restricted: true },
    ],
  },
  {
    number: "04",
    title: "More",
    description: "More ways to get things done with KizzPay.",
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

  useEffect(() => {
    const saved = localStorage.getItem("kizzpay-dashboard-theme");
    if (saved === "light" || saved === "dark") setTheme(saved);
  }, []);

  useEffect(() => {
    if (!loading && !user) router.replace("/login");
  }, [loading, user, router]);

  if (loading || !user) {
    return <main className="kp-services-loading"><span className="kp-services-loader" />Loading your services...</main>;
  }

  const toggleTheme = () => {
    setTheme((current) => {
      const next = current === "dark" ? "light" : "dark";
      localStorage.setItem("kizzpay-dashboard-theme", next);
      return next;
    });
  };

  return (
    <main className="kp-catalogue" data-theme={theme}>
      <header className="kp-catalogue-topbar">
        <Link href="/dashboard" className="kp-catalogue-back" aria-label="Back to dashboard"><ArrowLeft size={19} /></Link>
        <Link href="/dashboard" className="kp-catalogue-brand"><span className="kp-catalogue-logo">K</span><b>KizzPay</b></Link>
        <button className="kp-catalogue-theme" onClick={toggleTheme} aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}>
          {theme === "dark" ? <Sun size={19} /> : <Moon size={19} />}
        </button>
      </header>

      <div className="kp-catalogue-content">
        <section className="kp-catalogue-hero">
          <div className="kp-catalogue-hero-copy">
            <span className="kp-catalogue-eyebrow"><Sparkles size={13} /> THE KIZZPAY COLLECTION</span>
            <h1>Everything you need.<br /><em>All in one place.</em></h1>
            <p>Explore our services, organised to help you find what you need faster.</p>
          </div>
          <div className="kp-catalogue-hero-art" aria-hidden="true">
            <div className="kp-catalogue-orbit orbit-one" />
            <div className="kp-catalogue-orbit orbit-two" />
            <Grid2X2 size={58} strokeWidth={1.35} />
          </div>
        </section>

        <div className="kp-catalogue-intro">
          <div><span>EXPLORE</span><h2>All services</h2></div>
          <p>{groups.reduce((sum, group) => sum + group.services.length, 0)} services across 4 categories</p>
        </div>

        <div className="kp-catalogue-groups">
          {groups.map((group) => (
            <section className="kp-catalogue-group" key={group.number}>
              <div className="kp-catalogue-group-heading">
                <span className="kp-catalogue-number">{group.number}</span>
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
          ))}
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

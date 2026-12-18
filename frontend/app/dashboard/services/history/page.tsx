"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Clock3, Grid2X2 } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import "./history.css";

const serviceNames: Record<string, string> = {
  games: "Games",
  gift_cards: "Gift Cards",
  foreign_numbers: "Foreign Numbers",
  cable_tv: "Cable TV",
  electricity: "Electricity",
};

const serviceRoutes: Record<string, string> = {
  games: "/dashboard/services/games",
  gift_cards: "/dashboard/services/gift-cards",
  foreign_numbers: "/dashboard/services/foreign-numbers",
  cable_tv: "/dashboard/services/cable-tv",
  electricity: "/dashboard/services/electricity",
};

export default function ServiceHistoryPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [service, setService] = useState("all");
  const [theme, setTheme] = useState<"light" | "dark">("light");

  useEffect(() => {
    const value = new URLSearchParams(window.location.search).get("service") || "all";
    setService(value);
  }, []);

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

  const serviceName = serviceNames[service] || "All Services";
  const backHref = serviceRoutes[service] || "/dashboard/services";

  if (loading || !user) {
    return <main data-theme={theme} className="kp-service-history-page kp-service-history-loading">Loading {serviceName.toLowerCase()} history...</main>;
  }

  return (
    <main data-theme={theme} className="kp-service-history-page">
      <header className="kp-service-history-header">
        <Link href={backHref} aria-label={`Back to ${serviceName}`}><ArrowLeft size={20} /></Link>
        <div><span>{service === "all" ? "KIZZPAY SERVICES" : serviceName.toUpperCase()}</span><h1>{serviceName} history</h1></div>
      </header>
      <section className="kp-service-history-empty">
        <span className="kp-service-history-empty-icon"><Clock3 size={28} /></span>
        <h2>No {serviceName === "All Services" ? "service" : serviceName} transactions yet</h2>
        <p>Your completed {serviceName.toLowerCase()} transactions will appear here, separately from your other KizzPay activity.</p>
        <Link href={backHref}><Grid2X2 size={16} /> Back to {serviceName === "All Services" ? "Services" : serviceName}</Link>
        <small>Purchase history will appear here when transaction recording is connected.</small>
      </section>
    </main>
  );
}

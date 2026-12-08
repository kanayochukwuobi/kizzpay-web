"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Clock3, Wifi } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import "../data.css";
import "./history.css";

export default function MobileDataHistoryPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [theme, setTheme] = useState<"light" | "dark">("light");
  useEffect(() => {
    const syncTheme = () => setTheme(localStorage.getItem("kizzpay-dashboard-theme") === "dark" ? "dark" : "light");
    syncTheme();
    window.addEventListener("storage", syncTheme);
    window.addEventListener("kizzpay-theme-change", syncTheme);
    return () => { window.removeEventListener("storage", syncTheme); window.removeEventListener("kizzpay-theme-change", syncTheme); };
  }, []);
  useEffect(() => {
    if (!loading && !user) router.replace("/login");
  }, [loading, user, router]);

  if (loading || !user) return <main data-theme={theme} className="kp-data-page kp-data-loading">Loading Mobile Data history...</main>;

  return (
    <main data-theme={theme} className="kp-data-page">
      <header className="kp-data-header">
        <Link href="/dashboard/services/data" aria-label="Back to Mobile Data"><ArrowLeft size={20} /></Link>
        <strong>Mobile Data</strong>
        <span />
      </header>
      <div className="kp-data-content">
        <section className="kp-data-history-empty">
          <span><Clock3 size={28} /></span>
          <h1>Data purchase history</h1>
          <h2>No data purchases yet</h2>
          <p>Your completed data subscriptions will appear here, separately from Airtime and other KizzPay transactions.</p>
          <Link href="/dashboard/services/data"><Wifi size={16} /> Back to Mobile Data</Link>
          <small>Purchase history will be recorded when secure payments and provider processing are enabled.</small>
        </section>
      </div>
    </main>
  );
}

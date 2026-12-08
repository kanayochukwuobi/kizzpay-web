"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Clock3, Smartphone } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import "./history.css";

export default function AirtimeHistoryPage() {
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

  if (loading || !user) {
    return <main data-theme={theme} className="kp-airtime-history-page kp-airtime-history-loading">Loading Airtime history...</main>;
  }

  return (
    <main data-theme={theme} className="kp-airtime-history-page">
      <header className="kp-airtime-history-header">
        <Link href="/dashboard/services/airtime" aria-label="Back to Airtime"><ArrowLeft size={20} /></Link>
        <div><span>AIRTIME</span><h1>Recharge history</h1></div>
      </header>
      <section className="kp-airtime-history-empty">
        <span className="kp-airtime-history-empty-icon"><Clock3 size={28} /></span>
        <h2>No Airtime purchases yet</h2>
        <p>Your completed Airtime recharges will appear here, separately from your other KizzPay transactions.</p>
        <Link href="/dashboard/services/airtime"><Smartphone size={16} /> Back to Airtime</Link>
        <small>Purchase history will be recorded when Airtime payments and provider processing are enabled.</small>
      </section>
    </main>
  );
}

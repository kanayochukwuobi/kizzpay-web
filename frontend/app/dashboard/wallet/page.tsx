"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Clock3, Wallet } from "lucide-react";

const apiBase = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";

export default function WalletComingSoonPage() {
  const [comingSoon, setComingSoon] = useState(true);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function loadStatus() {
      try {
        const response = await fetch(`${apiBase}/api/platform/features`, { cache: "no-store" });
        const data = await response.json();
        if (response.ok && !cancelled) setComingSoon(data.walletComingSoon !== false);
      } catch {
        // Fail closed: if platform settings cannot be reached, keep the page in Coming Soon mode.
      } finally {
        if (!cancelled) setLoaded(true);
      }
    }
    loadStatus();
    return () => { cancelled = true; };
  }, []);

  return (
    <main className="kp-dashboard" style={{ minHeight: "100vh", display: "grid", placeItems: "center", padding: 24 }}>
      <section style={{ width: "min(100%, 520px)", textAlign: "center", padding: "42px 28px", borderRadius: 24, background: "var(--panel, #fff)", color: "var(--text, #172033)", border: "1px solid var(--line, #e5e9f2)", boxShadow: "0 18px 50px rgba(20, 35, 70, 0.08)" }}>
        <span style={{ width: 66, height: 66, margin: "0 auto 20px", display: "grid", placeItems: "center", borderRadius: 20, background: "rgba(35, 105, 245, 0.12)", color: "#2874f0" }}>
          {comingSoon ? <Clock3 size={30} /> : <Wallet size={30} />}
        </span>
        <p style={{ margin: "0 0 10px", color: "#2874f0", fontSize: 12, fontWeight: 800, letterSpacing: "0.14em" }}>KIZZPAY WALLET</p>
        <h1 style={{ margin: "0 0 12px", fontSize: 30, fontWeight: 800, color: "var(--text, #172033)" }}>
          {loaded && !comingSoon ? "Wallet temporarily unavailable" : "Coming Soon"}
        </h1>
        <p style={{ margin: "0 auto 26px", maxWidth: 390, color: "var(--muted, #667085)", fontSize: 15, lineHeight: 1.7 }}>
          {loaded && !comingSoon
            ? "The standalone Wallet area is currently turned off. Your account balance and wallet actions remain on the main dashboard."
            : "We're preparing this section. Your balance, Fund Wallet and other account actions remain on your main dashboard."}
        </p>
        <Link href="/dashboard" style={{ display: "inline-flex", alignItems: "center", gap: 8, padding: "11px 17px", borderRadius: 12, background: "#246df2", color: "#fff", fontWeight: 750, textDecoration: "none" }}>
          <ArrowLeft size={16} /> Back to dashboard
        </Link>
      </section>
    </main>
  );
}

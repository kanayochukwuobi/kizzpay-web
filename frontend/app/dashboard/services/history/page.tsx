"use client";

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, Clock3 } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";

export default function ServiceHistoryPage() {
  const { user, loading } = useAuth();
  const searchParams = useSearchParams();
  const service = searchParams.get("service") || "all";
  const serviceNames: Record<string, string> = { games: "Games", gift_cards: "Gift Cards", foreign_numbers: "Foreign Numbers", cable_tv: "Cable TV", electricity: "Electricity" };
  const title = serviceNames[service] || "All Services";
  const [theme, setTheme] = useState<"light" | "dark">("light");

  useEffect(() => {
    const sync = () => setTheme(localStorage.getItem("kizzpay-dashboard-theme") === "dark" ? "dark" : "light");
    sync();
    window.addEventListener("storage", sync);
    window.addEventListener("kizzpay-theme-change", sync);
    return () => {
      window.removeEventListener("storage", sync);
      window.removeEventListener("kizzpay-theme-change", sync);
    };
  }, []);

  if (loading || !user) return <main className="kp-service-history-page" data-theme={theme}>Loading history...</main>;

  return (
    <main className="kp-service-history-page" data-theme={theme}>
      <header>
        <Link href="/dashboard/services" aria-label="Back to services"><ArrowLeft size={19} /></Link>
        <h1>{title} History</h1>
      </header>
      <section>
        <span><Clock3 size={23} /></span>
        <h2>Transactions will appear here</h2>
        <p>Your {title.toLowerCase()} transactions will appear here once transaction recording is connected.</p>
      </section>
    </main>
  );
}

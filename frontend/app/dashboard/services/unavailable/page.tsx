"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Clock3, Headphones } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import "./unavailable.css";

export default function UnavailableServicePage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [serviceName, setServiceName] = useState("This service");
  const [status, setStatus] = useState("coming_soon");

  useEffect(() => {
    if (!loading && !user) router.replace("/login");
  }, [loading, user, router]);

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
    const params = new URLSearchParams(window.location.search);
    setServiceName(params.get("name") || "This service");
    setStatus(params.get("status") || "coming_soon");
  }, []);

  if (loading || !user) return <main data-theme={theme} className="kp-unavailable-page">Loading...</main>;

  const comingSoon = status === "coming_soon";
  return (
    <main data-theme={theme} className="kp-unavailable-page">
      <header className="kp-unavailable-header">
        <Link href="/dashboard/services" aria-label="Back to services"><ArrowLeft size={20} /></Link>
        <span>KizzPay Services</span>
      </header>
      <section className="kp-unavailable-card">
        <span className="kp-unavailable-icon">{comingSoon ? <Clock3 size={30} /> : <Headphones size={30} />}</span>
        <span className="kp-unavailable-eyebrow">{comingSoon ? "COMING SOON" : "SERVICE UPDATE"}</span>
        <h1>{comingSoon ? `${serviceName} is coming soon` : `${serviceName} is currently unavailable`}</h1>
        <p>{comingSoon ? "We're working to make this service available on KizzPay. Please check back soon." : "This service isn't available at the moment. Please try again later."}</p>
        <Link href="/dashboard/services" className="kp-unavailable-primary">Explore other services</Link>
        <Link href="/dashboard" className="kp-unavailable-secondary">Return to dashboard</Link>
      </section>
      <footer>Need assistance? <span>KizzPay Support</span></footer>
    </main>
  );
}

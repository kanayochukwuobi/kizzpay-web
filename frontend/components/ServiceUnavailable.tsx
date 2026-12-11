"use client";

import Link from "next/link";
import { ArrowLeft, Clock3, Headphones } from "lucide-react";
import "./ServiceUnavailable.css";

type ServiceUnavailableProps = {
  serviceName: string;
  status: string;
  theme: "light" | "dark";
};

export default function ServiceUnavailable({ serviceName, status, theme }: ServiceUnavailableProps) {
  const comingSoon = status === "coming_soon";

  return (
    <main data-theme={theme} className="kp-unavailable-page">
      <header className="kp-unavailable-header">
        <Link href="/dashboard/services" aria-label="Back to services"><ArrowLeft size={20} /></Link>
        <span>KizzPay Services</span>
      </header>
      <section className="kp-unavailable-card">
        <span className="kp-unavailable-icon">
          {comingSoon ? <Clock3 size={30} /> : <Headphones size={30} />}
        </span>
        <span className="kp-unavailable-eyebrow">{comingSoon ? "COMING SOON" : "SERVICE UPDATE"}</span>
        <h1>{comingSoon ? `${serviceName} is coming soon` : `${serviceName} is currently unavailable`}</h1>
        <p>
          {comingSoon
            ? "We're working to make this service available on KizzPay. Please check back soon."
            : "This service isn't available at the moment. Please try again later."}
        </p>
        <Link href="/dashboard/services" className="kp-unavailable-primary">Explore other services</Link>
        <Link href="/dashboard" className="kp-unavailable-secondary">Return to dashboard</Link>
      </section>
      <footer>Need assistance? <span>KizzPay Support</span></footer>
    </main>
  );
}

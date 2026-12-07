"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "@/components/AuthProvider";
import {
  ArrowLeft, RadioTower, Smartphone, ReceiptText, Wallet,
  LayoutDashboard, Grid2X2, History, Settings, LockKeyhole, Check
} from "lucide-react";
import "./airtime.css";

const networks = [
  { id: "mtn", name: "MTN", mark: "MTN", className: "mtn" },
  { id: "airtel", name: "Airtel", mark: "airtel", className: "airtel" },
  { id: "glo", name: "Glo", mark: "glo", className: "glo" },
  { id: "9mobile", name: "9mobile", mark: "9", className: "nine" },
];

const quickAmounts = [100, 200, 500, 1000];

export default function AirtimeRechargePage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [network, setNetwork] = useState("mtn");
  const [phone, setPhone] = useState("");
  const [amount, setAmount] = useState("");
  useEffect(() => {
    if (!loading && !user) router.replace("/login");
  }, [loading, user, router]);

  const formattedAmount = useMemo(() => {
    const value = Number(amount);
    return amount && Number.isFinite(value) ? `₦${value.toLocaleString("en-NG")}` : "";
  }, [amount]);

  if (loading || !user) {
    return <main className="kp-airtime-page kp-airtime-loading">Loading Airtime Recharge...</main>;
  }

  return (
    <main className="kp-airtime-page">
      <header className="kp-airtime-header">
        <Link href="/dashboard" aria-label="Back to dashboard"><ArrowLeft size={21} /></Link>
        <strong>Airtime</strong>
        <span />
      </header>

      <div className="kp-airtime-content">
        <section className="kp-airtime-hero">
          <div className="kp-airtime-hero-copy">
            <span className="kp-airtime-eyebrow">STAY CONNECTED</span>
            <h1>Airtime<br />Recharge</h1>
            <p>Buy airtime instantly for all major networks.</p>
          </div>
          <div className="kp-airtime-hero-art" aria-hidden="true">
            <span className="kp-airtime-orbit" />
            <Smartphone size={106} strokeWidth={1.7} />
          </div>
        </section>

        <section className="kp-airtime-card kp-airtime-network-card">
          <div className="kp-airtime-section-heading">
            <span className="kp-airtime-section-icon"><RadioTower size={27} /></span>
            <div><h2>Select Network</h2><p>Auto-detect works when you type number</p></div>
          </div>
          <div className="kp-airtime-networks" role="group" aria-label="Select mobile network">
            {networks.map((item) => (
              <button
                type="button"
                key={item.id}
                className={`kp-airtime-network ${item.className} ${network === item.id ? "selected" : ""}`}
                onClick={() => setNetwork(item.id)}
                aria-pressed={network === item.id}
              >
                <span className="kp-airtime-network-logo">
                  {item.id === "mtn" ? <span className="kp-mtn-mark">MTN</span>
                    : item.id === "airtel" ? <span className="kp-airtel-mark">a<span>irtel</span></span>
                    : item.id === "glo" ? <span className="kp-glo-mark">glo</span>
                    : <span className="kp-nine-mark">9<small>mobile</small></span>}
                </span>
                <b>{item.name}</b>
                {network === item.id && <span className="kp-airtime-check"><Check size={15} /></span>}
              </button>
            ))}
          </div>
        </section>

        <section className="kp-airtime-card kp-airtime-details-card">
          <div className="kp-airtime-section-heading">
            <span className="kp-airtime-section-icon"><ReceiptText size={27} /></span>
            <div><h2>Recharge Details</h2><p>Enter recipient and amount</p></div>
          </div>

          <label className="kp-airtime-field">
            <span className="kp-airtime-field-icon"><Smartphone size={25} /></span>
            <input
              type="tel"
              inputMode="numeric"
              autoComplete="tel"
              placeholder="Phone Number"
              value={phone}
              onChange={(event) => setPhone(event.target.value.replace(/[^0-9+]/g, "").slice(0, 14))}
              aria-label="Phone Number"
            />
          </label>

          <label className="kp-airtime-field">
            <span className="kp-airtime-field-icon"><Wallet size={25} /></span>
            <input
              type="number"
              inputMode="numeric"
              min="50"
              placeholder="Amount"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
              aria-label="Amount"
            />
          </label>

          <div className="kp-airtime-amounts" aria-label="Suggested amounts">
            {quickAmounts.map((value) => (
              <button
                type="button"
                key={value}
                className={Number(amount) === value ? "selected" : ""}
                onClick={() => setAmount(String(value))}
              >₦{value}</button>
            ))}
          </div>
          {formattedAmount && <p className="kp-airtime-amount-preview">Selected amount: <strong>{formattedAmount}</strong></p>}
        </section>

        <button className="kp-airtime-buy" type="button" disabled>
          <LockKeyhole size={20} fill="currentColor" />
          <span>Buy Airtime</span>
        </button>
        <p className="kp-airtime-coming-soon">Airtime purchases will be enabled when the payment provider is connected.</p>
      </div>

      <nav className="kp-airtime-bottom-nav" aria-label="Main navigation">
        <Link href="/dashboard"><LayoutDashboard size={20} /><span>Home</span></Link>
        <Link href="/dashboard#wallet"><Wallet size={20} /><span>Wallet</span></Link>
        <Link href="/dashboard/services" className="active" aria-current="page"><Grid2X2 size={20} /><span>Services</span></Link>
        <Link href="/dashboard#activity"><History size={20} /><span>History</span></Link>
        <Link href="/dashboard#settings"><Settings size={20} /><span>Settings</span></Link>
      </nav>
    </main>
  );
}

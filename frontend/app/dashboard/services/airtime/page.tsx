"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "@/components/AuthProvider";
import {
  ArrowLeft, ArrowRight, RadioTower, Smartphone, ReceiptText, Wallet, LockKeyhole, Check, Clock3
} from "lucide-react";
import "./airtime.css";

type Network = { id: string; name: string; code: string; logoUrl?: string; prefixes: string[]; status: "active" | "coming_soon"; active: boolean; sortOrder: number };
type Promotion = { id: string; label: string; title: string; description: string; imageUrl: string; action: string; linkUrl: string; placement?: string; order: number };

const quickAmounts = [100, 200, 500, 1000];

function NetworkLogo({ network }: { network: Network }) {
  const key = (network.code + " " + network.name).toLowerCase();
  const brand = key.includes("mtn") ? "mtn" : key.includes("airtel") ? "airtel" : key.includes("glo") ? "glo" : key.includes("9mobile") || key.includes("nine") ? "nine" : "generic";
  const labels: Record<string, string> = { mtn: "MTN", airtel: "airtel", glo: "Glo", nine: "9mobile" };
  return <span className={`kp-airtime-network-logo kp-airtime-brand-${brand}`} aria-label={network.name}>
    {network.logoUrl ? <img src={network.logoUrl} alt="" /> : <span className="kp-airtime-brand-wordmark">{labels[brand] || network.code || network.name.slice(0, 3).toUpperCase()}</span>}
  </span>;
}

export default function AirtimeRechargePage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [serviceReady, setServiceReady] = useState<boolean | null>(null);
  const [networks, setNetworks] = useState<Network[]>([]);
  const [promotions, setPromotions] = useState<Promotion[]>([]);
  const [network, setNetwork] = useState("");
  const [phone, setPhone] = useState("");
  const [amount, setAmount] = useState("");
  useEffect(() => {
    if (!loading && !user) router.replace("/login");
  }, [loading, user, router]);

  useEffect(() => {
    let cancelled = false;
    const api = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
    async function loadPageData() {
      try {
        const [servicesRes, networksRes, promosRes] = await Promise.all([
          fetch(`${api}/api/services`, { cache: "no-store" }),
          fetch(`${api}/api/airtime-networks`, { cache: "no-store" }),
          fetch(`${api}/api/promotions?placement=airtime`, { cache: "no-store" }),
        ]);
        if (!servicesRes.ok) throw new Error("Could not verify service availability");
        const servicesData = await servicesRes.json();
        const airtime = (servicesData.services || []).find((item: { name: string; status: string }) => item.name.toLowerCase() === "airtime");
        if (cancelled) return;
        setServiceReady(airtime?.status === "active");
        if (networksRes.ok) {
          const data = await networksRes.json();
          const list = Array.isArray(data.networks) ? data.networks : [];
          setNetworks(list);
          setNetwork(list.find((item: Network) => item.status === "active")?.id || "");
        }
        if (promosRes.ok) {
          const data = await promosRes.json();
          setPromotions(Array.isArray(data.promotions) ? data.promotions : []);
        }
      } catch (error) {
        console.error("Airtime setup could not be loaded:", error);
        if (!cancelled) setServiceReady(false);
      }
    }
    loadPageData();
    return () => { cancelled = true; };
  }, []);

  function handlePhoneChange(value: string) {
    const cleaned = value.replace(/\D/g, "").slice(0, 11);
    if (cleaned.length && !cleaned.startsWith("0")) {
      setPhone("");
      setNetwork("");
      return;
    }
    setPhone(cleaned);
    const localNumber = cleaned;
    if (!localNumber.startsWith("0") || localNumber.length < 4) { setNetwork(""); return; }
    const detected = networks.filter((item) => item.prefixes?.length)
      .flatMap((item) => item.prefixes.map((prefix) => ({ item, prefix: prefix.replace(/[^0-9]/g, "") })))
      .filter(({ prefix }) => localNumber.startsWith(prefix))
      .sort((a, b) => b.prefix.length - a.prefix.length)[0]?.item;
    setNetwork(detected?.id || "");
  }

  const selectedNetwork = networks.find((item) => item.id === network);
  const formattedAmount = useMemo(() => {
    const value = Number(amount);
    return amount && Number.isFinite(value) ? `₦${value.toLocaleString("en-NG")}` : "";
  }, [amount]);

  if (loading || !user || serviceReady === null) return <main className="kp-airtime-page kp-airtime-loading">Checking Airtime availability...</main>;
  if (!serviceReady) return <main className="kp-airtime-page kp-airtime-unavailable"><section><h1>Airtime is coming soon</h1><p>This service has not been enabled by the KizzPay administrator yet.</p><Link href="/dashboard/services">Back to services</Link></section></main>;

  return (
    <main className="kp-airtime-page">
      <header className="kp-airtime-header">
        <Link href="/dashboard" aria-label="Back to dashboard"><ArrowLeft size={21} /></Link>
        <strong>Airtime</strong>
        <Link className="kp-airtime-history-link" href="/dashboard/services/airtime/history"><Clock3 size={15} /> History</Link>
      </header>

      <div className="kp-airtime-content">
        {promotions[0] && <section className="kp-airtime-promo" style={promotions[0].imageUrl ? { backgroundImage: `linear-gradient(90deg,rgba(5,20,60,.88),rgba(5,30,80,.32)),url("${promotions[0].imageUrl}")` } : undefined}><span>{promotions[0].label}</span><strong>{promotions[0].title}</strong><p>{promotions[0].description}</p>{promotions[0].linkUrl && <a className="kp-airtime-promo-action" href={promotions[0].linkUrl}>{promotions[0].action || "Explore offer"} <ArrowRight size={13} /></a>}</section>}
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
            <div><h2>Select Network</h2><p>We detect the network from the phone prefix</p></div>
          </div>
          <div className="kp-airtime-networks" role="group" aria-label="Select mobile network">
            {networks.length === 0 ? <p className="kp-airtime-no-networks">No networks have been enabled by the administrator yet.</p> : networks.map((item) => (
              <button
                type="button"
                key={item.id}
                className={`kp-airtime-network ${network === item.id ? "selected" : ""} ${item.status === "coming_soon" ? "coming-soon" : ""}`}
                onClick={() => item.status === "active" && setNetwork(item.id)}
                disabled={item.status !== "active"}
                aria-pressed={network === item.id}
              >
                <NetworkLogo network={item} />
                <b>{item.name}</b>
                {item.status === "coming_soon" && <small className="kp-airtime-network-status">Coming soon</small>}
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
              autoComplete="tel-national"
              maxLength={11}
              pattern="0[0-9]{10}"
              placeholder="08012345678"
              value={phone}
              onChange={(event) => handlePhoneChange(event.target.value)}
              aria-label="Phone Number"
              aria-describedby="kp-airtime-phone-hint"
            />
          </label>

          <p className="kp-airtime-phone-hint" id="kp-airtime-phone-hint">Enter an 11-digit Nigerian number starting with 0.</p>
          {selectedNetwork && <p className="kp-airtime-detected-network">{selectedNetwork.status === "coming_soon" ? `${selectedNetwork.name} is coming soon.` : `Network identified from this number’s original prefix. If you have switched providers and kept this number, choose your current network above.`}</p>}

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

    </main>
  );
}

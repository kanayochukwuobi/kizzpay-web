"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "@/components/AuthProvider";
import {
  ArrowLeft, ArrowRight, ChevronLeft, ChevronRight, RadioTower, Smartphone, ReceiptText, Wallet, LockKeyhole, Check
} from "lucide-react";
import "./airtime.css";
import ServiceUnavailable from "../_components/ServiceUnavailable";

type Network = { id: string; name: string; code: string; logoUrl?: string; prefixes: string[]; status: "active" | "coming_soon" | "disabled"; active: boolean; sortOrder: number };
type Promotion = { id: string; label: string; title: string; description: string; imageUrl: string; action: string; linkUrl: string; placement?: string; order: number };

const quickAmounts = [100, 200, 500, 1000];
const MIN_AIRTIME_AMOUNT = 50;
const MAX_AIRTIME_AMOUNT = 100_000_000;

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
  const [serviceStatus, setServiceStatus] = useState("coming_soon");
  const [theme, setTheme] = useState<"light" | "dark">("light");

  useEffect(() => {
    const syncTheme = () => {
      const saved = localStorage.getItem("kizzpay-dashboard-theme");
      setTheme(saved === "dark" ? "dark" : "light");
    };
    syncTheme();
    window.addEventListener("storage", syncTheme);
    window.addEventListener("kizzpay-theme-change", syncTheme);
    return () => {
      window.removeEventListener("storage", syncTheme);
      window.removeEventListener("kizzpay-theme-change", syncTheme);
    };
  }, []);
  const [networks, setNetworks] = useState<Network[]>([]);
  const [promotions, setPromotions] = useState<Promotion[]>([]);
  const [activePromotion, setActivePromotion] = useState(0);
  const promoTouchStart = useRef<number | null>(null);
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
        setServiceStatus(airtime?.status || "disabled");
        setServiceReady(airtime?.status === "active");
        if (networksRes.ok) {
          const data = await networksRes.json();
          const list = Array.isArray(data.networks) ? data.networks : [];
          setNetworks(list);
          setNetwork(list.find((item: Network) => item.status === "active")?.id || "");
        }
        if (promosRes.ok) {
          const data = await promosRes.json();
          const items = Array.isArray(data.promotions) ? data.promotions : [];
          setPromotions(items.sort((a: Promotion, b: Promotion) => Number(a.order || 0) - Number(b.order || 0)));
          setActivePromotion(0);
        }
      } catch (error) {
        console.error("Airtime setup could not be loaded:", error);
        if (!cancelled) setServiceReady(false);
      }
    }
    loadPageData();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (promotions.length < 2) return;
    const timer = window.setInterval(() => setActivePromotion((current) => (current + 1) % promotions.length), 5000);
    return () => window.clearInterval(timer);
  }, [promotions.length]);

  function changePromotion(direction: number) {
    if (promotions.length < 2) return;
    setActivePromotion((current) => (current + direction + promotions.length) % promotions.length);
  }

  function handlePromoTouchStart(event: React.TouchEvent<HTMLElement>) {
    promoTouchStart.current = event.touches[0]?.clientX ?? null;
  }

  function handlePromoTouchEnd(event: React.TouchEvent<HTMLElement>) {
    if (promoTouchStart.current === null) return;
    const delta = (event.changedTouches[0]?.clientX ?? promoTouchStart.current) - promoTouchStart.current;
    promoTouchStart.current = null;
    if (Math.abs(delta) > 40) changePromotion(delta < 0 ? 1 : -1);
  }

  function handleAmountChange(value: string) {
    const digits = value.replace(/\D/g, "").replace(/^0+(?=\d)/, "");
    if (!digits || Number(digits) === 0) {
      setAmount("");
      return;
    }
    const numericValue = Number(digits);
    setAmount(String(Math.min(numericValue, MAX_AIRTIME_AMOUNT)));
  }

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
  const currentPromotion = promotions[activePromotion] ?? null;
  const phoneHas11Digits = /^\d{11}$/.test(phone);
  const phoneIsValid = /^0(?:70|80|81|90|91)\d{8}$/.test(phone);
  const formattedAmount = useMemo(() => {
    const value = Number(amount);
    return amount && Number.isFinite(value) ? `₦${value.toLocaleString("en-NG")}` : "";
  }, [amount]);
  const amountIsBelowMinimum = Boolean(amount) && Number(amount) < MIN_AIRTIME_AMOUNT;

  if (loading || !user || serviceReady === null) return <main data-theme={theme} className="kp-airtime-page kp-airtime-loading">Checking Airtime availability...</main>;
  if (!serviceReady) return <ServiceUnavailable serviceName="Airtime" status={serviceStatus} theme={theme} />;

  return (
    <main data-theme={theme} className="kp-airtime-page">
      <header className="kp-airtime-header">
        <Link href="/dashboard" aria-label="Back to dashboard"><ArrowLeft size={21} /></Link>
        <strong>Airtime</strong>
        <Link className="kp-airtime-history-link" href="/dashboard/services/airtime/history">History</Link>
      </header>

      <div className="kp-airtime-content">
        {currentPromotion && <section
          className="kp-airtime-promo"
          aria-label="Airtime promotions"
          onTouchStart={handlePromoTouchStart}
          onTouchEnd={handlePromoTouchEnd}
          style={currentPromotion.imageUrl ? { backgroundImage: `linear-gradient(90deg,rgba(5,20,60,.88),rgba(5,30,80,.32)),url("${currentPromotion.imageUrl}")` } : undefined}
        >
          <div className="kp-airtime-promo-copy">
            <span>{currentPromotion.label}</span>
            <strong>{currentPromotion.title}</strong>
            {currentPromotion.description && <p>{currentPromotion.description}</p>}
            {currentPromotion.linkUrl && <a className="kp-airtime-promo-action" href={currentPromotion.linkUrl}>{currentPromotion.action || "Explore offer"} <ArrowRight size={13} /></a>}
          </div>
          {promotions.length > 1 && <div className="kp-airtime-promo-controls">
            <button type="button" aria-label="Previous promotion" onClick={() => changePromotion(-1)}><ChevronLeft size={15} /></button>
            <div className="kp-airtime-promo-dots">{promotions.map((item, index) => <button key={item.id || index} type="button" className={index === activePromotion ? "active" : ""} aria-label={`Show promotion ${index + 1}`} aria-current={index === activePromotion ? "true" : undefined} onClick={() => setActivePromotion(index)} />)}</div>
            <button type="button" aria-label="Next promotion" onClick={() => changePromotion(1)}><ChevronRight size={15} /></button>
          </div>}
        </section>}
        <section className="kp-airtime-hero">
          <div className="kp-airtime-hero-copy">
            <span className="kp-airtime-eyebrow">PAYMENTS &amp; CONNECTIVITY</span>
            <h1>Airtime recharge</h1>
            <p>Top up a mobile line in a few simple steps.</p>
          </div>
          <div className="kp-airtime-hero-art" aria-hidden="true">
            <span className="kp-airtime-orbit" />
            <Smartphone size={82} strokeWidth={1.5} />
          </div>
        </section>
        <div className="kp-airtime-page-intro"><div><span>QUICK &amp; SIMPLE</span><h2>Recharge a phone</h2><p>Select a network, enter the recipient’s number and choose an amount.</p></div><Link href="/dashboard/services">Browse services <ArrowRight size={15}/></Link></div>
        <section className="kp-airtime-hero kp-airtime-hero-original" aria-hidden="true" hidden>

        <div className="kp-airtime-workspace">
          <div className="kp-airtime-primary">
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
                            className={`kp-airtime-network ${network === item.id ? "selected" : ""} ${item.status === "coming_soon" ? "coming-soon" : ""} ${item.status === "disabled" ? "disabled" : ""}`}
                            onClick={() => item.status === "active" && setNetwork(item.id)}
                            disabled={item.status !== "active"}
                            aria-pressed={network === item.id}
                          >
                            <NetworkLogo network={item} />
                            <b>{item.name}</b>
                            {item.status === "coming_soon" && <small className="kp-airtime-network-status">Coming soon</small>}
                            {item.status === "disabled" && <small className="kp-airtime-network-status">Unavailable</small>}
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
            
                      <p className="kp-airtime-phone-hint" id="kp-airtime-phone-hint">11 digits, starting with 0.</p>
                      {phone.length > 0 && !phoneHas11Digits && <p className="kp-airtime-phone-warning">Enter the complete 11-digit number.</p>}
                      {phoneHas11Digits && !phoneIsValid && <p className="kp-airtime-phone-warning">Enter a valid Nigerian mobile number.</p>}
                      {phoneIsValid && <p className="kp-airtime-phone-warning">Please double-check that the number is correct.</p>}
                      {selectedNetwork && <p className={selectedNetwork.status === "disabled" ? "kp-airtime-detected-network is-unavailable" : "kp-airtime-detected-network"}>{selectedNetwork.name} selected{selectedNetwork.status === "disabled" ? " — this network is currently disabled. Please select another available network." : selectedNetwork.status === "coming_soon" ? " — this network is coming soon." : ""}</p>}
            
                      <label className="kp-airtime-field">
                        <span className="kp-airtime-field-icon"><Wallet size={25} /></span>
                        <input
                          type="text"
                          inputMode="numeric"
                          autoComplete="off"
                          maxLength={12}
                          placeholder="Enter amount"
                          value={amount ? Number(amount).toLocaleString("en-NG") : ""}
                          onChange={(event) => handleAmountChange(event.target.value)}
                          aria-label="Amount in naira"
                          aria-describedby="kp-airtime-amount-hint"
                        />
                      </label>
            
                      <p className="kp-airtime-amount-hint" id="kp-airtime-amount-hint">Minimum ₦50 · Maximum ₦100,000,000</p>
                      {amountIsBelowMinimum && <p className="kp-airtime-phone-warning">Enter at least ₦50.</p>}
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
          </div>
        <aside className="kp-airtime-summary-card" aria-label="Recharge summary">
          <div className="kp-airtime-summary-top">
            <span className="kp-airtime-summary-icon"><ReceiptText size={21} /></span>
            <div><span className="kp-airtime-summary-kicker">ORDER SUMMARY</span><h2>Review recharge</h2></div>
          </div>
          <div className="kp-airtime-summary-line"><span>Network</span><strong>{selectedNetwork?.name || "Not selected"}</strong></div>
          <div className="kp-airtime-summary-line"><span>Phone number</span><strong>{phone || "Not entered"}</strong></div>
          <div className="kp-airtime-summary-line"><span>Amount</span><strong>{formattedAmount || "₦0.00"}</strong></div>
          <div className="kp-airtime-summary-total"><span>Total to pay</span><strong>{formattedAmount || "₦0.00"}</strong></div>
          <button className="kp-airtime-buy" type="button" disabled>
            <LockKeyhole size={18} />
            <span>Buy Airtime</span>
          </button>
          <p className="kp-airtime-coming-soon">Purchases will be available once the payment provider is connected.</p>
          <div className="kp-airtime-secure-note"><LockKeyhole size={15} /><span>Your recharge details stay on this page until payment is enabled.</span></div>
        </aside>
        </div>";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "@/components/AuthProvider";
import {
  ArrowLeft, ArrowRight, ChevronLeft, ChevronRight, RadioTower, Smartphone, ReceiptText, Wallet, LockKeyhole, Check
} from "lucide-react";
import "./airtime.css";
import ServiceUnavailable from "../_components/ServiceUnavailable";

type Network = { id: string; name: string; code: string; logoUrl?: string; prefixes: string[]; status: "active" | "coming_soon" | "disabled"; active: boolean; sortOrder: number };
type Promotion = { id: string; label: string; title: string; description: string; imageUrl: string; action: string; linkUrl: string; placement?: string; order: number };

const quickAmounts = [100, 200, 500, 1000];
const MIN_AIRTIME_AMOUNT = 50;
const MAX_AIRTIME_AMOUNT = 100_000_000;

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
  const [serviceStatus, setServiceStatus] = useState("coming_soon");
  const [theme, setTheme] = useState<"light" | "dark">("light");

  useEffect(() => {
    const syncTheme = () => {
      const saved = localStorage.getItem("kizzpay-dashboard-theme");
      setTheme(saved === "dark" ? "dark" : "light");
    };
    syncTheme();
    window.addEventListener("storage", syncTheme);
    window.addEventListener("kizzpay-theme-change", syncTheme);
    return () => {
      window.removeEventListener("storage", syncTheme);
      window.removeEventListener("kizzpay-theme-change", syncTheme);
    };
  }, []);
  const [networks, setNetworks] = useState<Network[]>([]);
  const [promotions, setPromotions] = useState<Promotion[]>([]);
  const [activePromotion, setActivePromotion] = useState(0);
  const promoTouchStart = useRef<number | null>(null);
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
        setServiceStatus(airtime?.status || "disabled");
        setServiceReady(airtime?.status === "active");
        if (networksRes.ok) {
          const data = await networksRes.json();
          const list = Array.isArray(data.networks) ? data.networks : [];
          setNetworks(list);
          setNetwork(list.find((item: Network) => item.status === "active")?.id || "");
        }
        if (promosRes.ok) {
          const data = await promosRes.json();
          const items = Array.isArray(data.promotions) ? data.promotions : [];
          setPromotions(items.sort((a: Promotion, b: Promotion) => Number(a.order || 0) - Number(b.order || 0)));
          setActivePromotion(0);
        }
      } catch (error) {
        console.error("Airtime setup could not be loaded:", error);
        if (!cancelled) setServiceReady(false);
      }
    }
    loadPageData();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (promotions.length < 2) return;
    const timer = window.setInterval(() => setActivePromotion((current) => (current + 1) % promotions.length), 5000);
    return () => window.clearInterval(timer);
  }, [promotions.length]);

  function changePromotion(direction: number) {
    if (promotions.length < 2) return;
    setActivePromotion((current) => (current + direction + promotions.length) % promotions.length);
  }

  function handlePromoTouchStart(event: React.TouchEvent<HTMLElement>) {
    promoTouchStart.current = event.touches[0]?.clientX ?? null;
  }

  function handlePromoTouchEnd(event: React.TouchEvent<HTMLElement>) {
    if (promoTouchStart.current === null) return;
    const delta = (event.changedTouches[0]?.clientX ?? promoTouchStart.current) - promoTouchStart.current;
    promoTouchStart.current = null;
    if (Math.abs(delta) > 40) changePromotion(delta < 0 ? 1 : -1);
  }

  function handleAmountChange(value: string) {
    const digits = value.replace(/\D/g, "").replace(/^0+(?=\d)/, "");
    if (!digits || Number(digits) === 0) {
      setAmount("");
      return;
    }
    const numericValue = Number(digits);
    setAmount(String(Math.min(numericValue, MAX_AIRTIME_AMOUNT)));
  }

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
  const currentPromotion = promotions[activePromotion] ?? null;
  const phoneHas11Digits = /^\d{11}$/.test(phone);
  const phoneIsValid = /^0(?:70|80|81|90|91)\d{8}$/.test(phone);
  const formattedAmount = useMemo(() => {
    const value = Number(amount);
    return amount && Number.isFinite(value) ? `₦${value.toLocaleString("en-NG")}` : "";
  }, [amount]);
  const amountIsBelowMinimum = Boolean(amount) && Number(amount) < MIN_AIRTIME_AMOUNT;

  if (loading || !user || serviceReady === null) return <main data-theme={theme} className="kp-airtime-page kp-airtime-loading">Checking Airtime availability...</main>;
  if (!serviceReady) return <ServiceUnavailable serviceName="Airtime" status={serviceStatus} theme={theme} />;

  return (
    <main data-theme={theme} className="kp-airtime-page">
      <header className="kp-airtime-header">
        <Link href="/dashboard" aria-label="Back to dashboard"><ArrowLeft size={21} /></Link>
        <strong>Airtime</strong>
        <Link className="kp-airtime-history-link" href="/dashboard/services/airtime/history">History</Link>
      </header>

      <div className="kp-airtime-content">
        {currentPromotion && <section
          className="kp-airtime-promo"
          aria-label="Airtime promotions"
          onTouchStart={handlePromoTouchStart}
          onTouchEnd={handlePromoTouchEnd}
          style={currentPromotion.imageUrl ? { backgroundImage: `linear-gradient(90deg,rgba(5,20,60,.88),rgba(5,30,80,.32)),url("${currentPromotion.imageUrl}")` } : undefined}
        >
          <div className="kp-airtime-promo-copy">
            <span>{currentPromotion.label}</span>
            <strong>{currentPromotion.title}</strong>
            {currentPromotion.description && <p>{currentPromotion.description}</p>}
            {currentPromotion.linkUrl && <a className="kp-airtime-promo-action" href={currentPromotion.linkUrl}>{currentPromotion.action || "Explore offer"} <ArrowRight size={13} /></a>}
          </div>
          {promotions.length > 1 && <div className="kp-airtime-promo-controls">
            <button type="button" aria-label="Previous promotion" onClick={() => changePromotion(-1)}><ChevronLeft size={15} /></button>
            <div className="kp-airtime-promo-dots">{promotions.map((item, index) => <button key={item.id || index} type="button" className={index === activePromotion ? "active" : ""} aria-label={`Show promotion ${index + 1}`} aria-current={index === activePromotion ? "true" : undefined} onClick={() => setActivePromotion(index)} />)}</div>
            <button type="button" aria-label="Next promotion" onClick={() => changePromotion(1)}><ChevronRight size={15} /></button>
          </div>}
        </section>}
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
                className={`kp-airtime-network ${network === item.id ? "selected" : ""} ${item.status === "coming_soon" ? "coming-soon" : ""} ${item.status === "disabled" ? "disabled" : ""}`}
                onClick={() => item.status === "active" && setNetwork(item.id)}
                disabled={item.status !== "active"}
                aria-pressed={network === item.id}
              >
                <NetworkLogo network={item} />
                <b>{item.name}</b>
                {item.status === "coming_soon" && <small className="kp-airtime-network-status">Coming soon</small>}
                {item.status === "disabled" && <small className="kp-airtime-network-status">Unavailable</small>}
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

          <p className="kp-airtime-phone-hint" id="kp-airtime-phone-hint">11 digits, starting with 0.</p>
          {phone.length > 0 && !phoneHas11Digits && <p className="kp-airtime-phone-warning">Enter the complete 11-digit number.</p>}
          {phoneHas11Digits && !phoneIsValid && <p className="kp-airtime-phone-warning">Enter a valid Nigerian mobile number.</p>}
          {phoneIsValid && <p className="kp-airtime-phone-warning">Please double-check that the number is correct.</p>}
          {selectedNetwork && <p className={selectedNetwork.status === "disabled" ? "kp-airtime-detected-network is-unavailable" : "kp-airtime-detected-network"}>{selectedNetwork.name} selected{selectedNetwork.status === "disabled" ? " — this network is currently disabled. Please select another available network." : selectedNetwork.status === "coming_soon" ? " — this network is coming soon." : ""}</p>}

          <label className="kp-airtime-field">
            <span className="kp-airtime-field-icon"><Wallet size={25} /></span>
            <input
              type="text"
              inputMode="numeric"
              autoComplete="off"
              maxLength={12}
              placeholder="Enter amount"
              value={amount ? Number(amount).toLocaleString("en-NG") : ""}
              onChange={(event) => handleAmountChange(event.target.value)}
              aria-label="Amount in naira"
              aria-describedby="kp-airtime-amount-hint"
            />
          </label>

          <p className="kp-airtime-amount-hint" id="kp-airtime-amount-hint">Minimum ₦50 · Maximum ₦100,000,000</p>
          {amountIsBelowMinimum && <p className="kp-airtime-phone-warning">Enter at least ₦50.</p>}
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

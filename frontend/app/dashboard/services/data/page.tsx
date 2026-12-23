"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "@/components/AuthProvider";
import { ArrowLeft, Check, ChevronRight, Database, RadioTower, Smartphone, Wifi } from "lucide-react";
import "./data.css";
import ServiceUnavailable from "../_components/ServiceUnavailable";

type Network = { id: string; name: string; code: string; logoUrl?: string; prefixes: string[]; status: "active" | "coming_soon" | "disabled"; sortOrder: number };
type DataPlan = { id: string; networkId: string; networkCode: string; networkName: string; name: string; dataAmount: string; validity: string; price: number; category: string; categoryLabel: string; description: string; featured: boolean; sortOrder: number };
type PlanCategory = { id: string; label: string; sortOrder: number; activePlanCount?: number };

function formatNaira(value: number) {
  return `₦${Number(value || 0).toLocaleString("en-NG")}`;
}

async function getApiError(response: Response, fallback: string) {
  const body = await response.json().catch(() => null);
  return typeof body?.error === "string" && body.error.trim() ? body.error : fallback;
}

function NetworkLogo({ network }: { network: Network }) {
  const code = (network.code + " " + network.name).toLowerCase();
  const brand = code.includes("mtn") ? "mtn" : code.includes("airtel") ? "airtel" : code.includes("glo") ? "glo" : code.includes("9mobile") ? "nine" : "generic";
  const label = brand === "nine" ? "9mobile" : brand === "generic" ? network.code || network.name.slice(0, 3) : brand.toUpperCase();
  return <span className={`kp-data-network-logo kp-data-brand-${brand}`}>
    {network.logoUrl ? <img src={network.logoUrl} alt="" /> : <b>{label}</b>}
  </span>;
}

export default function MobileDataPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [serviceReady, setServiceReady] = useState<boolean | null>(null);
  const [serviceStatus, setServiceStatus] = useState("coming_soon");
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [networks, setNetworks] = useState<Network[]>([]);
  const [plans, setPlans] = useState<DataPlan[]>([]);
  const [networkId, setNetworkId] = useState("");
  const [phone, setPhone] = useState("");
  const [category, setCategory] = useState("");
  const [categories, setCategories] = useState<PlanCategory[]>([]);
  const [selectedPlan, setSelectedPlan] = useState("");
  const [loadingCategories, setLoadingCategories] = useState(false);
  const [loadingPlans, setLoadingPlans] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState("");
  const loadMoreController = useRef<AbortController | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [planError, setPlanError] = useState("");

  const api = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";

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

  useEffect(() => {
    let cancelled = false;
    async function loadSetup() {
      try {
        const [servicesRes, networksRes] = await Promise.all([
          fetch(`${api}/api/services/status?name=Mobile%20Data`, { cache: "no-store" }),
          fetch(`${api}/api/airtime-networks/page`, { cache: "no-store" }),
        ]);
        if (!servicesRes.ok) throw new Error("Could not verify Mobile Data availability.");
        const servicesData = await servicesRes.json();
        const service = servicesData.service as { name: string; status: string } | null;
        if (cancelled) return;
        setServiceStatus(service?.status || "disabled");
        setServiceReady(service?.status === "active");
        if (!networksRes.ok) throw new Error("Could not load the network catalogue.");
        const networkData = await networksRes.json();
        if (networkData.hasMore === true) throw new Error("The network catalogue exceeds its safe page limit. Contact an administrator.");
        const list: Network[] = Array.isArray(networkData.networks) ? networkData.networks : [];
        setNetworks(list);
        setNetworkId(list.find((item) => item.status === "active")?.id || "");
      } catch (error) {
        console.error("Mobile Data setup could not be loaded:", error);
        if (!cancelled) setServiceReady(false);
      }
    }
    loadSetup();
    return () => { cancelled = true; };
  }, [api]);

  const selectedNetwork = networks.find((item) => item.id === networkId);
  const phoneHas11Digits = /^\d{11}$/.test(phone);
  const phoneIsValid = /^0(?:70|80|81|90|91)\d{8}$/.test(phone);

  function handlePhoneChange(value: string) {
    const cleaned = value.replace(/\D/g, "").slice(0, 11);
    if (cleaned && !cleaned.startsWith("0")) {
      setPhone("");
      setNetworkId("");
      return;
    }
    setPhone(cleaned);
    if (cleaned.length < 4) { setNetworkId(""); return; }
    const detected = networks.flatMap((item) => (item.prefixes || []).map((prefix) => ({ item, prefix: prefix.replace(/[^0-9]/g, "") })))
      .filter(({ prefix }) => prefix && cleaned.startsWith(prefix))
      .sort((a, b) => b.prefix.length - a.prefix.length)[0]?.item;
    setNetworkId(detected?.id || "");
  }

  useEffect(() => {
    let cancelled = false;
    async function loadCategories() {
      setPlans([]);
      setCategories([]);
      setCategory("");
      setSelectedPlan("");
      setNextCursor(null);
      setHasMore(false);
      setPlanError("");
      if (!selectedNetwork || selectedNetwork.status !== "active") return;
      setLoadingCategories(true);
      try {
        const query = new URLSearchParams({ networkId: selectedNetwork.id });
        const response = await fetch(`${api}/api/data-plan-categories?${query.toString()}`, { cache: "no-store" });
        if (!response.ok) throw new Error(await getApiError(response, "We couldn't load data categories for this network. Please try again."));
        const data = await response.json();
        if (!cancelled) {
          const nextCategories: PlanCategory[] = Array.isArray(data.categories) ? data.categories : [];
          setCategories(nextCategories);
          setCategory(nextCategories[0]?.id || "");
        }
      } catch (error) {
        if (!cancelled) setPlanError(error instanceof Error ? error.message : "Unable to load data categories.");
      } finally {
        if (!cancelled) setLoadingCategories(false);
      }
    }
    loadCategories();
    return () => { cancelled = true; };
  }, [api, selectedNetwork?.id, selectedNetwork?.status]);

  useEffect(() => {
    let cancelled = false;
    async function loadFirstPlanPage() {
      setLoadingPlans(false);
      setPlans([]);
      setNextCursor(null);
      setHasMore(false);
      setSelectedPlan("");
      if (!selectedNetwork || selectedNetwork.status !== "active" || !category) return;
      setLoadingPlans(true);
      setPlanError("");
      try {
        const query = new URLSearchParams({ networkId: selectedNetwork.id, category });
        const response = await fetch(`${api}/api/data-plans/page?${query.toString()}`, { cache: "no-store" });
        if (!response.ok) throw new Error(await getApiError(response, "We couldn't load plans for this category. Please try again."));
        const data = await response.json();
        if (!cancelled) {
          setPlans(Array.isArray(data.plans) ? data.plans : []);
          setNextCursor(typeof data.nextCursor === "string" ? data.nextCursor : null);
          setHasMore(data.hasMore === true);
        }
      } catch (error) {
        if (!cancelled) setPlanError(error instanceof Error ? error.message : "Unable to load data plans.");
      } finally {
        if (!cancelled) setLoadingPlans(false);
      }
    }
    loadFirstPlanPage();
    return () => {
      cancelled = true;
      loadMoreController.current?.abort();
      loadMoreController.current = null;
    };
  }, [api, selectedNetwork?.id, selectedNetwork?.status, category]);

  async function loadMorePlans() {
    if (!selectedNetwork || !category || !nextCursor || loadingMore) return;
    const controller = new AbortController();
    loadMoreController.current = controller;
    setLoadingMore(true);
    setLoadMoreError("");
    try {
      const query = new URLSearchParams({ networkId: selectedNetwork.id, category, cursor: nextCursor });
      const response = await fetch(`${api}/api/data-plans/page?${query.toString()}`, {
        cache: "no-store",
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(await getApiError(response, "We couldn't load more plans. Please try again."));
      const data = await response.json();
      if (controller.signal.aborted) return;
      const nextPage: DataPlan[] = Array.isArray(data.plans) ? data.plans : [];
      setPlans((current) => {
        const seen = new Set(current.map((plan) => plan.id));
        return [...current, ...nextPage.filter((plan) => !seen.has(plan.id))];
      });
      setNextCursor(typeof data.nextCursor === "string" ? data.nextCursor : null);
      setHasMore(data.hasMore === true);
    } catch (error) {
      if (!controller.signal.aborted) {
        setLoadMoreError(error instanceof Error ? error.message : "Unable to load more plans.");
      }
    } finally {
      if (loadMoreController.current === controller) loadMoreController.current = null;
      setLoadingMore(false);
    }
  }


  const visiblePlans = plans;
  const activePlan = plans.find((plan) => plan.id === selectedPlan);

  if (loading || !user || serviceReady === null) return <main data-theme={theme} className="kp-data-page kp-data-loading">Checking Mobile Data availability...</main>;
  if (!serviceReady) return <ServiceUnavailable serviceName="Mobile Data" status={serviceStatus} theme={theme} />;

  return (
    <main data-theme={theme} className="kp-data-page">
      <header className="kp-data-header">
        <Link href="/dashboard" aria-label="Back to dashboard"><ArrowLeft size={20} /></Link>
        <strong>Mobile Data</strong>
        <Link href="/dashboard/services/data/history" className="kp-data-history-link">History</Link>
      </header>

      <div className="kp-data-content">
        <section className="kp-data-hero">
          <div><span>STAY CONNECTED</span><h1>Mobile Data</h1><p>Choose a plan that fits your browsing needs.</p></div>
          <div className="kp-data-hero-art"><Wifi size={66} strokeWidth={1.5} /><span /></div>
        </section>

        <section className="kp-data-card">
          <div className="kp-data-section-title"><span><RadioTower size={20} /></span><div><h2>Select Network</h2><p>We detect your provider from your number</p></div></div>
          <div className="kp-data-networks">
            {networks.length === 0 ? <p className="kp-data-empty-inline">No mobile networks are configured yet.</p> : networks.map((item) => (
              <button key={item.id} type="button" className={`kp-data-network ${networkId === item.id ? "selected" : ""} ${item.status !== "active" ? "unavailable" : ""}`} disabled={item.status !== "active"} onClick={() => setNetworkId(item.id)} aria-pressed={networkId === item.id}>
                <NetworkLogo network={item} /><b>{item.name}</b>
                {item.status !== "active" && <small>{item.status === "disabled" ? "Unavailable" : "Coming soon"}</small>}
                {networkId === item.id && <i><Check size={12} /></i>}
              </button>
            ))}
          </div>
        </section>

        <section className="kp-data-card">
          <div className="kp-data-section-title"><span><Smartphone size={20} /></span><div><h2>Recipient Number</h2><p>Enter the Nigerian mobile number</p></div></div>
          <label className="kp-data-phone-field"><Smartphone size={19} /><input type="tel" inputMode="numeric" autoComplete="tel-national" maxLength={11} placeholder="08012345678" value={phone} onChange={(event) => handlePhoneChange(event.target.value)} aria-label="Mobile number" /></label>
          <p className="kp-data-hint">11 digits, starting with 0.</p>
          {phone.length > 0 && !phoneHas11Digits && <p className="kp-data-warning">Enter the complete 11-digit number.</p>}
          {phoneHas11Digits && !phoneIsValid && <p className="kp-data-warning">Enter a valid Nigerian mobile number.</p>}
          {phoneIsValid && <p className="kp-data-hint">Please double-check that the number is correct.</p>}
          {selectedNetwork && <p className={`kp-data-detected ${selectedNetwork.status !== "active" ? "warning" : ""}`}>{selectedNetwork.name} selected{selectedNetwork.status === "disabled" ? " — this network is currently disabled. Select another available network." : selectedNetwork.status === "coming_soon" ? " — this network is coming soon." : ""}</p>}
        </section>

        <section className="kp-data-card kp-data-plans-card">
          <div className="kp-data-section-title"><span><Database size={20} /></span><div><h2>Choose Data Plan</h2><p>Available plans and categories are supplied by KizzPay</p></div></div>
          <div className="kp-data-category-tabs" role="tablist" aria-label="Data plan categories">
            {categories.map((item) => <button key={item.id} type="button" role="tab" aria-selected={category === item.id} className={category === item.id ? "active" : ""} onClick={() => { setCategory(item.id); setSelectedPlan(""); }}>{item.label}</button>)}
          </div>
          {!selectedNetwork ? <div className="kp-data-plan-message">Enter your number to identify your network and see its available plans.</div>
            : selectedNetwork.status !== "active" ? <div className="kp-data-plan-message">Data plans are unavailable for this network right now.</div>
            : loadingCategories || loadingPlans ? <div className="kp-data-plan-message">Loading available plans...</div>
            : planError ? <div className="kp-data-plan-message error">{planError}</div>
            : visiblePlans.length === 0 ? <div className="kp-data-plan-message"><span>No {categories.find((item) => item.id === category)?.label.toLowerCase() || "data"} plans are available for {selectedNetwork.name} yet.</span><small>Plans are managed from the KizzPay admin portal.</small></div>
            : <div className="kp-data-plan-grid">{visiblePlans.map((plan) => <button key={plan.id} type="button" className={`kp-data-plan ${selectedPlan === plan.id ? "selected" : ""}`} onClick={() => setSelectedPlan(plan.id)} aria-pressed={selectedPlan === plan.id}>
                {plan.featured && <span className="kp-data-featured">FEATURED</span>}
                <b>{plan.dataAmount}</b><span>{plan.name}</span><small>{plan.validity}</small><strong>{formatNaira(plan.price)}</strong>
                {selectedPlan === plan.id && <i><Check size={13} /></i>}
              </button>)}</div>}
          {loadMoreError && <p className="kp-data-plan-message error">{loadMoreError}</p>}
          {!loadingCategories && !loadingPlans && !planError && hasMore && (
            <button className="kp-data-load-more" type="button" onClick={loadMorePlans} disabled={loadingMore}>
              {loadingMore ? "Loading more plans..." : loadMoreError ? "Try loading more again" : "Load more plans"}
            </button>
          )}
        </section>

        {activePlan && <section className="kp-data-summary"><div><span>Selected plan</span><b>{activePlan.dataAmount} · {activePlan.validity}</b></div><strong>{formatNaira(activePlan.price)}</strong></section>}
        <button className="kp-data-continue" type="button" disabled={!phoneIsValid || !selectedNetwork || selectedNetwork.status !== "active" || !activePlan}>
          Continue <ChevronRight size={18} />
        </button>
        <p className="kp-data-footer-note">Data purchases will be enabled after secure payment and provider connections are integrated.</p>
      </div>
    </main>
  );
}

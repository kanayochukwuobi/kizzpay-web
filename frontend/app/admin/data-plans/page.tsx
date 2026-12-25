"use client";


import AppLoading from "@/components/AppLoading";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { doc, getDoc } from "firebase/firestore";
import { ArrowLeft, Save, Trash2 } from "lucide-react";
import { db } from "@/lib/firebase";
import { useAuth } from "@/components/AuthProvider";

type Network = { id: string; name: string; code: string };
type PlanStatus = "active" | "disabled";
type Plan = { id: string; name: string; networkId: string; networkCode: string; networkName: string; code?: string; dataAmount: string; validity: string; price: number; category: string; categoryLabel?: string; categoryOrder: number; description: string; featured: boolean; sortOrder: number; status: PlanStatus };
type PlanForm = Omit<Plan, "id"> & { categoryLabel: string };
const blank: PlanForm = { name: "", networkId: "", networkCode: "", networkName: "", dataAmount: "", validity: "", price: 0, category: "", categoryOrder: 0, categoryLabel: "", description: "", featured: false, sortOrder: 0, status: "active" };

function categoryKey(value: string) {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
}

function categoryName(value: string) {
  return value.replace(/[_-]+/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export default function AdminDataPlansPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [authorized, setAuthorized] = useState(false);
  const [checking, setChecking] = useState(true);
  const [networks, setNetworks] = useState<Network[]>([]);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMorePlans, setHasMorePlans] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [form, setForm] = useState<PlanForm>(blank);
  const [editing, setEditing] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);

  const adminPlanRequest = useCallback(async (path: string, method: string, body?: unknown) => {
    if (!user) throw new Error("Your administrator session has expired. Sign in again.");
    const token = await user.getIdToken();
    const baseUrl = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
    const response = await fetch(baseUrl + "/api/admin/data-plans" + path, {
      method,
      headers: { Authorization: "Bearer " + token, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      cache: "no-store",
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || "The data plan request could not be completed.");
    return result;
  }, [user]);

  const adminNetworkRequest = useCallback(async () => {
    if (!user) throw new Error("Your administrator session has expired. Sign in again.");
    const token = await user.getIdToken();
    const baseUrl = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
    const response = await fetch(baseUrl + "/api/admin/airtime-networks/page", {
      headers: { Authorization: "Bearer " + token }, cache: "no-store",
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || "Airtime networks could not be loaded.");
    return result;
  }, [user]);

  const load = useCallback(async () => {
    const [networkPage, planPage] = await Promise.all([
      adminNetworkRequest(),
      adminPlanRequest("/", "GET"),
    ]);
    setNetworks((Array.isArray(networkPage.networks) ? networkPage.networks as Network[] : []).sort((a,b)=>a.name.localeCompare(b.name)));
    setPlans(Array.isArray(planPage.plans) ? planPage.plans as Plan[] : []);
    setNextCursor(typeof planPage.nextCursor === "string" ? planPage.nextCursor : null);
    setHasMorePlans(planPage.hasMore === true);
  }, [adminPlanRequest, adminNetworkRequest]);

  const loadMorePlans = useCallback(async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await adminPlanRequest("/?cursor=" + encodeURIComponent(nextCursor), "GET");
      const incoming = Array.isArray(page.plans) ? page.plans as Plan[] : [];
      setPlans((current) => {
        const known = new Set(current.map((plan) => plan.id));
        return [...current, ...incoming.filter((plan) => !known.has(plan.id))];
      });
      setNextCursor(typeof page.nextCursor === "string" ? page.nextCursor : null);
      setHasMorePlans(page.hasMore === true);
      setNotice("");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not load more data plans.");
    } finally {
      setLoadingMore(false);
    }
  }, [adminPlanRequest, nextCursor, loadingMore]);

  useEffect(() => {
    let alive = true;
    async function verify() {
      if (loading) return;
      if (!user) { router.replace("/admin/login"); return; }
      try {
        const profile = await getDoc(doc(db, "users", user.uid));
        if (!profile.exists() || profile.data().role !== "admin") { router.replace("/admin/login"); return; }
        if (!alive) return;
        setAuthorized(true);
        try { await load(); } catch (error) { console.error(error); if (alive) setNotice("Admin access verified, but the plan list could not be loaded. Check the admin API and catalogue migration readiness."); }
      } catch (error) { console.error(error); if (alive) setNotice("Could not verify administrator access. Check your connection and try again."); }
      finally { if (alive) setChecking(false); }
    }
    verify();
    return () => { alive = false; };
  }, [user, loading, router, load]);

  function chooseNetwork(id: string) {
    const network = networks.find((item) => item.id === id);
    setForm((current) => ({ ...current, networkId: id, networkCode: network?.code || "", networkName: network?.name || "" }));
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form.name.trim() || !form.networkId || !form.dataAmount.trim() || !form.validity.trim() || !form.categoryLabel.trim() || !categoryKey(form.categoryLabel) || form.price <= 0) {
      setNotice("Complete the plan name, network, data size, validity, category and a price greater than zero.");
      return;
    }
    setSaving(true); setNotice("");
    const payload = { ...form, name: form.name.trim(), dataAmount: form.dataAmount.trim(), validity: form.validity.trim(), category: categoryKey(form.categoryLabel), categoryLabel: form.categoryLabel.trim(), description: form.description.trim() };
    try {
      await adminPlanRequest(editing ? "/" + encodeURIComponent(editing) : "/", editing ? "PUT" : "POST", payload);
      setForm(blank); setEditing(null); await load(); setNotice("Data plan saved.");
    } catch (error) { console.error(error); setNotice(error instanceof Error ? error.message : "Could not save this plan."); }
    finally { setSaving(false); }
  }

  function edit(plan: Plan) {
    setEditing(plan.id);
    const { id: _id, code: legacyCode, ...values } = plan;
    const networkCode = values.networkCode || legacyCode || "";
    const matchedNetwork = networks.find((network) =>
      network.id === values.networkId
      || network.code.toUpperCase() === networkCode.toUpperCase()
    );
    setForm({
      ...blank,
      ...values,
      networkId: values.networkId || matchedNetwork?.id || "",
      networkCode,
      networkName: values.networkName || matchedNetwork?.name || "",
      categoryLabel: values.categoryLabel || categoryName(values.category || ""),
    });
    setNotice(matchedNetwork
      ? "Legacy plan loaded. Saving it will attach the current network ID and name."
      : "Legacy plan loaded. Select its current network before saving to complete the migration.");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function remove(plan: Plan) {
    if (!window.confirm(`Delete ${plan.name} for ${plan.networkName}?`)) return;
    try { await adminPlanRequest("/" + encodeURIComponent(plan.id), "DELETE"); await load(); setNotice("Data plan deleted."); }
    catch (error) { console.error(error); setNotice(error instanceof Error ? error.message : "Could not delete this plan."); }
  }

  async function changeStatus(plan: Plan, status: PlanStatus) {
    try { await adminPlanRequest("/" + encodeURIComponent(plan.id) + "/status", "PATCH", { status }); await load(); }
    catch (error) { console.error(error); setNotice(error instanceof Error ? error.message : "Could not update plan status."); }
  }

  if (loading || checking) return <AppLoading message="Verifying secure administrator access..." />;
  if (!authorized) return <main className="kp-admin-loading">{notice || "Unable to verify administrator access."}</main>;

  return <main className="kp-admin-page">
    <header className="kp-admin-topbar"><Link href="/admin"><ArrowLeft size={18}/> Admin overview</Link><span>KizzPay Admin</span></header>
    <div className="kp-admin-content">
      <div className="kp-admin-heading"><div><span>MOBILE DATA CONFIGURATION</span><h1>Data plan management</h1><p>Manage network-specific plans, categories, pricing and availability shown to customers.</p></div></div>
      <section className="kp-admin-panel">
        <div className="kp-admin-panel-heading"><div><h2>{editing ? "Edit data plan" : "Add data plan"}</h2><p>Plans are displayed only for the selected network and active category.</p></div></div>
        <form className="kp-admin-form" onSubmit={save}>
          <label>Plan name<input required value={form.name} onChange={(e)=>setForm({...form,name:e.target.value})} placeholder="e.g. 1GB Monthly"/></label>
          <label>Network<select required value={form.networkId} onChange={(e)=>chooseNetwork(e.target.value)}><option value="">Select provider</option>{networks.map((network)=><option key={network.id} value={network.id}>{network.name}</option>)}</select></label>
          <label>Data size<input required value={form.dataAmount} onChange={(e)=>setForm({...form,dataAmount:e.target.value})} placeholder="e.g. 1GB, 5GB"/></label>
          <label>Validity<input required value={form.validity} onChange={(e)=>setForm({...form,validity:e.target.value})} placeholder="e.g. 30 days, 1 night"/></label>
          <label>Price (₦)<input required type="number" min="1" step="1" value={form.price || ""} onChange={(e)=>setForm({...form,price:Number(e.target.value)})} placeholder="e.g. 500"/></label>
          <label>Plan category<input required value={form.categoryLabel} onChange={(e)=>setForm({...form,categoryLabel:e.target.value})} placeholder="e.g. Three Months, Social, Router, Wi-Fi"/></label>
          <label>Category display order<input type="number" min="0" value={form.categoryOrder} onChange={(e)=>setForm({...form,categoryOrder:Number(e.target.value)})}/></label>
          <label>Plan display order<input type="number" min="0" value={form.sortOrder} onChange={(e)=>setForm({...form,sortOrder:Number(e.target.value)})}/></label>
          <label>Status<select value={form.status} onChange={(e)=>setForm({...form,status:e.target.value as PlanStatus})}><option value="active">Active</option><option value="disabled">Disabled</option></select></label>
          <label className="wide">Description<input value={form.description} onChange={(e)=>setForm({...form,description:e.target.value})} placeholder="Optional plan details"/></label>
          <label className="wide" style={{display:"flex",alignItems:"center",gap:9}}><input type="checkbox" checked={form.featured} onChange={(e)=>setForm({...form,featured:e.target.checked})}/> Feature as a Hot Deal</label>
          <div className="kp-admin-form-actions"><button type="submit" disabled={saving}><Save size={16}/>{saving ? "Saving..." : editing ? "Save changes" : "Add data plan"}</button><button type="button" className="kp-admin-secondary" onClick={()=>{setForm(blank);setEditing(null);}}>Clear</button></div>
        </form>
      </section>
      <section className="kp-admin-panel kp-admin-list-panel">
        <div className="kp-admin-panel-heading"><div><h2>Configured data plans <span>{plans.length}</span></h2><p>Only active plans are visible in the customer Mobile Data page.</p></div></div>
        {notice && <p className="kp-admin-notice" role="status">{notice}</p>}
        {plans.length===0 ? <div className="kp-admin-empty">No data plans have been added yet. Add network plans above to populate the customer page.</div> :
          <div className="kp-admin-service-list">{plans.map((plan)=><article className="kp-admin-service-row" key={plan.id}>
            <div className="kp-admin-service-copy"><b>{plan.networkName} · {plan.dataAmount}</b><span>{plan.name} · ₦{Number(plan.price).toLocaleString("en-NG")} · {plan.validity} · {plan.categoryLabel || categoryName(plan.category)}</span></div>
            <select aria-label={plan.name+" status"} value={plan.status} onChange={(e)=>changeStatus(plan,e.target.value as PlanStatus)}><option value="active">Active</option><option value="disabled">Disabled</option></select>
            <button type="button" className="kp-admin-edit" onClick={()=>edit(plan)}>Edit</button>
            <button type="button" className="kp-admin-edit" onClick={()=>remove(plan)} aria-label={"Delete "+plan.name}><Trash2 size={16}/></button>
          </article>)}</div>}
        {hasMorePlans && <div className="kp-admin-form-actions"><button type="button" onClick={loadMorePlans} disabled={loadingMore}>{loadingMore ? "Loading more..." : "Load more plans"}</button></div>}
      </section>
    </div>
  </main>;
}

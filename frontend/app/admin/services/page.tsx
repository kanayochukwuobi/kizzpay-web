"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { doc, getDoc } from "firebase/firestore";
import { ArrowLeft, Plus, Save, RefreshCw, ShieldCheck, X, Trash2, Package, Smartphone, Wifi, Zap, Tv, Globe, Gift, Users, Gamepad2, GraduationCap, MessageSquareText, Plane, Store, ArrowLeftRight, Phone, RadioTower, ReceiptText, Grid2X2, Layers3 } from "lucide-react";
import { db } from "@/lib/firebase";
import { useAuth } from "@/components/AuthProvider";

const categories = ["Airtime & Data", "Bills & Utilities", "Digital & Fun", "More"];
const iconOptions = ["Smartphone", "Wifi", "Zap", "Tv", "Globe", "ShieldCheck", "Gift", "Users", "Gamepad2", "GraduationCap", "MessageSquareText", "Plane", "Store", "ArrowLeftRight", "Phone", "RadioTower", "ReceiptText", "Grid2X2", "Layers3"];
const starterServices = [
  ["Airtime","Airtime & Data","Smartphone","Mobile recharge and top ups","mobile recharge top up phone"],
  ["Mobile Data","Airtime & Data","Wifi","Mobile data bundles for supported networks","internet data bundle network"],
  ["Electricity","Bills & Utilities","Zap","Electricity bill payments","power bill prepaid meter"],
  ["Cable TV","Bills & Utilities","Tv","Cable television subscriptions","television subscription dstv gotv startimes"],
  ["Internet","Bills & Utilities","Globe","Internet and broadband subscriptions","broadband wifi subscription"],
  ["Insurance","Bills & Utilities","ShieldCheck","Insurance products and policy services","cover policy insurance"],
  ["Foreign Numbers","Digital & Fun","Phone","International number services","virtual international phone number"],
  ["Data-only eSIM","Digital & Fun","Smartphone","Travel and data-only eSIM plans","travel esim mobile data"],
  ["Proxies","Digital & Fun","Globe","Proxy services","proxy network"],
  ["Gift Cards","Digital & Fun","Gift","Digital gift cards and vouchers","voucher digital gift"],
  ["Social Media Accounts","Digital & Fun","Users","Social platform account services","social profiles"],
  ["Games","Digital & Fun","Gamepad2","Digital gaming products","gaming games"],
  ["Exam PINs","More","GraduationCap","Examination registration PINs","waec neco jamb education"],
  ["Bulk SMS","More","MessageSquareText","Bulk text messaging services","text messaging sms"],
  ["Flights","More","Plane","Flight search and booking services","air travel booking"],
  ["Reseller Services","More","Store","Tools for approved resellers","resell business"],
  ["Crypto-to-Naira Conversion","More","ArrowLeftRight","Crypto conversion information and services","cryptocurrency conversion naira"],
] as const;

type ServiceStatus = "active" | "coming_soon" | "disabled";
type ServiceRecord = {
  id: string; name: string; category: string; icon: string; description: string;
  keywords: string; status: ServiceStatus; sortOrder: number;
};
const emptyForm = {
  name: "", category: categories[0], icon: "Smartphone", description: "",
  keywords: "", status: "coming_soon" as ServiceStatus, sortOrder: 0,
};

export default function AdminServicesPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [authorized, setAuthorized] = useState(false);
  const [checking, setChecking] = useState(true);
  const [services, setServices] = useState<ServiceRecord[]>([]);
  const [form, setForm] = useState(emptyForm);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [notice, setNotice] = useState("");
  const [servicesCursor, setServicesCursor] = useState<string | null>(null);
  const [hasMoreServices, setHasMoreServices] = useState(false);
  const [loadingMoreServices, setLoadingMoreServices] = useState(false);

  const adminRequest = useCallback(async (cursor?: string) => {
    if (!user) throw new Error("Your administrator session has expired. Sign in again.");
    const token = await user.getIdToken();
    const base = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
    const query = cursor ? "?cursor=" + encodeURIComponent(cursor) : "";
    const response = await fetch(base + "/api/admin/services/page" + query, {
      headers: { Authorization: "Bearer " + token }, cache: "no-store",
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || "Service catalogue could not be loaded.");
    return result;
  }, [user]);

  const adminMutate = useCallback(async (path: string, method: "POST" | "PUT" | "PATCH" | "DELETE", payload?: unknown) => {
    if (!user) throw new Error("Your administrator session has expired. Sign in again.");
    const token = await user.getIdToken();
    const base = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
    const response = await fetch(base + "/api/admin/services" + path, {
      method, headers: { Authorization: "Bearer " + token, ...(payload ? { "Content-Type": "application/json" } : {}) },
      ...(payload ? { body: JSON.stringify(payload) } : {}), cache: "no-store",
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || "Service catalogue change could not be saved.");
    return result;
  }, [user]);

  const loadServices = useCallback(async () => {
    const page = await adminRequest();
    setServices((Array.isArray(page.services) ? page.services as ServiceRecord[] : []).sort((a: ServiceRecord, b: ServiceRecord) => categories.indexOf(a.category) - categories.indexOf(b.category) || a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)));
    setServicesCursor(typeof page.nextCursor === "string" ? page.nextCursor : null);
    setHasMoreServices(page.hasMore === true);
  }, [adminRequest]);

  const loadMoreServices = useCallback(async () => {
    if (!servicesCursor || loadingMoreServices) return;
    setLoadingMoreServices(true);
    try {
      const page = await adminRequest(servicesCursor);
      const incoming = Array.isArray(page.services) ? page.services as ServiceRecord[] : [];
      setServices((current) => {
        const known = new Set(current.map((item) => item.id));
        return [...current, ...incoming.filter((item) => !known.has(item.id))].sort((a: ServiceRecord, b: ServiceRecord) => categories.indexOf(a.category) - categories.indexOf(b.category) || a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
      });
      setServicesCursor(typeof page.nextCursor === "string" ? page.nextCursor : null);
      setHasMoreServices(page.hasMore === true);
      setNotice("");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not load more services.");
    } finally {
      setLoadingMoreServices(false);
    }
  }, [adminRequest, servicesCursor, loadingMoreServices]);

  useEffect(() => {
    let active = true;
    async function verifyAdmin() {
      if (loading) return;
      if (!user) {
        router.replace("/admin/login");
        return;
      }
      try {
        const profile = await getDoc(doc(db, "users", user.uid));
        if (!active) return;
        if (!profile.exists() || profile.data().role !== "admin") {
          router.replace("/admin/login");
          return;
        }
        setAuthorized(true);
        try {
          await loadServices();
        } catch (error) {
          console.error("Admin verified, but the service catalogue could not be loaded:", error);
          if (active) setNotice("Your admin access is valid, but the service catalogue could not be loaded. Check the admin API, cursor secret and required Firestore index, then select Refresh.");
        }
      } catch (error) {
        console.error("Could not verify administrator profile:", error);
        if (active) setNotice("KizzPay could not verify your admin profile. Your session has not been signed out. Check your connection and try again.");
      } finally {
        if (active) setChecking(false);
      }
    }
    verifyAdmin();
    return () => { active = false; };
  }, [user, loading, router, loadServices]);

  function resetForm() {
    setForm(emptyForm);
    setEditingId(null);
  }

  async function saveService(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form.name.trim()) return;
    setSaving(true);
    setNotice("");
    const payload = {
      ...form,
      name: form.name.trim(),
      description: form.description.trim(),
      keywords: form.keywords.trim(),
    };
    try {
      if (editingId) {
        await adminMutate("/" + encodeURIComponent(editingId), "PUT", payload);
        setNotice("Service updated.");
      } else {
        await adminMutate("", "POST", payload);
        setNotice("Service added to the catalogue.");
      }
      resetForm();
      await loadServices();
    } catch (error) {
      console.error("Could not save catalogue service:", error);
      setNotice("Could not save. Confirm your admin access and Firestore rules.");
    } finally {
      setSaving(false);
    }
  }

  function editService(service: ServiceRecord) {
    setEditingId(service.id);
    setForm({
      name: service.name, category: service.category, icon: service.icon || "Smartphone",
      description: service.description || "", keywords: service.keywords || "",
      status: service.status || "coming_soon", sortOrder: Number(service.sortOrder || 0),
    });
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function changeStatus(service: ServiceRecord, status: ServiceStatus) {
    try {
      await adminMutate("/" + encodeURIComponent(service.id) + "/status", "PATCH", { status });
      await loadServices();
    } catch (error) {
      console.error("Could not change service status:", error);
      setNotice("Status update failed. Check your admin permissions.");
    }
  }

  async function permanentlyDeleteService(service: ServiceRecord) {
    const confirmed = window.confirm(`Permanently delete "${service.name}" from the service catalogue? This removes the Firestore document and cannot be undone.`);
    if (!confirmed) return;
    try {
      await adminMutate("/" + encodeURIComponent(service.id), "DELETE");
      if (editingId === service.id) resetForm();
      await loadServices();
      setNotice(`"${service.name}" was permanently removed from the catalogue.`);
    } catch (error) {
      console.error("Could not permanently delete catalogue service:", error);
      setNotice("Permanent deletion failed. Check administrator permissions.");
    }
  }

  async function seedStarterCatalogue() {
    setSeeding(true);
    setNotice("");
    try {
      const orderByCategory: Record<string, number> = {};
      const payload = starterServices.map(([name, category, icon, description, keywords]) => {
        const sortOrder = orderByCategory[category] ?? 0;
        orderByCategory[category] = sortOrder + 1;
        return { name, category, icon, description, keywords, status: "coming_soon" as ServiceStatus, sortOrder };
      });
      const result = await adminMutate("/seed-starter", "POST", { services: payload });
      await loadServices();
      setNotice(`Starter catalogue saved: ${result.created} added and ${result.updated} updated. All are marked Coming Soon.`);
    } catch (error) {
      console.error("Could not seed starter catalogue:", error);
      setNotice(error instanceof Error ? error.message : "Could not add starter services.");
    } finally {
      setSeeding(false);
    }
  }

  if (loading || checking) {
    return <main className="kp-admin-loading"><span className="kp-services-loader" />Checking administrator access...</main>;
  }
  if (!authorized) {
    return <main className="kp-admin-loading"><p>{notice || "Unable to verify administrator access."}</p><button type="button" onClick={() => window.location.reload()}>Try again</button><p><Link href="/admin">Return to admin overview</Link></p></main>;
  }

  return (
    <main className="kp-admin-page">
      <header className="kp-admin-topbar">
        <Link href="/admin" className="kp-admin-back"><ArrowLeft size={18} /> Admin overview</Link>
        <span><ShieldCheck size={18} /> KizzPay Admin</span>
      </header>
      <div className="kp-admin-content">
        <div className="kp-admin-heading">
          <div><span>CATALOGUE CONTROL</span><h1>Service management</h1><p>Add services once. They’ll appear in All Services and Search automatically.</p></div>
          <button type="button" className="kp-admin-secondary" onClick={async () => {
            try { await loadServices(); setNotice("Service catalogue refreshed."); }
            catch (error) { console.error("Could not refresh service catalogue:", error); setNotice("Could not load services. Check serviceCatalog Firestore read permissions."); }
          }}><RefreshCw size={16} /> Refresh</button>
        </div>

        <section className="kp-admin-panel">
          <div className="kp-admin-panel-heading">
            <div><h2>{editingId ? "Edit service" : "Add a service"}</h2><p>Choose where it appears and whether customers can see it.</p></div>
            {editingId && <button type="button" className="kp-admin-icon-button" onClick={resetForm} aria-label="Cancel edit"><X size={18} /></button>}
          </div>
          <form className="kp-admin-form" onSubmit={saveService}>
            <label>Service name<input required maxLength={60} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Mobile Data" /></label>
            <label>Category<select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>{categories.map((category) => <option key={category}>{category}</option>)}</select></label>
            <label>Icon<select value={form.icon} onChange={(e) => setForm({ ...form, icon: e.target.value })}>{iconOptions.map((icon) => <option key={icon}>{icon}</option>)}</select></label>
            <label>Display order<input type="number" min="0" step="1" value={form.sortOrder} onChange={(e) => setForm({ ...form, sortOrder: Number(e.target.value) })} /></label>
            <label className="wide">Description<input maxLength={140} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="Short explanation of the service" /></label>
            <label className="wide">Search keywords<input maxLength={220} value={form.keywords} onChange={(e) => setForm({ ...form, keywords: e.target.value })} placeholder="Related words customers might search" /></label>
            <label>Status<select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value as ServiceStatus })}><option value="coming_soon">Coming Soon</option><option value="active">Available</option><option value="disabled">Disabled (hidden)</option></select></label>
            <div className="kp-admin-form-actions"><button type="submit" disabled={saving}><Save size={16} /> {saving ? "Saving..." : editingId ? "Save changes" : "Add service"}</button><button type="button" className="kp-admin-secondary" onClick={resetForm}>Clear</button></div>
          </form>
        </section>

        <section className="kp-admin-panel kp-admin-list-panel">
          <div className="kp-admin-panel-heading"><div><h2>Loaded services <span>{services.length}</span></h2><p>Changes here update the customer catalogue and search results. Load more to browse the remaining records.</p></div><button type="button" className="kp-admin-secondary" onClick={seedStarterCatalogue} disabled={seeding}><Plus size={16} /> {seeding ? "Adding..." : "Add starter catalogue"}</button></div>
          {notice && <p className="kp-admin-notice" role="status">{notice}</p>}
          {services.length === 0 ? <div className="kp-admin-empty">No services yet. Use “Add starter catalogue” to create the initial list.</div> : (
            <div className="kp-admin-service-grid" style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(235px,1fr))",gap:14}}>
              {services.map((service) => {
                const iconMap: Record<string, any> = { Smartphone, Wifi, Zap, Tv, Globe, ShieldCheck, Gift, Users, Gamepad2, GraduationCap, MessageSquareText, Plane, Store, ArrowLeftRight, Phone, RadioTower, ReceiptText, Grid2X2, Layers3 };
                const Icon = iconMap[service.icon] || Package;
                const statusLabel = service.status === "active" ? "Available" : service.status === "disabled" ? "Disabled" : "Coming Soon";
                return <article key={service.id} className="kp-admin-service-card" style={{minWidth:0,padding:18,border:"1px solid #e5eaf3",borderRadius:18,background:"var(--admin-card,#fff)",display:"flex",flexDirection:"column",gap:12}}>
                  <div style={{display:"flex",alignItems:"flex-start",justifyContent:"space-between",gap:10}}>
                    <span style={{width:42,height:42,borderRadius:13,display:"grid",placeItems:"center",background:"#edf2ff",color:"#1749c9"}}><Icon size={21}/></span>
                    <span style={{fontSize:11,fontWeight:800,padding:"6px 9px",borderRadius:20,background:service.status==="active"?"#e8f8ef":service.status==="disabled"?"#f1f2f5":"#fff5df",color:service.status==="active"?"#187544":service.status==="disabled"?"#687386":"#946200"}}>{statusLabel}</span>
                  </div>
                  <div style={{minWidth:0}}><b style={{display:"block",fontSize:15}}>{service.name}</b><span style={{display:"block",marginTop:4,fontSize:11,color:"#78849a"}}>{service.category} · Order {service.sortOrder}</span><p style={{margin:"8px 0 0",fontSize:12,color:"#778196",lineHeight:1.5}}>{service.description || "No description added yet."}</p></div>
                  <label style={{fontSize:11,fontWeight:700}}>Customer availability<select style={{display:"block",width:"100%",marginTop:6,padding:"10px 11px",borderRadius:10,border:"1px solid #dce3ef",background:"transparent",color:"inherit"}} aria-label={"Change status for " + service.name} value={service.status} onChange={(e) => changeStatus(service, e.target.value as ServiceStatus)}><option value="active">Available</option><option value="coming_soon">Coming Soon</option><option value="disabled">Disabled (hidden)</option></select></label>
                  <div style={{display:"flex",gap:8,marginTop:"auto"}}><button type="button" className="kp-admin-edit" style={{flex:1}} onClick={() => editService(service)}>Edit details</button><button type="button" aria-label={"Permanently delete " + service.name} title="Permanently delete" onClick={() => permanentlyDeleteService(service)} style={{width:42,border:"1px solid #f1c7c7",borderRadius:10,background:"#fff5f5",color:"#bd3434",display:"grid",placeItems:"center"}}><Trash2 size={16}/></button></div>
                </article>;
              })}
            </div>
          )}
          {hasMoreServices && <div className="kp-admin-form-actions"><button type="button" onClick={loadMoreServices} disabled={loadingMoreServices}>{loadingMoreServices ? "Loading..." : "Load more services"}</button></div>}
        </section>
        <p className="kp-admin-footnote">Only mark a service Available after its customer flow, validation, provider connection and transaction handling have been implemented and tested.</p>
      </div>
    </main>
  );
}

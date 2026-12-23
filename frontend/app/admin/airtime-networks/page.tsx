"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { doc, getDoc } from "firebase/firestore";
import { ArrowLeft, Save, Trash2, RefreshCw, DownloadCloud } from "lucide-react";
import { db } from "@/lib/firebase";
import { useAuth } from "@/components/AuthProvider";

type NetworkStatus = "active" | "coming_soon" | "disabled";
type Network = { id: string; name: string; code: string; logoUrl: string; prefixes: string[]; status: NetworkStatus; sortOrder: number };
type NetworkForm = { name: string; code: string; logoUrl: string; prefixes: string; status: NetworkStatus; sortOrder: number };
const empty: NetworkForm = { name: "", code: "", logoUrl: "", prefixes: "", status: "active", sortOrder: 0 };

const defaultNetworks: Omit<Network, "id">[] = [
  { name: "MTN", code: "MTN", logoUrl: "", prefixes: ["0803","0806","0703","0704","0706","0707","0810","0813","0814","0816","0903","0906","0913","0916","07025","07026"], status: "active", sortOrder: 1 },
  { name: "Airtel", code: "AIRTEL", logoUrl: "", prefixes: ["0802","0808","0708","0812","0701","0901","0902","0904","0907","0911","0912"], status: "active", sortOrder: 2 },
  { name: "Glo", code: "GLO", logoUrl: "", prefixes: ["0805","0807","0705","0811","0815","0905","0915"], status: "active", sortOrder: 3 },
  { name: "9mobile", code: "9MOBILE", logoUrl: "", prefixes: ["0809","0817","0818","0908","0909"], status: "active", sortOrder: 4 },
];

export default function AdminAirtimeNetworksPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [authorized, setAuthorized] = useState(false);
  const [checking, setChecking] = useState(true);
  const [items, setItems] = useState<Network[]>([]);
  const [form, setForm] = useState<NetworkForm>(empty);
  const [editing, setEditing] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  const adminRequest = useCallback(async (cursor?: string) => {
    if (!user) throw new Error("Your administrator session has expired. Sign in again.");
    const token = await user.getIdToken();
    const base = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
    const query = cursor ? "?cursor=" + encodeURIComponent(cursor) : "";
    const response = await fetch(base + "/api/admin/airtime-networks/page" + query, {
      headers: { Authorization: "Bearer " + token }, cache: "no-store",
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || "Airtime networks could not be loaded.");
    return result;
  }, [user]);

  const mutateNetwork = useCallback(async (path: string, method: "POST" | "PUT" | "PATCH" | "DELETE", payload?: unknown) => {
    if (!user) throw new Error("Your administrator session has expired. Sign in again.");
    const token = await user.getIdToken();
    const base = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
    const response = await fetch(base + "/api/admin/airtime-networks" + path, {
      method,
      headers: { Authorization: "Bearer " + token, ...(payload ? { "Content-Type": "application/json" } : {}) },
      ...(payload ? { body: JSON.stringify(payload) } : {}),
      cache: "no-store",
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || "Airtime network change could not be saved.");
    return result;
  }, [user]);

  const load = useCallback(async () => {
    const page = await adminRequest();
    setItems((Array.isArray(page.networks) ? page.networks as Network[] : []).sort((a: Network, b: Network) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)));
    setNextCursor(typeof page.nextCursor === "string" ? page.nextCursor : null);
    setHasMore(page.hasMore === true);
  }, [adminRequest]);

  const loadMore = useCallback(async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await adminRequest(nextCursor);
      const incoming = Array.isArray(page.networks) ? page.networks as Network[] : [];
      setItems((current) => {
        const known = new Set(current.map((item) => item.id));
        return [...current, ...incoming.filter((item) => !known.has(item.id))].sort((a: Network, b: Network) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
      });
      setNextCursor(typeof page.nextCursor === "string" ? page.nextCursor : null);
      setHasMore(page.hasMore === true);
      setNotice("");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not load more networks.");
    } finally {
      setLoadingMore(false);
    }
  }, [adminRequest, nextCursor, loadingMore]);

  useEffect(() => {
    let alive = true;
    async function check() {
      if (loading) return;
      if (!user) {
        router.replace("/admin/login");
        return;
      }

      // Verify identity and role separately from loading the network catalogue.
      // A Firestore catalogue read failure must never be treated as a failed login.
      try {
        const profile = await getDoc(doc(db, "users", user.uid));
        if (!alive) return;

        if (!profile.exists() || profile.data().role !== "admin") {
          router.replace("/admin/login");
          return;
        }

        setAuthorized(true);
        try {
          await load();
          if (alive) setNotice("");
        } catch (error) {
          console.error("Admin is verified, but airtime networks could not be loaded:", error);
          if (alive) setNotice("Your admin access is valid, but the network list could not be loaded. Check the admin API, cursor secret and required Firestore index, then select Refresh.");
        }
      } catch (error) {
        console.error("Could not verify administrator access:", error);
        if (alive) setNotice("KizzPay could not verify your admin profile. Your session has not been signed out. Select Refresh after checking your connection and Firestore permissions.");
      } finally {
        if (alive) setChecking(false);
      }
    }
    check();
    return () => { alive = false; };
  }, [user, loading, router, load]);

  async function refreshNetworks() {
    try {
      await load();
      setNotice("Network list refreshed.");
    } catch (error) {
      console.error("Could not refresh airtime networks:", error);
      setNotice("Could not load network records. Check the admin API, cursor secret and required Firestore index, then try again.");
    }
  }

  async function loadDefaults() {
    setSeeding(true);
    setNotice("");
    try {
      const existingCodes = new Set(items.map((item) => item.code.trim().toUpperCase()));
      const missing = defaultNetworks.filter((item) => !existingCodes.has(item.code));
      for (const item of missing) {
        await mutateNetwork("", "POST", item);
      }
      await load();
      setNotice(missing.length
        ? `Added ${missing.map((item) => item.name).join(", ")}. Existing providers were left unchanged.`
        : "All default network providers are already in your catalogue.");
    } catch (error) {
      console.error("Could not load default networks:", error);
      setNotice("Could not add default providers. Check admin permissions and published Firestore rules.");
    } finally { setSeeding(false); }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form.name.trim() || !form.code.trim()) return;
    setSaving(true);
    setNotice("");
    const payload = {
      ...form,
      name: form.name.trim(),
      code: form.code.trim().toUpperCase(),
      logoUrl: form.logoUrl.trim(),
      prefixes: form.prefixes.split(",").map((prefix) => prefix.trim()).filter(Boolean),
      active: form.status === "active",
      updatedAt: serverTimestamp(),
    };
    try {
      const { active: _active, updatedAt: _updatedAt, ...networkPayload } = payload;
      if (editing) await mutateNetwork("/" + encodeURIComponent(editing), "PUT", networkPayload);
      else await mutateNetwork("", "POST", networkPayload);
      setForm(empty);
      setEditing(null);
      await load();
      setNotice("Airtime network saved.");
    } catch (error) {
      console.error(error);
      setNotice("Could not save. Check admin permissions and publish the latest Firestore rules.");
    } finally { setSaving(false); }
  }

  async function changeStatus(item: Network, status: NetworkStatus) {
    try {
      await mutateNetwork("/" + encodeURIComponent(item.id) + "/status", "PATCH", { status });
      await load();
      setNotice(`${item.name} status changed to ${status.replace("_", " ")}.`);
    } catch (error) {
      console.error(error);
      setNotice("Could not update network status.");
    }
  }

  function edit(item: Network) {
    setEditing(item.id);
    setForm({
      name: item.name,
      code: item.code,
      logoUrl: item.logoUrl || "",
      prefixes: (item.prefixes || []).join(", "),
      status: item.status,
      sortOrder: item.sortOrder || 0,
    });
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function remove(item: Network) {
    if (!window.confirm(`Delete ${item.name} from Airtime networks?`)) return;
    try {
      await mutateNetwork("/" + encodeURIComponent(item.id), "DELETE");
      await load();
      setNotice(`${item.name} was removed.`);
    } catch (error) {
      console.error(error);
      setNotice("Could not delete network.");
    }
  }

  if (loading || checking) return <main className="kp-admin-loading">Checking administrator access...</main>;
  if (!authorized) {
    return (
      <main className="kp-admin-loading">
        <p>{notice || "Unable to verify administrator access."}</p>
        <button type="button" onClick={() => window.location.reload()}>Try again</button>
        <p><Link href="/admin">Return to admin overview</Link></p>
      </main>
    );
  }

  return (
    <main className="kp-admin-page">
      <header className="kp-admin-topbar"><Link href="/admin"><ArrowLeft size={18}/> Admin overview</Link><span>KizzPay Admin</span></header>
      <div className="kp-admin-content">
        <div className="kp-admin-heading">
          <div><span>AIRTIME CONFIGURATION</span><h1>Network management</h1><p>Manage provider logos, number prefixes, display order and customer availability.</p></div>
          <div className="kp-admin-heading-actions">
            <button className="kp-admin-secondary" type="button" onClick={refreshNetworks} disabled={seeding}><RefreshCw size={16}/> Refresh</button>
            <button className="kp-admin-load-defaults" type="button" onClick={loadDefaults} disabled={seeding}><DownloadCloud size={16}/>{seeding ? "Adding default networks..." : "Add default networks"}</button>
          </div>
        </div>

        <section className="kp-admin-panel">
          <div className="kp-admin-panel-heading"><div><h2>{editing ? "Edit network" : "Add network"}</h2><p>Enter Nigerian mobile prefixes separated by commas, e.g. 0803, 0806.</p></div></div>
          <form className="kp-admin-form" onSubmit={save}>
            <label>Network name<input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. MTN"/></label>
            <label>Short code<input required value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} placeholder="e.g. MTN"/></label>
            <label className="wide">Number prefixes<input value={form.prefixes} onChange={(e) => setForm({ ...form, prefixes: e.target.value })} placeholder="0803, 0806, 0703"/></label>
            <label className="wide">Logo image URL<input value={form.logoUrl} onChange={(e) => setForm({ ...form, logoUrl: e.target.value })} placeholder="https://..."/></label>
            <label>Display order<input type="number" min="0" value={form.sortOrder} onChange={(e) => setForm({ ...form, sortOrder: Number(e.target.value) })}/></label>
            <label>Status<select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value as NetworkStatus })}><option value="active">Active</option><option value="coming_soon">Coming Soon</option><option value="disabled">Disabled</option></select></label>
            <div className="kp-admin-form-actions">
              <button type="submit" disabled={saving}><Save size={16}/>{saving ? "Saving..." : editing ? "Save changes" : "Add network"}</button>
              <button type="button" className="kp-admin-secondary" onClick={() => { setForm(empty); setEditing(null); }}>Clear</button>
            </div>
          </form>
        </section>

        <section className="kp-admin-panel kp-admin-list-panel">
          <div className="kp-admin-panel-heading"><div><h2>Loaded networks <span>{items.length}</span></h2><p>Coming Soon providers appear as unavailable; disabled providers are hidden.</p></div></div>
          {notice && <p className="kp-admin-notice" role="status">{notice}</p>}
          {items.length === 0 ? (
            <div className="kp-admin-empty">No networks configured. Use “Load default networks” to add MTN, Airtel, Glo and 9mobile automatically.</div>
          ) : (
            <div className="kp-admin-service-list">
              {items.map((item) => (
                <article className="kp-admin-service-row" key={item.id}>
                  <div className="kp-admin-service-copy">
                    <b>{item.name}</b>
                    <span>{item.code} · {item.prefixes.length} prefixes · Order {item.sortOrder}</span>
                  </div>
                  <select aria-label={item.name + " status"} value={item.status} onChange={(e) => changeStatus(item, e.target.value as NetworkStatus)}>
                    <option value="active">Active</option>
                    <option value="coming_soon">Coming Soon</option>
                    <option value="disabled">Disabled</option>
                  </select>
                  <button type="button" className="kp-admin-edit" onClick={() => edit(item)}>Edit</button>
                  <button type="button" className="kp-admin-edit" onClick={() => remove(item)} aria-label={"Delete " + item.name}><Trash2 size={16}/></button>
                </article>
              ))}
            </div>
          )}
          {hasMore && <div className="kp-admin-form-actions"><button type="button" onClick={loadMore} disabled={loadingMore}>{loadingMore ? "Loading..." : "Load more networks"}</button></div>}
        </section>
      </div>
    </main>
  );
}

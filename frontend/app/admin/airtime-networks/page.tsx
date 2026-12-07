"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { addDoc, collection, deleteDoc, doc, getDoc, getDocs, serverTimestamp, updateDoc } from "firebase/firestore";
import { ArrowLeft, Plus, Save, Trash2, RefreshCw } from "lucide-react";
import { db } from "@/lib/firebase";
import { useAuth } from "@/components/AuthProvider";

type Network = { id: string; name: string; code: string; logoUrl: string; active: boolean; sortOrder: number };
const empty = { name: "", code: "", logoUrl: "", active: true, sortOrder: 0 };

export default function AdminAirtimeNetworksPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [authorized, setAuthorized] = useState(false);
  const [checking, setChecking] = useState(true);
  const [items, setItems] = useState<Network[]>([]);
  const [form, setForm] = useState(empty);
  const [editing, setEditing] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    const snap = await getDocs(collection(db, "airtimeNetworks"));
    setItems(snap.docs.map(d => ({ id: d.id, ...d.data() } as Network)).sort((a,b)=>a.sortOrder-b.sortOrder));
  }, []);

  useEffect(() => {
    let alive = true;
    async function check() {
      if (loading) return;
      if (!user) { router.replace("/admin/login"); return; }
      try {
        const profile = await getDoc(doc(db, "users", user.uid));
        if (!alive) return;
        if (profile.exists() && profile.data().role === "admin") { setAuthorized(true); await load(); }
        else router.replace("/admin/login");
      } catch { if (alive) router.replace("/admin/login"); }
      finally { if (alive) setChecking(false); }
    }
    check();
    return () => { alive = false; };
  }, [user, loading, router, load]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form.name.trim() || !form.code.trim()) return;
    setSaving(true); setNotice("");
    const payload = { ...form, name: form.name.trim(), code: form.code.trim(), logoUrl: form.logoUrl.trim(), updatedAt: serverTimestamp() };
    try {
      if (editing) await updateDoc(doc(db, "airtimeNetworks", editing), payload);
      else await addDoc(collection(db, "airtimeNetworks"), { ...payload, createdAt: serverTimestamp() });
      setForm(empty); setEditing(null); await load(); setNotice("Airtime network saved.");
    } catch (error) { console.error(error); setNotice("Could not save. Check admin permissions and publish the latest Firestore rules."); }
    finally { setSaving(false); }
  }

  async function toggle(item: Network) {
    try { await updateDoc(doc(db, "airtimeNetworks", item.id), { active: !item.active, updatedAt: serverTimestamp() }); await load(); }
    catch (error) { console.error(error); setNotice("Could not update network status."); }
  }

  async function remove(item: Network) {
    if (!window.confirm(`Delete ${item.name} from Airtime networks?`)) return;
    try { await deleteDoc(doc(db, "airtimeNetworks", item.id)); await load(); }
    catch (error) { console.error(error); setNotice("Could not delete network."); }
  }

  if (loading || checking || !authorized) return <main className="kp-admin-loading">Checking administrator access...</main>;
  return <main className="kp-admin-page"><header className="kp-admin-topbar"><Link href="/admin"><ArrowLeft size={18}/> Admin overview</Link><span>KizzPay Admin</span></header>
    <div className="kp-admin-content"><div className="kp-admin-heading"><div><span>AIRTIME CONFIGURATION</span><h1>Network management</h1><p>Only active networks appear on the customer Airtime screen.</p></div><button className="kp-admin-secondary" type="button" onClick={load}><RefreshCw size={16}/> Refresh</button></div>
      <section className="kp-admin-panel"><div className="kp-admin-panel-heading"><div><h2>{editing ? "Edit network" : "Add network"}</h2><p>Network name, short code and optional official logo image URL.</p></div></div>
        <form className="kp-admin-form" onSubmit={save}>
          <label>Network name<input required value={form.name} onChange={e=>setForm({...form,name:e.target.value})} placeholder="e.g. MTN"/></label>
          <label>Short code<input required value={form.code} onChange={e=>setForm({...form,code:e.target.value})} placeholder="e.g. MTN"/></label>
          <label className="wide">Logo image URL<input value={form.logoUrl} onChange={e=>setForm({...form,logoUrl:e.target.value})} placeholder="https://..."/></label>
          <label>Display order<input type="number" min="0" value={form.sortOrder} onChange={e=>setForm({...form,sortOrder:Number(e.target.value)})}/></label>
          <label>Status<select value={form.active?"active":"inactive"} onChange={e=>setForm({...form,active:e.target.value==="active"})}><option value="active">Active</option><option value="inactive">Inactive</option></select></label>
          <div className="kp-admin-form-actions"><button type="submit" disabled={saving}><Save size={16}/>{saving?"Saving...":editing?"Save changes":"Add network"}</button><button type="button" className="kp-admin-secondary" onClick={()=>{setForm(empty);setEditing(null)}}>Clear</button></div>
        </form>
      </section>
      <section className="kp-admin-panel kp-admin-list-panel"><div className="kp-admin-panel-heading"><div><h2>Configured networks <span>{items.length}</span></h2><p>Inactive networks are hidden from customers.</p></div></div>
        {notice && <p className="kp-admin-notice" role="status">{notice}</p>}
        {items.length===0 ? <div className="kp-admin-empty">No networks configured yet. Add the networks you want to offer.</div> : <div className="kp-admin-service-list">{items.map(item=><article className="kp-admin-service-row" key={item.id}><div className="kp-admin-service-copy"><b>{item.name}</b><span>{item.code} · Order {item.sortOrder} · {item.active?"Active":"Inactive"}</span></div><button type="button" className="kp-admin-secondary" onClick={()=>toggle(item)}>{item.active?"Deactivate":"Activate"}</button><button type="button" className="kp-admin-edit" onClick={()=>{setEditing(item.id);setForm({name:item.name,code:item.code,logoUrl:item.logoUrl||"",active:item.active,sortOrder:item.sortOrder||0})}}>Edit</button><button type="button" className="kp-admin-edit" onClick={()=>remove(item)} aria-label={"Delete "+item.name}><Trash2 size={16}/></button></article>)}</div>}
      </section>
    </div></main>;
}

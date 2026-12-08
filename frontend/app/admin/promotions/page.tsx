"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { addDoc, collection, doc, getDoc, getDocs, serverTimestamp, updateDoc } from "firebase/firestore";
import { signOut } from "firebase/auth";
import { ArrowLeft, Megaphone, Plus, Save, ShieldCheck, X, RefreshCw } from "lucide-react";
import { auth, db } from "@/lib/firebase";
import { useAuth } from "@/components/AuthProvider";

type Promotion = { id: string; label: string; title: string; description: string; action: string; imageUrl: string; linkUrl: string; placement: "dashboard" | "airtime" | "both"; order: number; active: boolean };
const blank = { label: "KIZZPAY OFFER", title: "", description: "", action: "Explore offer", imageUrl: "", linkUrl: "", placement: "dashboard" as const, order: 0, active: false };

export default function AdminPromotionsPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [checking, setChecking] = useState(true);
  const [items, setItems] = useState<Promotion[]>([]);
  const [form, setForm] = useState(blank);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");

  const loadItems = useCallback(async () => {
    const snapshot = await getDocs(collection(db, "promotions"));
    setItems(snapshot.docs.map((item) => ({ id: item.id, ...item.data() } as Promotion)).sort((a, b) => Number(a.order || 0) - Number(b.order || 0)));
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function verify() {
      if (loading) return;
      if (!user) { router.replace("/admin/login"); return; }
      try {
        const profile = await getDoc(doc(db, "users", user.uid));
        if (!profile.exists() || profile.data().role !== "admin") {
          await signOut(auth);
          router.replace("/admin/login");
          return;
        }
        if (!cancelled) await loadItems();
      } catch (error) {
        console.error("Promotion admin access check failed:", error);
        if (!cancelled) router.replace("/admin/login");
      } finally {
        if (!cancelled) setChecking(false);
      }
    }
    verify();
    return () => { cancelled = true; };
  }, [user, loading, router, loadItems]);

  function resetForm() { setForm(blank); setEditingId(null); }

  async function savePromotion(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setNotice("");
    const payload = { ...form, label: form.label.trim(), title: form.title.trim(), description: form.description.trim(), action: form.action.trim(), imageUrl: form.imageUrl.trim(), linkUrl: form.linkUrl.trim(), placement: form.placement, updatedAt: serverTimestamp() };
    try {
      if (editingId) await updateDoc(doc(db, "promotions", editingId), payload);
      else await addDoc(collection(db, "promotions"), { ...payload, createdAt: serverTimestamp() });
      resetForm();
      await loadItems();
      setNotice("Promotion saved. The customer carousel will use active banners.");
    } catch (error) {
      console.error("Could not save promotion:", error);
      setNotice("Could not save. Confirm the updated Firestore rules are published and this account is an admin.");
    } finally { setSaving(false); }
  }

  function editItem(item: Promotion) {
    setEditingId(item.id);
    setForm({ label: item.label || "KIZZPAY OFFER", title: item.title || "", description: item.description || "", action: item.action || "Explore offer", imageUrl: item.imageUrl || "", linkUrl: item.linkUrl || "", placement: item.placement || "dashboard", order: Number(item.order || 0), active: Boolean(item.active) });
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function toggleActive(item: Promotion) {
    try {
      await updateDoc(doc(db, "promotions", item.id), { active: !item.active, updatedAt: serverTimestamp() });
      await loadItems();
      setNotice(item.active ? "Promotion deactivated." : "Promotion activated.");
    } catch (error) {
      console.error("Could not update promotion status:", error);
      setNotice("Could not update promotion. Check administrator permissions.");
    }
  }

  if (loading || checking) return <main className="kp-portal-loading">Verifying secure admin access...</main>;

  return (
    <main className="kp-portal-subpage">
      <header className="kp-portal-sub-topbar"><Link href="/admin"><ArrowLeft size={18} /> Admin overview</Link><span><ShieldCheck size={17} /> KizzPay Admin</span></header>
      <div className="kp-portal-sub-content">
        <div className="kp-portal-sub-heading"><div><span className="kp-portal-kicker">CONTENT MANAGEMENT</span><h1>Promotion banners</h1><p>Manage the promotional carousel shown on customer pages.</p></div><button type="button" className="kp-portal-secondary" onClick={loadItems}><RefreshCw size={16} /> Refresh</button></div>
        <section className="kp-portal-panel">
          <div className="kp-portal-panel-heading"><div><h2>{editingId ? "Edit promotion" : "Create a promotion"}</h2><p>Use a publicly accessible image URL. Keep the offer text concise.</p></div>{editingId && <button type="button" className="kp-portal-icon-button" onClick={resetForm} aria-label="Cancel edit"><X size={18} /></button>}</div>
          <form className="kp-portal-promo-form" onSubmit={savePromotion}>
            <label>Eyebrow label<input maxLength={35} value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} /></label>
            <label>Display order<input type="number" min="0" step="1" value={form.order} onChange={(e) => setForm({ ...form, order: Number(e.target.value) })} /></label>
            <label>Show promotion on<select value={form.placement} onChange={(e) => setForm({ ...form, placement: e.target.value as "dashboard" | "airtime" | "both" })}><option value="dashboard">Customer dashboard</option><option value="airtime">Airtime page</option><option value="both">Both dashboard and Airtime</option></select></label>
            <label className="wide">Headline<input required maxLength={75} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="Your next offer starts here" /></label>
            <label className="wide">Description<textarea maxLength={180} rows={3} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></label>
            <label>Button text<input maxLength={28} value={form.action} onChange={(e) => setForm({ ...form, action: e.target.value })} /></label>
            <label>Destination URL<input type="url" value={form.linkUrl} onChange={(e) => setForm({ ...form, linkUrl: e.target.value })} placeholder="https://..." /></label>
            <label className="wide">Banner image URL<input type="url" value={form.imageUrl} onChange={(e) => setForm({ ...form, imageUrl: e.target.value })} placeholder="https://..." /></label>
            <label className="kp-portal-checkbox"><input type="checkbox" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} /> Publish this banner</label>
            <div className="kp-portal-form-actions"><button type="submit" disabled={saving}><Save size={16} /> {saving ? "Saving..." : editingId ? "Save changes" : "Create banner"}</button><button type="button" className="kp-portal-secondary" onClick={resetForm}>Clear</button></div>
          </form>
        </section>

        <section className="kp-portal-panel kp-portal-promo-list">
          <div className="kp-portal-panel-heading"><div><h2>Saved banners <span>{items.length}</span></h2><p>Only active banners with a headline appear in the customer carousel.</p></div><Megaphone size={21} /></div>
          {notice && <p className="kp-portal-feedback" role="status">{notice}</p>}
          {items.length === 0 ? <div className="kp-portal-empty">No promotion banners yet. Create your first banner above.</div> : items.map((item) => (
            <article className="kp-portal-promo-row" key={item.id}>
              {item.imageUrl ? <img src={item.imageUrl} alt="" /> : <span className="kp-portal-promo-placeholder"><Megaphone size={20} /></span>}
              <div className="kp-portal-promo-copy"><b>{item.title}</b><span>{item.label} · {item.placement || "dashboard"} · Order {item.order || 0}</span></div>
              <span className={item.active ? "kp-portal-status live" : "kp-portal-status"}>{item.active ? "Active" : "Draft"}</span>
              <button type="button" className="kp-portal-secondary" onClick={() => toggleActive(item)}>{item.active ? "Deactivate" : "Activate"}</button>
              <button type="button" className="kp-portal-edit" onClick={() => editItem(item)}>Edit</button>
            </article>
          ))}
        </section>
        <p className="kp-portal-footnote">Use images you own or are licensed to use. Ensure destination links are legitimate KizzPay pages before publishing.</p>
      </div>
    </main>
  );
}

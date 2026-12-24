"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { doc, getDoc } from "firebase/firestore";
import { signOut } from "firebase/auth";
import { ArrowLeft, Megaphone, Save, ShieldCheck, X, RefreshCw, Trash2, ChevronDown, Check } from "lucide-react";
import { auth, db } from "@/lib/firebase";
import { useAuth } from "@/components/AuthProvider";

type PromotionPlacement = "dashboard" | "more_services" | "airtime" | "games" | "gift_cards" | "foreign_numbers" | "cable_tv" | "electricity" | "fund_wallet" | "both";
type Promotion = { id: string; label: string; title: string; description: string; action: string; imageUrl: string; linkUrl: string; placement: PromotionPlacement; order: number; active: boolean };
const blank = { label: "KIZZPAY OFFER", title: "", description: "", action: "Explore offer", imageUrl: "", linkUrl: "", placement: "dashboard" as PromotionPlacement, order: 0, active: false };
const placementLabels: Record<PromotionPlacement, string> = {
  dashboard: "Dashboard",
  more_services: "More Services",
  airtime: "Airtime",
  games: "Games",
  gift_cards: "Gift Cards",
  foreign_numbers: "Foreign Numbers",
  cable_tv: "Cable TV",
  electricity: "Electricity",
  fund_wallet: "Fund Wallet",
  both: "Multiple pages",
};

export default function AdminPromotionsPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [checking, setChecking] = useState(true);
  const [authorized, setAuthorized] = useState(false);
  const [items, setItems] = useState<Promotion[]>([]);
  const [form, setForm] = useState(blank);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [placementFilter, setPlacementFilter] = useState<"all" | PromotionPlacement>("all");
  const [placementOpen, setPlacementOpen] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  const adminRequest = useCallback(async (cursor?: string) => {
    if (!user) throw new Error("Your administrator session has expired. Sign in again.");
    const token = await user.getIdToken();
    const base = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
    const query = cursor ? "?cursor=" + encodeURIComponent(cursor) : "";
    const response = await fetch(base + "/api/admin/promotions/page" + query, {
      headers: { Authorization: "Bearer " + token }, cache: "no-store",
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || "Promotion records could not be loaded.");
    return result;
  }, [user]);

  const adminMutate = useCallback(async (path: string, method: "POST" | "PUT" | "PATCH" | "DELETE", payload?: unknown) => {
    if (!user) throw new Error("Your administrator session has expired. Sign in again.");
    const token = await user.getIdToken();
    const base = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
    const response = await fetch(base + "/api/admin/promotions" + path, {
      method, headers: { Authorization: "Bearer " + token, ...(payload ? { "Content-Type": "application/json" } : {}) },
      ...(payload ? { body: JSON.stringify(payload) } : {}), cache: "no-store",
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || "Promotion change could not be saved.");
    return result;
  }, [user]);

  const loadItems = useCallback(async () => {
    const page = await adminRequest();
    setItems(Array.isArray(page.promotions) ? page.promotions as Promotion[] : []);
    setNextCursor(typeof page.nextCursor === "string" ? page.nextCursor : null);
    setHasMore(page.hasMore === true);
  }, [adminRequest]);

  const loadMoreItems = useCallback(async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await adminRequest(nextCursor);
      const incoming = Array.isArray(page.promotions) ? page.promotions as Promotion[] : [];
      setItems((current) => {
        const known = new Set(current.map((item) => item.id));
        return [...current, ...incoming.filter((item) => !known.has(item.id))];
      });
      setNextCursor(typeof page.nextCursor === "string" ? page.nextCursor : null);
      setHasMore(page.hasMore === true);
      setNotice("");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not load more promotions.");
    } finally {
      setLoadingMore(false);
    }
  }, [adminRequest, nextCursor, loadingMore]);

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
        if (!cancelled) setAuthorized(true);
        // Keep authorization separate from campaign-list reads. A data error
        // should be visible here, not misreported as an expired admin session.
        try {
          await loadItems();
        } catch (error) {
          console.error("Admin verified, but promotions could not be loaded:", error);
          if (!cancelled) setNotice("Your admin access is valid, but the promotion page could not be loaded. Check the admin API, cursor secret and required Firestore index, then select Refresh.");
        }
      } catch (error) {
        console.error("Promotion admin access check failed:", error);
        if (!cancelled) setNotice("KizzPay could not verify your admin profile. Your session has not been signed out. Check your connection and select Refresh.");
      } finally {
        if (!cancelled) setChecking(false);
      }
    }
    verify();
    return () => { cancelled = true; };
  }, [user, loading, router, loadItems]);

  async function refreshPromotions() {
    try {
      await loadItems();
      setNotice("Promotion list refreshed.");
    } catch (error) {
      console.error("Could not refresh promotions:", error);
      setNotice("Could not load promotion records. Check the admin API, cursor secret and required Firestore index, then try again.");
    }
  }

  function resetForm() { setForm(blank); setEditingId(null); }

  async function savePromotion(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setNotice("");
    const payload = { ...form, label: form.label.trim(), title: form.title.trim(), description: form.description.trim(), action: form.action.trim(), imageUrl: form.imageUrl.trim(), linkUrl: form.linkUrl.trim(), placement: form.placement };
    try {
      if (editingId) await adminMutate("/" + encodeURIComponent(editingId), "PUT", payload);
      else await adminMutate("", "POST", payload);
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
      await adminMutate("/" + encodeURIComponent(item.id) + "/active", "PATCH", { active: !item.active });
      await loadItems();
      setNotice(item.active ? "Promotion deactivated." : "Promotion activated.");
    } catch (error) {
      console.error("Could not update promotion status:", error);
      setNotice("Could not update promotion. Check administrator permissions.");
    }
  }

  async function deletePromotion(item: Promotion) {
    if (!window.confirm(`Permanently delete the promotion “${item.title}”?`)) return;
    try {
      await adminMutate("/" + encodeURIComponent(item.id), "DELETE");
      if (editingId === item.id) resetForm();
      await loadItems();
      setNotice("Promotion deleted.");
    } catch (error) {
      console.error("Could not delete promotion:", error);
      setNotice("Could not delete promotion. Check administrator permissions.");
    }
  }

  if (loading || checking) return <main className="kp-portal-loading">Verifying secure admin access...</main>;
  if (!authorized) return <main className="kp-portal-loading"><p>{notice || "Unable to verify administrator access."}</p><button type="button" onClick={() => window.location.reload()}>Try again</button><p><Link href="/admin">Return to admin overview</Link></p></main>;

  const visibleItems = items.filter((item) =>
    placementFilter === "all" || item.placement === placementFilter || (item.placement === "both" && ["dashboard", "more_services", "airtime"].includes(placementFilter))
  );


  return (
    <main className="kp-portal-subpage">
      <header className="kp-portal-sub-topbar"><Link href="/admin"><ArrowLeft size={18} /> Admin overview</Link><span><ShieldCheck size={17} /> KizzPay Admin</span></header>
      <div className="kp-portal-sub-content">
        <div className="kp-portal-sub-heading"><div><span className="kp-portal-kicker">CONTENT MANAGEMENT</span><h1>Promotion banners</h1><p>Manage the promotional carousel shown on customer pages.</p></div><button type="button" className="kp-portal-secondary" onClick={refreshPromotions}><RefreshCw size={16} /> Refresh</button></div>
        <section className="kp-portal-panel">
          <div className="kp-portal-panel-heading"><div><h2>{editingId ? "Edit promotion" : "Create a promotion"}</h2><p>Use a publicly accessible image URL. Keep the offer text concise.</p></div>{editingId && <button type="button" className="kp-portal-icon-button" onClick={resetForm} aria-label="Cancel edit"><X size={18} /></button>}</div>
          <form className="kp-portal-promo-form" onSubmit={savePromotion}>
            <label>Eyebrow label<input maxLength={35} value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} /></label>
            <label>Display order<input type="number" min="0" step="1" value={form.order} onChange={(e) => setForm({ ...form, order: Number(e.target.value) })} /></label>
            <div className="kp-promo-placement-field">
              <span className="kp-promo-field-label">Show promotion on</span>
              <div className="kp-promo-custom-select">
                <button type="button" className={`kp-promo-select-trigger ${placementOpen ? "open" : ""}`} aria-haspopup="listbox" aria-expanded={placementOpen} onClick={() => setPlacementOpen((open) => !open)}>
                  <span>{placementLabels[form.placement]}</span>
                  <ChevronDown size={17} />
                </button>
                {placementOpen && <div className="kp-promo-select-menu" role="listbox" aria-label="Promotion placement">
                  {([{ value: "dashboard", label: "Customer dashboard", detail: "Main customer dashboard carousel" }, { value: "more_services", label: "More Services", detail: "Services catalogue carousel" }, { value: "airtime", label: "Airtime", detail: "Airtime page carousel" }, { value: "games", label: "Games", detail: "Games page carousel" }, { value: "gift_cards", label: "Gift Cards", detail: "Gift Cards page carousel" }, { value: "foreign_numbers", label: "Foreign Numbers", detail: "Foreign Numbers page carousel" }, { value: "cable_tv", label: "Cable TV", detail: "Cable TV page carousel" }, { value: "electricity", label: "Electricity", detail: "Electricity page carousel" }, { value: "fund_wallet", label: "Fund Wallet", detail: "Fund Wallet page promotion" }, { value: "both", label: "Legacy multiple pages", detail: "Dashboard, More Services and Airtime" }] as const).map((option) => (
                    <button key={option.value} type="button" role="option" aria-selected={form.placement === option.value} className={form.placement === option.value ? "selected" : ""} onClick={() => { setForm({ ...form, placement: option.value }); setPlacementOpen(false); }}>
                      <span><b>{option.label}</b><small>{option.detail}</small></span>
                      {form.placement === option.value && <Check size={16} />}
                    </button>
                  ))}
                </div>}
              </div>
            </div>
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
          <div className="kp-portal-panel-heading"><div><h2>Loaded banners <span>{visibleItems.length}</span></h2><p>Review promotions by customer page. Placement filters apply to loaded records; use Load More to browse the rest.</p></div><Megaphone size={21} /></div>
          <div className="kp-portal-promo-filters" role="group" aria-label="Filter promotions by page">
            {([
              ["all", "All pages"],
              ["dashboard", "Dashboard"],
              ["more_services", "More Services"],
              ["airtime", "Airtime"],
              ["games", "Games"],
              ["gift_cards", "Gift Cards"],
              ["foreign_numbers", "Foreign Numbers"],
              ["cable_tv", "Cable TV"],
              ["electricity", "Electricity"],
              ["fund_wallet", "Fund Wallet"],
            ] as const).map(([key, label]) => (
              <button key={key} type="button" className={placementFilter === key ? "active" : ""} onClick={() => setPlacementFilter(key)}>
                {label}
              </button>
            ))}
          </div>
          {notice && <p className="kp-portal-feedback" role="status">{notice}</p>}
          {visibleItems.length === 0 ? <div className="kp-portal-empty">No promotions assigned to this page yet. Create a banner above and choose this page as its placement.</div> : visibleItems.map((item) => (
            <article className="kp-portal-promo-row" key={item.id}>
              {item.imageUrl ? <img src={item.imageUrl} alt="" /> : <span className="kp-portal-promo-placeholder"><Megaphone size={20} /></span>}
              <div className="kp-portal-promo-copy"><b>{item.title}</b><span>{item.label} · {placementLabels[item.placement || "dashboard"]} · Order {item.order || 0}</span></div>
              <span className={item.active ? "kp-portal-status live" : "kp-portal-status"}>{item.active ? "Active" : "Draft"}</span>
              <button type="button" className="kp-portal-secondary" onClick={() => toggleActive(item)}>{item.active ? "Deactivate" : "Activate"}</button>
              <button type="button" className="kp-portal-edit" onClick={() => editItem(item)}>Edit</button>
              <button type="button" className="kp-portal-edit" onClick={() => deletePromotion(item)} aria-label={`Delete ${item.title}`} title="Delete promotion"><Trash2 size={16} /></button>
            </article>
          ))}
          {hasMore && <div className="kp-portal-form-actions"><button type="button" onClick={loadMoreItems} disabled={loadingMore}>{loadingMore ? "Loading..." : "Load more promotions"}</button></div>}
        </section>
        <p className="kp-portal-footnote">Use images you own or are licensed to use. Ensure destination links are legitimate KizzPay pages before publishing.</p>
      </div>
    </main>
  );
}

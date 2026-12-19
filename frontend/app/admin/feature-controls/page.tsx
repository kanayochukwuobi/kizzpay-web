"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { doc, getDoc } from "firebase/firestore";
import { ArrowLeft, CheckCircle2, LockKeyhole, RefreshCw, Save, ShieldCheck, Wallet } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import { db } from "@/lib/firebase";

const apiBase = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";

export default function AdminFeatureControlsPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [checking, setChecking] = useState(true);
  const [authorized, setAuthorized] = useState(false);
  const [walletAvailable, setWalletAvailable] = useState(false);
  const [savedWalletAvailable, setSavedWalletAvailable] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const loadSettings = useCallback(async () => {
    setError("");
    try {
      const response = await fetch(`${apiBase}/api/platform/features`, { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not load platform settings.");
      const available = data.walletAvailable === true;
      setWalletAvailable(available);
      setSavedWalletAvailable(available);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load platform settings.");
    }
  }, []);

  useEffect(() => {
    let active = true;
    async function verify() {
      if (loading) return;
      if (!user) { router.replace("/admin/login"); return; }
      try {
        const profile = await getDoc(doc(db, "users", user.uid));
        if (!active) return;
        if (!profile.exists() || profile.data().role !== "admin") {
          router.replace("/admin/login");
          return;
        }
        setAuthorized(true);
        await loadSettings();
      } catch (err) {
        console.error("Feature controls access check failed:", err);
        if (active) setError("Unable to verify administrator access or load platform settings.");
      } finally {
        if (active) setChecking(false);
      }
    }
    verify();
    return () => { active = false; };
  }, [user, loading, router, loadSettings]);

  async function saveSettings() {
    if (!user) return;
    setSaving(true);
    setNotice("");
    setError("");
    try {
      const token = await user.getIdToken();
      const response = await fetch(`${apiBase}/api/admin/platform/features`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ walletAvailable }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not save platform settings.");
      const saved = data.walletAvailable === true;
      setWalletAvailable(saved);
      setSavedWalletAvailable(saved);
      setNotice(saved ? "Wallet access is now enabled for customers." : "Wallet is locked. Customers will see the Wallet Coming Soon page.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save platform settings.");
    } finally {
      setSaving(false);
    }
  }

  if (loading || checking) return <main className="kp-admin-loading">Verifying secure admin access...</main>;
  if (!authorized) return <main className="kp-admin-loading"><p>{error || "Unable to verify administrator access."}</p><Link href="/admin">Return to admin overview</Link></main>;

  const dirty = walletAvailable !== savedWalletAvailable;

  return (
    <main className="kp-admin-page">
      <header className="kp-admin-topbar">
        <Link href="/admin" className="kp-admin-back"><ArrowLeft size={18} /> Admin overview</Link>
        <span><ShieldCheck size={18} /> KizzPay Admin</span>
      </header>
      <div className="kp-admin-content" style={{ maxWidth: 980 }}>
        <div className="kp-admin-heading">
          <div><span>PLATFORM CONFIGURATION</span><h1>Feature controls</h1><p>Control access to platform areas without removing their navigation links.</p></div>
          <button type="button" className="kp-admin-secondary" onClick={loadSettings}><RefreshCw size={16} /> Refresh</button>
        </div>

        <section className="kp-admin-panel" style={{ maxWidth: 760 }}>
          <div className="kp-admin-panel-heading">
            <div><h2>Customer Wallet</h2><p>Lock the unfinished Wallet experience while development is paused.</p></div>
            <span style={{ width: 46, height: 46, borderRadius: 14, display: "grid", placeItems: "center", color: "#075bff", background: "#edf3ff" }}><Wallet size={22} /></span>
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 18, padding: "18px 0", borderTop: "1px solid var(--line,#e8ebf3)", borderBottom: "1px solid var(--line,#e8ebf3)" }}>
            <div style={{ minWidth: 220, flex: 1 }}>
              <b style={{ display: "block", fontSize: 15 }}>Wallet availability</b>
              <p style={{ margin: "6px 0 0", color: "var(--muted,#69718a)", fontSize: 13, lineHeight: 1.6 }}>{walletAvailable ? "Customers can open the existing Wallet page." : "Customers keep the Wallet tab, but it opens a Wallet Coming Soon page."}</p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={walletAvailable}
              onClick={() => { setWalletAvailable((current) => !current); setNotice(""); }}
              style={{ minWidth: 154, padding: "11px 15px", border: 0, borderRadius: 12, background: walletAvailable ? "#e6f7ed" : "#fff3df", color: walletAvailable ? "#167344" : "#936000", fontWeight: 800, cursor: "pointer" }}
            >
              {walletAvailable ? "Available" : "Locked · Coming Soon"}
            </button>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 9, marginTop: 18, color: walletAvailable ? "#167344" : "var(--muted,#69718a)", fontSize: 12, fontWeight: 700 }}>
            {walletAvailable ? <CheckCircle2 size={16} /> : <LockKeyhole size={16} />}
            {walletAvailable ? "Wallet is enabled" : "Wallet is locked by default"}
          </div>

          {error && <p className="kp-admin-notice" role="alert">{error}</p>}
          {notice && <p className="kp-admin-notice" role="status">{notice}</p>}

          <div className="kp-admin-form-actions" style={{ marginTop: 22 }}>
            <button type="button" onClick={saveSettings} disabled={saving || !dirty}><Save size={16} /> {saving ? "Saving..." : "Save changes"}</button>
            <button type="button" className="kp-admin-secondary" disabled={saving || !dirty} onClick={() => { setWalletAvailable(savedWalletAvailable); setNotice(""); }}>Discard</button>
          </div>
        </section>

        <section className="kp-portal-notice" style={{ marginTop: 18 }}>
          <span><LockKeyhole size={19} /></span>
          <div><b>Safety default</b><p>New or missing settings are treated as locked. Enabling Wallet only changes customer access; it does not activate deposits, withdrawals, transfers or currency conversion.</p></div>
        </section>
      </div>
    </main>
  );
}

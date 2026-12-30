"use client";


import AppLoading from "@/components/AppLoading";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, CheckCircle2, LockKeyhole, RefreshCw, Save, ShieldCheck, Wallet } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";

const apiBase = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";

function parseNairaAmount(value: string): number | null {
  const cleaned = value.trim().replaceAll(",", "");
  if (!/^\d+(?:\.\d{1,2})?$/.test(cleaned)) return null;
  const amount = Number(cleaned);
  if (!Number.isFinite(amount) || amount < 0) return null;
  const minor = Math.round(amount * 100);
  return Number.isSafeInteger(minor) ? minor : null;
}

function formatNaira(amountMinor: number) {
  return new Intl.NumberFormat("en-NG", {
    style: "currency",
    currency: "NGN",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amountMinor / 100);
}


export default function AdminFeatureControlsPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [checking, setChecking] = useState(true);
  const [authorized, setAuthorized] = useState(false);
  const [walletComingSoon, setWalletAvailable] = useState(false);
  const [savedWalletComingSoon, setSavedWalletAvailable] = useState(false);

  const [withdrawalEnabled, setWithdrawalEnabled] = useState(false);
  const [savedWithdrawalEnabled, setSavedWithdrawalEnabled] = useState(false);
  const [withdrawalFeeInput, setWithdrawalFeeInput] = useState("0.00");
  const [savedWithdrawalFeeInput, setSavedWithdrawalFeeInput] = useState("0.00");
  const [withdrawalMinimumInput, setWithdrawalMinimumInput] = useState("1000.00");
  const [savedWithdrawalMinimumInput, setSavedWithdrawalMinimumInput] = useState("1000.00");
  const [withdrawalMonitorInput, setWithdrawalMonitorInput] = useState("100000.00");
  const [savedWithdrawalMonitorInput, setSavedWithdrawalMonitorInput] = useState("100000.00");
  const [withdrawalOwnerApprovalInput, setWithdrawalOwnerApprovalInput] = useState("500000.00");
  const [savedWithdrawalOwnerApprovalInput, setSavedWithdrawalOwnerApprovalInput] = useState("500000.00");
  const [withdrawalCriticalInput, setWithdrawalCriticalInput] = useState("1000000.00");
  const [savedWithdrawalCriticalInput, setSavedWithdrawalCriticalInput] = useState("1000000.00");
  const [savingWithdrawal, setSavingWithdrawal] = useState(false);
  const [withdrawalNotice, setWithdrawalNotice] = useState("");
  const [withdrawalError, setWithdrawalError] = useState("");

  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const loadSettings = useCallback(async () => {
    setError("");
    try {
      if (!user) throw new Error("The owner administrator session is unavailable.");
      const token = await user.getIdToken();
      const response = await fetch(`${apiBase}/api/admin/platform/features`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not load platform settings.");
      const available = data.walletComingSoon !== false;
      setWalletAvailable(available);
      setSavedWalletAvailable(available);
      setWithdrawalEnabled(data.withdrawalEnabled === true);
      setSavedWithdrawalEnabled(data.withdrawalEnabled === true);
      const feeMinor = Number.isSafeInteger(data.withdrawalFeeMinor) && data.withdrawalFeeMinor >= 0
        ? data.withdrawalFeeMinor : 0;
      const feeInput = (feeMinor / 100).toFixed(2);
      setWithdrawalFeeInput(feeInput);
      setSavedWithdrawalFeeInput(feeInput);
      const minimumMinor = Number.isSafeInteger(data.withdrawalMinimumMinor) && data.withdrawalMinimumMinor > 0
        ? data.withdrawalMinimumMinor : 100000;
      const minimumInput = (minimumMinor / 100).toFixed(2);
      setWithdrawalMinimumInput(minimumInput);
      setSavedWithdrawalMinimumInput(minimumInput);
      const monitorMinor = Number.isSafeInteger(data.withdrawalMonitorThresholdMinor) && data.withdrawalMonitorThresholdMinor > 0
        ? data.withdrawalMonitorThresholdMinor : 10_000_000;
      const ownerApprovalMinor = Number.isSafeInteger(data.withdrawalOwnerApprovalThresholdMinor) && data.withdrawalOwnerApprovalThresholdMinor > 0
        ? data.withdrawalOwnerApprovalThresholdMinor : 50_000_000;
      const criticalMinor = Number.isSafeInteger(data.withdrawalCriticalThresholdMinor) && data.withdrawalCriticalThresholdMinor > 0
        ? data.withdrawalCriticalThresholdMinor : 100_000_000;
      setWithdrawalMonitorInput((monitorMinor / 100).toFixed(2));
      setSavedWithdrawalMonitorInput((monitorMinor / 100).toFixed(2));
      setWithdrawalOwnerApprovalInput((ownerApprovalMinor / 100).toFixed(2));
      setSavedWithdrawalOwnerApprovalInput((ownerApprovalMinor / 100).toFixed(2));
      setWithdrawalCriticalInput((criticalMinor / 100).toFixed(2));
      setSavedWithdrawalCriticalInput((criticalMinor / 100).toFixed(2));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load platform settings.");
    }
  }, [user]);

  useEffect(() => {
    let active = true;
    async function verify() {
      if (loading) return;
      if (!user) { router.replace("/admin/login"); return; }
      try {
        const token = await user.getIdToken();
        const response = await fetch(`${apiBase}/api/admin/overview`, {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.error || "Could not verify owner access.");
        if (result.isSuperAdmin !== true) {
          router.replace("/admin");
          return;
        }
        if (!active) return;
        setAuthorized(true);
        await loadSettings();
      } catch (err) {
        console.error("Owner-only feature controls access check failed:", err);
        if (active) setError("Only the configured owner account can manage platform feature controls.");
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
        body: JSON.stringify({ walletComingSoon }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not save platform settings.");
      const saved = data.walletComingSoon !== false;
      setWalletAvailable(saved);
      setSavedWalletAvailable(saved);
      setNotice(saved ? "Wallet Coming Soon is enabled for customers." : "Wallet Coming Soon is disabled. The standalone Wallet page remains unavailable.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save platform settings.");
    } finally {
      setSaving(false);
    }
  }


  async function saveWithdrawalSettings() {
    if (!user) return;
    const feeMinor = parseNairaAmount(withdrawalFeeInput);
    const minimumMinor = parseNairaAmount(withdrawalMinimumInput);
    const monitorMinor = parseNairaAmount(withdrawalMonitorInput);
    const ownerApprovalMinor = parseNairaAmount(withdrawalOwnerApprovalInput);
    const criticalMinor = parseNairaAmount(withdrawalCriticalInput);
    if (feeMinor === null) {
      setWithdrawalError("Enter a valid fee amount with up to two decimal places.");
      return;
    }
    if (minimumMinor === null || minimumMinor <= 0) {
      setWithdrawalError("Enter a minimum withdrawal greater than ₦0.00.");
      return;
    }
    if (minimumMinor <= feeMinor) {
      setWithdrawalError("The minimum withdrawal must be greater than the withdrawal fee.");
      return;
    }
    if (monitorMinor === null || ownerApprovalMinor === null || criticalMinor === null
      || monitorMinor <= 0 || ownerApprovalMinor < monitorMinor || criticalMinor < ownerApprovalMinor) {
      setWithdrawalError("Set valid risk thresholds in increasing order: monitoring, owner approval, then critical.");
      return;
    }

    setSavingWithdrawal(true);
    setWithdrawalNotice("");
    setWithdrawalError("");
    try {
      const token = await user.getIdToken();
      const response = await fetch(`${apiBase}/api/admin/platform/features`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          withdrawalEnabled,
          withdrawalFeeMinor: feeMinor,
          withdrawalMinimumMinor: minimumMinor,
          withdrawalMonitorThresholdMinor: monitorMinor,
          withdrawalOwnerApprovalThresholdMinor: ownerApprovalMinor,
          withdrawalCriticalThresholdMinor: criticalMinor,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not save withdrawal settings.");
      const savedEnabled = data.withdrawalEnabled === true;
      const savedFeeMinor = Number.isSafeInteger(data.withdrawalFeeMinor) && data.withdrawalFeeMinor >= 0
        ? data.withdrawalFeeMinor : feeMinor;
      const savedFeeInput = (savedFeeMinor / 100).toFixed(2);
      setWithdrawalEnabled(savedEnabled);
      setSavedWithdrawalEnabled(savedEnabled);
      setWithdrawalFeeInput(savedFeeInput);
      setSavedWithdrawalFeeInput(savedFeeInput);
      const savedMinimumMinor = Number.isSafeInteger(data.withdrawalMinimumMinor) && data.withdrawalMinimumMinor > 0
        ? data.withdrawalMinimumMinor : minimumMinor;
      const savedMinimumInput = (savedMinimumMinor / 100).toFixed(2);
      setWithdrawalMinimumInput(savedMinimumInput);
      setSavedWithdrawalMinimumInput(savedMinimumInput);
      const savedMonitor = Number.isSafeInteger(data.withdrawalMonitorThresholdMinor) ? data.withdrawalMonitorThresholdMinor : monitorMinor;
      const savedOwnerApproval = Number.isSafeInteger(data.withdrawalOwnerApprovalThresholdMinor) ? data.withdrawalOwnerApprovalThresholdMinor : ownerApprovalMinor;
      const savedCritical = Number.isSafeInteger(data.withdrawalCriticalThresholdMinor) ? data.withdrawalCriticalThresholdMinor : criticalMinor;
      setWithdrawalMonitorInput((savedMonitor / 100).toFixed(2));
      setSavedWithdrawalMonitorInput((savedMonitor / 100).toFixed(2));
      setWithdrawalOwnerApprovalInput((savedOwnerApproval / 100).toFixed(2));
      setSavedWithdrawalOwnerApprovalInput((savedOwnerApproval / 100).toFixed(2));
      setWithdrawalCriticalInput((savedCritical / 100).toFixed(2));
      setSavedWithdrawalCriticalInput((savedCritical / 100).toFixed(2));
      setWithdrawalNotice(`Withdrawal settings saved. Fee: ${formatNaira(savedFeeMinor)} · Minimum: ${formatNaira(savedMinimumMinor)} · Owner approval from ${formatNaira(savedOwnerApproval)}.`);
    } catch (err) {
      setWithdrawalError(err instanceof Error ? err.message : "Could not save withdrawal settings.");
    } finally {
      setSavingWithdrawal(false);
    }
  }

  if (loading || checking) return <AppLoading message="Verifying secure administrator access..." />;
  if (!authorized) return <main className="kp-admin-loading"><p>{error || "Unable to verify administrator access."}</p><Link href="/admin">Return to admin overview</Link></main>;

  const dirty = walletComingSoon !== savedWalletComingSoon;
  const withdrawalDirty = withdrawalEnabled !== savedWithdrawalEnabled
    || withdrawalFeeInput !== savedWithdrawalFeeInput
    || withdrawalMinimumInput !== savedWithdrawalMinimumInput
    || withdrawalMonitorInput !== savedWithdrawalMonitorInput
    || withdrawalOwnerApprovalInput !== savedWithdrawalOwnerApprovalInput
    || withdrawalCriticalInput !== savedWithdrawalCriticalInput;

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
            <div><h2>Wallet Coming Soon page</h2><p>Control the message shown on the separate Wallet navigation page. Wallet functions remain on the main dashboard.</p></div>
            <span style={{ width: 46, height: 46, borderRadius: 14, display: "grid", placeItems: "center", color: "#075bff", background: "#edf3ff" }}><Wallet size={22} /></span>
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 18, padding: "18px 0", borderTop: "1px solid var(--line,#e8ebf3)", borderBottom: "1px solid var(--line,#e8ebf3)" }}>
            <div style={{ minWidth: 220, flex: 1 }}>
              <b style={{ display: "block", fontSize: 15 }}>Show Coming Soon message</b>
              <p style={{ margin: "6px 0 0", color: "var(--muted,#69718a)", fontSize: 13, lineHeight: 1.6 }}>{walletComingSoon ? "The Wallet tab displays Coming Soon." : "The Wallet tab displays that the standalone Wallet area is temporarily unavailable."}</p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={walletComingSoon}
              onClick={() => { setWalletAvailable((current) => !current); setNotice(""); }}
              style={{ minWidth: 154, padding: "11px 15px", border: 0, borderRadius: 12, background: walletComingSoon ? "#e6f7ed" : "#fff3df", color: walletComingSoon ? "#167344" : "#936000", fontWeight: 800, cursor: "pointer" }}
            >
              {walletComingSoon ? "Coming Soon · On" : "Coming Soon · Off"}
            </button>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 9, marginTop: 18, color: walletComingSoon ? "#167344" : "var(--muted,#69718a)", fontSize: 12, fontWeight: 700 }}>
            {walletComingSoon ? <CheckCircle2 size={16} /> : <LockKeyhole size={16} />}
            {walletComingSoon ? "Coming Soon message is active" : "Coming Soon message is inactive"}
          </div>

          {error && <p className="kp-admin-notice" role="alert">{error}</p>}
          {notice && <p className="kp-admin-notice" role="status">{notice}</p>}

          <div className="kp-admin-form-actions" style={{ marginTop: 22 }}>
            <button type="button" onClick={saveSettings} disabled={saving || !dirty}><Save size={16} /> {saving ? "Saving..." : "Save changes"}</button>
            <button type="button" className="kp-admin-secondary" disabled={saving || !dirty} onClick={() => { setWalletAvailable(savedWalletComingSoon); setNotice(""); }}>Discard</button>
          </div>
        </section>

        <section className="kp-admin-panel" style={{ maxWidth: 760, marginTop: 18 }}>
          <div className="kp-admin-panel-heading">
            <div>
              <h2>Withdrawal controls</h2>
              <p>Set customer withdrawal availability, the flat NGN fee, and the minimum amount shown on the withdrawal page.</p>
            </div>
            <span style={{ width: 46, height: 46, borderRadius: 14, display: "grid", placeItems: "center", color: "#075bff", background: "#edf3ff" }}>
              <Wallet size={22} />
            </span>
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 18, padding: "18px 0", borderTop: "1px solid var(--line,#e8ebf3)", borderBottom: "1px solid var(--line,#e8ebf3)" }}>
            <div style={{ minWidth: 220, flex: 1 }}>
              <b style={{ display: "block", fontSize: 15 }}>Allow customer withdrawals</b>
              <p style={{ margin: "6px 0 0", color: "var(--muted,#69718a)", fontSize: 13, lineHeight: 1.6 }}>
                {withdrawalEnabled ? "The withdrawal form is available to customers." : "The withdrawal form is disabled for customers."}
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={withdrawalEnabled}
              onClick={() => { setWithdrawalEnabled((current) => !current); setWithdrawalNotice(""); }}
              style={{ minWidth: 154, padding: "11px 15px", border: 0, borderRadius: 12, background: withdrawalEnabled ? "#eaf1ff" : "#f0f2f6", color: withdrawalEnabled ? "#175bd5" : "#596579", fontWeight: 800, cursor: "pointer" }}
            >
              {withdrawalEnabled ? "Withdrawals · On" : "Withdrawals · Off"}
            </button>
          </div>

          <label style={{ display: "grid", gap: 8, maxWidth: 320, marginTop: 20 }}>
            <span style={{ fontSize: 13, fontWeight: 800, color: "var(--text,#172033)" }}>Withdrawal fee (NGN)</span>
            <input
              type="number"
              min="0"
              step="0.01"
              inputMode="decimal"
              value={withdrawalFeeInput}
              onChange={(event) => { setWithdrawalFeeInput(event.target.value); setWithdrawalNotice(""); }}
              aria-label="Flat withdrawal fee in Nigerian naira"
              style={{ width: "100%", minHeight: 44, padding: "10px 12px", border: "1px solid var(--line,#e5e9f2)", borderRadius: 11, background: "var(--panel,#fff)", color: "var(--text,#172033)", font: "inherit", fontWeight: 700 }}
            />
            <small style={{ color: "var(--muted,#69718a)", fontSize: 11 }}>A fixed charge deducted from the amount entered.</small>
          </label>

          <label style={{ display: "grid", gap: 8, maxWidth: 320, marginTop: 18 }}>
            <span style={{ fontSize: 13, fontWeight: 800, color: "var(--text,#172033)" }}>Minimum withdrawal (NGN)</span>
            <input
              type="number"
              min="0.01"
              step="0.01"
              inputMode="decimal"
              value={withdrawalMinimumInput}
              onChange={(event) => { setWithdrawalMinimumInput(event.target.value); setWithdrawalNotice(""); }}
              aria-label="Minimum withdrawal amount in Nigerian naira"
              style={{ width: "100%", minHeight: 44, padding: "10px 12px", border: "1px solid var(--line,#e5e9f2)", borderRadius: 11, background: "var(--panel,#fff)", color: "var(--text,#172033)", font: "inherit", fontWeight: 700 }}
            />
            <small style={{ color: "var(--muted,#69718a)", fontSize: 11 }}>The minimum total amount a customer must enter, including the fee.</small>
          </label>

          <div style={{ marginTop: 22, paddingTop: 18, borderTop: "1px solid var(--line,#e8ebf3)" }}>
            <h3 style={{ fontSize: 14, margin: 0 }}>High-value withdrawal policy</h3>
            <p style={{ margin: "6px 0 16px", color: "var(--muted,#69718a)", fontSize: 12, lineHeight: 1.6 }}>
              Amounts are based on the customer's total requested withdrawal. High-value requests remain reserved until the owner approves them.
            </p>
            {([
              ["Monitoring threshold (NGN)", withdrawalMonitorInput, setWithdrawalMonitorInput, "Flag requests for monitoring."],
              ["Owner approval threshold (NGN)", withdrawalOwnerApprovalInput, setWithdrawalOwnerApprovalInput, "Require owner re-authentication before Paystack initiation."],
              ["Critical review threshold (NGN)", withdrawalCriticalInput, setWithdrawalCriticalInput, "Also require typing the exact withdrawal reference."],
            ] as const).map(([label, value, setter, help]) => (
              <label key={label} style={{ display: "grid", gap: 7, maxWidth: 360, marginTop: 14 }}>
                <span style={{ fontSize: 13, fontWeight: 800, color: "var(--text,#172033)" }}>{label}</span>
                <input
                  type="number"
                  min="0.01"
                  step="0.01"
                  inputMode="decimal"
                  value={value}
                  onChange={(event) => { setter(event.target.value); setWithdrawalNotice(""); }}
                  aria-label={label}
                  style={{ width: "100%", minHeight: 44, padding: "10px 12px", border: "1px solid var(--line,#e5e9f2)", borderRadius: 11, background: "var(--panel,#fff)", color: "var(--text,#172033)", font: "inherit", fontWeight: 700 }}
                />
                <small style={{ color: "var(--muted,#69718a)", fontSize: 11 }}>{help}</small>
              </label>
            ))}
          </div>

          {withdrawalError && <p className="kp-admin-notice" role="alert">{withdrawalError}</p>}
          {withdrawalNotice && <p className="kp-admin-notice" role="status">{withdrawalNotice}</p>}

          <div className="kp-admin-form-actions" style={{ marginTop: 22 }}>
            <button type="button" onClick={saveWithdrawalSettings} disabled={savingWithdrawal || !withdrawalDirty}>
              <Save size={16} /> {savingWithdrawal ? "Saving..." : "Save withdrawal settings"}
            </button>
            <button
              type="button"
              className="kp-admin-secondary"
              disabled={savingWithdrawal || !withdrawalDirty}
              onClick={() => {
                setWithdrawalEnabled(savedWithdrawalEnabled);
                setWithdrawalFeeInput(savedWithdrawalFeeInput);
                setWithdrawalMinimumInput(savedWithdrawalMinimumInput);
                setWithdrawalMonitorInput(savedWithdrawalMonitorInput);
                setWithdrawalOwnerApprovalInput(savedWithdrawalOwnerApprovalInput);
                setWithdrawalCriticalInput(savedWithdrawalCriticalInput);
                setWithdrawalError("");
                setWithdrawalNotice("");
              }}
            >Discard</button>
          </div>
          <p style={{ margin: "16px 0 0", color: "var(--muted,#69718a)", fontSize: 11, lineHeight: 1.6 }}>
            These controls manage the customer form and displayed fee. They do not create or process payouts.
          </p>
        </section>

        <section className="kp-portal-notice" style={{ marginTop: 18 }}>
          <span><LockKeyhole size={19} /></span>
          <div><b>Dashboard separation</b><p>This control only changes the standalone Wallet page message. It does not enable wallet functionality. Customer balance, Fund Wallet and other account actions belong on the main dashboard.</p></div>
        </section>
      </div>
    </main>
  );
}

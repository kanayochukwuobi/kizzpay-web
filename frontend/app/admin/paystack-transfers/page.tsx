"use client";

import AppLoading from "@/components/AppLoading";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Banknote, CheckCircle2, Clock3, RefreshCw, ShieldCheck } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";

type TransferApproval = {
  id: string;
  reference: string;
  amountMinor: number;
  feeMinor: number;
  transferAmountMinor: number;
  currency: "NGN";
  status: string;
  providerStatus: string;
  beneficiary: {
    bankName: string;
    accountName: string;
    accountNumberLast4: string;
  };
  createdAt: string | null;
};

const apiBase = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";

function formatNaira(amountMinor: number) {
  return new Intl.NumberFormat("en-NG", {
    style: "currency",
    currency: "NGN",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amountMinor / 100);
}

function approvalTime(value: string | null) {
  if (!value) return "Time unavailable";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Time unavailable" : date.toLocaleString();
}

export default function AdminPaystackTransfersPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [approvals, setApprovals] = useState<TransferApproval[]>([]);
  const [otpValues, setOtpValues] = useState<Record<string, string>>({});
  const [checking, setChecking] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busyId, setBusyId] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [isDesktop, setIsDesktop] = useState(true);

  useEffect(() => {
    const updateViewport = () => setIsDesktop(window.matchMedia("(min-width: 1024px)").matches);
    updateViewport();
    window.addEventListener("resize", updateViewport);
    return () => window.removeEventListener("resize", updateViewport);
  }, []);

  const loadApprovals = useCallback(async (showSpinner = true) => {
    if (!user) throw new Error("Your super-admin session has expired. Sign in again.");
    if (showSpinner) setRefreshing(true);
    setError("");
    try {
      const token = await user.getIdToken();
      const response = await fetch(apiBase + "/api/admin/paystack-transfer-approvals", {
        headers: { Authorization: "Bearer " + token },
        cache: "no-store",
      });
      const result = await response.json().catch(() => ({}));
      if (response.status === 401) {
        router.replace("/admin/login");
        throw new Error("Your administrator session has expired. Sign in again.");
      }
      if (response.status === 403) {
        router.replace("/admin");
        throw new Error("This approval queue is restricted to the configured super administrator.");
      }
      if (!response.ok) throw new Error(result.error || "Transfer approvals could not be loaded.");
      setApprovals(Array.isArray(result.approvals) ? result.approvals as TransferApproval[] : []);
    } finally {
      if (showSpinner) setRefreshing(false);
    }
  }, [user, router]);

  useEffect(() => {
    if (loading) return;
    if (!user) {
      router.replace("/admin/login");
      setChecking(false);
      return;
    }
    let cancelled = false;
    async function load() {
      try {
        await loadApprovals(false);
      } catch (caught) {
        if (!cancelled) setError(caught instanceof Error ? caught.message : "Transfer approvals could not be loaded.");
      } finally {
        if (!cancelled) setChecking(false);
      }
    }
    void load();
    return () => { cancelled = true; };
  }, [user, loading, router, loadApprovals]);

  async function runAction(
    approval: TransferApproval,
    action: "verify" | "resend-otp" | "finalize",
  ) {
    if (!user || busyId) return;
    const otp = otpValues[approval.id] || "";
    if (action === "finalize" && !/^\d{6}$/.test(otp)) {
      setError("Enter the six-digit code sent by Paystack to the business contact.");
      return;
    }

    setBusyId(approval.id);
    setError("");
    setNotice("");
    try {
      const token = await user.getIdToken();
      const response = await fetch(
        apiBase + "/api/admin/paystack-transfer-approvals/" + approval.id + "/" + action,
        {
          method: "POST",
          headers: {
            Authorization: "Bearer " + token,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(action === "finalize" ? { otp } : {}),
          cache: "no-store",
        },
      );
      const result = await response.json().catch(() => ({}));
      if (action === "finalize") {
        setOtpValues((current) => ({ ...current, [approval.id]: "" }));
      }
      if (response.status === 401) {
        router.replace("/admin/login");
        throw new Error("Your administrator session has expired. Sign in again.");
      }
      if (response.status === 403) {
        router.replace("/admin");
        throw new Error("This approval action is restricted to the configured super administrator.");
      }
      if (!response.ok) throw new Error(result.error || "The transfer approval action could not be completed.");
      setNotice(typeof result.message === "string" ? result.message : "The transfer status has been updated.");
      await loadApprovals(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The transfer action could not be completed.");
      await loadApprovals(false).catch(() => {});
    } finally {
      setBusyId("");
    }
  }

  if (loading || checking) return <AppLoading message="Verifying owner-only transfer approval access..." />;

  if (!isDesktop) {
    return (
      <main className="kp-portal-loading">
        <ShieldCheck size={25} />
        <h2>Desktop access required</h2>
        <p>Paystack transfer approvals are restricted to the owner-only desktop administration portal.</p>
        <Link href="/admin">Return to admin overview</Link>
      </main>
    );
  }

  return (
    <main className="kp-portal-subpage">
      <header className="kp-portal-sub-topbar">
        <Link href="/admin"><ArrowLeft size={18} /> Admin overview</Link>
        <span><ShieldCheck size={17} /> Owner-only · Test Mode</span>
      </header>

      <div className="kp-portal-sub-content">
        <div className="kp-portal-sub-heading">
          <div>
            <span className="kp-portal-kicker">PAYSTACK · TRANSFER CONTROL</span>
            <h1>Transfer approvals</h1>
            <p>Review pending Test Mode withdrawals and complete Paystack's business-owner OTP approval.</p>
          </div>
          <button
            type="button"
            className="kp-portal-secondary"
            onClick={() => loadApprovals(true).catch((caught) => setError(caught instanceof Error ? caught.message : "Refresh failed."))}
            disabled={refreshing || Boolean(busyId)}
          >
            <RefreshCw size={16} /> {refreshing ? "Refreshing..." : "Refresh queue"}
          </button>
        </div>

        {error && <p className="kp-portal-feedback" role="alert">{error}</p>}
        {notice && <p className="kp-portal-feedback" role="status">{notice}</p>}

        <section className="kp-portal-notice">
          <span><ShieldCheck size={19} /></span>
          <div>
            <b>Business-owner approval only</b>
            <p>Enter only the current OTP sent by Paystack for the matching Test Mode transfer. The code is sent directly to Paystack, is not saved by KizzPay, and must never be shared with customers or placed in support messages.</p>
          </div>
        </section>

        <section className="kp-portal-panel">
          <div className="kp-portal-panel-heading">
            <div>
              <h2><Banknote size={18} /> Pending transfer approvals</h2>
              <p>{approvals.length} transfer{approvals.length === 1 ? "" : "s"} requiring approval or status confirmation.</p>
            </div>
          </div>

          {approvals.length === 0 ? (
            <div className="kp-portal-empty">
              <CheckCircle2 size={22} />
              <p>No Paystack Test Mode transfers are currently awaiting OTP approval.</p>
            </div>
          ) : approvals.map((approval) => {
            const needsOtp = approval.providerStatus === "otp";
            const isBusy = busyId === approval.id;
            return (
              <article className="kp-portal-promo-row" key={approval.id} style={{ alignItems: "flex-start" }}>
                <div className="kp-portal-promo-placeholder"><Banknote size={20} /></div>
                <div className="kp-portal-promo-copy" style={{ flex: 1, minWidth: 0 }}>
                  <b>{formatNaira(approval.amountMinor)} · {approval.beneficiary.accountName}</b>
                  <span>{approval.beneficiary.bankName} · account ending {approval.beneficiary.accountNumberLast4}</span>
                  <span>Paystack transfer: {formatNaira(approval.transferAmountMinor)} · KizzPay fee: {formatNaira(approval.feeMinor)}</span>
                  <span>Reference: {approval.reference}</span>
                  <span>Submitted: {approvalTime(approval.createdAt)}</span>

                  {needsOtp ? (
                    <form
                      onSubmit={(event) => {
                        event.preventDefault();
                        void runAction(approval, "finalize");
                      }}
                      style={{ display: "flex", alignItems: "flex-end", gap: 10, flexWrap: "wrap", marginTop: 14 }}
                    >
                      <label style={{ display: "grid", gap: 6, minWidth: 210 }}>
                        <span style={{ fontSize: 12, fontWeight: 700 }}>Paystack business OTP</span>
                        <input
                          type="password"
                          inputMode="numeric"
                          autoComplete="one-time-code"
                          maxLength={6}
                          pattern="[0-9]{6}"
                          value={otpValues[approval.id] || ""}
                          onChange={(event) => setOtpValues((current) => ({
                            ...current,
                            [approval.id]: event.target.value.replace(/\D/g, "").slice(0, 6),
                          }))}
                          placeholder="6-digit code"
                          aria-label="Paystack six-digit transfer OTP"
                          disabled={Boolean(busyId)}
                          style={{
                            width: 230,
                            minHeight: 42,
                            border: "1px solid var(--kp-border, #d7dce5)",
                            borderRadius: 10,
                            padding: "0 12px",
                            background: "var(--kp-input-bg, transparent)",
                            color: "inherit",
                            fontSize: 16,
                            letterSpacing: 4,
                          }}
                        />
                      </label>
                      <button type="submit" className="kp-portal-secondary" disabled={isBusy || Boolean(busyId)}>
                        {isBusy ? "Submitting..." : "Finalize Test Mode transfer"}
                      </button>
                      <button type="button" className="kp-portal-secondary" onClick={() => void runAction(approval, "resend-otp")} disabled={Boolean(busyId)}>
                        Resend OTP
                      </button>
                    </form>
                  ) : (
                    <div style={{ marginTop: 12 }}>
                      <p className="kp-portal-feedback" role="status">Paystack's current state needs checking before another OTP can be submitted.</p>
                      <button type="button" className="kp-portal-secondary" onClick={() => void runAction(approval, "verify")} disabled={Boolean(busyId)}>
                        {isBusy ? "Checking..." : "Check transfer status"}
                      </button>
                    </div>
                  )}
                </div>
                <span className="kp-portal-status">{needsOtp ? "OTP required" : "Check status"}</span>
              </article>
            );
          })}
        </section>

        <section className="kp-portal-notice">
          <span><Clock3 size={19} /></span>
          <div>
            <b>OTP expiry and pending balances</b>
            <p>Paystack says an unused transfer OTP expires after 30 minutes. Use Resend OTP where available. If Paystack reports the transfer as abandoned, KizzPay will release the reserved test-wallet amount only after verifying that final provider status.</p>
          </div>
        </section>
      </div>
    </main>
  );
}

"use client";

import AppLoading from "@/components/AppLoading";
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { EmailAuthProvider, reauthenticateWithCredential } from "firebase/auth";
import {
  ArrowLeft,
  Banknote,
  CheckCircle2,
  Clock3,
  ClipboardList,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { useAuth } from "@/components/AuthProvider";

type WithdrawalStatus =
  | "successful"
  | "failed"
  | "reversed"
  | "pending"
  | "awaiting_owner_approval"
  | "reserved";

type AdminWithdrawal = {
  id: string;
  reference: string;
  customerFullName: string;
  customerPhone: string;
  amountMinor: number;
  feeMinor: number;
  transferAmountMinor: number;
  currency: "NGN";
  status: WithdrawalStatus | string;
  internalStatus: string;
  providerStatus?: string | null;
  providerVerificationReason?: string | null;
  providerReportedAmountMinor?: number | null;
  riskTier: "standard" | "elevated" | "high" | "critical";
  ownerApprovalRequired: boolean;
  ownerApprovalStatus: string;
  ownerApprovedAt?: string | null;
  ownerApprovedBy?: string | null;
  beneficiary: {
    bankName: string;
    accountName: string;
    accountNumberLast4: string;
  };
  createdAt: string;
  settledAt?: string | null;
  ledgerIntegrity:
    | "verified"
    | "not_applicable"
    | "missing_ledger"
    | "request_link_mismatch"
    | "ledger_mismatch"
    | "ledger_without_successful_status"
    | "invalid_request_record"
    | "verification_unavailable";
  reservationIntegrity:
    | "verified"
    | "reservation_mismatch"
    | "wallet_summary_missing"
    | "wallet_summary_invalid"
    | "invalid_active_request"
    | "verification_unavailable";
};

type WithdrawalPage = {
  withdrawals: AdminWithdrawal[];
  nextCursor: string | null;
  canApproveHighValue: boolean;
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

function formatDate(value?: string | null) {
  if (!value) return "Not available";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Not available" : date.toLocaleString("en-NG");
}

function statusLabel(status: string) {
  switch (status) {
    case "successful": return "Successful";
    case "failed": return "Failed";
    case "reversed": return "Reversed";
    case "awaiting_owner_approval": return "Awaiting owner approval";
    case "pending":
    case "reserved": return "Pending";
    default: return status.replaceAll("_", " ");
  }
}

function verificationReasonLabel(reason: string) {
  switch (reason) {
    case "wrong_provider_environment": return "Provider environment mismatch";
    case "reference_mismatch": return "Transfer reference mismatch";
    case "amount_mismatch": return "Paystack amount differs from expected payout";
    case "currency_mismatch": return "Currency mismatch";
    case "recipient_mismatch": return "Bank recipient details mismatch";
    case "provider_pending": return "Paystack is still processing";
    case "approval_required": return "Paystack approval is required";
    case "verification_unavailable": return "KizzPay could not complete provider verification";
    default: return "Additional verification is required";
  }
}

function riskLabel(tier: string) {
  switch (tier) {
    case "critical": return "Critical";
    case "high": return "High value";
    case "elevated": return "Monitor";
    default: return "Standard";
  }
}

function ledgerIntegrityLabel(status: AdminWithdrawal["ledgerIntegrity"]) {
  switch (status) {
    case "verified": return "Verified";
    case "not_applicable": return "Not expected for this status";
    case "missing_ledger": return "Missing ledger record";
    case "request_link_mismatch": return "Withdrawal link mismatch";
    case "ledger_mismatch": return "Ledger contents mismatch";
    case "ledger_without_successful_status": return "Ledger exists without successful status";
    case "invalid_request_record": return "Invalid withdrawal record";
    case "verification_unavailable": return "Ledger verification unavailable";
    default: return "Unavailable";
  }
}

function reservationIntegrityLabel(status: AdminWithdrawal["reservationIntegrity"]) {
  switch (status) {
    case "verified": return "Owner reservation total verified";
    case "reservation_mismatch": return "Active requests differ from wallet reservation";
    case "wallet_summary_missing": return "Wallet summary missing";
    case "wallet_summary_invalid": return "Wallet summary invalid";
    case "invalid_active_request": return "Active withdrawal amount invalid";
    case "verification_unavailable": return "Reservation verification unavailable";
    default: return "Not checked";
  }
}

export default function AdminWithdrawalsPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [checking, setChecking] = useState(true);
  const [isDesktop, setIsDesktop] = useState(true);
  const [withdrawals, setWithdrawals] = useState<AdminWithdrawal[]>([]);
  const [canApproveHighValue, setCanApproveHighValue] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingRows, setLoadingRows] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [statusFilter, setStatusFilter] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [passwords, setPasswords] = useState<Record<string, string>>({});
  const [criticalReferences, setCriticalReferences] = useState<Record<string, string>>({});
  const [approvingId, setApprovingId] = useState("");

  useEffect(() => {
    const updateViewport = () => setIsDesktop(window.matchMedia("(min-width: 1024px)").matches);
    updateViewport();
    window.addEventListener("resize", updateViewport);
    return () => window.removeEventListener("resize", updateViewport);
  }, []);

  const loadPage = useCallback(async (cursor?: string, append = false) => {
    if (!user) throw new Error("Your owner session has expired. Sign in again.");
    if (append) setLoadingMore(true);
    else setLoadingRows(true);
    setError("");
    try {
      const token = await user.getIdToken();
      const query = new URLSearchParams({ limit: "50" });
      if (cursor) query.set("cursor", cursor);
      const response = await fetch(apiBase + "/api/admin/withdrawals?" + query.toString(), {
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
        throw new Error("The withdrawal register is restricted to the configured owner account.");
      }
      if (!response.ok) throw new Error(result.error || "The withdrawal register could not be loaded.");
      const incoming = Array.isArray(result.withdrawals) ? result.withdrawals as AdminWithdrawal[] : [];
      setWithdrawals((current) => {
        if (!append) return incoming;
        const known = new Set(current.map((item) => item.id));
        return [...current, ...incoming.filter((item) => !known.has(item.id))];
      });
      setNextCursor(typeof result.nextCursor === "string" ? result.nextCursor : null);
      setCanApproveHighValue(result.canApproveHighValue === true);
    } finally {
      if (append) setLoadingMore(false);
      else setLoadingRows(false);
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
        await loadPage();
      } catch (caught) {
        if (!cancelled) setError(caught instanceof Error ? caught.message : "The withdrawal register could not be loaded.");
      } finally {
        if (!cancelled) setChecking(false);
      }
    }
    void load();
    return () => { cancelled = true; };
  }, [user, loading, router, loadPage]);

  const filtered = useMemo(() => withdrawals.filter((item) => {
    const matchesStatus = statusFilter === "all" ? true
      : statusFilter === "pending" ? ["pending", "reserved"].includes(item.status)
        : item.status === statusFilter;
    const term = searchQuery.trim().toLowerCase();
    const matchesSearch = !term || [
      item.customerFullName,
      item.customerPhone,
      item.reference,
      item.beneficiary.accountName,
      item.beneficiary.bankName,
      item.beneficiary.accountNumberLast4,
    ].some((value) => String(value || "").toLowerCase().includes(term));
    return matchesStatus && matchesSearch;
  }), [withdrawals, statusFilter, searchQuery]);

  const summary = useMemo(() => ({
    successful: withdrawals.filter((item) => item.status === "successful").length,
    pending: withdrawals.filter((item) => ["pending", "reserved", "awaiting_owner_approval"].includes(item.status)).length,
    failed: withdrawals.filter((item) => item.status === "failed" || item.status === "reversed").length,
    awaiting: withdrawals.filter((item) => item.ownerApprovalStatus === "pending_owner").length,
  }), [withdrawals]);

  async function approveWithdrawal(item: AdminWithdrawal) {
    if (!user || approvingId) return;
    const password = passwords[item.id] || "";
    const criticalReference = criticalReferences[item.id] || "";
    if (!user.email || !password) {
      setError("Enter the owner account password to re-authenticate before approving this withdrawal.");
      return;
    }
    if (item.riskTier === "critical" && criticalReference.trim() !== item.reference) {
      setError("For a critical withdrawal, enter its exact reference before approval.");
      return;
    }

    setApprovingId(item.id);
    setError("");
    setNotice("");
    try {
      const credential = EmailAuthProvider.credential(user.email, password);
      await reauthenticateWithCredential(user, credential);
      setPasswords((current) => ({ ...current, [item.id]: "" }));
      const token = await user.getIdToken(true);
      const response = await fetch(apiBase + "/api/admin/withdrawals/" + item.id + "/approve", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ criticalConfirmation: criticalReference.trim() }),
        cache: "no-store",
      });
      const result = await response.json().catch(() => ({}));
      if (response.status === 401) {
        router.replace("/admin/login");
        throw new Error("Your owner session has expired. Sign in again.");
      }
      if (response.status === 403) throw new Error(result.error || "Owner re-authentication is required.");
      if (!response.ok) throw new Error(result.error || "The withdrawal could not be approved.");
      setNotice(typeof result.message === "string"
        ? result.message : "Owner approval was recorded. The Test Mode transfer status is being confirmed.");
      setCriticalReferences((current) => ({ ...current, [item.id]: "" }));
      await loadPage();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The high-value withdrawal could not be approved.");
    } finally {
      setApprovingId("");
    }
  }

  if (loading || checking) return <AppLoading message="Verifying owner-only withdrawal register access..." />;

  if (!isDesktop) {
    return (
      <main className="kp-portal-loading">
        <ShieldCheck size={25} />
        <h2>Desktop access required</h2>
        <p>The withdrawal register contains customer and payout information and is restricted to the administration portal on desktop.</p>
        <Link href="/admin">Return to admin overview</Link>
      </main>
    );
  }

  return (
    <main className="kp-portal-subpage">
      <header className="kp-portal-sub-topbar">
        <Link href="/admin"><ArrowLeft size={18} /> Admin overview</Link>
        <span><ShieldCheck size={17} /> Admin register · Test Mode</span>
      </header>

      <div className="kp-portal-sub-content">
        <div className="kp-portal-sub-heading">
          <div>
            <span className="kp-portal-kicker">PAYOUT OPERATIONS</span>
            <h1>Withdrawal register</h1>
            <p>Review every recorded Test Mode withdrawal, its customer, destination, amount and final status.</p>
          </div>
          <button
            type="button"
            className="kp-portal-secondary"
            onClick={() => loadPage().catch((caught) => setError(caught instanceof Error ? caught.message : "Refresh failed."))}
            disabled={loadingRows || Boolean(approvingId)}
          >
            <RefreshCw size={16} /> {loadingRows ? "Refreshing..." : "Refresh register"}
          </button>
        </div>

        {error && <p className="kp-portal-feedback" role="alert">{error}</p>}
        {notice && <p className="kp-portal-feedback" role="status">{notice}</p>}

        <div className="kp-portal-stats">
          <article className="kp-portal-stat-card">
            <span className="kp-portal-stat-icon teal"><CheckCircle2 size={19} /></span>
            <small>Successful · loaded records</small>
            <strong>{summary.successful}</strong>
          </article>
          <article className="kp-portal-stat-card">
            <span className="kp-portal-stat-icon"><Clock3 size={19} /></span>
            <small>Pending · loaded records</small>
            <strong>{summary.pending}</strong>
          </article>
          <article className="kp-portal-stat-card">
            <span className="kp-portal-stat-icon"><ShieldAlert size={19} /></span>
            <small>Failed / reversed · loaded records</small>
            <strong>{summary.failed}</strong>
          </article>
          <article className="kp-portal-stat-card">
            <span className="kp-portal-stat-icon"><Banknote size={19} /></span>
            <small>Awaiting owner review · loaded records</small>
            <strong>{summary.awaiting}</strong>
          </article>
        </div>

        <section className="kp-portal-panel">
          <div className="kp-portal-panel-heading" style={{ flexWrap: "wrap" }}>
            <div>
              <h2><ClipboardList size={18} /> All withdrawals</h2>
              <p>{filtered.length} matching record{filtered.length === 1 ? "" : "s"} in the loaded pages.</p>
            </div>
            <label style={{ display: "grid", gap: 6, minWidth: 260, fontSize: 12, fontWeight: 700 }}>
              Search customers or references
              <input
                type="search"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder="Name, phone, reference or bank"
                style={{ minWidth: 260, border: "1px solid var(--line,#e5e9f2)", borderRadius: 9, padding: "9px 10px", background: "var(--panel,#fff)", color: "var(--text,#172033)", font: "inherit" }}
              />
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, fontWeight: 700 }}>
              Status
              <select
                value={statusFilter}
                onChange={(event) => setStatusFilter(event.target.value)}
                style={{ minWidth: 180, border: "1px solid var(--line,#e5e9f2)", borderRadius: 9, padding: "9px 10px", background: "var(--panel,#fff)", color: "var(--text,#172033)" }}
              >
                <option value="all">All statuses</option>
                <option value="awaiting_owner_approval">Awaiting owner approval</option>
                <option value="pending">Pending</option>
                <option value="successful">Successful</option>
                <option value="failed">Failed</option>
                <option value="reversed">Reversed</option>
              </select>
            </label>
          </div>

          {loadingRows ? (
            <div className="kp-portal-empty"><p>Loading withdrawal records...</p></div>
          ) : filtered.length === 0 ? (
            <div className="kp-portal-empty">
              <ClipboardList size={22} />
              <p>No withdrawals match this filter in the loaded records.</p>
            </div>
          ) : (
            <div style={{ display: "grid", gap: 12 }}>
              {filtered.map((item) => {
                const needsOwnerApproval = item.ownerApprovalStatus === "pending_owner"
                  && item.internalStatus === "reserved";
                const isCritical = item.riskTier === "critical";
                const isBusy = approvingId === item.id;
                const providerReportsSuccess = item.status === "pending" && item.providerStatus === "success";
                return (
                  <article key={item.id} style={{ border: "1px solid var(--line,#e8ebf3)", borderRadius: 14, padding: 18, display: "grid", gap: 14 }}>
                    <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 16, flexWrap: "wrap" }}>
                      <div style={{ minWidth: 260, flex: 1 }}>
                        <b style={{ fontSize: 15 }}>{item.customerFullName || "Profile name unavailable"}</b>
                        <div style={{ marginTop: 4, color: "var(--muted,#69718a)", fontSize: 12 }}>
                          {item.customerPhone || "Phone unavailable"} · Submitted {formatDate(item.createdAt)}
                        </div>
                        <div style={{ marginTop: 8, fontSize: 12, lineHeight: 1.6 }}>
                          <b>{item.beneficiary.accountName}</b> · {item.beneficiary.bankName} ···· {item.beneficiary.accountNumberLast4}
                        </div>
                        <div style={{ marginTop: 5, color: "var(--muted,#69718a)", fontSize: 11, wordBreak: "break-all" }}>
                          Reference: {item.reference}
                        </div>
                      </div>
                      <div style={{ minWidth: 170, textAlign: "right" }}>
                        <strong style={{ display: "block", fontSize: 17 }}>{formatNaira(item.amountMinor)}</strong>
                        <span style={{ display: "block", marginTop: 4, fontSize: 11, color: "var(--muted,#69718a)" }}>
                          Fee {formatNaira(item.feeMinor)} · Net {formatNaira(item.transferAmountMinor)}
                        </span>
                        <span style={{ display: "inline-flex", marginTop: 8, padding: "5px 8px", borderRadius: 999, background: item.status === "successful" ? "#eaf8ef" : item.status === "failed" || item.status === "reversed" ? "#fff0ef" : "#eef3ff", color: item.status === "successful" ? "#167344" : item.status === "failed" || item.status === "reversed" ? "#ad3434" : "#175bd5", fontSize: 10, fontWeight: 800 }}>
                          {providerReportsSuccess ? "Pending · Paystack reports success" : statusLabel(item.status)}
                        </span>
                        <span style={{ display: "block", marginTop: 6, fontSize: 10, color: "var(--muted,#69718a)" }}>
                          Risk: {riskLabel(item.riskTier)}
                        </span>
                      </div>
                    </div>

                    {providerReportsSuccess ? (
                      <div style={{ padding: 13, borderRadius: 11, background: "#fff8e8", border: "1px solid #f0d9a8", color: "#79520b", fontSize: 12 }}>
                        <b>Paystack reports success, but KizzPay has not completed its verification and ledger settlement.</b>
                        <div style={{ marginTop: 5 }}>
                          {item.providerVerificationReason
                            ? verificationReasonLabel(item.providerVerificationReason)
                            : "The provider result is awaiting a complete KizzPay verification check."}
                          {item.providerReportedAmountMinor !== null && item.providerReportedAmountMinor !== undefined
                            ? ` Paystack amount: ${formatNaira(item.providerReportedAmountMinor)}; expected payout: ${formatNaira(item.transferAmountMinor)}.`
                            : ""}
                        </div>
                        <div style={{ marginTop: 5 }}>Do not create another withdrawal for this request while it is being reconciled.</div>
                      </div>
                    ) : null}

                    {item.ledgerIntegrity !== "verified" && item.ledgerIntegrity !== "not_applicable" ? (
                      <div style={{ padding: 13, borderRadius: 11, background: "#fff8e8", border: "1px solid #f0d9a8", color: "#79520b", fontSize: 12 }}>
                        <b>Withdrawal ledger integrity requires review.</b>
                        <div style={{ marginTop: 5 }}>
                          {ledgerIntegrityLabel(item.ledgerIntegrity)}. This is a read-only warning; no wallet balance or transaction record was changed.
                        </div>
                      </div>
                    ) : null}

                    {item.reservationIntegrity !== "verified" ? (
                      <div style={{ padding: 13, borderRadius: 11, background: "#fff8e8", border: "1px solid #f0d9a8", color: "#79520b", fontSize: 12 }}>
                        <b>Customer reservation consistency requires review.</b>
                        <div style={{ marginTop: 5 }}>
                          {reservationIntegrityLabel(item.reservationIntegrity)}. This compares the customer's aggregate active withdrawal requests with the Spend Wallet reserved balance. It does not change either record.
                        </div>
                      </div>
                    ) : null}

                    <div style={{ display: "flex", flexWrap: "wrap", gap: 16, borderTop: "1px solid var(--line,#e8ebf3)", paddingTop: 10, color: "var(--muted,#69718a)", fontSize: 11 }}>
                      <span>Paystack status: {item.providerStatus || "Not initiated"}</span>
                      <span>Ledger journal: {ledgerIntegrityLabel(item.ledgerIntegrity)}</span>
                      <span>Reservation: {reservationIntegrityLabel(item.reservationIntegrity)}</span>
                      {item.providerVerificationReason ? <span>Verification: {verificationReasonLabel(item.providerVerificationReason)}</span> : null}
                      {item.providerReportedAmountMinor !== null && item.providerReportedAmountMinor !== undefined
                        ? <span>Paystack amount: {formatNaira(item.providerReportedAmountMinor)} · Expected payout: {formatNaira(item.transferAmountMinor)}</span>
                        : null}
                      <span>Settled: {formatDate(item.settledAt)}</span>
                      {item.ownerApprovedAt ? <span>Owner approved: {formatDate(item.ownerApprovedAt)}</span> : null}
                    </div>

                    {needsOwnerApproval && !canApproveHighValue ? (
                      <div style={{ padding: 13, borderRadius: 11, background: "var(--panel-soft,#f5f7fb)", color: "var(--muted,#69718a)", fontSize: 11 }}>
                        This high-value request is held for approval by the configured owner. The amount remains reserved until it is approved.
                      </div>
                    ) : null}
                    {needsOwnerApproval && canApproveHighValue ? (
                      <form
                        onSubmit={(event) => {
                          event.preventDefault();
                          void approveWithdrawal(item);
                        }}
                        style={{ display: "grid", gap: 10, padding: 14, borderRadius: 12, background: "var(--panel-soft,#f5f7fb)" }}
                      >
                        <div>
                          <b style={{ fontSize: 13 }}>Owner approval required</b>
                          <p style={{ margin: "5px 0 0", color: "var(--muted,#69718a)", fontSize: 11, lineHeight: 1.5 }}>
                            The full amount remains reserved. Re-authenticate the owner account before allowing Paystack Test Mode initiation.
                            {isCritical ? " This critical request also requires its exact reference below." : ""}
                          </p>
                        </div>
                        <label style={{ display: "grid", gap: 6, maxWidth: 390 }}>
                          <span style={{ fontSize: 11, fontWeight: 800 }}>Owner account password</span>
                          <input
                            type="password"
                            autoComplete="current-password"
                            value={passwords[item.id] || ""}
                            onChange={(event) => setPasswords((current) => ({ ...current, [item.id]: event.target.value }))}
                            required
                            style={{ minHeight: 42, padding: "9px 11px", border: "1px solid var(--line,#e5e9f2)", borderRadius: 9, background: "var(--panel,#fff)", color: "var(--text,#172033)" }}
                          />
                        </label>
                        {isCritical ? (
                          <label style={{ display: "grid", gap: 6, maxWidth: 520 }}>
                            <span style={{ fontSize: 11, fontWeight: 800 }}>Type the exact withdrawal reference</span>
                            <input
                              type="text"
                              autoComplete="off"
                              value={criticalReferences[item.id] || ""}
                              onChange={(event) => setCriticalReferences((current) => ({ ...current, [item.id]: event.target.value }))}
                              placeholder={item.reference}
                              required
                              style={{ minHeight: 42, padding: "9px 11px", border: "1px solid var(--line,#e5e9f2)", borderRadius: 9, background: "var(--panel,#fff)", color: "var(--text,#172033)", fontFamily: "monospace" }}
                            />
                          </label>
                        ) : null}
                        <button type="submit" className="kp-portal-secondary" disabled={isBusy} style={{ justifySelf: "start" }}>
                          <ShieldCheck size={15} /> {isBusy ? "Re-authenticating and approving..." : "Re-authenticate and approve"}
                        </button>
                      </form>
                    ) : null}
                  </article>
                );
              })}
            </div>
          )}

          {nextCursor ? (
            <div style={{ display: "flex", justifyContent: "center", marginTop: 18 }}>
              <button
                type="button"
                className="kp-portal-secondary"
                onClick={() => loadPage(nextCursor, true).catch((caught) => setError(caught instanceof Error ? caught.message : "More records could not be loaded."))}
                disabled={loadingMore || Boolean(approvingId)}
              >
                <RefreshCw size={15} /> {loadingMore ? "Loading..." : "Load more withdrawals"}
              </button>
            </div>
          ) : null}
        </section>
      </div>
    </main>
  );
}

"use client";

import AppLoading from "@/components/AppLoading";
import { FormEvent, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, ClipboardList, RefreshCw, Search, ShieldCheck } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";

type RefundRecord = {
  providerRefundId: number;
  transactionId: number;
  status: string;
  amountMinor: number;
  currency: "NGN";
  domain: "test";
  refundReference: string | null;
  providerUpdatedAt: string;
};
type PaymentSummary = {
  reference: string;
  amountMinor: number;
  currency: "NGN";
  paymentStatus: string;
  createdAt: string;
  refundStatus: string | null;
  refundAmountMinor: number | null;
  refundProcessedAmountMinor: number;
  refundRecordCount: number | null;
  refundSettlementRequired: boolean;
  journalStatus: "available" | "no_refund_records" | "legacy_summary_only" | "not_started";
  transactionAmountMinor: number;
};
type RefundHistoryPage = {
  payment: PaymentSummary;
  refunds: RefundRecord[];
  hasMore: boolean;
  nextCursor: string | null;
  pageSize: number;
};

const apiBase = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";

function formatNaira(amountMinor: number | null) {
  if (amountMinor === null) return "Unavailable";
  return new Intl.NumberFormat("en-NG", {
    style: "currency", currency: "NGN", minimumFractionDigits: 2, maximumFractionDigits: 2,
  }).format(amountMinor / 100);
}
function dateLabel(value: string | null) {
  if (!value) return "Not recorded";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Time unavailable" : date.toLocaleString("en-NG");
}
function statusLabel(value: string | null) {
  return value ? value.replaceAll("_", " ") : "No refund recorded";
}

export default function AdminRefundHistoryPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [checking, setChecking] = useState(true);
  const [desktop, setDesktop] = useState(true);
  const [reference, setReference] = useState("");
  const [searchedReference, setSearchedReference] = useState("");
  const [payment, setPayment] = useState<PaymentSummary | null>(null);
  const [refunds, setRefunds] = useState<RefundRecord[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const updateViewport = () => setDesktop(window.matchMedia("(min-width: 1024px)").matches);
    updateViewport();
    window.addEventListener("resize", updateViewport);
    return () => window.removeEventListener("resize", updateViewport);
  }, []);

  const requestPage = useCallback(async (paymentReference: string, cursor?: string): Promise<RefundHistoryPage> => {
    if (!user) throw new Error("Your super-admin session has expired. Sign in again.");
    const token = await user.getIdToken();
    const query = new URLSearchParams({ reference: paymentReference });
    if (cursor) query.set("cursor", cursor);
    const response = await fetch(apiBase + "/api/admin/refund-history/page?" + query.toString(), {
      headers: { Authorization: "Bearer " + token }, cache: "no-store",
    });
    const result = await response.json().catch(() => ({}));
    if (response.status === 401) {
      router.replace("/admin/login");
      throw new Error("Your administrator session has expired. Sign in again.");
    }
    if (response.status === 403) {
      router.replace("/admin");
      throw new Error("Refund history is restricted to the configured super administrator.");
    }
    if (!response.ok) throw new Error(result.error || "Refund history could not be loaded.");
    return result as RefundHistoryPage;
  }, [user, router]);

  const search = useCallback(async (paymentReference: string) => {
    const normalized = paymentReference.trim();
    setBusy(true);
    setError("");
    setPayment(null);
    setRefunds([]);
    setNextCursor(null);
    setHasMore(false);
    setSearchedReference(normalized);
    try {
      const result = await requestPage(normalized);
      setPayment(result.payment);
      setRefunds(Array.isArray(result.refunds) ? result.refunds : []);
      setNextCursor(typeof result.nextCursor === "string" ? result.nextCursor : null);
      setHasMore(result.hasMore === true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Refund history could not be loaded.");
    } finally {
      setBusy(false);
    }
  }, [requestPage]);

  const loadMore = useCallback(async () => {
    if (!nextCursor || !searchedReference || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await requestPage(searchedReference, nextCursor);
      setRefunds((current) => {
        const ids = new Set(current.map((item) => item.providerRefundId));
        const incoming = Array.isArray(result.refunds) ? result.refunds : [];
        return [...current, ...incoming.filter((item) => !ids.has(item.providerRefundId))];
      });
      setNextCursor(typeof result.nextCursor === "string" ? result.nextCursor : null);
      setHasMore(result.hasMore === true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Older refund records could not be loaded.");
    } finally {
      setBusy(false);
    }
  }, [nextCursor, searchedReference, busy, requestPage]);

  useEffect(() => {
    if (loading) return;
    if (!user) {
      router.replace("/admin/login");
      setChecking(false);
      return;
    }
    setChecking(false);
  }, [user, loading, router]);

  function handleSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void search(reference);
  }

  if (loading || checking) return <AppLoading message="Verifying super-administrator access..." />;
  if (!desktop) return (
    <main className="kp-portal-loading">
      <ShieldCheck size={25} />
      <h2>Desktop access required</h2>
      <p>Per-refund history is restricted to the super-admin desktop review portal.</p>
      <Link href="/admin">Return to admin overview</Link>
    </main>
  );

  return (
    <main className="kp-portal-subpage">
      <header className="kp-portal-sub-topbar">
        <Link href="/admin"><ArrowLeft size={18} /> Admin overview</Link>
        <span><ShieldCheck size={17} /> Super admin · Read-only</span>
      </header>
      <div className="kp-portal-sub-content">
        <div className="kp-portal-sub-heading">
          <div>
            <span className="kp-portal-kicker">PAYMENTS · RECONCILIATION</span>
            <h1>Refund history</h1>
            <p>Inspect each recorded Test Mode refund by its KizzPay payment reference. This page cannot issue refunds, change payment states or alter wallet records.</p>
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Link href="/admin/refund-history-access" className="kp-portal-secondary">Access audit</Link>
            {payment && <button type="button" className="kp-portal-secondary" onClick={() => void search(searchedReference)} disabled={busy}>
              <RefreshCw size={16} /> {busy ? "Refreshing..." : "Refresh"}
            </button>}
          </div>
        </div>

        <section className="kp-portal-panel">
          <form onSubmit={handleSearch} style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "end" }}>
            <label style={{ display: "grid", gap: 6, flex: "1 1 360px", fontSize: 12, fontWeight: 700 }}>
              KizzPay payment reference
              <input
                value={reference}
                onChange={(event) => setReference(event.target.value)}
                placeholder="kizzpay_..."
                autoComplete="off"
                spellCheck={false}
                style={{ minWidth: 260, border: "1px solid var(--line,#e5e9f2)", borderRadius: 9, padding: "10px 12px", background: "var(--panel,#fff)", color: "var(--text,#172033)", font: "inherit" }}
              />
            </label>
            <button type="submit" className="kp-portal-secondary" disabled={busy || !reference.trim()}>
              <Search size={16} /> {busy ? "Searching..." : "Find refund history"}
            </button>
          </form>
        </section>

        {error && <p className="kp-portal-feedback" role="alert">{error}</p>}
        {payment && <>
          <div className="kp-portal-stats">
            <article className="kp-portal-stat-card"><span className="kp-portal-stat-icon"><ClipboardList size={19} /></span><small>Payment state</small><strong style={{ textTransform: "capitalize" }}>{statusLabel(payment.paymentStatus)}</strong><p>{formatNaira(payment.amountMinor)} · created {dateLabel(payment.createdAt)}</p></article>
            <article className="kp-portal-stat-card"><span className="kp-portal-stat-icon"><RefreshCw size={19} /></span><small>Refund state</small><strong style={{ textTransform: "capitalize" }}>{statusLabel(payment.refundStatus)}</strong><p>{formatNaira(payment.refundAmountMinor)} total processed + active exposure</p></article>
            <article className="kp-portal-stat-card"><span className="kp-portal-stat-icon"><ShieldCheck size={19} /></span><small>Processed refund total</small><strong>{formatNaira(payment.refundProcessedAmountMinor)}</strong><p>{payment.refundRecordCount === null ? "Older aggregate record" : payment.refundRecordCount + " individual refund record(s)"}</p></article>
          </div>
          {payment.journalStatus === "legacy_summary_only" && <section className="kp-portal-notice"><span><ClipboardList size={19} /></span><div><b>Legacy aggregate only</b><p>This payment has an older refund summary but no independent per-refund journal records. The view does not invent or reconstruct missing refund IDs.</p></div></section>}
          {payment.refundSettlementRequired && <section className="kp-portal-notice"><span><ShieldCheck size={19} /></span><div><b>Wallet reconciliation is flagged</b><p>A processed refund is associated with a previously credited payment. This page only reports the stored flag; it does not make a wallet or ledger adjustment.</p></div></section>}
          <section className="kp-portal-panel">
            <div className="kp-portal-panel-heading"><div><h2><ClipboardList size={18} /> Individual provider refunds</h2><p>Newest provider update first · maximum 50 records per page · Test Mode metadata only.</p></div></div>
            {refunds.length === 0 ? (
              <p className="kp-portal-empty">{payment.journalStatus === "not_started" || payment.journalStatus === "no_refund_records"
                ? "No individual refund records are stored for this payment."
                : payment.journalStatus === "legacy_summary_only"
                  ? "No independent refund rows are available for this legacy payment."
                  : "No refund rows were returned for this payment."}</p>
            ) : refunds.map((refund) => (
              <article className="kp-portal-promo-row" key={refund.providerRefundId}>
                <div className="kp-portal-promo-placeholder"><ClipboardList size={20} /></div>
                <div className="kp-portal-promo-copy">
                  <b>Refund #{refund.providerRefundId} · {statusLabel(refund.status)}</b>
                  <span>Amount: {formatNaira(refund.amountMinor)}</span>
                  <span>Provider update: {dateLabel(refund.providerUpdatedAt)}</span>
                  <span>Provider refund reference: {refund.refundReference || "Not yet assigned"}</span>
                  <span>Provider transaction ID: {refund.transactionId}</span>
                  <span>Environment: {refund.domain} · {refund.currency}</span>
                </div>
                <span className="kp-portal-status">{statusLabel(refund.status)}</span>
              </article>
            ))}
            {hasMore && <div style={{ display: "flex", justifyContent: "center", paddingTop: 16 }}>
              <button type="button" className="kp-portal-secondary" onClick={() => void loadMore()} disabled={busy}>
                {busy ? "Loading..." : "Load older refunds"}
              </button>
            </div>}
          </section>
        </>}
        {!payment && !error && !searchedReference && <section className="kp-portal-notice"><span><ShieldCheck size={19} /></span><div><b>Read-only reconciliation</b><p>Search by the exact KizzPay payment reference. Customer identifiers, provider notes, raw payloads and wallet action controls are intentionally not displayed.</p></div></section>}
      </div>
    </main>
  );
}

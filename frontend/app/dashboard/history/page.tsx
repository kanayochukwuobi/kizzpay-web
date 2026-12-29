"use client";


import AppLoading from "@/components/AppLoading";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, CheckCircle2, ChevronDown, Clock3, Download, Filter, Percent, ReceiptText, X, XCircle } from "lucide-react";
import Image from "next/image";
import { useAuth } from "@/components/AuthProvider";
import { useKizzPayTheme } from "@/lib/useKizzPayTheme";
import "./history.css";

type Transaction = {
  id: string;
  type: string;
  description: string;
  walletType: string;
  currency: string;
  direction: "credit" | "debit";
  amountMinor: number;
  createdAt: string;
  status: string;
  paymentReference?: string;
  reference?: string;
};

const title = (value: string) => (value || "transaction").replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
const money = (amountMinor: number, currency: string) => new Intl.NumberFormat("en-NG", { style: "currency", currency, minimumFractionDigits: 2 }).format(amountMinor / 100);
const parseTransactionDate = (value: unknown): Date | null => {
  if (value === null || value === undefined || value === "") return null;
  let candidate: unknown = value;
  if (candidate && typeof candidate === "object") {
    const timestamp = candidate as { toDate?: () => Date; seconds?: number; _seconds?: number };
    if (typeof timestamp.toDate === "function") candidate = timestamp.toDate();
    else if (typeof timestamp.seconds === "number") candidate = timestamp.seconds * 1000;
    else if (typeof timestamp._seconds === "number") candidate = timestamp._seconds * 1000;
  }
  const date = candidate instanceof Date ? candidate : new Date(candidate as string | number);
  return Number.isNaN(date.getTime()) ? null : date;
};
const monthKey = (value: string) => {
  const date = parseTransactionDate(value);
  return !date ? "unknown" : `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
};
const monthName = (key: string) => {
  const match = /^(\d{4})-(\d{2})$/.exec(key);
  if (!match) return "Date unavailable";
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (!Number.isInteger(year) || month < 1 || month > 12) return "Date unavailable";
  return new Intl.DateTimeFormat("en-NG", { month: "long", year: "numeric" }).format(new Date(year, month - 1, 1));
};
const dateLabel = (value: string) => {
  const date = parseTransactionDate(value);
  return !date ? "Date unavailable" : new Intl.DateTimeFormat("en-NG", { month: "short", day: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true }).format(date);
};
const iconFor = (_item: Transaction) => <Image src="/images/kizzpay-logo.png" alt="KizzPay" width={25} height={25} className="kp-transaction-brand-icon" />;

function isAbandonedFundingTransaction(item: Transaction) {
  const isFundingRecord = item.type.toLowerCase().includes("funding")
    || Boolean(item.paymentReference || item.reference?.startsWith("kizzpay_"));
  return isFundingRecord && item.status.toLowerCase() === "abandoned";
}


const FUNDING_RECONCILE_COOLDOWN_MS = 60_000;
const fundingReconcileCooldowns = new Map<string, number>();

function fundingReconcileStorageKey(uid: string) {
  return `kizzpay:funding-reconcile-until:${uid}`;
}

function claimFundingReconcileSlot(uid: string) {
  const now = Date.now();
  const key = fundingReconcileStorageKey(uid);
  let storedUntil = 0;
  try {
    storedUntil = Number(window.localStorage.getItem(key) || 0);
  } catch {
    // Continue with the in-memory guard if browser storage is unavailable.
  }
  const cooldownUntil = Math.max(storedUntil, fundingReconcileCooldowns.get(uid) || 0);
  if (cooldownUntil > now) return false;

  const nextAllowedAt = now + FUNDING_RECONCILE_COOLDOWN_MS;
  fundingReconcileCooldowns.set(uid, nextAllowedAt);
  try {
    window.localStorage.setItem(key, String(nextAllowedAt));
  } catch {
    // The in-memory guard still prevents duplicate requests in this runtime.
  }
  return true;
}

function extendFundingReconcileCooldown(uid: string, retryAfter: string | null) {
  const seconds = Number(retryAfter);
  if (!Number.isFinite(seconds) || seconds <= 0) return;
  const nextAllowedAt = Date.now() + (Math.ceil(seconds) + 2) * 1000;
  fundingReconcileCooldowns.set(uid, nextAllowedAt);
  try {
    window.localStorage.setItem(fundingReconcileStorageKey(uid), String(nextAllowedAt));
  } catch {
    // The in-memory guard remains active when browser storage is unavailable.
  }
}

type HistoryOption = { value: string; label: string };
function HistoryDropdown({ label, value, options, onChange }: { label: string; value: string; options: HistoryOption[]; onChange: (value: string) => void }) {
  const [open, setOpen] = useState(false);
  const selected = options.find((option) => option.value === value) || options[0];
  return (
    <div className="kp-history-dropdown">
      <button type="button" className={open ? "kp-history-dropdown-trigger open" : "kp-history-dropdown-trigger"} aria-label={label} aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen((current) => !current)}>
        <span>{selected?.label || label}</span><ChevronDown size={15} />
      </button>
      {open && <>
        <button type="button" className="kp-history-dropdown-dismiss" aria-label={`Close ${label} options`} onClick={() => setOpen(false)} />
        <div className="kp-history-dropdown-menu" role="listbox" aria-label={label}>
          {options.map((option) => <button type="button" role="option" aria-selected={value === option.value} key={option.value} className={value === option.value ? "selected" : ""} onClick={() => { onChange(option.value); setOpen(false); }}>
            <span>{option.label}</span>
          </button>)}
        </div>
      </>}
    </div>
  );
}

export default function TransactionHistoryPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const { theme } = useKizzPayTheme();
  const [typeFilter, setTypeFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [walletFilter, setWalletFilter] = useState("all");
  const [showMoreFilters, setShowMoreFilters] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [draftType, setDraftType] = useState("all");
  const [draftStatus, setDraftStatus] = useState("all");
  const [draftWallet, setDraftWallet] = useState("all");
  const [startDate, setStartDate] = useState(() => `${new Date().getFullYear()}-01-01`);
  const [endDate, setEndDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [minAmount, setMinAmount] = useState("");
  const [maxAmount, setMaxAmount] = useState("");
  const [showAnalysis, setShowAnalysis] = useState(false);
  const [selectedMonth, setSelectedMonth] = useState(() => monthKey(new Date().toISOString()));

  useEffect(() => { if (!loading && !user) router.replace("/login"); }, [loading, user, router]);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    async function load() {
      setBusy(true); setError("");
      try {
        const token = await user!.getIdToken();
        const api = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
        const authHeaders = { Authorization: `Bearer ${token}` };
        let attempts: any[] = [];
        // Reconcile a bounded batch of recent unresolved attempts before loading
        // ledger history, so delayed success can repair stale local statuses.
        try {
          const initialAttemptsResponse = await fetch(`${api}/api/wallet-funding/attempts?limit=50`, { headers: authHeaders, cache: "no-store" });
          if (initialAttemptsResponse.ok) {
            const initialAttemptsData = await initialAttemptsResponse.json();
            attempts = Array.isArray(initialAttemptsData.attempts) ? initialAttemptsData.attempts : [];
            const reconciliationEnabled = initialAttemptsData.reconciliationEnabled === true;
            const references = attempts
              .filter((attempt) => attempt && typeof attempt.reference === "string"
                && /^kizzpay_[a-f0-9]{32}$/.test(attempt.reference)
                && (["pending", "failed", "abandoned", "cancelled", "initialization_failed"].includes(attempt.status)
                  || ["pending", "processing", "needs_attention"].includes(attempt.refundStatus)))
              .slice(0, 5)
              .map((attempt) => attempt.reference);
            if (reconciliationEnabled && references.length && claimFundingReconcileSlot(user!.uid)) {
              const reconcileResponse = await fetch(`${api}/api/wallet-funding/reconcile`, {
                method: "POST",
                headers: { ...authHeaders, "Content-Type": "application/json" },
                body: JSON.stringify({ references }),
                cache: "no-store",
              });
              if (reconcileResponse.status === 429) {
                extendFundingReconcileCooldown(user!.uid, reconcileResponse.headers.get("Retry-After"));
              }
            }
          }
        } catch { /* Show saved history if provider reconciliation is unavailable. */ }

        const [response, refreshedAttemptsResponse] = await Promise.all([
          fetch(`${api}/api/wallets/history?limit=50`, { headers: authHeaders, cache: "no-store" }),
          fetch(`${api}/api/wallet-funding/attempts?limit=50`, { headers: authHeaders, cache: "no-store" }).catch(() => null),
        ]);
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Unable to load history.");
        const records = (Array.isArray(data.transactions) ? data.transactions as Transaction[] : [])
        .filter((item) => !isAbandonedFundingTransaction(item));
        if (refreshedAttemptsResponse?.ok) {
          const refreshedAttemptsData = await refreshedAttemptsResponse.json();
          attempts = Array.isArray(refreshedAttemptsData.attempts) ? refreshedAttemptsData.attempts : attempts;
        }
        for (const attempt of attempts) {
          if (!attempt || typeof attempt.reference !== "string" || !Number.isSafeInteger(attempt.amountMinor)) continue;
          const refundStatus = typeof attempt.refundStatus === "string" ? attempt.refundStatus : null;
          const displayStatus = attempt.status === "abandoned" ? "abandoned"
            : attempt.refundSettlementRequired === true ? "refund_review"
              : ["pending", "processing", "needs_attention"].includes(refundStatus || "") ? "refund_pending"
                : refundStatus === "processed" ? (attempt.status === "credited" ? "refund_review" : "refunded")
                  : refundStatus === "partially_refunded" ? "partially_refunded"
                    : attempt.status === "initialization_failed" ? "failed" : attempt.status;
          const existingIndex = records.findIndex((record) =>
            record.reference === attempt.reference || record.paymentReference === attempt.reference);
          if (displayStatus === "abandoned") {
            if (existingIndex >= 0) records.splice(existingIndex, 1);
            continue;
          }
          if (existingIndex >= 0) {
            if (refundStatus && ["refund_pending", "refunded", "partially_refunded", "refund_review"].includes(displayStatus)) {
              records[existingIndex] = { ...records[existingIndex], status: displayStatus, paymentReference: attempt.reference };
            }
            continue;
          }
          if (!["pending", "failed", "cancelled", "initialization_failed", "refunded", "partially_refunded", "refund_pending", "refund_review"].includes(displayStatus)) continue;
          records.push({
            id: "payment_" + attempt.reference,
            paymentReference: attempt.reference,
            reference: attempt.reference,
            type: "wallet_funding",
            description: "Wallet Funding",
            walletType: "spend",
            currency: "NGN",
            direction: "credit",
            amountMinor: attempt.amountMinor,
            createdAt: attempt.createdAt,
            status: displayStatus,
          });
        }
        records.sort((a, b) => (parseTransactionDate(b.createdAt)?.getTime() ?? 0) - (parseTransactionDate(a.createdAt)?.getTime() ?? 0));
        if (!cancelled) {
          setTransactions(records);
          setNextCursor(typeof data.nextCursor === "string" ? data.nextCursor : null);
          setSelectedMonth(records[0] ? monthKey(records[0].createdAt) : monthKey(new Date().toISOString()));
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "Unable to load history.");
      } finally { if (!cancelled) setBusy(false); }
    }
    load();
    return () => { cancelled = true; };
  }, [user]);

  async function loadMoreTransactions() {
    if (!user || !nextCursor || loadingMore) return;
    setLoadingMore(true);
    setError("");
    try {
      const token = await user.getIdToken();
      const api = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
      const response = await fetch(
        `${api}/api/wallets/history?limit=50&cursor=${encodeURIComponent(nextCursor)}`,
        { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" },
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Unable to load more transactions.");
      const records = (Array.isArray(data.transactions) ? data.transactions as Transaction[] : [])
        .filter((item) => !isAbandonedFundingTransaction(item));
      setTransactions((current) => {
        const existing = new Set(current.map((item) => item.id));
        return [...current, ...records.filter((item) => !existing.has(item.id))];
      });
      setNextCursor(typeof data.nextCursor === "string" ? data.nextCursor : null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load more transactions.");
    } finally {
      setLoadingMore(false);
    }
  }

  const months = useMemo(() => Array.from(new Set(transactions.map((item) => monthKey(item.createdAt)))).sort().reverse(), [transactions]);
  const types = useMemo(() => Array.from(new Set(transactions.map((item) => item.type).filter(Boolean))).sort(), [transactions]);
  const wallets = useMemo(() => Array.from(new Set(transactions.map((item) => item.walletType).filter(Boolean))).sort(), [transactions]);
  const monthTransactions = useMemo(() => transactions.filter((item) => monthKey(item.createdAt) === selectedMonth), [transactions, selectedMonth]);
  const filtered = useMemo(() => monthTransactions.filter((item) => {
    const date = parseTransactionDate(item.createdAt);
    const amount = item.amountMinor / 100;
    return (typeFilter === "all" || item.type === typeFilter) &&
      (statusFilter === "all" || item.status.toLowerCase() === statusFilter) &&
      (walletFilter === "all" || item.walletType === walletFilter) &&
      (!startDate || (date !== null && date >= new Date(startDate + "T00:00:00"))) &&
      (!endDate || (date !== null && date <= new Date(endDate + "T23:59:59"))) &&
      (minAmount === "" || amount >= Number(minAmount)) &&
      (maxAmount === "" || amount <= Number(maxAmount));
  }), [monthTransactions, typeFilter, statusFilter, walletFilter, startDate, endDate, minAmount, maxAmount]);
  const currency = monthTransactions[0]?.currency || "NGN";
  const incoming = monthTransactions.filter((item) => item.status === "successful" && item.direction === "credit" && item.currency === currency).reduce((sum, item) => sum + item.amountMinor, 0);
  const outgoing = monthTransactions.filter((item) => item.status === "successful" && item.direction === "debit" && item.currency === currency).reduce((sum, item) => sum + item.amountMinor, 0);

  function downloadCsv() {
    const rows = [["Description", "Type", "Date", "Direction", "Amount", "Currency", "Status", "Account", "Reference"], ...filtered.map((item) => [
      item.description || item.type, item.type, item.createdAt, item.direction, (item.amountMinor / 100).toFixed(2), item.currency, item.status, item.walletType, item.id
    ])];
    const csv = rows.map((row) => row.map((cell) => `"${String(cell ?? "").replaceAll('"', '""')}"`).join(",")).join("\r\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.href = url; anchor.download = `kizzpay-transactions-${selectedMonth || "all"}.csv`; anchor.click();
    URL.revokeObjectURL(url);
  }

  if (loading || !user) return <AppLoading message="Loading your transaction history..." />;

  return (
    <main data-theme={theme} className="kp-general-history">
      <header className="kp-history-topbar kp-customer-page-header">
        <Link href="/dashboard" aria-label="Back to dashboard"><ArrowLeft size={21} /></Link>
        <h1>Transactions</h1>
        <button className="kp-history-download" onClick={downloadCsv} disabled={busy || filtered.length === 0}><Download size={17} /> Download</button>
      </header>

      <section className="kp-history-filters" aria-label="Transaction filters">
        <HistoryDropdown label="Transaction type" value={typeFilter} onChange={setTypeFilter} options={[{ value: "all", label: "All Types" }, ...types.map((type) => ({ value: type, label: title(type) }))]} />
        <HistoryDropdown label="Transaction status" value={statusFilter} onChange={setStatusFilter} options={[{ value: "all", label: "All Status" }, { value: "successful", label: "Successful" }, { value: "pending", label: "Pending" }, { value: "refund_pending", label: "Refund Pending" }, { value: "refunded", label: "Refunded" }, { value: "partially_refunded", label: "Partially Refunded" }, { value: "refund_review", label: "Refund Review" }, { value: "failed", label: "Failed" }, { value: "reversed", label: "Reversed" }]} />
        <button className={filterOpen ? "kp-history-filter-button active" : "kp-history-filter-button"} onClick={() => { setDraftType(typeFilter); setDraftStatus(statusFilter); setDraftWallet(walletFilter); setFilterOpen(true); }} aria-label="Open filters"><Filter size={21} /></button>
      </section>

      {filterOpen && <div className="kp-filter-backdrop" onClick={() => setFilterOpen(false)}>
        <section className="kp-filter-sheet" role="dialog" aria-modal="true" aria-labelledby="kp-filter-title" onClick={(event) => event.stopPropagation()}>
          <div className="kp-filter-sheet-heading"><h2 id="kp-filter-title">Filters</h2><button onClick={() => setFilterOpen(false)} aria-label="Close filters"><X size={22} /></button></div>
          <div className="kp-filter-scroll">
            <section className="kp-filter-section"><h3>All Types</h3><div className="kp-filter-chips">
              <button className={draftType === "all" ? "selected" : ""} onClick={() => setDraftType("all")}>All Categories</button>
              {types.slice(0, showMoreFilters ? types.length : 8).map((type) => <button key={type} className={draftType === type ? "selected" : ""} onClick={() => setDraftType(type)}>{title(type)}</button>)}
              {types.length > 8 && <button onClick={() => setShowMoreFilters((value) => !value)}>{showMoreFilters ? "Show Less" : "Show More"} <ChevronDown size={14} /></button>}
            </div></section>
            <section className="kp-filter-section"><h3>Status</h3><div className="kp-filter-chips">
              {[["all","All Status"],["successful","Successful"],["pending","Pending"],["refund_pending","Refund Pending"],["refunded","Refunded"],["partially_refunded","Partially Refunded"],["refund_review","Refund Review"],["failed","Failed"],["to_be_paid","To be paid"],["reversed","Reversed"]].map(([value,label]) => <button key={value} className={draftStatus === value ? "selected" : ""} onClick={() => setDraftStatus(value)}>{label}</button>)}
            </div></section>
            <section className="kp-filter-section"><h3>Time Range</h3><div className="kp-filter-range"><input aria-label="Start date" type="date" value={startDate} onChange={(event) => setStartDate(event.target.value)} /><span>–</span><input aria-label="End date" type="date" value={endDate} onChange={(event) => setEndDate(event.target.value)} /></div></section>
            <section className="kp-filter-section"><h3>Amount</h3><div className="kp-filter-range"><input aria-label="Minimum amount" type="number" min="0" placeholder="Min Amount" value={minAmount} onChange={(event) => setMinAmount(event.target.value)} /><span>–</span><input aria-label="Maximum amount" type="number" min="0" placeholder="Max Amount" value={maxAmount} onChange={(event) => setMaxAmount(event.target.value)} /></div></section>
            <section className="kp-filter-section"><h3>Account</h3><div className="kp-filter-chips">{[["all","All Accounts"],...wallets.map((wallet) => [wallet,title(wallet)])].map(([value,label]) => <button key={value} className={draftWallet === value ? "selected" : ""} onClick={() => setDraftWallet(value)}>{label}</button>)}</div></section>
          </div>
          <div className="kp-filter-actions"><button className="reset" onClick={() => { setDraftType("all"); setDraftStatus("all"); setDraftWallet("all"); setStartDate(""); setEndDate(""); setMinAmount(""); setMaxAmount(""); }}>Reset</button><button className="apply" onClick={() => { setTypeFilter(draftType); setStatusFilter(draftStatus); setWalletFilter(draftWallet); setFilterOpen(false); }}>Apply</button></div>
        </section>
      </div>}

      <section className="kp-history-month-card">
        <div className="kp-history-month-heading">
          <div className="kp-history-month-select"><HistoryDropdown label="Select transaction month" value={selectedMonth} onChange={setSelectedMonth} options={(months.length ? months : [selectedMonth]).map((month) => ({ value: month, label: monthName(month) }))} /></div>
          <button className="kp-history-analysis" onClick={() => setShowAnalysis((value) => !value)}><span><Percent size={15} /></span> Analysis</button>
        </div>
        <div className="kp-history-totals"><span>In: <b>{money(incoming, currency)}</b></span><span>Out: <b>{money(outgoing, currency)}</b></span></div>
        {showAnalysis && <div className="kp-history-analysis-panel"><div><small>Money received</small><b>{money(incoming, currency)}</b></div><div><small>Money spent</small><b>{money(outgoing, currency)}</b></div><div><small>Transactions</small><b>{monthTransactions.length}</b></div></div>}
        <div className="kp-history-divider" />
        {busy ? <div className="kp-history-state"><ReceiptText size={27} /><p>Loading transactions...</p></div>
          : error ? <div className="kp-history-state"><p>{error}</p><button onClick={() => window.location.reload()}>Try again</button></div>
          : filtered.length === 0 ? <div className="kp-history-state"><ReceiptText size={30} /><h2>No transactions found</h2></div>
          : <div className="kp-history-list">{filtered.map((item) => (
            <Link className="kp-history-item" href={item.paymentReference ? `/dashboard/fund-wallet?reference=${encodeURIComponent(item.paymentReference)}&amount=${(item.amountMinor / 100).toFixed(2)}` : `/dashboard/history/${encodeURIComponent(item.id)}`} key={item.id}>
              <span className={`kp-history-icon ${item.type.toLowerCase().includes("interest") || item.type.toLowerCase().includes("bonus") ? "special" : ""} ${item.direction}`}>{iconFor(item)}</span>
              <span className="kp-history-copy"><b>{title(item.description || item.type)}</b><small>{dateLabel(item.createdAt)}</small></span>
              <span className="kp-history-amount"><b className={item.direction}>{item.direction === "credit" ? "+" : "−"}{money(item.amountMinor, item.currency)}</b><small className={`kp-history-status ${item.status.toLowerCase()}`}>{item.status === "pending" ? <Clock3 size={11} /> : ["failed", "abandoned", "cancelled", "refunded", "partially_refunded", "refund_review"].includes(item.status) ? <XCircle size={11} /> : ["refund_pending", "pending"].includes(item.status) ? <Clock3 size={11} /> : <CheckCircle2 size={11} />} {title(item.status)}</small></span>
            </Link>
          ))}</div>}
        {nextCursor && !busy && <div className="kp-history-state"><button onClick={loadMoreTransactions} disabled={loadingMore}>{loadingMore ? "Loading..." : "Load more transactions"}</button></div>}
      </section>

    </main>
  );
}

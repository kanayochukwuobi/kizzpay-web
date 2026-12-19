"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowDownLeft, ArrowLeft, ArrowUpRight, CheckCircle2, ChevronDown, Download, Filter, FileText, Percent, ReceiptText } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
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
};

const title = (value: string) => (value || "transaction").replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
const money = (amountMinor: number, currency: string) => new Intl.NumberFormat("en-NG", { style: "currency", currency, minimumFractionDigits: 2 }).format(amountMinor / 100);
const monthKey = (value: string) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "unknown" : `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
};
const monthName = (key: string) => {
  if (key === "unknown") return "Date unavailable";
  const [year, month] = key.split("-").map(Number);
  return new Intl.DateTimeFormat("en-NG", { month: "short", year: "numeric" }).format(new Date(year, month - 1, 1));
};
const dateLabel = (value: string) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Date unavailable" : new Intl.DateTimeFormat("en-NG", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: true }).format(date);
};
const iconFor = (item: Transaction) => {
  const value = `${item.type} ${item.description}`.toLowerCase();
  if (value.includes("interest") || value.includes("bonus")) return <Percent size={21} />;
  if (item.direction === "credit") return <ArrowDownLeft size={22} />;
  if (item.direction === "debit") return <ArrowUpRight size={22} />;
  return <FileText size={20} />;
};

export default function TransactionHistoryPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [theme, setTheme] = useState<"light" | "dark">("dark");
  const [typeFilter, setTypeFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [walletFilter, setWalletFilter] = useState("all");
  const [showMoreFilters, setShowMoreFilters] = useState(false);
  const [showAnalysis, setShowAnalysis] = useState(false);
  const [selectedMonth, setSelectedMonth] = useState("");

  useEffect(() => {
    const sync = () => setTheme(localStorage.getItem("kizzpay-dashboard-theme") === "light" ? "light" : "dark");
    sync();
    window.addEventListener("storage", sync);
    window.addEventListener("kizzpay-theme-change", sync);
    return () => { window.removeEventListener("storage", sync); window.removeEventListener("kizzpay-theme-change", sync); };
  }, []);

  useEffect(() => { if (!loading && !user) router.replace("/login"); }, [loading, user, router]);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    async function load() {
      setBusy(true); setError("");
      try {
        const token = await user!.getIdToken();
        const api = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
        const response = await fetch(`${api}/api/wallets/history`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Unable to load history.");
        const records = Array.isArray(data.transactions) ? data.transactions as Transaction[] : [];
        records.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
        if (!cancelled) {
          setTransactions(records);
          setSelectedMonth(records[0] ? monthKey(records[0].createdAt) : monthKey(new Date().toISOString()));
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "Unable to load history.");
      } finally { if (!cancelled) setBusy(false); }
    }
    load();
    return () => { cancelled = true; };
  }, [user]);

  const months = useMemo(() => Array.from(new Set(transactions.map((item) => monthKey(item.createdAt)))).sort().reverse(), [transactions]);
  const types = useMemo(() => Array.from(new Set(transactions.map((item) => item.type).filter(Boolean))).sort(), [transactions]);
  const wallets = useMemo(() => Array.from(new Set(transactions.map((item) => item.walletType).filter(Boolean))).sort(), [transactions]);
  const monthTransactions = useMemo(() => transactions.filter((item) => monthKey(item.createdAt) === selectedMonth), [transactions, selectedMonth]);
  const filtered = useMemo(() => monthTransactions.filter((item) =>
    (typeFilter === "all" || item.type === typeFilter) &&
    (statusFilter === "all" || item.status.toLowerCase() === statusFilter) &&
    (walletFilter === "all" || item.walletType === walletFilter)
  ), [monthTransactions, typeFilter, statusFilter, walletFilter]);
  const currency = monthTransactions[0]?.currency || "NGN";
  const incoming = monthTransactions.filter((item) => item.direction === "credit" && item.currency === currency).reduce((sum, item) => sum + item.amountMinor, 0);
  const outgoing = monthTransactions.filter((item) => item.direction === "debit" && item.currency === currency).reduce((sum, item) => sum + item.amountMinor, 0);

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

  if (loading || !user) return <main data-theme={theme} className="kp-general-history"><p className="kp-history-loading">Loading your transactions...</p></main>;

  return (
    <main data-theme={theme} className="kp-general-history">
      <header className="kp-history-topbar">
        <Link href="/dashboard" aria-label="Back to dashboard"><ArrowLeft size={21} /></Link>
        <h1>Transactions</h1>
        <button className="kp-history-download" onClick={downloadCsv} disabled={busy || filtered.length === 0}><Download size={17} /> Download</button>
      </header>

      <section className="kp-history-filters" aria-label="Transaction filters">
        <label><span className="sr-only">Transaction type</span><select value={typeFilter} onChange={(event) => setTypeFilter(event.target.value)}><option value="all">All Types</option>{types.map((type) => <option value={type} key={type}>{title(type)}</option>)}</select><ChevronDown size={15} /></label>
        <label><span className="sr-only">Transaction status</span><select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}><option value="all">All Status</option><option value="successful">Successful</option><option value="pending">Pending</option><option value="failed">Failed</option><option value="reversed">Reversed</option></select><ChevronDown size={15} /></label>
        <button className={showMoreFilters ? "kp-history-filter-button active" : "kp-history-filter-button"} onClick={() => setShowMoreFilters((value) => !value)} aria-label="More filters"><Filter size={21} /></button>
      </section>

      {showMoreFilters && <section className="kp-history-extra-filter"><label>Account<select value={walletFilter} onChange={(event) => setWalletFilter(event.target.value)}><option value="all">All Accounts</option>{wallets.map((wallet) => <option key={wallet} value={wallet}>{title(wallet)}</option>)}</select></label></section>}

      <section className="kp-history-month-card">
        <div className="kp-history-month-heading">
          <label className="kp-history-month-select"><select aria-label="Select transaction month" value={selectedMonth} onChange={(event) => setSelectedMonth(event.target.value)}>{months.length === 0 && <option value={selectedMonth}>{monthName(selectedMonth)}</option>}{months.map((month) => <option key={month} value={month}>{monthName(month)}</option>)}</select><ChevronDown size={16} /></label>
          <button className="kp-history-analysis" onClick={() => setShowAnalysis((value) => !value)}><span><Percent size={15} /></span> Analysis</button>
        </div>
        <div className="kp-history-totals"><span>In: <b>{money(incoming, currency)}</b></span><span>Out: <b>{money(outgoing, currency)}</b></span></div>
        {showAnalysis && <div className="kp-history-analysis-panel"><div><small>Money received</small><b>{money(incoming, currency)}</b></div><div><small>Money spent</small><b>{money(outgoing, currency)}</b></div><div><small>Transactions</small><b>{monthTransactions.length}</b></div></div>}
        <div className="kp-history-divider" />
        {busy ? <div className="kp-history-state"><ReceiptText size={27} /><p>Loading transactions...</p></div>
          : error ? <div className="kp-history-state"><p>{error}</p><button onClick={() => window.location.reload()}>Try again</button></div>
          : filtered.length === 0 ? <div className="kp-history-state"><ReceiptText size={30} /><h2>No transactions found</h2><p>Transactions matching this month and filters will appear here.</p></div>
          : <div className="kp-history-list">{filtered.map((item) => (
            <Link className="kp-history-item" href={`/dashboard/history/${encodeURIComponent(item.id)}`} key={item.id}>
              <span className={`kp-history-icon ${item.type.toLowerCase().includes("interest") || item.type.toLowerCase().includes("bonus") ? "special" : ""} ${item.direction}`}>{iconFor(item)}</span>
              <span className="kp-history-copy"><b>{title(item.description || item.type)}</b><small>{dateLabel(item.createdAt)}</small></span>
              <span className="kp-history-amount"><b className={item.direction}>{item.direction === "credit" ? "+" : "−"}{money(item.amountMinor, item.currency)}</b><small className={`kp-history-status ${item.status.toLowerCase()}`}><CheckCircle2 size={11} /> {title(item.status)}</small></span>
            </Link>
          ))}</div>}
      </section>
      <p className="kp-history-footer">Showing your recorded account activity</p>
    </main>
  );
}

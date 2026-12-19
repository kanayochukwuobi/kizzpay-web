"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowDownLeft, ArrowLeft, ArrowRight, ArrowUpRight, Clock3, ReceiptText } from "lucide-react";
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

function money(amountMinor: number, currency: string) {
  return new Intl.NumberFormat("en-NG", { style: "currency", currency, minimumFractionDigits: 2 }).format(amountMinor / 100);
}
function title(value: string) {
  return value.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}
function dateLabel(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Date unavailable" : new Intl.DateTimeFormat("en-NG", { dateStyle: "medium", timeStyle: "short" }).format(date);
}

export default function TransactionHistoryPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [theme, setTheme] = useState<"light" | "dark">("light");

  useEffect(() => {
    const sync = () => setTheme(localStorage.getItem("kizzpay-dashboard-theme") === "dark" ? "dark" : "light");
    sync();
    window.addEventListener("storage", sync);
    window.addEventListener("kizzpay-theme-change", sync);
    return () => { window.removeEventListener("storage", sync); window.removeEventListener("kizzpay-theme-change", sync); };
  }, []);

  useEffect(() => {
    if (!loading && !user) router.replace("/login");
  }, [loading, user, router]);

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
        if (!cancelled) setTransactions(Array.isArray(data.transactions) ? data.transactions : []);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "Unable to load history.");
      } finally {
        if (!cancelled) setBusy(false);
      }
    }
    load();
    return () => { cancelled = true; };
  }, [user]);

  if (loading || !user) return <main data-theme={theme} className="kp-general-history"><p>Loading your history...</p></main>;

  return (
    <main data-theme={theme} className="kp-general-history">
      <header className="kp-general-history-header">
        <Link href="/dashboard" aria-label="Back to dashboard"><ArrowLeft size={20} /></Link>
        <div><span>KIZZPAY ACCOUNT</span><h1>Transaction History</h1></div>
      </header>
      <section className="kp-general-history-content">
        <div className="kp-general-history-intro"><div><h2>All activity</h2><p>Your recorded money activity, with the newest transactions first.</p></div><span>{transactions.length} {transactions.length === 1 ? "record" : "records"}</span></div>
        {busy ? <div className="kp-general-history-state"><Clock3 size={25} /><p>Loading transactions...</p></div>
          : error ? <div className="kp-general-history-state"><p>{error}</p><button onClick={() => window.location.reload()}>Try again</button></div>
          : transactions.length === 0 ? <div className="kp-general-history-state"><ReceiptText size={30} /><h2>No transactions yet</h2><p>When money activity is recorded on your account, it will appear here.</p></div>
          : <div className="kp-general-history-list">{transactions.map((item) => (
            <Link className="kp-general-history-item" href={`/dashboard/history/${encodeURIComponent(item.id)}`} key={item.id}>
              <span className={`kp-general-history-direction ${item.direction}`}>{item.direction === "credit" ? <ArrowDownLeft size={19} /> : <ArrowUpRight size={19} />}</span>
              <span className="kp-general-history-copy"><b>{title(item.description || item.type)}</b><small>{dateLabel(item.createdAt)} · {title(item.walletType)} wallet</small></span>
              <span className="kp-general-history-amount"><b className={item.direction}>{item.direction === "credit" ? "+" : "−"}{money(item.amountMinor, item.currency)}</b><small>{title(item.status)}</small></span>
              <ArrowRight className="kp-general-history-chevron" size={16} />
            </Link>
          ))}</div>}
      </section>
    </main>
  );
}

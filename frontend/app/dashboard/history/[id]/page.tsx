"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { ArrowDownLeft, ArrowLeft, ArrowUpRight, CheckCircle2, Clock3, ReceiptText } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import "../history.css";

type Transaction = { id: string; type: string; description: string; walletType: string; currency: string; direction: "credit" | "debit"; amountMinor: number; createdAt: string; status: string };
const label = (value: string) => value.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
const money = (minor: number, currency: string) => new Intl.NumberFormat("en-NG", { style: "currency", currency, minimumFractionDigits: 2 }).format(minor / 100);
const transactionDateLabel = (value: string | null | undefined) => {
  if (!value) return "Date unavailable";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Date unavailable"
    : new Intl.DateTimeFormat("en-NG", { dateStyle: "full", timeStyle: "short" }).format(date);
};

export default function TransactionDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { user, loading } = useAuth();
  const router = useRouter();
  const [transaction, setTransaction] = useState<Transaction | null>(null);
  const [error, setError] = useState("");
  const [theme, setTheme] = useState<"light" | "dark">("light");

  useEffect(() => {
    const sync = () => setTheme(localStorage.getItem("kizzpay-dashboard-theme") === "dark" ? "dark" : "light");
    sync(); window.addEventListener("storage", sync); window.addEventListener("kizzpay-theme-change", sync);
    return () => { window.removeEventListener("storage", sync); window.removeEventListener("kizzpay-theme-change", sync); };
  }, []);
  useEffect(() => { if (!loading && !user) router.replace("/login"); }, [loading, user, router]);
  useEffect(() => {
    if (!user || !id) return;
    let cancelled = false;
    async function load() {
      try {
        const token = await user!.getIdToken();
        const api = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
        const response = await fetch(`${api}/api/wallets/history/${encodeURIComponent(id)}`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Unable to load transaction.");
        if (!cancelled) setTransaction(data.transaction);
      } catch (err) { if (!cancelled) setError(err instanceof Error ? err.message : "Unable to load transaction."); }
    }
    load(); return () => { cancelled = true; };
  }, [user, id]);

  const pageHeader = <header className="kp-general-history-header">
    <Link href="/dashboard/history" aria-label="Back to history"><ArrowLeft size={21} /></Link>
    <div><h1>Transaction Details</h1></div>
  </header>;

  if (loading || !user) return <main data-theme={theme} className="kp-general-history kp-transaction-loading-page">
    {pageHeader}
    <section className="kp-transaction-detail kp-transaction-skeleton" aria-label="Loading transaction details" aria-busy="true">
      <span className="kp-skeleton-circle" />
      <span className="kp-skeleton-line title" />
      <span className="kp-skeleton-line amount" />
      <span className="kp-skeleton-pill" />
      <div className="kp-skeleton-rows">
        <span /><span /><span /><span />
      </div>
    </section>
  </main>;
  return <main data-theme={theme} className="kp-general-history">
    {pageHeader}
    <section className="kp-transaction-detail">
      {error ? <div className="kp-general-history-state"><ReceiptText size={28} /><p>{error}</p><Link href="/dashboard/history">Return to history</Link></div>
      : !transaction ? <div className="kp-general-history-state"><Clock3 size={25} /><p>Loading transaction details...</p></div>
      : <>
        <span className={`kp-transaction-detail-icon ${transaction.direction}`}>{transaction.direction === "credit" ? <ArrowDownLeft size={25} /> : <ArrowUpRight size={25} />}</span>
        <h2>{label(transaction.description || transaction.type)}</h2>
        <strong className={transaction.direction}>{transaction.direction === "credit" ? "+" : "−"}{money(transaction.amountMinor, transaction.currency)}</strong>
        <span className="kp-transaction-status"><CheckCircle2 size={15} /> {label(transaction.status)}</span>
        <div className="kp-transaction-detail-rows">
          <div><span>Transaction type</span><b>{label(transaction.type)}</b></div>
          <div><span>Date</span><b>{transactionDateLabel(transaction.createdAt)}</b></div>
          <div><span>Account</span><b>{label(transaction.walletType)} · {transaction.currency}</b></div>
          <div><span>Direction</span><b>{transaction.direction === "credit" ? "Money in" : "Money out"}</b></div>
          <div><span>Reference</span><b>{transaction.id}</b></div>
        </div>
        <Link className="kp-transaction-back" href="/dashboard/history">Back to all history</Link>
      </>}
    </section>
  </main>;
}

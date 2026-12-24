"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { ArrowLeft, CheckCircle2, ReceiptText, Share2, FileDown } from "lucide-react";
import Image from "next/image";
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
  const [sharing, setSharing] = useState(false);
  const [shareMessage, setShareMessage] = useState("");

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

  async function shareTransaction() {
    if (!transaction || sharing) return;
    setSharing(true);
    setShareMessage("");
    try {
      const canvas = document.createElement("canvas");
      canvas.width = 1000;
      canvas.height = 1180;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Unable to prepare the transaction image.");
      context.fillStyle = theme === "dark" ? "#0b1730" : "#f2f6fc";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.fillStyle = theme === "dark" ? "#142541" : "#ffffff";
      context.fillRect(54, 54, 892, 1072);
      const logo = new window.Image();
      logo.src = "/images/kizzpay-logo.png";
      try { await new Promise<void>((resolve, reject) => { logo.onload = () => resolve(); logo.onerror = () => reject(new Error("Logo unavailable")); }); context.drawImage(logo, 90, 92, 68, 68); } catch {}
      context.textAlign = "left";
      context.fillStyle = "#2475ed";
      context.font = "700 42px Arial";
      context.fillText("KizzPay", 180, 142);
      context.fillStyle = theme === "dark" ? "#a9b8d0" : "#74829a";
      context.font = "24px Arial";
      context.fillText("TRANSACTION DETAILS", 90, 235);
      context.fillStyle = theme === "dark" ? "#f5f8ff" : "#17243d";
      context.font = "700 38px Arial";
      context.fillText(label(transaction.description || transaction.type).slice(0, 34), 90, 315);
      context.font = "700 66px Arial";
      context.fillText((transaction.direction === "credit" ? "+" : "−") + money(transaction.amountMinor, transaction.currency), 90, 420);
      context.fillStyle = "#2475ed";
      context.font = "700 25px Arial";
      context.fillText(label(transaction.status), 90, 480);
      const rows = [
        ["Transaction type", label(transaction.type)],
        ["Date", transactionDateLabel(transaction.createdAt)],
        ["Account", label(transaction.walletType) + " · " + transaction.currency],
        ["Direction", transaction.direction === "credit" ? "Money in" : "Money out"],
        ["Reference", transaction.id],
      ];
      let y = 590;
      for (const [key, value] of rows) {
        context.fillStyle = theme === "dark" ? "#91a2bc" : "#71809a";
        context.font = "24px Arial";
        context.fillText(key, 90, y);
        context.fillStyle = theme === "dark" ? "#f5f8ff" : "#17243d";
        context.font = "600 24px Arial";
        context.textAlign = "right";
        context.fillText(value.length > 42 ? value.slice(0, 39) + "..." : value, 910, y);
        context.textAlign = "left";
        context.strokeStyle = theme === "dark" ? "#2a3d5b" : "#e5ebf5";
        context.beginPath(); context.moveTo(90, y + 22); context.lineTo(910, y + 22); context.stroke();
        y += 92;
      }
      context.fillStyle = theme === "dark" ? "#91a2bc" : "#71809a";
      context.font = "20px Arial";
      context.fillText("Generated from KizzPay", 90, 1055);
      const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error("Image export failed.")), "image/png"));
      const file = new File([blob], "kizzpay-transaction.png", { type: "image/png" });
      if (navigator.share && navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title: "KizzPay transaction", text: "Transaction details" });
      } else {
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = url; anchor.download = "kizzpay-transaction.png"; anchor.click();
        URL.revokeObjectURL(url);
        setShareMessage("Transaction image saved. You can attach it to a message.");
      }
    } catch (err) {
      if (!(err instanceof DOMException && err.name === "AbortError")) setShareMessage(err instanceof Error ? err.message : "Unable to share transaction.");
    } finally { setSharing(false); }
  }

  function saveTransactionPdf() {
    if (!transaction) return;
    window.print();
  }

  const pageHeader = <header className="kp-general-history-header">
    <Link href="/dashboard/history" aria-label="Back to history"><ArrowLeft size={17} /></Link>
    <div><h1>Transaction Details</h1></div>
  </header>;

  if (loading || !user) return <main data-theme={theme} className="kp-general-history kp-transaction-loading-page">
    {pageHeader}
    <section className="kp-transaction-detail kp-transaction-skeleton" aria-label="Loading transaction details" aria-busy="true">
      <span className="kp-skeleton-circle" />
      <span className="kp-skeleton-line title" />
      <span className="kp-skeleton-line amount" />
      <span className="kp-skeleton-pill" />
      <div className="kp-skeleton-rows"><span /><span /><span /><span /><span /></div>
    </section>
  </main>;
  return <main data-theme={theme} className="kp-general-history">
    {pageHeader}
    <section className="kp-transaction-detail">
      {error ? <div className="kp-general-history-state"><ReceiptText size={28} /><p>{error}</p></div>
      : !transaction ? <div className="kp-transaction-skeleton" aria-label="Loading transaction details" aria-busy="true">
        <span className="kp-skeleton-circle" />
        <span className="kp-skeleton-line title" />
        <span className="kp-skeleton-line amount" />
        <span className="kp-skeleton-pill" />
        <div className="kp-skeleton-rows"><span /><span /><span /><span /><span /></div>
      </div>
      : <>
        <span className="kp-transaction-detail-icon"><Image src="/images/kizzpay-logo.png" alt="KizzPay" width={40} height={40} /></span>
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
        <div className="kp-transaction-actions">
          <button type="button" className="kp-transaction-share" onClick={shareTransaction} disabled={sharing}><Share2 size={16} /> {sharing ? "Preparing..." : "Share as image"}</button>
          <button type="button" className="kp-transaction-pdf" onClick={saveTransactionPdf}><FileDown size={16} /> Save as PDF</button>
        </div>
        {shareMessage && <p className="kp-transaction-share-message" role="status">{shareMessage}</p>}
      </>}
    </section>
  </main>;
}

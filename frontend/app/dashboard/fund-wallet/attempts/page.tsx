"use client";

import AppLoading from "@/components/AppLoading";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, RefreshCw } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import { useKizzPayTheme } from "@/lib/useKizzPayTheme";

type FundingAttempt = {
  reference: string;
  amountMinor: number;
  currency: string;
  status: string;
  refundStatus?: string | null;
  createdAt: string | null;
};

function normalizeDate(value: unknown): string | null {
  if (typeof value === "string" || typeof value === "number") {
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date.toISOString() : null;
  }
  if (value && typeof value === "object") {
    const timestamp = value as { seconds?: number; _seconds?: number };
    const seconds = typeof timestamp.seconds === "number" && Number.isFinite(timestamp.seconds)
      ? timestamp.seconds
      : typeof timestamp._seconds === "number" && Number.isFinite(timestamp._seconds)
        ? timestamp._seconds
        : null;
    if (seconds !== null) {
      const date = new Date(seconds * 1000);
      return Number.isFinite(date.getTime()) ? date.toISOString() : null;
    }
  }
  return null;
}

function formatDate(value: string | null) {
  if (!value) return "Date unavailable";
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? date.toLocaleString("en-NG", { dateStyle: "medium", timeStyle: "short" })
    : "Date unavailable";
}

function formatAmount(amountMinor: number, currency: string) {
  const safeCurrency = /^[A-Z]{3}$/.test(currency) ? currency : "NGN";
  return new Intl.NumberFormat("en-NG", {
    style: "currency",
    currency: safeCurrency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amountMinor / 100);
}

function statusLabel(status: string) {
  const labels: Record<string, string> = {
    credited: "Credited",
    pending: "Pending",
    abandoned: "Abandoned",
    failed: "Failed",
    cancelled: "Cancelled",
    initialization_failed: "Not started",
    refund_pending: "Refund pending",
    refunded: "Refunded",
    partially_refunded: "Partially refunded",
  };
  return labels[status] || status.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function statusClass(status: string) {
  return status.toLowerCase().replace(/[^a-z0-9-]/g, "-");
}

export default function FundingAttemptsPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const { theme } = useKizzPayTheme();
  const [attempts, setAttempts] = useState<FundingAttempt[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [historyError, setHistoryError] = useState("");

  useEffect(() => {
    if (!loading && !user) router.replace("/login");
  }, [loading, user, router]);

  const loadHistory = useCallback(async () => {
    if (!user) return;
    setLoadingHistory(true);
    setHistoryError("");
    try {
      const token = await user.getIdToken();
      const api = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
      const response = await fetch(api + "/api/wallet-funding/attempts?limit=100", {
        headers: { Authorization: "Bearer " + token },
        cache: "no-store",
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(typeof payload?.error === "string"
          ? payload.error
          : "Funding history is temporarily unavailable.");
      }
      const rows = Array.isArray(payload?.attempts) ? payload.attempts : [];
      setAttempts(rows
        .filter((item: any) => typeof item?.reference === "string"
          && /^kizzpay_[a-f0-9]{32}$/.test(item.reference)
          && typeof item.status === "string")
        .map((item: any) => ({
          reference: item.reference,
          amountMinor: Number.isSafeInteger(item.amountMinor) && item.amountMinor >= 0 ? item.amountMinor : 0,
          currency: typeof item.currency === "string" ? item.currency : "NGN",
          status: item.status,
          refundStatus: typeof item.refundStatus === "string" ? item.refundStatus : null,
          createdAt: normalizeDate(item.createdAt),
        }))
        .filter((item: FundingAttempt) => item.status !== "credited"
          || ["pending", "processing", "needs_attention"].includes(item.refundStatus || "")));
    } catch (error) {
      setHistoryError(error instanceof Error ? error.message : "Funding history could not be loaded.");
    } finally {
      setLoadingHistory(false);
    }
  }, [user]);

  useEffect(() => {
    if (user) void loadHistory();
  }, [user, loadHistory]);

  if (loading || !user) return <AppLoading message="Loading your KizzPay account..." />;

  return (
    <main className="kp-dashboard kp-wallet-flow-page kp-funding-attempts-page" data-theme={theme}>
      <div className="kp-wallet-flow-inner kp-funding-attempts-inner">
        <header className="kp-funding-attempts-header">
          <Link href="/dashboard/fund-wallet" className="kp-wallet-flow-back" aria-label="Back to Fund Wallet">
            <ArrowLeft size={20} />
          </Link>
          <h1>Recent funding attempts</h1>
          <button
            type="button"
            className="kp-funding-attempts-refresh"
            onClick={() => void loadHistory()}
            disabled={loadingHistory}
            aria-label="Refresh funding history"
          >
            <RefreshCw size={15} />
            {loadingHistory ? "Refreshing" : "Refresh"}
          </button>
        </header>

        <section className="kp-funding-attempts-content" aria-live="polite">
          {loadingHistory ? (
            <p className="kp-funding-attempts-state">Loading funding history...</p>
          ) : historyError ? (
            <p className="kp-funding-attempts-state kp-funding-attempts-error" role="alert">{historyError}</p>
          ) : attempts.length === 0 ? (
            <p className="kp-funding-attempts-state">No unresolved funding attempts.</p>
          ) : (
            <div className="kp-funding-attempts-list">
              {attempts.map((item) => (
                <div className="kp-funding-attempt-item" key={item.reference}>
                  <div className="kp-funding-attempt-main">
                    <strong>{formatAmount(item.amountMinor, item.currency)}</strong>
                    <small>{formatDate(item.createdAt)}</small>
                    <code>Reference: {item.reference}</code>
                  </div>
                  <span className={`kp-funding-attempt-status kp-funding-attempt-status--${statusClass(item.status)}`}>
                    {item.status === "credited" && item.refundStatus
                      ? "Refund " + item.refundStatus.replaceAll("_", " ")
                      : statusLabel(item.status)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </main>
  );
}

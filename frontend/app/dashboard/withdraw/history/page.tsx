"use client";

import AppLoading from "@/components/AppLoading";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, RefreshCw } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";

type AuthUserLike = {
  getIdToken: () => Promise<string>;
};

type WithdrawalRecord = {
  id: string;
  reference: string;
  amountMinor: number;
  feeMinor: number;
  transferAmountMinor: number;
  currency: "NGN";
  status: string;
  providerStatus?: string | null;
  beneficiary: {
    bankName: string;
    accountName: string;
    accountNumberLast4: string;
  };
  createdAt: string;
  settledAt?: string | null;
};

const apiBase = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";

async function apiRequest<T>(user: AuthUserLike, path: string, init: RequestInit = {}): Promise<T> {
  const token = await user.getIdToken();
  const headers = new Headers(init.headers);
  headers.set("Authorization", "Bearer " + token);
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const response = await fetch(apiBase + path, { ...init, headers, cache: "no-store" });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(typeof payload?.error === "string" ? payload.error : "Withdrawal history is temporarily unavailable.");
  }
  return payload as T;
}

function formatNaira(amountMinor: number) {
  return new Intl.NumberFormat("en-NG", {
    style: "currency",
    currency: "NGN",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amountMinor / 100);
}

function statusLabel(status: string) {
  if (status === "successful") return "Successful";
  if (status === "failed") return "Failed";
  if (status === "reversed") return "Reversed";
  return "Pending";
}

function formatDate(value: string) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleString("en-NG") : "Date unavailable";
}

export default function WithdrawalHistoryPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [withdrawals, setWithdrawals] = useState<WithdrawalRecord[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [historyError, setHistoryError] = useState("");
  const [checkingId, setCheckingId] = useState("");

  useEffect(() => {
    if (!loading && !user) router.replace("/login");
  }, [loading, user, router]);

  useEffect(() => {
    const syncTheme = () => setTheme(
      localStorage.getItem("kizzpay-dashboard-theme") === "dark" ? "dark" : "light",
    );
    syncTheme();
    window.addEventListener("storage", syncTheme);
    window.addEventListener("kizzpay-theme-change", syncTheme);
    return () => {
      window.removeEventListener("storage", syncTheme);
      window.removeEventListener("kizzpay-theme-change", syncTheme);
    };
  }, []);

  async function loadHistory() {
    if (!user) return;
    setLoadingHistory(true);
    setHistoryError("");
    try {
      const data = await apiRequest<{ withdrawals?: WithdrawalRecord[] }>(user, "/api/withdrawals/requests");
      setWithdrawals(Array.isArray(data.withdrawals) ? data.withdrawals : []);
    } catch (error) {
      setHistoryError(error instanceof Error ? error.message : "Withdrawal history could not be loaded.");
    } finally {
      setLoadingHistory(false);
    }
  }

  useEffect(() => {
    if (!user) return;
    void loadHistory();
    // Initial load is tied to the authenticated account.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  async function checkStatus(requestId: string) {
    if (!user || checkingId) return;
    setCheckingId(requestId);
    setHistoryError("");
    try {
      await apiRequest(user, `/api/withdrawals/requests/${requestId}/verify`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      await loadHistory();
    } catch (error) {
      setHistoryError(error instanceof Error ? error.message : "The withdrawal status could not be checked.");
    } finally {
      setCheckingId("");
    }
  }

  if (loading || !user) return <AppLoading message="Loading your KizzPay account..." />;

  return (
    <main className="kp-dashboard kp-wallet-flow-page kp-withdraw-page" data-theme={theme}>
      <div className="kp-wallet-flow-inner kp-withdraw-inner">
        <header className="kp-wallet-page-header kp-customer-page-header kp-withdraw-page-header">
          <Link href="/dashboard/withdraw" className="kp-wallet-flow-back" aria-label="Back to withdraw funds">
            <ArrowLeft size={23} />
          </Link>
          <h1>Withdrawal history</h1>
          <button
            type="button"
            className="kp-withdraw-top-history kp-withdraw-refresh"
            onClick={() => void loadHistory()}
            disabled={loadingHistory}
            aria-label="Refresh withdrawal history"
          >
            <RefreshCw size={15} />
            {loadingHistory ? "Refreshing" : "Refresh"}
          </button>
        </header>

        <section className="kp-withdraw-history kp-withdraw-history-page" aria-live="polite">
          <div className="kp-withdraw-section-heading">
            <div>
              <h2>All withdrawals</h2>
              <p>View the status and destination of your withdrawal requests.</p>
            </div>
          </div>

          {loadingHistory ? (
            <p className="kp-withdraw-status">Loading withdrawal history...</p>
          ) : historyError ? (
            <p className="kp-withdraw-inline-error" role="alert">{historyError}</p>
          ) : withdrawals.length === 0 ? (
            <p className="kp-withdraw-empty">No withdrawals yet.</p>
          ) : (
            <div className="kp-withdraw-history-list">
              {withdrawals.map((item) => (
                <div className="kp-withdraw-history-item" key={item.id}>
                  <div>
                    <strong>{item.beneficiary.bankName} ···· {item.beneficiary.accountNumberLast4}</strong>
                    <span>{item.beneficiary.accountName} · {formatDate(item.createdAt)}</span>
                  </div>
                  <div>
                    <strong>{formatNaira(item.amountMinor)}</strong>
                    <span className={`kp-withdraw-history-status kp-withdraw-history-status--${item.status}`}>
                      {statusLabel(item.status)}
                    </span>
                    {item.status === "pending" ? (
                      <button
                        type="button"
                        className="kp-withdraw-history-check"
                        onClick={() => void checkStatus(item.id)}
                        disabled={Boolean(checkingId)}
                      >
                        {checkingId === item.id ? "Checking..." : "Check status"}
                      </button>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </main>
  );
}

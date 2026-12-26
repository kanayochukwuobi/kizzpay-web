"use client";

import AppLoading from "@/components/AppLoading";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Wallet } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";

type WalletAccountSummary = {
  walletType: "spend" | "savings";
  currency: "NGN" | "USD" | "GBP";
  balanceMinor: number;
  status: string;
};

function formatNaira(amountMinor: number) {
  return new Intl.NumberFormat("en-NG", {
    style: "currency",
    currency: "NGN",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amountMinor / 100);
}

function parseNairaAmount(value: string): number | null {
  const cleaned = value.trim().replaceAll(",", "");
  if (!/^\d+(?:\.\d{1,2})?$/.test(cleaned)) return null;
  const amount = Number(cleaned);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const minor = Math.round(amount * 100);
  return Number.isSafeInteger(minor) && minor > 0 ? minor : null;
}

export default function WithdrawPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [balanceMinor, setBalanceMinor] = useState<number | null>(null);
  const [balanceLoading, setBalanceLoading] = useState(true);
  const [balanceError, setBalanceError] = useState("");
  const [withdrawalEnabled, setWithdrawalEnabled] = useState(false);
  const [withdrawalFeeMinor, setWithdrawalFeeMinor] = useState<number | null>(null);
  const [settingsLoading, setSettingsLoading] = useState(true);
  const [amount, setAmount] = useState("");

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

  useEffect(() => {
    if (!user) return;
    const controller = new AbortController();
    let cancelled = false;

    async function loadSpendBalance() {
      setBalanceLoading(true);
      setBalanceError("");
      setBalanceMinor(null);
      try {
        const token = await user!.getIdToken();
        const apiBase = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
        const response = await fetch(apiBase + "/api/wallets", {
          headers: { Authorization: "Bearer " + token },
          cache: "no-store",
          signal: controller.signal,
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Unable to load your wallet balance.");
        const spendWallet = (Array.isArray(data.wallets) ? data.wallets : [])
          .find((wallet: WalletAccountSummary) =>
            wallet.walletType === "spend" && wallet.currency === "NGN",
          );
        if (!spendWallet || !Number.isSafeInteger(spendWallet.balanceMinor)
          || spendWallet.balanceMinor < 0) {
          throw new Error("Your Spend Wallet balance is unavailable.");
        }
        if (!cancelled) setBalanceMinor(spendWallet.balanceMinor);
      } catch (error) {
        if (cancelled || (error instanceof Error && error.name === "AbortError")) return;
        setBalanceError(error instanceof Error ? error.message : "Unable to load your wallet balance.");
      } finally {
        if (!cancelled) setBalanceLoading(false);
      }
    }

    void loadSpendBalance();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [user]);

  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;
    const apiBase = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";

    async function loadWithdrawalSettings() {
      setSettingsLoading(true);
      try {
        const response = await fetch(apiBase + "/api/platform/features", {
          cache: "no-store",
          signal: controller.signal,
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Unable to load withdrawal settings.");
        const fee = data.withdrawalFeeMinor;
        if (!cancelled) {
          setWithdrawalEnabled(data.withdrawalEnabled === true);
          setWithdrawalFeeMinor(Number.isSafeInteger(fee) && fee >= 0 ? fee : 0);
        }
      } catch {
        if (!cancelled) {
          setWithdrawalEnabled(false);
          setWithdrawalFeeMinor(null);
        }
      } finally {
        if (!cancelled) setSettingsLoading(false);
      }
    }

    void loadWithdrawalSettings();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, []);

  const amountMinor = useMemo(() => parseNairaAmount(amount), [amount]);
  const amountError = useMemo(() => {
    if (!amount.trim()) return "";
    if (amountMinor === null) return "Enter a valid amount.";
    if (balanceMinor !== null && amountMinor > balanceMinor) {
      return "Amount exceeds your available balance.";
    }
    return "";
  }, [amount, amountMinor, balanceMinor]);

  if (loading || !user) return <AppLoading message="Loading your KizzPay account..." />;

  return (
    <main className="kp-dashboard kp-wallet-flow-page kp-withdraw-page" data-theme={theme}>
      <div className="kp-wallet-flow-inner kp-withdraw-inner">
        <header className="kp-wallet-page-header kp-customer-page-header kp-withdraw-page-header">
          <Link href="/dashboard" className="kp-wallet-flow-back" aria-label="Back to dashboard">
            <ArrowLeft size={23} />
          </Link>
          <h1>Withdraw funds</h1>
        </header>

        <section className="kp-withdraw-card">
          <div className="kp-withdraw-source-card">
            <span className="kp-withdraw-source-icon"><Wallet size={21} /></span>
            <div className="kp-withdraw-source-copy">
              <strong>Spend Wallet</strong>
              <span>NGN · Nigerian Naira</span>
            </div>
            <div className="kp-withdraw-balance">
              <small>Available balance</small>
              <strong>
                {balanceLoading ? "Loading..." : balanceMinor === null ? "Unavailable" : formatNaira(balanceMinor)}
              </strong>
            </div>
          </div>

          {balanceError ? <p className="kp-withdraw-inline-error" role="alert">{balanceError}</p> : null}

          <label className="kp-withdraw-field">
            <span>Enter amount</span>
            <div className="kp-withdraw-amount-input">
              <span>₦</span>
              <input
                type="text"
                inputMode="decimal"
                autoComplete="off"
                value={amount}
                onChange={(event) => setAmount(event.target.value)}
                placeholder="0.00"
                aria-label="Withdrawal amount in Nigerian naira"
                aria-invalid={Boolean(amountError)}
                disabled={!withdrawalEnabled || settingsLoading}
              />
              <small>NGN</small>
            </div>
          </label>
          {amountError ? <p className="kp-withdraw-field-hint" role="alert">{amountError}</p> : null}

          <div className="kp-withdraw-fee-row">
            <span>Withdrawal fee</span>
            <strong>
              {settingsLoading ? "Loading..." : withdrawalFeeMinor === null ? "Unavailable" : formatNaira(withdrawalFeeMinor)}
            </strong>
          </div>

          {!settingsLoading && !withdrawalEnabled ? (
            <p className="kp-withdraw-status" role="status">Withdrawals are currently unavailable.</p>
          ) : null}
        </section>
      </div>
    </main>
  );
}

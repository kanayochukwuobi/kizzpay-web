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
  const [withdrawalMinimumMinor, setWithdrawalMinimumMinor] = useState<number | null>(null);
  const [settingsLoading, setSettingsLoading] = useState(true);
  const [amount, setAmount] = useState("");
  const [showReview, setShowReview] = useState(false);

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
          const minimum = data.withdrawalMinimumMinor;
          setWithdrawalMinimumMinor(Number.isSafeInteger(minimum) && minimum > 0 ? minimum : null);
        }
      } catch {
        if (!cancelled) {
          setWithdrawalEnabled(false);
          setWithdrawalFeeMinor(null);
          setWithdrawalMinimumMinor(null);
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
    if (withdrawalMinimumMinor === null) return "The minimum withdrawal is not configured.";
    if (amountMinor < withdrawalMinimumMinor) {
      return `Minimum withdrawal is ${formatNaira(withdrawalMinimumMinor)}.`;
    }
    if (withdrawalFeeMinor === null) return "Withdrawal fee is unavailable.";
    if (amountMinor <= withdrawalFeeMinor) {
      return "The amount must be greater than the withdrawal fee.";
    }
    if (balanceMinor !== null && amountMinor > balanceMinor) {
      return "Amount exceeds your available balance.";
    }
    return "";
  }, [amount, amountMinor, balanceMinor, withdrawalMinimumMinor, withdrawalFeeMinor]);

  const receiveAmountMinor = amountMinor !== null && withdrawalFeeMinor !== null
    ? amountMinor - withdrawalFeeMinor : null;
  const canContinue = !settingsLoading && !balanceLoading && withdrawalEnabled
    && balanceMinor !== null && amountMinor !== null && !amountError
    && receiveAmountMinor !== null && receiveAmountMinor > 0;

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

          <p className="kp-withdraw-field-hint" style={{ color: "var(--kp-muted)", marginTop: 8 }}>
            The fee is deducted from the amount you enter. The amount shown below is what remains after the fee.
          </p>
          <p className="kp-withdraw-field-hint" style={{ color: "var(--kp-muted)", marginTop: 5 }}>
            Minimum withdrawal: {settingsLoading ? "Loading..." : withdrawalMinimumMinor === null ? "Unavailable" : formatNaira(withdrawalMinimumMinor)}.
          </p>

          <div className="kp-withdraw-fee-row">
            <span>Withdrawal fee</span>
            <strong>
              {settingsLoading ? "Loading..." : withdrawalFeeMinor === null ? "Unavailable" : formatNaira(withdrawalFeeMinor)}
            </strong>
          </div>

          <div style={{
            display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16,
            marginTop: 2, padding: "14px 0 4px", color: "var(--kp-text)",
          }}>
            <span style={{ fontSize: 12, fontWeight: 800 }}>You will receive</span>
            <strong style={{ color: "var(--kp-accent)", fontSize: 19, fontWeight: 900, fontVariantNumeric: "tabular-nums" }}>
              {receiveAmountMinor === null || receiveAmountMinor < 0 ? "—" : formatNaira(receiveAmountMinor)}
            </strong>
          </div>

          {!settingsLoading && !withdrawalEnabled ? (
            <p className="kp-withdraw-status" role="status">Withdrawals are currently unavailable.</p>
          ) : null}

          <button
            type="button"
            className="kp-fund-button"
            onClick={() => setShowReview(true)}
            disabled={!canContinue}
            style={{
              width: "100%", minHeight: 48, marginTop: 22,
              opacity: canContinue ? 1 : 0.55,
              cursor: canContinue ? "pointer" : "not-allowed",
            }}
          >
            Continue
          </button>
          <p style={{ margin: "9px 0 0", color: "var(--kp-muted)", fontSize: 10, lineHeight: 1.5, textAlign: "center" }}>
            Review the withdrawal amount and fee before proceeding.
          </p>
        </section>

        {showReview ? (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="kp-withdraw-review-title"
            style={{
              position: "fixed", inset: 0, zIndex: 1200, display: "grid", placeItems: "center",
              padding: 18, background: "rgba(4, 13, 29, .68)", backdropFilter: "blur(6px)",
            }}
          >
            <section style={{
              width: "min(100%, 440px)", padding: 22, border: "1px solid var(--kp-border)",
              borderRadius: 18, background: "var(--kp-surface)", color: "var(--kp-text)",
              boxShadow: "0 24px 80px rgba(0,0,0,.28)",
            }}>
              <h2 id="kp-withdraw-review-title" style={{ margin: "0 0 6px", fontSize: 18, fontWeight: 850 }}>
                Review withdrawal
              </h2>
              <p style={{ margin: "0 0 16px", color: "var(--kp-muted)", fontSize: 11, lineHeight: 1.5 }}>
                Check the amount and fee before moving to the next step.
              </p>
              <div style={{ display: "grid", gap: 12 }}>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 12, fontSize: 12 }}>
                  <span style={{ color: "var(--kp-muted)" }}>Amount entered</span>
                  <strong>{amountMinor === null ? "—" : formatNaira(amountMinor)}</strong>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 12, fontSize: 12 }}>
                  <span style={{ color: "var(--kp-muted)" }}>Withdrawal fee</span>
                  <strong>{withdrawalFeeMinor === null ? "—" : formatNaira(withdrawalFeeMinor)}</strong>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 12, paddingTop: 12, borderTop: "1px solid var(--kp-border)", fontSize: 13 }}>
                  <strong>You will receive</strong>
                  <strong style={{ color: "var(--kp-accent)", fontSize: 17 }}>
                    {receiveAmountMinor === null ? "—" : formatNaira(receiveAmountMinor)}
                  </strong>
                </div>
              </div>
              <p style={{ margin: "17px 0 0", padding: 11, borderRadius: 10, background: "var(--kp-surface-2)", color: "var(--kp-muted)", fontSize: 10, lineHeight: 1.55 }}>
                This is a review preview only. Withdrawal requests cannot be submitted yet because payout processing has not been connected.
              </p>
              <button
                type="button"
                onClick={() => setShowReview(false)}
                className="kp-fund-button"
                style={{ width: "100%", minHeight: 44, marginTop: 16 }}
              >
                Back to edit
              </button>
            </section>
          </div>
        ) : null}
      </div>
    </main>
  );
}

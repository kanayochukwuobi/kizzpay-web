"use client";

import AppLoading from "@/components/AppLoading";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  ArrowRight,
  Banknote,
  CheckCircle2,
  Clock3,
  Info,
  LockKeyhole,
  ShieldCheck,
  Wallet,
} from "lucide-react";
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
        if (!response.ok) {
          throw new Error(data.error || "Unable to load your wallet balance.");
        }
        const spendWallet = (Array.isArray(data.wallets) ? data.wallets : [])
          .find((wallet: WalletAccountSummary) =>
            wallet.walletType === "spend" && wallet.currency === "NGN",
          );
        if (!spendWallet || !Number.isSafeInteger(spendWallet.balanceMinor)
          || spendWallet.balanceMinor < 0) {
          throw new Error("Your NGN Spend Wallet balance is unavailable.");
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

  const amountMinor = useMemo(() => parseNairaAmount(amount), [amount]);
  const amountError = useMemo(() => {
    if (!amount.trim()) return "Enter the amount you want to preview.";
    if (amountMinor === null) return "Enter a valid amount with up to two decimal places.";
    if (balanceMinor !== null && amountMinor > balanceMinor) {
      return "This amount is higher than your available Spend Wallet balance.";
    }
    return "";
  }, [amount, amountMinor, balanceMinor]);

  if (loading || !user) return <AppLoading message="Loading your KizzPay account..." />;

  return (
    <main className="kp-dashboard kp-wallet-flow-page" data-theme={theme}>
      <section className="kp-wallet-flow-inner kp-withdraw-inner">
        <div className="kp-withdraw-topbar">
          <Link href="/dashboard" className="kp-wallet-flow-back">
            <ArrowLeft size={18} /> Back to dashboard
          </Link>
          <span className="kp-withdraw-preview-tag"><Info size={13} /> PREVIEW MODE</span>
        </div>

        <header className="kp-withdraw-heading">
          <p className="kp-wallet-flow-eyebrow">KIZZPAY WALLET</p>
          <h1>Withdraw funds</h1>
          <p>Review how a withdrawal will work. This preview does not submit a payout or move money.</p>
        </header>

        <div className="kp-withdraw-layout">
          <section className="kp-withdraw-main-panel">
            <div className="kp-withdraw-section-heading">
              <span className="kp-withdraw-step">01</span>
              <div>
                <h2>Choose your source wallet</h2>
                <p>Withdrawals in this first preview use your NGN Spend Wallet.</p>
              </div>
            </div>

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

            {balanceError ? (
              <div className="kp-withdraw-inline-error" role="alert">
                <Info size={16} /> {balanceError}
              </div>
            ) : null}

            <div className="kp-withdraw-section-heading kp-withdraw-amount-heading">
              <span className="kp-withdraw-step">02</span>
              <div>
                <h2>Enter an amount</h2>
                <p>Choose an amount within your available Spend Wallet balance.</p>
              </div>
            </div>

            <label className="kp-withdraw-field">
              <span>Withdrawal amount</span>
              <div className="kp-withdraw-amount-input">
                <span>₦</span>
                <input
                  inputMode="decimal"
                  autoComplete="off"
                  value={amount}
                  onChange={(event) => {
                    setAmount(event.target.value);
                    setShowReview(false);
                  }}
                  placeholder="0.00"
                  aria-label="Withdrawal amount in Nigerian naira"
                  aria-invalid={Boolean(amountError)}
                />
                <small>NGN</small>
              </div>
            </label>
            {amountError ? <p className="kp-withdraw-field-hint">{amountError}</p> : null}

            <div className="kp-withdraw-section-heading kp-withdraw-destination-heading">
              <span className="kp-withdraw-step">03</span>
              <div>
                <h2>Withdrawal destination</h2>
                <p>Bank destination setup is not available in this preview.</p>
              </div>
            </div>
            <div className="kp-withdraw-destination-card">
              <span className="kp-withdraw-destination-icon"><Banknote size={20} /></span>
              <div>
                <strong>Bank account destination</strong>
                <span>No bank details are being collected or stored.</span>
              </div>
              <span className="kp-withdraw-pending">Not set up</span>
            </div>

            <button
              type="button"
              className="kp-withdraw-review-button"
              disabled={balanceLoading || balanceMinor === null || Boolean(amountError)}
              onClick={() => setShowReview(true)}
            >
              Preview withdrawal <ArrowRight size={17} />
            </button>
            <p className="kp-withdraw-no-action">Preview only · No payout request will be created</p>
          </section>

          <aside className="kp-withdraw-side-panel">
            <div className="kp-withdraw-side-title">
              <span><ShieldCheck size={19} /></span>
              <div>
                <h2>Withdrawal overview</h2>
                <p>Before a real withdrawal can be enabled</p>
              </div>
            </div>

            <div className="kp-withdraw-overview-list">
              <div className="kp-withdraw-overview-row">
                <span className="kp-withdraw-overview-number">04</span>
                <div><strong>Withdrawal fee</strong><small>Fee rules have not been configured.</small></div>
                <span className="kp-withdraw-config-status">Pending</span>
              </div>
              <div className="kp-withdraw-overview-row">
                <span className="kp-withdraw-overview-number">05</span>
                <div><strong>Review and confirmation</strong><small>Review is simulated locally. No money moves.</small></div>
                <span className="kp-withdraw-config-status">Preview</span>
              </div>
            </div>

            <div className="kp-withdraw-security-note">
              <LockKeyhole size={18} />
              <div>
                <strong>Your wallet remains unchanged</strong>
                <p>This page only reads your own wallet balance. It does not reserve funds, debit your wallet, contact a payout provider, or save bank details.</p>
              </div>
            </div>

            <div className="kp-withdraw-policy-note">
              Savings wallet withdrawals are not included in this first preview. Their rules can be decided separately.
            </div>
          </aside>
        </div>

        {showReview && amountMinor !== null ? (
          <div className="kp-withdraw-review-overlay" role="dialog" aria-modal="true" aria-labelledby="kp-withdraw-review-title">
            <section className="kp-withdraw-review-card">
              <div className="kp-withdraw-review-icon"><CheckCircle2 size={24} /></div>
              <p className="kp-wallet-flow-eyebrow">LOCAL PREVIEW</p>
              <h2 id="kp-withdraw-review-title">Review withdrawal</h2>
              <p className="kp-withdraw-review-intro">This is a sample review of the details entered. Nothing will be submitted.</p>
              <div className="kp-withdraw-review-amount">
                <small>Amount entered</small>
                <strong>{formatNaira(amountMinor)}</strong>
              </div>
              <div className="kp-withdraw-review-line"><span>Source wallet</span><strong>Spend Wallet · NGN</strong></div>
              <div className="kp-withdraw-review-line"><span>Destination</span><strong>Not configured</strong></div>
              <div className="kp-withdraw-review-line"><span>Withdrawal fee</span><strong>Not configured</strong></div>
              <div className="kp-withdraw-review-line"><span>Estimated payout</span><strong>Not available</strong></div>
              <div className="kp-withdraw-review-alert">
                <Info size={17} />
                <span>Preview only. No withdrawal request has been created and your wallet balance has not changed.</span>
              </div>
              <button type="button" className="kp-withdraw-review-button" onClick={() => setShowReview(false)}>
                Close preview
              </button>
            </section>
          </div>
        ) : null}
      </section>
    </main>
  );
}

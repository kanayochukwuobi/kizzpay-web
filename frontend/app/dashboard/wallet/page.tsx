"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowDownLeft, ArrowLeft, ArrowRight, ArrowUpRight, Clock3, LockKeyhole,
  RefreshCw, ShieldCheck, Wallet as WalletIcon
} from "lucide-react";
import { useAuth } from "@/components/AuthProvider";

type WalletType = "spend" | "savings";
type Currency = "NGN" | "USD" | "GBP";
type WalletAccount = {
  ownerUid: string;
  walletType: WalletType;
  currency: Currency;
  balanceMinor: number;
  status: string;
};
type WalletTransaction = {
  id: string;
  transactionType: string;
  currency: Currency;
  direction: "debit" | "credit";
  amountMinor: number;
  createdAt: string;
  status: string;
};

const apiBase = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";

function formatMoney(minor: number, currency: Currency) {
  const amount = Number.isFinite(minor) ? minor / 100 : 0;
  return new Intl.NumberFormat(currency === "NGN" ? "en-NG" : "en-GB", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount);
}

function titleCase(value: string) {
  return value.replace(/[_-]+/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export default function WalletPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [walletAvailable, setWalletAvailable] = useState(false);
  const [featureLoading, setFeatureLoading] = useState(true);
  const [wallets, setWallets] = useState<WalletAccount[]>([]);
  const [transactions, setTransactions] = useState<WalletTransaction[]>([]);
  const [selectedWallet, setSelectedWallet] = useState<WalletType>("spend");
  const [selectedCurrency, setSelectedCurrency] = useState<Currency>("NGN");
  const [walletsLoading, setWalletsLoading] = useState(true);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [error, setError] = useState("");
  const historySectionRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const syncTheme = () => {
      const saved = localStorage.getItem("kizzpay-dashboard-theme");
      setTheme(saved === "dark" ? "dark" : "light");
    };
    syncTheme();
    window.addEventListener("storage", syncTheme);
    window.addEventListener("kizzpay-theme-change", syncTheme);
    return () => {
      window.removeEventListener("storage", syncTheme);
      window.removeEventListener("kizzpay-theme-change", syncTheme);
    };
  }, []);

  useEffect(() => {
    if (!loading && !user) router.replace("/login");
  }, [loading, user, router]);

  const loadFeatureSettings = useCallback(async () => {
    setFeatureLoading(true);

    try {
      const response = await fetch(`${apiBase}/api/platform/features`, {
        cache: "no-store",
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Unable to load wallet settings.");
      }

      setWalletAvailable(data.walletAvailable === true);
    } catch (err) {
      setWalletAvailable(false);
      setError(
        err instanceof Error
          ? err.message
          : "Unable to load wallet settings."
      );
    } finally {
      setFeatureLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!loading && user) {
      loadFeatureSettings();
    }
  }, [loading, user, loadFeatureSettings]);

  const loadWallets = useCallback(async () => {
    if (!user) return;
    setWalletsLoading(true);
    setError("");
    try {
      const token = await user.getIdToken();
      const response = await fetch(`${apiBase}/api/wallets`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Unable to load your wallets.");
      setWallets(Array.isArray(data.wallets) ? data.wallets : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load your wallets.");
    } finally {
      setWalletsLoading(false);
    }
  }, [user]);

  useEffect(() => {
    if (user && walletAvailable) loadWallets();
  }, [user, walletAvailable, loadWallets]);

  useEffect(() => {
    if (!user || !walletAvailable) return;
    const currentUser = user;
    let cancelled = false;
    async function loadHistory() {
      setHistoryLoading(true);
      try {
        const token = await currentUser.getIdToken();
        const response = await fetch(
          `${apiBase}/api/wallets/${selectedWallet}/${selectedCurrency}/transactions`,
          { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" }
        );
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Unable to load transaction history.");
        if (!cancelled) setTransactions(Array.isArray(data.transactions) ? data.transactions : []);
      } catch (err) {
        if (!cancelled) {
          setTransactions([]);
          setError(err instanceof Error ? err.message : "Unable to load transaction history.");
        }
      } finally {
        if (!cancelled) setHistoryLoading(false);
      }
    }
    loadHistory();
    return () => { cancelled = true; };
  }, [user, walletAvailable, selectedWallet, selectedCurrency]);

  const spendWallet = wallets.find((wallet) => wallet.walletType === "spend" && wallet.currency === "NGN");
  const savingsWallets = useMemo(
    () => (["NGN", "USD", "GBP"] as Currency[]).map((currency) =>
      wallets.find((wallet) => wallet.walletType === "savings" && wallet.currency === currency)
    ).filter((wallet): wallet is WalletAccount => Boolean(wallet)),
    [wallets]
  );
  const activeWallet = wallets.find((wallet) =>
    wallet.walletType === selectedWallet && wallet.currency === selectedCurrency
  );

  function scrollToHistory() {
    historySectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function selectSpend() {
    setSelectedWallet("spend");
    setSelectedCurrency("NGN");
    scrollToHistory();
  }

  function selectSavings(currency: Currency) {
    setSelectedWallet("savings");
    setSelectedCurrency(currency);
    scrollToHistory();
  }

  if (loading || !user || featureLoading) {
    return <main className="kp-loading"><div className="kp-loading-mark">K</div><span>Loading Wallet...</span></main>;
  }

  if (!walletAvailable) {
    return (
      <main className="kp-dashboard kp-wallet-page" data-theme={theme} style={{ minHeight: "100vh", display: "grid", placeItems: "center", padding: 24 }}>
        <section style={{ width: "min(100%, 520px)", textAlign: "center", padding: "48px 30px", borderRadius: 24, background: "var(--admin-card, #fff)", border: "1px solid var(--line, #e8ebf3)", boxShadow: "0 20px 60px rgba(10,35,90,.08)" }}>
          <span style={{ width: 72, height: 72, margin: "0 auto 22px", display: "grid", placeItems: "center", borderRadius: 22, background: "rgba(7,91,255,.09)", color: "#075bff" }}><LockKeyhole size={32} /></span>
          <span style={{ color: "#075bff", fontSize: 11, fontWeight: 800, letterSpacing: ".16em" }}>KIZZPAY WALLET</span>
          <h1 style={{ margin: "12px 0", fontSize: 30 }}>Wallet Coming Soon</h1>
          <p style={{ margin: "0 auto 26px", maxWidth: 370, color: "var(--muted, #69718a)", lineHeight: 1.7 }}>We’re preparing the KizzPay Wallet experience. It will be available here once it’s ready.</p>
          <Link href="/dashboard" style={{ display: "inline-flex", alignItems: "center", gap: 9, padding: "12px 18px", borderRadius: 12, background: "#075bff", color: "#fff", fontWeight: 700 }}><ArrowLeft size={17} /> Back to dashboard</Link>
        </section>
      </main>
    );
  }

  if (loading || (!user && !error)) {
    return <main className="kp-loading"><div className="kp-loading-mark">K</div><span>Loading your wallet...</span></main>;
  }

  return (
    <main className="kp-dashboard kp-wallet-page" data-theme={theme}>
      <aside className="kp-sidebar">
        <Link href="/" className="kp-brand"><span className="kp-brand-mark">K</span><span>KizzPay</span></Link>
        <nav className="kp-side-nav">
          <Link href="/dashboard" className="kp-side-link"><WalletIcon size={19} /><span>Dashboard</span></Link>
          <Link href="/dashboard/wallet" className="kp-side-link active"><WalletIcon size={19} /><span>My Wallet</span></Link>
          <Link href="/dashboard/services" className="kp-side-link"><ArrowRight size={19} /><span>All Services</span></Link>
        </nav>
        <div className="kp-sidebar-bottom">
          <div className="kp-wallet-sidebar-note"><ShieldCheck size={17} /><span>Your wallet access is private and secure.</span></div>
        </div>
      </aside>

      <section className="kp-main">
        <header className="kp-topbar">
          <div className="kp-desktop-brand">My Wallet</div>
          <div className="kp-wallet-top-actions">
            <Link href="/dashboard" className="kp-wallet-back"><ArrowLeft size={16} /> Dashboard</Link>
          </div>
        </header>

        <div className="kp-content kp-wallet-content">
          <div className="kp-wallet-heading">
            <div>
              <span className="kp-wallet-eyebrow">KIZZPAY FINANCIAL SPACE</span>
              <h1>My Wallet</h1>
              <p>Manage your KizzPay spend balance and separate savings balances.</p>
            </div>
            <button type="button" className="kp-wallet-refresh" onClick={loadWallets} disabled={walletsLoading}>
              <RefreshCw size={16} className={walletsLoading ? "kp-wallet-spinning" : ""} />
              Refresh
            </button>
          </div>

          {error && <div className="kp-wallet-alert" role="alert">{error}</div>}

          <section className="kp-wallet-overview">
            <button type="button" className={`kp-wallet-account-card kp-wallet-spend ${selectedWallet === "spend" ? "selected" : ""}`} onClick={selectSpend}>
              <div className="kp-wallet-card-top"><span>SPEND BALANCE</span><span className="kp-wallet-card-icon"><WalletIcon size={20} /></span></div>
              <strong>{walletsLoading ? "Loading..." : formatMoney(spendWallet?.balanceMinor ?? 0, "NGN")}</strong>
              <small>NGN only · For KizzPay services</small>
              <span className="kp-wallet-card-link">View spend activity <ArrowRight size={15} /></span>
            </button>

            <div className="kp-wallet-savings-card">
              <div className="kp-wallet-card-top"><span>SAVINGS WALLET</span><span className="kp-wallet-card-icon"><ShieldCheck size={20} /></span></div>
              <p>Separate balances in each currency</p>
              <div className="kp-wallet-savings-balances">
                {(["NGN", "USD", "GBP"] as Currency[]).map((currency) => {
                  const account = savingsWallets.find((wallet) => wallet.currency === currency);
                  return (
                    <button type="button" key={currency} className={`kp-wallet-currency ${selectedWallet === "savings" && selectedCurrency === currency ? "selected" : ""}`} onClick={() => selectSavings(currency)}>
                      <span>{currency}</span>
                      <strong>{walletsLoading ? "—" : formatMoney(account?.balanceMinor ?? 0, currency)}</strong>
                    </button>
                  );
                })}
              </div>
              <span className="kp-wallet-card-link">Choose a currency to view activity <ArrowRight size={15} /></span>
            </div>
          </section>

          <section ref={historySectionRef} className="kp-wallet-history-panel" id="wallet-account-activity">
            <div className="kp-wallet-history-heading">
              <div>
                <span className="kp-wallet-eyebrow">ACCOUNT ACTIVITY</span>
                <h2>{selectedWallet === "spend" ? "Spend balance history" : `Savings history · ${selectedCurrency}`}</h2>
                <p>{selectedWallet === "spend" ? "Only transactions from your NGN spend balance appear here." : `Only ${selectedCurrency} savings transactions appear here.`}</p>
              </div>
              {selectedWallet === "savings" && (
                <div className="kp-wallet-currency-switch" aria-label="Savings currency">
                  {(["NGN", "USD", "GBP"] as Currency[]).map((currency) => (
                    <button type="button" key={currency} className={selectedCurrency === currency ? "active" : ""} onClick={() => selectSavings(currency)}>{currency}</button>
                  ))}
                </div>
              )}
            </div>

            {historyLoading ? (
              <div className="kp-wallet-empty"><RefreshCw size={22} className="kp-wallet-spinning" /><span>Loading transactions...</span></div>
            ) : transactions.length === 0 ? (
              <div className="kp-wallet-empty">
                <span className="kp-wallet-empty-icon"><Clock3 size={25} /></span>
                <strong>No transactions yet</strong>
                <p>Your {selectedWallet === "spend" ? "spend balance" : `${selectedCurrency} savings`} activity will appear here when transactions are available.</p>
              </div>
            ) : (
              <div className="kp-wallet-transaction-list">
                {transactions.map((transaction) => (
                  <article className="kp-wallet-transaction" key={transaction.id}>
                    <span className={`kp-wallet-transaction-icon ${transaction.direction}`}>
                      {transaction.direction === "credit" ? <ArrowDownLeft size={18} /> : <ArrowUpRight size={18} />}
                    </span>
                    <div className="kp-wallet-transaction-info">
                      <strong>{titleCase(transaction.transactionType)}</strong>
                      <small>{transaction.createdAt ? new Date(transaction.createdAt).toLocaleString() : "Date unavailable"} · {titleCase(transaction.status)}</small>
                    </div>
                    <strong className={transaction.direction === "credit" ? "credit" : "debit"}>
                      {transaction.direction === "credit" ? "+" : "−"}{formatMoney(transaction.amountMinor, transaction.currency)}
                    </strong>
                  </article>
                ))}
              </div>
            )}
          </section>

          <div className="kp-wallet-notice"><LockKeyhole size={17} /><p><strong>Wallet setup is in progress.</strong> These balances are currently read-only. Deposits, withdrawals, transfers and currency conversions are not available yet.</p></div>
          <div className="kp-wallet-footer-link"><Link href="/dashboard/services">Explore available KizzPay services <ArrowRight size={15} /></Link></div>
        </div>
      </section>
    </main>
  );
}

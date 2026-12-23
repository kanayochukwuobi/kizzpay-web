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
  const [fundingAmount, setFundingAmount] = useState("100");
  const [fundingBusy, setFundingBusy] = useState(false);
  const [fundingReference, setFundingReference] = useState("");
  const [fundingMessage, setFundingMessage] = useState("");
  const [fundingTone, setFundingTone] = useState<"success" | "warning" | "error" | "info">("info");
  const [showFundingForm, setShowFundingForm] = useState(false);
  const [historyReload, setHistoryReload] = useState(0);

  useEffect(() => {
    const savedReference = window.sessionStorage.getItem("kizzpay_pending_funding_reference");
    if (savedReference && /^kizzpay_[a-f0-9]{32}$/.test(savedReference)) {
      setFundingReference(savedReference);
      setShowFundingForm(true);
      setFundingMessage("You have a pending funding attempt. Check its status to confirm whether Paystack completed it.");
      setFundingTone("info");
    }
  }, []);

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
  }, [user, walletAvailable, selectedWallet, selectedCurrency, historyReload]);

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

  async function initializeFunding() {
    if (!user || fundingBusy) return;
    const parsedAmount = Number(fundingAmount);
    if (!Number.isFinite(parsedAmount) || parsedAmount < 100 || !/^\d+(?:\.\d{1,2})?$/.test(fundingAmount.trim())) {
      setFundingTone("error");
      setFundingMessage("Enter a valid amount of at least ₦100.00.");
      return;
    }

    // Open the checkout tab directly from the click gesture to avoid popup blocking.
    const checkoutWindow = window.open("about:blank", "_blank");
    if (!checkoutWindow) {
      setFundingTone("error");
      setFundingMessage("Your browser blocked the checkout tab. Allow pop-ups for localhost and try again.");
      return;
    }

    checkoutWindow.opener = null;
    setFundingBusy(true);
    setFundingMessage("Creating a secure Paystack Test Mode checkout...");
    setFundingTone("info");
    try {
      const token = await user.getIdToken();
      const response = await fetch(`${apiBase}/api/wallet-funding/initialize`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ amount: fundingAmount.trim() }),
        cache: "no-store",
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Unable to start wallet funding.");
      if (typeof data.authorizationUrl !== "string" || !data.authorizationUrl.startsWith("https://checkout.paystack.com/")) {
        throw new Error("Paystack did not return a valid secure checkout link.");
      }
      if (typeof data.reference !== "string" || !/^kizzpay_[a-f0-9]{32}$/.test(data.reference)) {
        throw new Error("The payment service returned an invalid reference.");
      }
      setFundingReference(data.reference);
      window.sessionStorage.setItem("kizzpay_pending_funding_reference", data.reference);
      checkoutWindow.location.href = data.authorizationUrl;
      setFundingTone("info");
      setFundingMessage("Checkout opened in a new tab. Complete the Test Mode payment, then return here and check its status.");
    } catch (err) {
      checkoutWindow.close();
      setFundingTone("error");
      setFundingMessage(err instanceof Error ? err.message : "Unable to start wallet funding.");
    } finally {
      setFundingBusy(false);
    }
  }

  async function verifyFunding() {
    if (!user || !fundingReference || fundingBusy) return;
    setFundingBusy(true);
    setFundingMessage("Checking payment directly with Paystack...");
    setFundingTone("info");
    try {
      const token = await user.getIdToken();
      const response = await fetch(`${apiBase}/api/wallet-funding/verify`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ reference: fundingReference }),
        cache: "no-store",
      });
      const data = await response.json();
      if (!response.ok && response.status !== 202) {
        throw new Error(data.error || "Unable to verify this payment.");
      }
      if (data.status === "credited") {
        setFundingTone("success");
        setFundingMessage(data.alreadyCredited
          ? "This payment was already credited. Your wallet balance has been refreshed."
          : "Payment verified and wallet credited successfully.");
        window.sessionStorage.removeItem("kizzpay_pending_funding_reference");
        setFundingReference("");
        await loadWallets();
        setHistoryReload((value) => value + 1);
      } else {
        setFundingTone("warning");
        setFundingMessage("Paystack has not confirmed a successful payment yet. Your wallet has not been credited. You can check again shortly.");
      }
    } catch (err) {
      setFundingTone("error");
      setFundingMessage(err instanceof Error ? err.message : "Unable to verify this payment.");
    } finally {
      setFundingBusy(false);
    }
  }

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
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              <button type="button" className="kp-wallet-refresh" onClick={() => setShowFundingForm((open) => !open)}>
                {showFundingForm ? "Close funding" : "Fund Wallet"}
              </button>
              <button type="button" className="kp-wallet-refresh" onClick={loadWallets} disabled={walletsLoading}>
                <RefreshCw size={16} className={walletsLoading ? "kp-wallet-spinning" : ""} />
                Refresh
              </button>
            </div>
          </div>

          {error && <div className="kp-wallet-alert" role="alert">{error}</div>}

          {showFundingForm && (
            <section style={{ marginBottom: 22, padding: 22, borderRadius: 18, border: "1px solid var(--line, #e5eaf3)", background: "var(--admin-card, #fff)" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                <div>
                  <span className="kp-wallet-eyebrow">SECURE WALLET FUNDING</span>
                  <h2 style={{ margin: "7px 0 4px" }}>Add money to your NGN spend wallet</h2>
                  <p style={{ margin: 0, color: "var(--muted, #69718a)" }}>Payments open in Paystack Test Mode. Minimum funding is ₦100.00.</p>
                </div>
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6, color: "#075bff", fontWeight: 700, fontSize: 12 }}><ShieldCheck size={16} /> Server-verified</span>
              </div>
              <div style={{ display: "flex", gap: 10, alignItems: "end", flexWrap: "wrap", marginTop: 18 }}>
                <label style={{ display: "grid", gap: 7, flex: "1 1 220px", fontWeight: 650, fontSize: 13 }}>
                  Amount (NGN)
                  <input
                    inputMode="decimal"
                    autoComplete="off"
                    value={fundingAmount}
                    onChange={(event) => setFundingAmount(event.target.value)}
                    placeholder="e.g. 1000"
                    disabled={fundingBusy}
                    style={{ width: "100%", minHeight: 44, borderRadius: 10, border: "1px solid var(--line, #dce3ef)", padding: "0 13px", background: "transparent", color: "inherit", font: "inherit" }}
                  />
                </label>
                <button type="button" onClick={initializeFunding} disabled={fundingBusy} style={{ minHeight: 44, border: 0, borderRadius: 10, padding: "0 20px", background: "#075bff", color: "#fff", fontWeight: 750, cursor: fundingBusy ? "wait" : "pointer", opacity: fundingBusy ? .7 : 1 }}>
                  {fundingBusy ? "Please wait..." : "Continue to Paystack"}
                </button>
              </div>
              {fundingReference && (
                <div style={{ marginTop: 14, display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                  <button type="button" onClick={verifyFunding} disabled={fundingBusy} style={{ minHeight: 40, borderRadius: 10, border: "1px solid #075bff", padding: "0 15px", background: "transparent", color: "#075bff", fontWeight: 750, cursor: fundingBusy ? "wait" : "pointer" }}>
                    {fundingBusy ? "Checking..." : "I've completed payment — check status"}
                  </button>
                  <span style={{ color: "var(--muted, #69718a)", fontSize: 12 }}>Reference: {fundingReference.slice(0, 17)}…</span>
                </div>
              )}
              {fundingMessage && (
                <p role="status" style={{ margin: "14px 0 0", fontSize: 13, lineHeight: 1.55, color: fundingTone === "error" ? "#c62828" : fundingTone === "success" ? "#137547" : fundingTone === "warning" ? "#946200" : "var(--muted, #69718a)" }}>
                  {fundingMessage}
                </p>
              )}
            </section>
          )}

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

          <div className="kp-wallet-notice"><LockKeyhole size={17} /><p><strong>Protected wallet ledger.</strong> Funding is credited only after the backend independently verifies the payment with Paystack. Customer devices cannot set wallet balances.</p></div>
          <div className="kp-wallet-footer-link"><Link href="/dashboard/services">Explore available KizzPay services <ArrowRight size={15} /></Link></div>
        </div>
      </section>
    </main>
  );
}

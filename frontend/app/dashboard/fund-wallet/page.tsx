"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, CheckCircle2, Clock3, ShieldCheck, Wallet } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";

export default function FundWalletPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [amount, setAmount] = useState("100");
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<"info" | "success" | "warning" | "error">("info");
  const [message, setMessage] = useState("Enter an amount to begin. Minimum funding is ₦100.00.");
  const [balance, setBalance] = useState<number | null>(null);
  const lock = useRef(false);

  useEffect(() => { if (!loading && !user) router.replace("/login"); }, [loading, user, router]);

  useEffect(() => {
    const syncTheme = () => setTheme(localStorage.getItem("kizzpay-dashboard-theme") === "dark" ? "dark" : "light");
    syncTheme();
    window.addEventListener("storage", syncTheme);
    window.addEventListener("kizzpay-theme-change", syncTheme);
    return () => { window.removeEventListener("storage", syncTheme); window.removeEventListener("kizzpay-theme-change", syncTheme); };
  }, []);

  useEffect(() => {
    try {
      const saved = sessionStorage.getItem("kizzpay_pending_funding_reference");
      if (saved && /^kizzpay_[a-f0-9]{32}$/.test(saved)) {
        setReference(saved);
        setMessage("A payment is awaiting confirmation. Complete checkout if it is still open; KizzPay will check its status when you return.");
      }
    } catch {}
  }, []);

  const verifyPayment = useCallback(async (quiet = false) => {
    if (!user || !reference || lock.current) return;
    lock.current = true;
    setBusy(true);
    if (!quiet) { setStatus("info"); setMessage("Checking the payment with KizzPay and Paystack..."); }
    try {
      const token = await user.getIdToken();
      const api = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
      const response = await fetch(api + "/api/wallet-funding/verify", {
        method: "POST",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({ reference }),
        cache: "no-store"
      });
      const result = await response.json();
      if (!response.ok && response.status !== 202) throw new Error(result.error || "Payment verification failed.");
      if (result.status === "credited") {
        try { sessionStorage.removeItem("kizzpay_pending_funding_reference"); } catch {}
        setReference("");
        setStatus("success");
        setMessage(result.alreadyCredited ? "This payment was already confirmed. Your KizzPay wallet is up to date." : "Payment successful. KizzPay verified it and credited your spend wallet.");
        try {
          const walletResponse = await fetch(api + "/api/wallets", { headers: { Authorization: "Bearer " + token }, cache: "no-store" });
          const walletData = await walletResponse.json();
          const spend = (Array.isArray(walletData.wallets) ? walletData.wallets : []).find((w: any) => w.walletType === "spend" && w.currency === "NGN");
          if (walletResponse.ok && spend && Number.isSafeInteger(spend.balanceMinor) && spend.balanceMinor >= 0) setBalance(spend.balanceMinor);
          else setMessage("Payment was verified and credited. The latest balance could not be loaded; return to your dashboard or refresh to see it.");
        } catch {
          setMessage("Payment was verified and credited. The latest balance could not be loaded; return to your dashboard or refresh to see it.");
        }
      } else {
        setStatus("warning");
        const reasons: Record<string, string> = {
          transaction_not_successful: "Paystack has not marked this transaction as successful yet.",
          amount_mismatch: "The amount returned by Paystack does not match this funding request.",
          currency_mismatch: "The currency returned by Paystack does not match this funding request.",
          reference_mismatch: "Paystack returned a different transaction reference.",
          owner_metadata_mismatch: "The payment owner could not be matched securely.",
          kizzpay_reference_mismatch: "The payment reference could not be matched securely.",
          provider_verification_incomplete: "Paystack has not returned all the details needed to confirm this payment.",
        };
        const reason = typeof result.verificationReason === "string" ? result.verificationReason : "";
        setMessage((reasons[reason] || "Payment is not confirmed yet.") + " Your wallet has not been credited. KizzPay will keep checking; you can also check manually.");
      }
    } catch (error) {
      setStatus("error");
      setMessage(error instanceof Error ? error.message : "Unable to verify this payment. Please try again.");
    } finally { lock.current = false; setBusy(false); }
  }, [user, reference]);

  useEffect(() => {
    if (!reference) return;
    const onReturn = () => { if (document.visibilityState === "visible") void verifyPayment(true); };
    window.addEventListener("focus", onReturn);
    document.addEventListener("visibilitychange", onReturn);
    // Reconcile after reload and poll while the provider is still settling.
    void verifyPayment(true);
    const poll = window.setInterval(() => {
      if (document.visibilityState === "visible") void verifyPayment(true);
    }, 10_000);
    return () => {
      window.clearInterval(poll);
      window.removeEventListener("focus", onReturn);
      document.removeEventListener("visibilitychange", onReturn);
    };
  }, [reference, verifyPayment]);

  async function startCheckout() {
    if (!user || busy) return;
    const clean = amount.trim();
    const numeric = Number(clean);
    if (!Number.isFinite(numeric) || numeric < 100 || !/^\d+(?:\.\d{1,2})?$/.test(clean)) {
      setStatus("error"); setMessage("Enter a valid amount of at least ₦100.00, with no more than two decimal places."); return;
    }
    const popup = window.open("about:blank", "_blank");
    if (!popup) { setStatus("error"); setMessage("Your browser blocked the checkout tab. Allow pop-ups for this site and try again."); return; }
    popup.opener = null; setBusy(true); setStatus("info"); setMessage("Preparing secure checkout...");
    try {
      const token = await user.getIdToken();
      const api = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
      const response = await fetch(api + "/api/wallet-funding/initialize", {
        method: "POST",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({ amount: clean }), cache: "no-store"
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Unable to start funding.");
      if (typeof result.authorizationUrl !== "string") throw new Error("Paystack did not return a checkout link.");
      const url = new URL(result.authorizationUrl);
      if (url.protocol !== "https:" || url.hostname !== "checkout.paystack.com" || url.username || url.password) throw new Error("The checkout link did not pass KizzPay's security check.");
      if (typeof result.reference !== "string" || !/^kizzpay_[a-f0-9]{32}$/.test(result.reference)) throw new Error("The server returned an invalid payment reference.");
      setReference(result.reference);
      try { sessionStorage.setItem("kizzpay_pending_funding_reference", result.reference); } catch {}
      setMessage("Checkout is open in a new tab. Complete payment there, then return here. KizzPay will automatically check the result.");
      popup.location.href = url.toString();
    } catch (error) {
      popup.close(); setStatus("error"); setMessage(error instanceof Error ? error.message : "Unable to start funding.");
    } finally { setBusy(false); }
  }

  if (loading || !user) return <main className="kp-loading"><div className="kp-loading-mark">K</div><span>Loading your KizzPay account...</span></main>;
  const color = status === "success" ? "#16794b" : status === "error" ? "#b42318" : status === "warning" ? "#946200" : "var(--kp-muted)";

  return <main className="kp-dashboard kp-wallet-flow-page" data-theme={theme}>
    <section className="kp-wallet-flow-inner">
      <Link href="/dashboard" className="kp-wallet-flow-back"><ArrowLeft size={18}/> Back to dashboard</Link>
      <div className="kp-wallet-flow-card">
        <div className="kp-wallet-flow-icon"><Wallet size={27}/></div>
        <p className="kp-wallet-flow-eyebrow">KIZZPAY WALLET</p>
        <h1 style={{ margin: "0 0 10px", fontSize: "clamp(27px, 5vw, 36px)", fontWeight: 850 }}>Fund your wallet</h1>
        <p className="kp-wallet-flow-intro">Add funds to your NGN spend wallet through KizzPay checkout. Available payment methods are shown securely during checkout.</p>
        {status === "success" ? <div role="status" aria-live="polite" className="kp-wallet-flow-success">
          <CheckCircle2 size={28} color="#16794b"/><h2 className="kp-wallet-flow-subheading">Payment confirmed</h2><p className="kp-wallet-flow-copy">{message}</p>
          {balance !== null && <p className="kp-wallet-flow-balance">Updated spend balance: ₦{(balance / 100).toLocaleString("en-NG", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</p>}
          <Link href="/dashboard" className="kp-wallet-flow-primary-link">Return to dashboard</Link>
        </div> : <>
          <div className="kp-wallet-flow-notice"><ShieldCheck size={19}/> KizzPay verifies every payment with the server before crediting your balance.</div>
          {!reference && <label className="kp-wallet-flow-label">Amount (NGN)<input value={amount} onChange={e => setAmount(e.target.value)} inputMode="decimal" disabled={busy} className="kp-wallet-flow-input"/></label>}
          {!reference ? <button type="button" onClick={startCheckout} disabled={busy} className="kp-wallet-flow-primary-button">{busy ? "Preparing checkout..." : "Continue to secure checkout"}</button> :
            <div className="kp-wallet-flow-pending"><div className="kp-wallet-flow-pending-heading"><Clock3 size={19} color="#246df2"/> Payment awaiting confirmation</div><p className="kp-wallet-flow-copy">When you return from checkout, KizzPay checks the payment automatically. You can also check manually.</p><button type="button" onClick={() => void verifyPayment(false)} disabled={busy} className="kp-wallet-flow-secondary-button">{busy ? "Checking payment..." : "Check payment status"}</button><small className="kp-wallet-flow-muted">Reference: {reference.slice(0, 17)}…</small></div>}
        </>}
        {status !== "success" && <p role="status" aria-live="polite" className="kp-wallet-flow-status">{message}</p>}
        <p className="kp-wallet-flow-footnote">Test Mode only. Your balance comes from KizzPay's verified ledger, not from a browser message or checkout success screen.</p>
      </div>
    </section>
  </main>;
}

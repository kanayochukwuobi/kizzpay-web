"use client";

import AppLoading from "@/components/AppLoading";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import Script from "next/script";
import { useRouter } from "next/navigation";
import { ArrowLeft, ArrowRight, CheckCircle2, Clock3, LockKeyhole, ShieldCheck, Wallet, Zap } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";

function fundingIdempotencyStorageKey(uid: string) {
  return "kizzpay:funding-init:" + uid;
}

function getFundingIdempotencyKey(
  uid: string,
  amount: string,
  fallback: { current: { uid: string; amount: string; key: string } | null },
) {
  const storageKey = fundingIdempotencyStorageKey(uid);
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || "null") as { amount?: string; key?: string } | null;
    if (saved?.amount === amount && typeof saved.key === "string" && /^[A-Za-z0-9_-]{20,128}$/.test(saved.key)) {
      fallback.current = { uid, amount, key: saved.key };
      return saved.key;
    }
  } catch {
    // Fall back to an in-memory key when browser storage is unavailable.
  }
  if (fallback.current?.uid === uid && fallback.current.amount === amount) return fallback.current.key;
  const key = window.crypto.randomUUID();
  fallback.current = { uid, amount, key };
  try {
    localStorage.setItem(storageKey, JSON.stringify({ amount, key }));
  } catch {
    // The per-page fallback still protects retries while this page remains mounted.
  }
  return key;
}

function clearFundingIdempotencyKey(
  uid: string,
  fallback: { current: { uid: string; amount: string; key: string } | null },
) {
  fallback.current = null;
  try {
    localStorage.removeItem(fundingIdempotencyStorageKey(uid));
  } catch {
    // Nothing else is required when browser storage is unavailable.
  }
}

export default function FundWalletPage() {
  
const { user, loading } = useAuth();
  const router = useRouter();
  const [amount, setAmount] = useState("100");
  const suggestedAmounts = ["500", "1000", "2000", "5000"];
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  const [checkoutClosed, setCheckoutClosed] = useState(false);
  const [showLeaveDialog, setShowLeaveDialog] = useState(false);
  const [checkoutActive, setCheckoutActive] = useState(false);
  const [paystackReady, setPaystackReady] = useState(false);
  const [status, setStatus] = useState<"info" | "success" | "warning" | "error">("info");
  const [message, setMessage] = useState("");
  const [successDetails, setSuccessDetails] = useState<{ reference: string; ledgerId: string; amountMinor: number; currency: string; createdAt: string } | null>(null);
  const lock = useRef(false);
  const initializeLock = useRef(false);
  const fundingIdempotencyFallback = useRef<{ uid: string; amount: string; key: string } | null>(null);
  const checkoutActiveRef = useRef(false);
  const verifyController = useRef<AbortController | null>(null);
  const [promotion, setPromotion] = useState<{ label: string; title: string; description: string; action: string; linkUrl: string } | null>(null);

  useEffect(() => { if (!loading && !user) router.replace("/login"); }, [loading, user, router]);

  useEffect(() => {
    const syncTheme = () => setTheme(localStorage.getItem("kizzpay-dashboard-theme") === "dark" ? "dark" : "light");
    syncTheme();
    window.addEventListener("storage", syncTheme);
    window.addEventListener("kizzpay-theme-change", syncTheme);
    return () => { window.removeEventListener("storage", syncTheme); window.removeEventListener("kizzpay-theme-change", syncTheme); };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const api = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
    fetch(api + "/api/promotions/page?placement=fund_wallet", { cache: "no-store" })
      .then(response => response.ok ? response.json() : null)
      .then(data => {
        const item = Array.isArray(data?.promotions) ? data.promotions[0] : null;
        if (!cancelled && item?.title) setPromotion(item);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const callbackReference = params.get("reference") || params.get("trxref");
      const callbackCancelled = params.get("cancelled") === "1";
      const saved = sessionStorage.getItem("kizzpay_pending_funding_reference");
      const savedAmount = sessionStorage.getItem("kizzpay_pending_funding_amount");
      const requestedAmount = params.get("amount");
      const amountToRestore = requestedAmount && /^\d+(?:\.\d{1,2})?$/.test(requestedAmount)
        ? requestedAmount : savedAmount;
      if (amountToRestore && /^\d+(?:\.\d{1,2})?$/.test(amountToRestore)) setAmount(amountToRestore);
      const candidate = callbackReference && /^kizzpay_[a-f0-9]{32}$/.test(callbackReference)
        ? callbackReference : saved;
      const savedClosedReference = sessionStorage.getItem("kizzpay_funding_checkout_closed_reference");
      const checkoutWasLeft = !!candidate && savedClosedReference === candidate;
      const returnedFromCheckout = callbackCancelled || checkoutWasLeft || !!callbackReference;
      if (candidate && /^kizzpay_[a-f0-9]{32}$/.test(candidate)) {
        setReference(candidate);
        // A browser close/back action is not proof of provider cancellation.
        // Always allow server-side reconciliation after a reload or return.
        setCheckoutClosed(false);
        setCheckoutActive(false);
        sessionStorage.setItem("kizzpay_pending_funding_reference", candidate);
        if (returnedFromCheckout) {
          window.history.replaceState({}, "", window.location.pathname);
          setStatus("warning");
          setMessage("Your payment is being confirmed. Your wallet will only be credited after successful verification.");
        } else {
          setMessage("Payment awaiting confirmation.");
        }
      }
    } catch {}
  }, []);

  const verifyPayment = useCallback(async (quiet = false, referenceOverride?: string) => {
    const targetReference = referenceOverride || reference;
    if (!user || !targetReference || lock.current) return;
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      if (!quiet) {
        setStatus("warning");
        setMessage("You're offline. Your funding request is saved. KizzPay will check it when your connection returns.");
      }
      return;
    }
    lock.current = true;
    const controller = new AbortController();
    verifyController.current = controller;
    const timeout = window.setTimeout(() => controller.abort(), 15000);
    setBusy(true);
    if (!quiet) { setStatus("info"); setMessage("Checking your payment status..."); }
    try {
      const token = await user.getIdToken();
      const api = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
      const response = await fetch(api + "/api/wallet-funding/verify", {
        method: "POST",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({ reference: targetReference }),
        cache: "no-store",
        signal: controller.signal
      });
      const result = await response.json();
      if (response.status === 404 && result.code === "PAYMENT_NOT_FOUND") {
        // A missing local payment record is not proof that the provider payment failed.
        // Stop retrying this unusable reference and let the customer start a fresh attempt.
        try {
          sessionStorage.removeItem("kizzpay_pending_funding_reference");
          sessionStorage.removeItem("kizzpay_pending_funding_amount");
          sessionStorage.removeItem("kizzpay_funding_checkout_closed_reference");
        } catch {}
        setReference("");
        setCheckoutClosed(false);
        setCheckoutActive(false);
        setStatus("error");
        setMessage("KizzPay could not find this funding request, so automatic checks have stopped. No wallet credit was made by this check. If you already completed the transfer, contact support before starting another payment.");
        return;
      }
      if (!response.ok && response.status !== 202) throw new Error(result.error || "Payment verification failed.");
      if (result.status === "credited") {
        const ledgerId = typeof result.ledgerId === "string" ? result.ledgerId : "";
        if (!ledgerId || !Number.isSafeInteger(result.amountMinor) || result.amountMinor <= 0) {
          throw new Error("Your payment was confirmed, but its receipt details are still being prepared. Check Transaction History shortly.");
        }
        try {
          sessionStorage.removeItem("kizzpay_pending_funding_reference");
          sessionStorage.removeItem("kizzpay_pending_funding_amount");
          sessionStorage.removeItem("kizzpay_funding_checkout_closed_reference");
        } catch {}
        clearFundingIdempotencyKey(user.uid, fundingIdempotencyFallback);
        setSuccessDetails({
          reference: targetReference,
          ledgerId,
          amountMinor: result.amountMinor,
          currency: typeof result.currency === "string" ? result.currency : "NGN",
          createdAt: typeof result.createdAt === "string" ? result.createdAt : new Date().toISOString(),
        });
        setReference("");
        setCheckoutClosed(false);
        setCheckoutActive(false);
        setStatus("success");
        setMessage("KizzPay verified your payment and has credited your spending wallet.");
      } else if (["failed", "abandoned", "cancelled", "initialization_failed"].includes(result.status)) {
        // Preserve the reference for later checks; provider success can arrive
        // after an earlier terminal status was observed.
        setCheckoutActive(false);
        setCheckoutClosed(true);
        setStatus("warning");
        const terminalMessages: Record<string, string> = {
          failed: "This payment is currently marked as unsuccessful. Your wallet has not been credited.",
          abandoned: "This checkout is currently marked as abandoned. If you completed the payment, keep this reference and check again so KizzPay can reconcile any later confirmation.",
          cancelled: "This payment is currently marked as cancelled. Check again if you believe the payment completed.",
          initialization_failed: "KizzPay could not confirm checkout initialization. Keep this reference and check its status before creating another funding request.",
        };
        setMessage(terminalMessages[result.status] || "This payment did not complete. You can try again.");
      } else {
        setStatus("warning");
        const reasons: Record<string, string> = {
          transaction_not_successful: "Your payment has not yet been confirmed as successful.",
          amount_mismatch: "The confirmed amount does not match this funding request.",
          currency_mismatch: "The confirmed currency does not match this funding request.",
          reference_mismatch: "The payment service returned a different transaction reference.",
          owner_metadata_mismatch: "The payment owner could not be matched securely.",
          kizzpay_reference_mismatch: "The payment reference could not be matched securely.",
          provider_verification_incomplete: "The payment service has not returned all the details needed to confirm this payment.",
        };
        const reason = typeof result.verificationReason === "string" ? result.verificationReason : "";
        setMessage((reasons[reason] || "Payment is not confirmed yet.") + " Your wallet has not been credited. You can check again manually.");
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setStatus("error");
        setMessage(error instanceof Error ? error.message : "Unable to verify this payment. Please try again.");
      }
    } finally {
      window.clearTimeout(timeout);
      if (verifyController.current === controller) verifyController.current = null;
      lock.current = false;
      setBusy(false);
    }
  }, [user, reference]);

  useEffect(() => {
    if (!reference || checkoutClosed || checkoutActive) return;
    let followUpChecks = 0;
    let poll: number | undefined;
    const runFollowUpCheck = () => {
      // Offline time must not consume the limited verification attempts.
      // Also avoid counting a check that the in-flight request lock will skip.
      if (!navigator.onLine || document.visibilityState !== "visible"
        || followUpChecks >= 3 || lock.current) {
        if (followUpChecks >= 3 && poll !== undefined) window.clearInterval(poll);
        return;
      }
      followUpChecks += 1;
      void verifyPayment(true);
      if (followUpChecks >= 3 && poll !== undefined) window.clearInterval(poll);
    };
    window.addEventListener("focus", runFollowUpCheck);
    window.addEventListener("online", runFollowUpCheck);
    document.addEventListener("visibilitychange", runFollowUpCheck);
    if (navigator.onLine) {
      void verifyPayment(true);
    } else {
      setStatus("warning");
      setMessage("You're offline. Your funding request is saved. KizzPay will check it when your connection returns.");
    }
    poll = window.setInterval(runFollowUpCheck, 5_000);
    return () => {
      window.clearInterval(poll);
      window.removeEventListener("focus", runFollowUpCheck);
      window.removeEventListener("online", runFollowUpCheck);
      document.removeEventListener("visibilitychange", runFollowUpCheck);
    };
  }, [reference, checkoutClosed, checkoutActive, verifyPayment]);

  useEffect(() => {
    checkoutActiveRef.current = checkoutActive;
  }, [checkoutActive]);

  useEffect(() => {
    if (!checkoutActive || !reference) return;
    const markCheckoutLeft = () => {
      try {
        sessionStorage.setItem("kizzpay_funding_checkout_closed_reference", reference);
        sessionStorage.setItem("kizzpay_pending_funding_reference", reference);
      } catch {}
      checkoutActiveRef.current = false;
      verifyController.current?.abort();
      setCheckoutActive(false);
      setCheckoutClosed(true);
      setBusy(false);
      setStatus("warning");
      setMessage("Checkout was left before completion. No wallet credit has been confirmed. You can start another payment.");
    };
    const handleBackNavigation = () => {
      markCheckoutLeft();
      // Let browser Back navigate normally; do not push another history entry.
    };
    window.addEventListener("pagehide", markCheckoutLeft);
    window.addEventListener("beforeunload", markCheckoutLeft);
    window.addEventListener("popstate", handleBackNavigation);
    return () => {
      window.removeEventListener("pagehide", markCheckoutLeft);
      window.removeEventListener("beforeunload", markCheckoutLeft);
      window.removeEventListener("popstate", handleBackNavigation);
      if (checkoutActiveRef.current) {
        try {
          sessionStorage.setItem("kizzpay_funding_checkout_closed_reference", reference);
          sessionStorage.setItem("kizzpay_pending_funding_reference", reference);
        } catch {}
        verifyController.current?.abort();
        checkoutActiveRef.current = false;
      }
    };
  }, [checkoutActive, reference]);

  function requestLeaveFundingPage() {
    if (reference) {
      setShowLeaveDialog(true);
      return;
    }
    router.push("/dashboard");
  }

  function confirmLeaveFundingPage() {
    try {
      if (reference) {
        sessionStorage.setItem("kizzpay_pending_funding_reference", reference);
        sessionStorage.setItem("kizzpay_pending_funding_amount", amount.replaceAll(",", ""));
      }
    } catch {}
    setShowLeaveDialog(false);
    router.push("/dashboard");
  }

  async function startCheckout() {
    if (!user || busy || initializeLock.current) return;
    const clean = amount.replaceAll(",", "").trim();
    const numeric = Number(clean);
    if (!Number.isFinite(numeric) || numeric < 100 || !/^\d+(?:\.\d{1,2})?$/.test(clean)) {
      setStatus("error"); setMessage("Enter a valid amount of at least ₦100.00, with no more than two decimal places."); return;
    }
    if (!paystackReady || typeof window === "undefined" || !("PaystackPop" in window)) {
      setStatus("error"); setMessage("Secure checkout is still loading. Please try again in a moment."); return;
    }
    initializeLock.current = true;
    setSuccessDetails(null);
    setCheckoutClosed(false);
    setCheckoutActive(false);
    setBusy(true); setStatus("info"); setMessage("Preparing secure checkout...");
    try {
      const token = await user.getIdToken();
      const api = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
      const normalizedAmount = Number(clean).toFixed(2);
      const idempotencyKey = getFundingIdempotencyKey(user.uid, normalizedAmount, fundingIdempotencyFallback);
      const response = await fetch(api + "/api/wallet-funding/initialize", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify({ amount: clean }), cache: "no-store"
      });
      const result = await response.json();
      if (!response.ok && response.status !== 202) throw new Error(result.error || "Unable to start funding.");
      if (typeof result.reference !== "string" || !/^kizzpay_[a-f0-9]{32}$/.test(result.reference)) throw new Error("The server returned an invalid payment reference.");
      setReference(result.reference);
      try {
        sessionStorage.setItem("kizzpay_pending_funding_reference", result.reference);
        sessionStorage.setItem("kizzpay_pending_funding_amount", clean);
      } catch {}
      if (result.status === "credited") {
        setCheckoutActive(false);
        setCheckoutClosed(false);
        setStatus("info");
        setMessage("Payment already confirmed. Updating your wallet status...");
        void verifyPayment(false, result.reference);
        return;
      }
      if (["failed", "abandoned", "cancelled", "initialization_failed"].includes(result.status)) {
        setCheckoutActive(false);
        setCheckoutClosed(true);
        setStatus("warning");
        setMessage("This funding request is already marked as " + result.status.replaceAll("_", " ") + ". Check its status before creating a new request.");
        return;
      }
      if (response.status === 202 || result.status === "pending" && !result.accessCode) {
        setCheckoutActive(false);
        setCheckoutClosed(false);
        setStatus("warning");
        setMessage("The provider response was interrupted. Your funding request is saved and KizzPay will check its status. Your wallet has not been credited.");
        return;
      }
      if (typeof result.accessCode !== "string" || !result.accessCode.trim()) throw new Error("A secure checkout session could not be created.");

      // Paystack Popup can render too narrowly in phone-sized viewports.
      // Use Paystack's hosted checkout page on mobile so it gets the full screen.
      const isPhoneViewport = window.matchMedia("(max-width: 600px)").matches;
      if (isPhoneViewport) {
        if (typeof result.authorizationUrl !== "string" || !/^https:\/\/checkout\.paystack\.com\//.test(result.authorizationUrl)) {
          throw new Error("A valid secure checkout link could not be created.");
        }
        setCheckoutActive(false);
        setStatus("info");
        setMessage("Opening secure checkout...");
        window.location.assign(result.authorizationUrl);
        return;
      }

      const PaystackConstructor = (window as Window & { PaystackPop?: new () => { resumeTransaction: (accessCode: string, callbacks?: { onSuccess?: (transaction: { reference?: string }) => void; onCancel?: () => void; onError?: (error: { message?: string }) => void }) => void } }).PaystackPop;
      if (!PaystackConstructor) throw new Error("Secure checkout could not be opened. Please refresh and try again.");
      const popup = new PaystackConstructor();
      setMessage("KizzPay secure checkout is opening. Complete payment in the secure payment window.");
      setCheckoutActive(true);
      popup.resumeTransaction(result.accessCode.trim(), {
        onSuccess: () => {
          try { sessionStorage.removeItem("kizzpay_funding_checkout_closed_reference"); } catch {}
          setCheckoutActive(false);
          setCheckoutClosed(false);
          setStatus("info");
          setMessage("Payment submitted. Confirming your payment...");
          void verifyPayment(false, result.reference);
        },
        onCancel: () => {
          try { sessionStorage.setItem("kizzpay_funding_checkout_closed_reference", result.reference); } catch {}
          setCheckoutActive(false);
          setCheckoutClosed(true);
          setStatus("warning");
          setMessage("Checkout was closed. This does not establish the final payment status; check the reference before starting another funding request.");
        },
        onError: () => {
          setCheckoutActive(false);
          setCheckoutClosed(true);
          setStatus("error");
          setMessage("Secure checkout could not continue. Your funding request is saved; check its status before starting another payment.");
        }
      });
    } catch (error) {
      setCheckoutActive(false);
      setCheckoutClosed(true);
      setStatus("error");
      setMessage("Secure checkout could not start. Your funding request is saved; check its status before starting another payment.");
    } finally { initializeLock.current = false; setBusy(false); }
  }

  if (loading || !user) return <AppLoading message="Loading your secure funding page..." />;
  return <>
    <Script src="https://js.paystack.co/v2/inline.js" strategy="afterInteractive" onReady={() => setPaystackReady(typeof window !== "undefined" && typeof (window as Window & { PaystackPop?: unknown }).PaystackPop === "function")} onError={() => { setPaystackReady(false); setStatus("error"); setMessage("Secure checkout could not load. Check your connection and refresh this page."); }} />
    <main className="kp-dashboard kp-wallet-flow-page kp-fund-page" data-theme={theme}>
    <div className="kp-wallet-flow-inner">
      <header className="kp-wallet-page-header kp-fund-page-header kp-customer-page-header">
        <button type="button" className="kp-wallet-flow-back" aria-label="Back to dashboard" onClick={requestLeaveFundingPage}><ArrowLeft size={23} /></button>
        <h1>Fund Wallet</h1>
      </header>

      <div className="kp-fund-layout">
        <section className="kp-fund-intro-panel">
          <div className="kp-fund-panel-topline"><span className="kp-fund-brand-mark"><Wallet size={18}/></span><span>KIZZPAY WALLET</span></div>
          <div className="kp-fund-art" aria-hidden="true">
            <div className="kp-fund-art-orbit kp-fund-art-orbit-one"/>
            <div className="kp-fund-art-orbit kp-fund-art-orbit-two"/>
            <div className="kp-fund-art-card"><span className="kp-fund-art-chip"/><Wallet size={54} strokeWidth={1.35}/><i/></div>
            <span className="kp-fund-art-spark spark-one"><Zap size={17}/></span>
            <span className="kp-fund-art-spark spark-two"><span/></span>
          </div>
          <div className="kp-fund-intro-copy">
            <span className="kp-fund-kicker">FAST. SIMPLE. SECURE.</span>
            <h1>Add money to your <em>KizzPay</em> wallet.</h1>
            <p>Top up your NGN spend wallet and keep your everyday payments in one place.</p>
          </div>
          <div className="kp-fund-benefits">
            <div><span><ShieldCheck size={17}/></span><p><b>Protected payments</b><small>Every payment is verified by KizzPay's server.</small></p></div>
            <div><span><Zap size={17}/></span><p><b>Quick checkout</b><small>Choose an available payment method securely.</small></p></div>
          </div>
          <div className="kp-fund-panel-foot"><LockKeyhole size={13}/> Secure payment processing</div>
        </section>

        <section className="kp-fund-form-panel">
          <div className="kp-fund-form-heading">
            <span className="kp-fund-step">FUND WALLET</span>
            <h2>Fund your wallet</h2>
          </div>

          {status === "success" && successDetails ? <div role="status" aria-live="polite" className="kp-fund-result kp-fund-result-success">
            <span className="kp-fund-result-icon"><CheckCircle2 size={27}/></span>
            <h3>Payment successful</h3>
            <p>KizzPay verified your payment and has credited your spending wallet.</p>
            <div className="kp-fund-success-amount">
              <small>AMOUNT ADDED</small>
              <b>+{new Intl.NumberFormat("en-NG", { style: "currency", currency: successDetails.currency, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(successDetails.amountMinor / 100)}</b>
            </div>
            <div className="kp-fund-success-summary">
              <div><span>Status</span><b>Successful</b></div>
              <div><span>Destination</span><b>Spending wallet · {successDetails.currency}</b></div>
            </div>
            <Link href={`/dashboard/history/${encodeURIComponent(successDetails.ledgerId)}`} className="kp-fund-submit">View Receipt <ArrowRight size={17}/></Link>
          </div> : <>
            {!reference ? <>
              <label className="kp-fund-amount-label" htmlFor="fund-amount">Amount to add <span>NGN</span></label>
              <div className="kp-fund-amount-input-wrap"><span>₦</span><input id="fund-amount" name="amount" type="text" value={amount} onChange={e => { const raw = e.target.value.replace(/[^0-9.]/g, ""); const parts = raw.split("."); const normalized = parts.length > 1 ? parts[0] + "." + parts.slice(1).join("").slice(0, 2) : raw; const digits = normalized.split(".")[0]; const formatted = digits ? Number(digits).toLocaleString("en-NG") + (normalized.includes(".") ? "." + (normalized.split(".")[1] || "") : "") : ""; setAmount(formatted); }} inputMode="decimal" autoComplete="off" disabled={busy} aria-describedby="fund-amount-hint"/></div>
              <p className="kp-fund-field-hint" id="fund-amount-hint">Minimum amount ₦100.00</p>
              <div className="kp-fund-presets" aria-label="Suggested amounts">
                {suggestedAmounts.map(value => <button type="button" key={value} className={amount === value ? "active" : ""} onClick={() => { setAmount(Number(value).toLocaleString("en-NG")); setMessage(""); }} disabled={busy}>₦{Number(value).toLocaleString("en-NG")}</button>)}
              </div>
              <div className="kp-fund-checkout-summary"><span>You'll be adding</span><b>₦{Number(amount.replaceAll(",", "") || 0).toLocaleString("en-NG", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</b></div>
              <button type="button" onClick={startCheckout} disabled={busy || !paystackReady} className="kp-fund-submit">{busy ? "Preparing secure checkout..." : !paystackReady ? "Loading secure checkout..." : "Continue to payment"} <ArrowRight size={17}/></button>
            </> : <div className="kp-fund-result kp-fund-result-pending">
              <span className="kp-fund-result-icon"><Clock3 size={25}/></span>
              <h3>{checkoutClosed ? "Checkout closed" : "Payment awaiting confirmation"}</h3>
              <p>{checkoutClosed ? "No wallet credit has been confirmed. If you completed the payment before closing checkout, check its status below." : "KizzPay is confirming your payment. You can also check manually."}</p>
              <button type="button" onClick={() => void verifyPayment(false)} disabled={busy} className="kp-fund-submit">{busy ? "Checking payment..." : "Check payment status"} <ArrowRight size={17}/></button>
              {!checkoutClosed && !checkoutActive && <button
                type="button"
                className="kp-fund-secondary-action"
                onClick={() => void startCheckout()}
                disabled={busy || !paystackReady}
              >{busy ? "Restoring secure checkout..." : "Resume secure checkout"}</button>}
              {checkoutClosed && <button type="button" className="kp-fund-secondary-action" onClick={() => {
                try {
                  sessionStorage.removeItem("kizzpay_pending_funding_reference");
                  sessionStorage.removeItem("kizzpay_pending_funding_amount");
                  sessionStorage.removeItem("kizzpay_funding_checkout_closed_reference");
                } catch {}
                clearFundingIdempotencyKey(user.uid, fundingIdempotencyFallback);
                setReference("");
                setCheckoutClosed(false);
                setCheckoutActive(false);
                setStatus("info");
                setMessage("");
                setBusy(false);
              }}>Start a new payment</button>}
              <small className="kp-fund-reference">Reference: {reference.slice(0, 17)}…</small>
            </div>}
            {message && <p role="status" aria-live="polite" className={`kp-fund-status ${status}`}>{message}</p>}
          </>}

          <div className="kp-fund-security-note"><ShieldCheck size={18}/><p><b>Secure payment verification</b></p></div>
          <div className="kp-fund-test-note"><span className="kp-fund-test-dot"/> Secure checkout · KizzPay</div>
        </section>
      </div>
      {showLeaveDialog && <div className="kp-fund-leave-backdrop" role="presentation" onClick={() => setShowLeaveDialog(false)}>
        <section className="kp-fund-leave-dialog" role="alertdialog" aria-modal="true" aria-labelledby="kp-fund-leave-title" aria-describedby="kp-fund-leave-description" onClick={(event) => event.stopPropagation()}>
          <span className="kp-fund-leave-icon"><ShieldCheck size={22} /></span>
          <h2 id="kp-fund-leave-title">Leave payment page?</h2>
          <p id="kp-fund-leave-description">Your payment may already have been submitted. Leaving this page will not automatically cancel it. KizzPay will keep your funding request so its status can be checked safely. Your wallet is credited only after the payment is confirmed.</p>
          <div className="kp-fund-leave-actions">
            <button type="button" className="kp-fund-leave-stay" onClick={() => setShowLeaveDialog(false)}>Stay on page</button>
            <button type="button" className="kp-fund-leave-confirm" onClick={confirmLeaveFundingPage}>Leave page</button>
          </div>
        </section>
      </div>}
      {promotion && <section className="kp-fund-promotion" aria-label="KizzPay promotion">
        <span>{promotion.label || "KIZZPAY OFFER"}</span>
        <div><b>{promotion.title}</b>{promotion.description && <p>{promotion.description}</p>}</div>
        {promotion.linkUrl && <a href={promotion.linkUrl} target="_blank" rel="noopener noreferrer">{promotion.action || "Explore"} <ArrowRight size={13}/></a>}
      </section>}
    </div>
    </main>
  </>;
}

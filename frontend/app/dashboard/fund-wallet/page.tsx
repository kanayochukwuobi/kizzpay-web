"use client";

import AppLoading from "@/components/AppLoading";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import Script from "next/script";
import { useRouter } from "next/navigation";
import { ArrowLeft, ArrowRight, CheckCircle2, Clock3, LockKeyhole, ShieldCheck, Wallet, Zap } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import { useKizzPayTheme } from "@/lib/useKizzPayTheme";
import { getFundingAttemptDisposition, getFundingVerificationFailure, getFundingCheckoutDeadline, hasFundingCheckoutExpired } from "@/lib/fundingAttemptState.mjs";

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

type FundingAttemptSummary = {
  reference: string;
  amountMinor: number;
  currency: string;
  status: string;
  createdAt: string | null;
};

export default function FundWalletPage() {
  
const { user, loading } = useAuth();
  const router = useRouter();
  const [amount, setAmount] = useState("100");
  const suggestedAmounts = ["500", "1000", "2000", "5000"];
  const { theme } = useKizzPayTheme();
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  const [checkoutClosed, setCheckoutClosed] = useState(false);
  const [showLeaveDialog, setShowLeaveDialog] = useState(false);
  const [checkoutActive, setCheckoutActive] = useState(false);
  const [paystackReady, setPaystackReady] = useState(false);
  const [status, setStatus] = useState<"info" | "success" | "warning" | "error">("info");
  const [message, setMessage] = useState("");
  const [paymentHeading, setPaymentHeading] = useState("Payment awaiting confirmation");
  const [mayStartNewPayment, setMayStartNewPayment] = useState(false);
  const [verificationDetails, setVerificationDetails] = useState<{
    verificationReason: string | null;
    providerReportedAmountMinor: number | null;
    providerRequestedAmountMinor: number | null;
    providerFeeMinor: number | null;
    refundStatus: string | null;
    refundAmountMinor: number | null;
  } | null>(null);
  const [successDetails, setSuccessDetails] = useState<{ reference: string; ledgerId: string; amountMinor: number; currency: string; createdAt: string } | null>(null);
  const lock = useRef(false);
  const initializeLock = useRef(false);
  const fundingIdempotencyFallback = useRef<{ uid: string; amount: string; key: string } | null>(null);
  const checkoutActiveRef = useRef(false);
  const verifyController = useRef<AbortController | null>(null);
  const checkoutTimerRef = useRef<number | null>(null);
  const checkoutDeadlineRef = useRef<number | null>(null);
  const checkoutTransactionIdRef = useRef<string | number | null>(null);
  const checkoutAbandonmentRef = useRef<string | null>(null);
  const paystackPopupRef = useRef<{ cancelTransaction: (id: string | number) => void } | null>(null);
  const [promotion, setPromotion] = useState<{ label: string; title: string; description: string; action: string; linkUrl: string } | null>(null);
  const [recentFundingAttempts, setRecentFundingAttempts] = useState<FundingAttemptSummary[]>([]);
  const [interruptedCheckoutReference, setInterruptedCheckoutReference] = useState("");

  function clearCheckoutTimer() {
    if (checkoutTimerRef.current !== null && typeof window !== "undefined") {
      window.clearTimeout(checkoutTimerRef.current);
    }
    checkoutTimerRef.current = null;
    checkoutDeadlineRef.current = null;
    checkoutTransactionIdRef.current = null;
  }

  useEffect(() => { if (!loading && !user) router.replace("/login"); }, [loading, user, router]);

  useEffect(() => () => {
    clearCheckoutTimer();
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

  const refreshRecentFundingAttempts = useCallback(async () => {
    if (!user) {
      setRecentFundingAttempts([]);
      return;
    }
    try {
      const token = await user.getIdToken();
      const api = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
      const response = await fetch(api + "/api/wallet-funding/attempts?limit=5", {
        headers: { Authorization: "Bearer " + token },
        cache: "no-store",
      });
      const data = await response.json();
      if (!response.ok) return;
      const attempts = Array.isArray(data?.attempts) ? data.attempts : [];
      setRecentFundingAttempts(attempts
        .filter((attempt: any) => typeof attempt?.reference === "string"
          && /^kizzpay_[a-f0-9]{32}$/.test(attempt.reference)
          && typeof attempt.status === "string")
        .map((attempt: any) => ({
          reference: attempt.reference,
          amountMinor: Number.isSafeInteger(attempt.amountMinor) ? attempt.amountMinor : 0,
          currency: typeof attempt.currency === "string" ? attempt.currency : "NGN",
          status: attempt.status,
          createdAt: typeof attempt.createdAt === "string" ? attempt.createdAt : null,
        }))
        .slice(0, 5));
    } catch {
      // Recent attempts are supplemental; they must never block the funding form.
    }
  }, [user]);

  useEffect(() => {
    void refreshRecentFundingAttempts();
  }, [refreshRecentFundingAttempts]);

  useEffect(() => {
    if (!user) return;
    try {
      const params = new URLSearchParams(window.location.search);
      const callbackReference = params.get("reference") || params.get("trxref");
      const callbackCancelled = params.get("cancelled") === "1";
      const saved = sessionStorage.getItem("kizzpay_pending_funding_reference");
      const savedAmount = sessionStorage.getItem("kizzpay_pending_funding_amount");
      const savedCheckoutDeadline = sessionStorage.getItem("kizzpay_funding_checkout_deadline");
      const requestedAmount = params.get("amount");
      const amountToRestore = requestedAmount && /^\d+(?:\.\d{1,2})?$/.test(requestedAmount)
        ? requestedAmount : savedAmount;
      if (amountToRestore && /^\d+(?:\.\d{1,2})?$/.test(amountToRestore)) setAmount(amountToRestore);
      const candidate = callbackReference && /^kizzpay_[a-f0-9]{32}$/.test(callbackReference)
        ? callbackReference : saved;
      const savedClosedReference = sessionStorage.getItem("kizzpay_funding_checkout_closed_reference");
      const checkoutWasLeft = !!candidate && savedClosedReference === candidate;
      const returnedFromCheckout = callbackCancelled || checkoutWasLeft || !!callbackReference;
      if (candidate && /^kizzpay_[a-f0-9]{32}$/.test(candidate)
        && savedCheckoutDeadline && !callbackReference) {
        // A page reload closes the Paystack popup. Do not restore a dead popup
        // as the active funding form; record its checkout window as abandoned.
        setInterruptedCheckoutReference(candidate);
        return;
      }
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
  }, [user]);

  const releaseAbandonedFundingAttempt = useCallback((targetReference: string, forceCurrent = false) => {
    const isCurrentReference = forceCurrent || reference === targetReference;
    if (isCurrentReference) {
      clearCheckoutTimer();
      try {
        if (sessionStorage.getItem("kizzpay_pending_funding_reference") === targetReference) {
          sessionStorage.removeItem("kizzpay_pending_funding_reference");
          sessionStorage.removeItem("kizzpay_pending_funding_amount");
        }
        if (sessionStorage.getItem("kizzpay_funding_checkout_closed_reference") === targetReference) {
          sessionStorage.removeItem("kizzpay_funding_checkout_closed_reference");
        }
        sessionStorage.removeItem("kizzpay_funding_checkout_deadline");
      } catch {}
      if (user) clearFundingIdempotencyKey(user.uid, fundingIdempotencyFallback);
      setReference("");
      setCheckoutClosed(false);
      setCheckoutActive(false);
      setMayStartNewPayment(false);
      setPaymentHeading("Checkout abandoned");
      setVerificationDetails(null);
      setSuccessDetails(null);
      setStatus("warning");
      setMessage("Paystack has marked this checkout as abandoned. You can start a new funding attempt now. The previous reference remains in Recent Funding Attempts and can still be checked if Paystack later confirms a successful payment.");
    } else {
      setStatus("warning");
      setMessage("This previous checkout is still marked as abandoned. Its reference remains available in Recent Funding Attempts for reconciliation.");
    }
    void refreshRecentFundingAttempts();
  }, [reference, user, refreshRecentFundingAttempts]);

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
    let timedOut = false;
    const timeout = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 15000);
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
      const verificationSnapshot = {
        verificationReason: typeof result.verificationReason === "string" ? result.verificationReason : null,
        providerReportedAmountMinor: Number.isSafeInteger(result.providerReportedAmountMinor)
          ? result.providerReportedAmountMinor
          : Number.isSafeInteger(result.amountMinor) ? result.amountMinor : null,
        providerRequestedAmountMinor: Number.isSafeInteger(result.providerRequestedAmountMinor)
          ? result.providerRequestedAmountMinor
          : Number.isSafeInteger(result.requestedAmountMinor) ? result.requestedAmountMinor : null,
        providerFeeMinor: Number.isSafeInteger(result.providerFeeMinor)
          ? result.providerFeeMinor
          : Number.isSafeInteger(result.feeMinor) ? result.feeMinor : null,
        refundStatus: typeof result.refundStatus === "string" ? result.refundStatus : null,
        refundAmountMinor: Number.isSafeInteger(result.refundAmountMinor) ? result.refundAmountMinor : null,
      };
      setVerificationDetails(Object.values(verificationSnapshot).some((value) => value !== null) ? verificationSnapshot : null);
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
        setMayStartNewPayment(false);
        setPaymentHeading("Payment request not found");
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
        setVerificationDetails(null);
        setMayStartNewPayment(false);
        setPaymentHeading("Payment successful");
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
      } else if (result.status === "refund_pending") {
        setCheckoutActive(false);
        setCheckoutClosed(false);
        setMayStartNewPayment(false);
        setPaymentHeading("Refund in progress");
        setStatus("warning");
        setMessage("Paystack has recorded a refund request, but it has not been marked as processed yet. KizzPay will not credit this funding request while the refund is pending.");
      } else if (result.status === "refunded") {
        setCheckoutActive(false);
        setCheckoutClosed(true);
        setMayStartNewPayment(true);
        setPaymentHeading("Payment refunded");
        setStatus("success");
        setMessage("Paystack confirms this payment has been refunded. The original amount will not be credited to your KizzPay wallet.");
      } else if (result.status === "partially_refunded") {
        setCheckoutActive(false);
        setCheckoutClosed(false);
        setMayStartNewPayment(false);
        setPaymentHeading("Partial refund recorded");
        setStatus("warning");
        setMessage("Paystack confirms a partial refund. This funding request is being held for reconciliation; your wallet has not been credited.");
      } else if (result.status === "refund_processed_wallet_review_required") {
        setCheckoutActive(false);
        setCheckoutClosed(false);
        setMayStartNewPayment(false);
        setPaymentHeading("Refund requires account review");
        setStatus("warning");
        setMessage("Paystack has processed a refund for a payment KizzPay had already credited. The wallet entry needs account reconciliation; no automatic wallet debit has been made.");
      } else if (result.status === "reversal_review") {
        setCheckoutActive(false);
        setCheckoutClosed(false);
        setMayStartNewPayment(false);
        setPaymentHeading("Transaction reversal under review");
        setStatus("warning");
        setMessage("Paystack reports that this transaction was reversed. KizzPay is checking the related refund or reversal record before changing your wallet.");
      } else if (result.status === "abandoned"
        && getFundingAttemptDisposition(result.status) === "release_form") {
        // An abandoned checkout releases the foreground form, while its durable
        // server record remains available for webhook/manual reconciliation.
        releaseAbandonedFundingAttempt(targetReference);
      } else if (["failed", "cancelled", "initialization_failed"].includes(result.status)) {
        setCheckoutActive(false);
        setCheckoutClosed(true);
        setMayStartNewPayment(getFundingAttemptDisposition(result.status) === "offer_retry");
        setPaymentHeading(["failed", "cancelled"].includes(result.status) ? "Payment not completed" : "Payment awaiting final status");
        setStatus("warning");
        const terminalMessages: Record<string, string> = {
          failed: "This payment is currently marked as unsuccessful. Your wallet has not been credited.",
          cancelled: "This payment is currently marked as cancelled. Check again if you believe the payment completed.",
          initialization_failed: "KizzPay could not confirm checkout initialization. Keep this reference and check its status before creating another funding request.",
        };
        setMessage(terminalMessages[result.status] || "This payment did not complete. You can try again.");
      } else {
        // If an older attempt is checked and is still pending, restore it as the
        // active reference so a second checkout cannot be started over it.
        if (result.status === "pending" && reference !== targetReference && result.checkoutAbandoned !== true) {
          setReference(targetReference);
          setCheckoutClosed(false);
          setCheckoutActive(false);
          try {
            sessionStorage.setItem("kizzpay_pending_funding_reference", targetReference);
            if (Number.isSafeInteger(result.amountMinor) && result.amountMinor > 0) {
              sessionStorage.setItem("kizzpay_pending_funding_amount", (result.amountMinor / 100).toFixed(2));
              setAmount((result.amountMinor / 100).toFixed(2));
            }
          } catch {}
        }
        setStatus("warning");
        const reasons: Record<string, string> = {
          transaction_not_successful: "Your payment has not yet been confirmed as successful.",
          amount_mismatch: "The confirmed amount does not match this funding request.",
          currency_mismatch: "The confirmed currency does not match this funding request.",
          reference_mismatch: "The payment service returned a different transaction reference.",
          owner_metadata_mismatch: "The payment owner could not be matched securely.",
          kizzpay_reference_mismatch: "The payment reference could not be matched securely.",
          provider_metadata_invalid: "Paystack returned unreadable metadata. The payment cannot be credited until its details are reconciled.",
          wrong_provider_environment: "The transaction was not returned from Paystack Test Mode.",
          refund_lookup_unavailable: "KizzPay could not confirm whether Paystack has an active refund for this transaction.",
          refund_status_storage_unavailable: "Paystack returned refund details, but KizzPay could not safely record that refund status.",
          transaction_reversed: "Paystack reports a reversal. The transaction needs review before wallet credit.",
          provider_verification_incomplete: "The payment service has not returned all the details needed to confirm this payment.",
        };
        const reason = typeof result.verificationReason === "string" ? result.verificationReason : "";
        setPaymentHeading(result.status === "credited" ? "Payment credited" : "Payment awaiting confirmation");
        setMayStartNewPayment(false);
        const reasonMessage = reasons[reason] || "Paystack has not yet returned a complete, matching confirmation.";
        setMessage(result.checkoutAbandoned === true
          ? "Paystack still reports this older checkout as pending. The funding form remains available; this reference is retained separately in Recent Funding Attempts for any later confirmation."
          : reasonMessage + " Your wallet has not been credited. The verification details below show what KizzPay received. You can check again manually.");
      }
    } catch (error) {
      // A timeout is different from an intentional abort during navigation.
      // Never leave the previous "Checking..." message on screen after timeout.
      if (timedOut) {
        const failure = getFundingVerificationFailure(true, null);
        setStatus(failure.status);
        setMessage(failure.message);
      } else if (!controller.signal.aborted) {
        const failure = getFundingVerificationFailure(
          false,
          error instanceof Error ? error.message : null,
        );
        setStatus(failure.status);
        setMessage(failure.message);
      }
    } finally {
      window.clearTimeout(timeout);
      if (verifyController.current === controller) verifyController.current = null;
      lock.current = false;
      setBusy(false);
      void refreshRecentFundingAttempts();
    }
  }, [user, reference, releaseAbandonedFundingAttempt, refreshRecentFundingAttempts]);

  const recordCheckoutAbandonment = useCallback(async (
    targetReference: string,
    reason: "timeout" | "cancelled" | "interrupted" | "error",
  ) => {
    if (checkoutAbandonmentRef.current === targetReference) return;
    checkoutAbandonmentRef.current = targetReference;
    clearCheckoutTimer();
    try {
      if (sessionStorage.getItem("kizzpay_pending_funding_reference") === targetReference) {
        sessionStorage.removeItem("kizzpay_pending_funding_reference");
        sessionStorage.removeItem("kizzpay_pending_funding_amount");
      }
      if (sessionStorage.getItem("kizzpay_funding_checkout_closed_reference") === targetReference) {
        sessionStorage.removeItem("kizzpay_funding_checkout_closed_reference");
      }
      sessionStorage.removeItem("kizzpay_funding_checkout_deadline");
    } catch {}
    if (user) clearFundingIdempotencyKey(user.uid, fundingIdempotencyFallback);
    paystackPopupRef.current = null;
    checkoutActiveRef.current = false;
    setReference((current) => current === targetReference ? "" : current);
    setCheckoutActive(false);
    setCheckoutClosed(false);
    setMayStartNewPayment(false);
    setPaymentHeading("Checkout session ended");
    setVerificationDetails(null);
    setSuccessDetails(null);
    setStatus("warning");
    const reasonMessage = reason === "timeout"
      ? "Your five-minute checkout window has ended. You can start a new funding attempt. The previous reference remains available in Recent Funding Attempts for later reconciliation."
      : reason === "cancelled"
        ? "You closed the Paystack checkout. You can start a new funding attempt; the previous reference remains available for reconciliation."
        : reason === "interrupted"
          ? "The previous checkout was interrupted when this page was reloaded. You can start a new funding attempt; the old reference is retained for reconciliation."
          : "Paystack checkout could not continue. You can start a new funding attempt; the previous reference remains available for reconciliation.";
    setMessage(reasonMessage);

    try {
      if (!user) throw new Error("Authentication is unavailable.");
      const token = await user.getIdToken();
      const api = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
      const response = await fetch(api + "/api/wallet-funding/abandon", {
        method: "POST",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({ reference: targetReference }),
        cache: "no-store",
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Checkout expiry could not be recorded.");
      if (result.status === "credited" && result.credited === true) {
        void verifyPayment(false, targetReference);
        return;
      }
    } catch {
      setMessage(reasonMessage + " KizzPay could not save the expiry marker just now, but it has not deleted the original payment record.");
    } finally {
      void refreshRecentFundingAttempts();
    }
  }, [user, verifyPayment, refreshRecentFundingAttempts]);

  useEffect(() => {
    if (!interruptedCheckoutReference || !user) return;
    void recordCheckoutAbandonment(interruptedCheckoutReference, "interrupted");
    setInterruptedCheckoutReference("");
  }, [interruptedCheckoutReference, user, recordCheckoutAbandonment]);

  useEffect(() => {
    if (!checkoutActive || !reference) return;
    const checkCheckoutDeadline = () => {
      const deadline = checkoutDeadlineRef.current;
      const transactionId = checkoutTransactionIdRef.current;
      const popup = paystackPopupRef.current;
      if (!hasFundingCheckoutExpired(deadline) || transactionId === null
        || checkoutAbandonmentRef.current === reference) return;
      try {
        popup?.cancelTransaction(transactionId);
      } catch {
        // Still return the customer to KizzPay if the provider popup cannot close.
      }
      void recordCheckoutAbandonment(reference, "timeout");
    };
    window.addEventListener("focus", checkCheckoutDeadline);
    document.addEventListener("visibilitychange", checkCheckoutDeadline);
    return () => {
      window.removeEventListener("focus", checkCheckoutDeadline);
      document.removeEventListener("visibilitychange", checkCheckoutDeadline);
    };
  }, [checkoutActive, reference, recordCheckoutAbandonment]);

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
      setMessage("Checkout was left before completion. No wallet credit has been confirmed. Check this transaction before starting another payment.");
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
    clearCheckoutTimer();
    checkoutAbandonmentRef.current = null;
    checkoutTransactionIdRef.current = null;
    setSuccessDetails(null);
    setVerificationDetails(null);
    setMayStartNewPayment(false);
    setPaymentHeading("Payment awaiting confirmation");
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
      if (result.status === "abandoned"
        && getFundingAttemptDisposition(result.status) === "release_form") {
        releaseAbandonedFundingAttempt(result.reference, true);
        return;
      }
      if (["failed", "cancelled", "initialization_failed"].includes(result.status)) {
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

      // Keep KizzPay in control of checkout on every viewport.
      // Redirecting away would unload the timer, so use InlineJS Popup plus its
      // cancelTransaction lifecycle on desktop and mobile.
      type PaystackCheckoutInstance = {
        resumeTransaction: (
          accessCode: string,
          callbacks?: {
            onLoad?: (transaction: { id: string | number }) => void;
            onSuccess?: (transaction: { reference?: string }) => void;
            onCancel?: () => void;
            onError?: (error: { message?: string }) => void;
          },
        ) => void;
        cancelTransaction: (id: string | number) => void;
      };
      const PaystackConstructor = (window as Window & { PaystackPop?: new () => PaystackCheckoutInstance }).PaystackPop;
      if (!PaystackConstructor) throw new Error("Secure checkout could not be opened. Please refresh and try again.");
      const popup = new PaystackConstructor();
      paystackPopupRef.current = popup;
      setMessage("Paystack checkout is opening. Once it loads, you have up to five minutes to complete or cancel this checkout.");
      setCheckoutActive(true);
      popup.resumeTransaction(result.accessCode.trim(), {
        onLoad: (transaction) => {
          if (!transaction || (typeof transaction.id !== "string" && typeof transaction.id !== "number")) {
            setStatus("warning");
            setMessage("Paystack checkout loaded, but its session identifier was unavailable. Close checkout and check the saved reference before retrying.");
            return;
          }
          checkoutTransactionIdRef.current = transaction.id;
          const deadline = getFundingCheckoutDeadline(Date.now());
          if (deadline === null) return;
          checkoutDeadlineRef.current = deadline;
          try {
            sessionStorage.setItem("kizzpay_funding_checkout_deadline", String(deadline));
          } catch {}
          if (checkoutTimerRef.current !== null) window.clearTimeout(checkoutTimerRef.current);
          checkoutTimerRef.current = window.setTimeout(() => {
            if (checkoutAbandonmentRef.current === result.reference) return;
            try {
              popup.cancelTransaction(transaction.id);
            } catch {
              // The app-side expiry is still recorded if the provider popup cannot be closed.
            }
            void recordCheckoutAbandonment(result.reference, "timeout");
          }, Math.max(0, deadline - Date.now()));
        },
        onSuccess: () => {
          clearCheckoutTimer();
          paystackPopupRef.current = null;
          try {
            sessionStorage.removeItem("kizzpay_funding_checkout_closed_reference");
            sessionStorage.removeItem("kizzpay_funding_checkout_deadline");
          } catch {}
          checkoutAbandonmentRef.current = null;
          setCheckoutActive(false);
          setCheckoutClosed(false);
          setStatus("info");
          setMessage("Payment submitted. Confirming your payment...");
          void verifyPayment(false, result.reference);
        },
        onCancel: () => {
          if (checkoutAbandonmentRef.current === result.reference) return;
          clearCheckoutTimer();
          paystackPopupRef.current = null;
          void recordCheckoutAbandonment(result.reference, "cancelled");
        },
        onError: (error) => {
          if (checkoutAbandonmentRef.current === result.reference) return;
          clearCheckoutTimer();
          paystackPopupRef.current = null;
          setStatus("error");
          setMessage(error?.message || "Secure checkout could not continue. Closing this checkout session...");
          void recordCheckoutAbandonment(result.reference, "error");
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
              <p className="kp-fund-field-hint">For security, each Paystack checkout session stays open for up to five minutes. If a transfer is confirmed later, KizzPay can still reconcile its saved reference.</p>
            </> : <div className="kp-fund-result kp-fund-result-pending">
              <span className="kp-fund-result-icon"><Clock3 size={25}/></span>
              <h3>{paymentHeading}</h3>
              <p>{checkoutClosed && !mayStartNewPayment ? "This checkout is no longer active. Check the existing transaction status before creating another funding request." : "KizzPay is checking the existing Paystack transaction. You can also check manually."}</p>
              <button type="button" onClick={() => void verifyPayment(false)} disabled={busy} className="kp-fund-submit">{busy ? "Checking payment..." : "Check payment status"} <ArrowRight size={17}/></button>
              {verificationDetails && <div className="kp-fund-success-summary" aria-label="Provider verification details">
                {verificationDetails.providerReportedAmountMinor !== null && <div><span>Paystack reported total</span><b>{new Intl.NumberFormat("en-NG", { style: "currency", currency: "NGN" }).format(verificationDetails.providerReportedAmountMinor / 100)}</b></div>}
                {verificationDetails.providerRequestedAmountMinor !== null && <div><span>Paystack requested amount</span><b>{new Intl.NumberFormat("en-NG", { style: "currency", currency: "NGN" }).format(verificationDetails.providerRequestedAmountMinor / 100)}</b></div>}
                {verificationDetails.providerFeeMinor !== null && <div><span>Processing fee</span><b>{new Intl.NumberFormat("en-NG", { style: "currency", currency: "NGN" }).format(verificationDetails.providerFeeMinor / 100)}</b></div>}
                {verificationDetails.refundStatus && <div><span>Refund status</span><b>{verificationDetails.refundStatus.replaceAll("_", " ")}</b></div>}
                {verificationDetails.refundAmountMinor !== null && <div><span>Refund amount</span><b>{new Intl.NumberFormat("en-NG", { style: "currency", currency: "NGN" }).format(verificationDetails.refundAmountMinor / 100)}</b></div>}
                {verificationDetails.verificationReason && <div><span>Verification reason</span><b>{verificationDetails.verificationReason.replaceAll("_", " ")}</b></div>}
              </div>}
              {checkoutClosed && mayStartNewPayment && <button type="button" className="kp-fund-secondary-action" onClick={() => {
                try {
                  sessionStorage.removeItem("kizzpay_pending_funding_reference");
                  sessionStorage.removeItem("kizzpay_pending_funding_amount");
                  sessionStorage.removeItem("kizzpay_funding_checkout_closed_reference");
                } catch {}
                clearFundingIdempotencyKey(user.uid, fundingIdempotencyFallback);
                setReference("");
                setCheckoutClosed(false);
                setCheckoutActive(false);
                setMayStartNewPayment(false);
                setPaymentHeading("Payment awaiting confirmation");
                setVerificationDetails(null);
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
      {!reference && recentFundingAttempts.some((attempt) => attempt.status !== "credited") && (
        <section
          className="kp-fund-result kp-fund-result-pending"
          aria-label="Recent funding attempts"
          style={{ marginTop: 18, padding: 18, border: "1px solid var(--line, #e5e9f2)", borderRadius: 16, background: "var(--panel, #fff)" }}
        >
          <h3 style={{ margin: "0 0 6px", color: "var(--text, #172033)" }}>Recent funding attempts</h3>
          <p style={{ margin: "0 0 12px", color: "var(--muted, #667085)", fontSize: 13 }}>
            Abandoned checkouts remain available here so you can check the reference again if needed.
          </p>
          {recentFundingAttempts.filter((attempt) => attempt.status !== "credited").slice(0, 3).map((attempt) => (
            <div key={attempt.reference} style={{ padding: "12px 0", borderTop: "1px solid var(--line, #e5e9f2)" }}>
              <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: 8 }}>
                <b style={{ color: "var(--text, #172033)" }}>
                  {new Intl.NumberFormat("en-NG", { style: "currency", currency: "NGN", minimumFractionDigits: 2 }).format(attempt.amountMinor / 100)}
                </b>
                <small style={{ color: "var(--muted, #667085)", textTransform: "capitalize" }}>{attempt.status.replaceAll("_", " ")}</small>
              </div>
              <small className="kp-fund-reference" style={{ overflowWrap: "anywhere" }}>Reference: {attempt.reference}</small>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 9 }}>
                <button type="button" className="kp-fund-secondary-action" disabled={busy} onClick={() => {
                  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
                    void navigator.clipboard.writeText(attempt.reference)
                      .then(() => { setStatus("success"); setMessage("Payment reference copied."); })
                      .catch(() => { setStatus("error"); setMessage("The payment reference could not be copied. You can select and copy it manually."); });
                  }
                }}>Copy reference</button>
                <button type="button" className="kp-fund-secondary-action" disabled={busy} onClick={() => void verifyPayment(false, attempt.reference)}>Check status</button>
              </div>
            </div>
          ))}
        </section>
      )}
      {promotion && <section className="kp-fund-promotion" aria-label="KizzPay promotion">
        <span>{promotion.label || "KIZZPAY OFFER"}</span>
        <div><b>{promotion.title}</b>{promotion.description && <p>{promotion.description}</p>}</div>
        {promotion.linkUrl && <a href={promotion.linkUrl} target="_blank" rel="noopener noreferrer">{promotion.action || "Explore"} <ArrowRight size={13}/></a>}
      </section>}
    </div>
    </main>
  </>;
}

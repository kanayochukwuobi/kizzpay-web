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
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<"info" | "success" | "warning" | "error">("info");
  const [message, setMessage] = useState("Enter an amount to begin. Minimum funding is ₦100.00.");
  const [balance, setBalance] = useState<number | null>(null);
  const lock = useRef(false);

  useEffect(() => { if (!loading && !user) router.replace("/login"); }, [loading, user, router]);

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
  const color = status === "success" ? "#16794b" : status === "error" ? "#b42318" : status === "warning" ? "#946200" : "var(--muted, #667085)";

  return <main className="kp-dashboard" style={{ minHeight: "100vh" }}>
    <section style={{ width: "min(100% - 32px, 760px)", margin: "0 auto", padding: "28px 0 64px" }}>
      <Link href="/dashboard" style={{ display: "inline-flex", alignItems: "center", gap: 9, color: "var(--text, #18243a)", textDecoration: "none", fontWeight: 700, marginBottom: 28 }}><ArrowLeft size={18}/> Back to dashboard</Link>
      <div style={{ padding: "clamp(22px, 5vw, 42px)", borderRadius: 24, border: "1px solid var(--line, #e2e8f0)", background: "var(--panel, #fff)", color: "var(--text, #18243a)", boxShadow: "0 18px 55px rgba(20,35,70,.08)" }}>
        <div style={{ width: 54, height: 54, display: "grid", placeItems: "center", borderRadius: 16, background: "rgba(36,109,242,.12)", color: "#246df2" }}><Wallet size={27}/></div>
        <p style={{ margin: "22px 0 7px", color: "#246df2", fontSize: 11, fontWeight: 850, letterSpacing: ".15em" }}>KIZZPAY WALLET</p>
        <h1 style={{ margin: "0 0 10px", fontSize: "clamp(27px, 5vw, 36px)", fontWeight: 850 }}>Fund your wallet</h1>
        <p style={{ margin: 0, color: "var(--muted, #667085)", lineHeight: 1.7 }}>Add funds to your NGN spend wallet through KizzPay checkout. Available payment methods are shown securely during checkout.</p>
        {status === "success" ? <div role="status" aria-live="polite" style={{ marginTop: 26, padding: 20, borderRadius: 16, background: "rgba(22,121,75,.09)", border: "1px solid rgba(22,121,75,.25)" }}>
          <CheckCircle2 size={28} color="#16794b"/><h2 style={{ margin: "10px 0 6px", fontSize: 21 }}>Payment confirmed</h2><p style={{ margin: 0, lineHeight: 1.6 }}>{message}</p>
          {balance !== null && <p style={{ margin: "14px 0 0", fontWeight: 800, fontSize: 20 }}>Updated spend balance: ₦{(balance / 100).toLocaleString("en-NG", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</p>}
          <Link href="/dashboard" style={{ display: "inline-flex", marginTop: 18, padding: "12px 18px", borderRadius: 11, background: "#246df2", color: "#fff", textDecoration: "none", fontWeight: 800 }}>Return to dashboard</Link>
        </div> : <>
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 24, padding: 13, borderRadius: 12, background: "rgba(36,109,242,.08)", fontSize: 13, lineHeight: 1.55 }}><ShieldCheck size={19}/> KizzPay verifies every payment with the server before crediting your balance.</div>
          {!reference && <label style={{ display: "grid", gap: 9, marginTop: 24, fontWeight: 750, fontSize: 14 }}>Amount (NGN)<input value={amount} onChange={e => setAmount(e.target.value)} inputMode="decimal" disabled={busy} style={{ width: "100%", minHeight: 54, boxSizing: "border-box", borderRadius: 12, border: "1px solid var(--line, #dce3ef)", padding: "0 15px", background: "var(--background, #fff)", color: "var(--text, #18243a)", font: "inherit", fontSize: 17 }}/></label>}
          {!reference ? <button type="button" onClick={startCheckout} disabled={busy} style={{ width: "100%", minHeight: 52, marginTop: 16, border: 0, borderRadius: 12, background: "#246df2", color: "#fff", fontWeight: 850, cursor: busy ? "wait" : "pointer" }}>{busy ? "Preparing checkout..." : "Continue to secure checkout"}</button> :
            <div style={{ marginTop: 22, padding: 17, border: "1px solid var(--line, #dce3ef)", borderRadius: 14 }}><div style={{ display: "flex", alignItems: "center", gap: 9, fontWeight: 800 }}><Clock3 size={19} color="#246df2"/> Payment awaiting confirmation</div><p style={{ margin: "9px 0 14px", color: "var(--muted, #667085)", lineHeight: 1.6, fontSize: 13 }}>When you return from checkout, KizzPay checks the payment automatically. You can also check manually.</p><button type="button" onClick={() => void verifyPayment(false)} disabled={busy} style={{ width: "100%", minHeight: 47, border: "1px solid #246df2", borderRadius: 11, background: "transparent", color: "#246df2", fontWeight: 800 }}>{busy ? "Checking payment..." : "Check payment status"}</button><small style={{ display: "block", marginTop: 10, color: "var(--muted, #667085)" }}>Reference: {reference.slice(0, 17)}…</small></div>}
        </>}
        {status !== "success" && <p role="status" aria-live="polite" style={{ margin: "17px 0 0", color, lineHeight: 1.6, fontSize: 13 }}>{message}</p>}
        <p style={{ margin: "24px 0 0", paddingTop: 17, borderTop: "1px solid var(--line, #e5e9f2)", color: "var(--muted, #667085)", fontSize: 12, lineHeight: 1.6 }}>Test Mode only. Your balance comes from KizzPay's verified ledger, not from a browser message or checkout success screen.</p>
      </div>
    </section>
  </main>;
}

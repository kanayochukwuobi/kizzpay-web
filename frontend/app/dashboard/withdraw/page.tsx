"use client";
import { useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, ArrowRight, Clock3, ShieldCheck } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";

export default function WithdrawPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  useEffect(() => { if (!loading && !user) router.replace("/login"); }, [loading, user, router]);
  if (loading || !user) return <main className="kp-loading"><div className="kp-loading-mark">K</div><span>Loading your KizzPay account...</span></main>;
  return <main className="kp-dashboard" style={{ minHeight: "100vh" }}>
    <section style={{ width: "min(100% - 32px, 760px)", margin: "0 auto", padding: "28px 0 64px" }}>
      <Link href="/dashboard" style={{ display: "inline-flex", alignItems: "center", gap: 9, color: "var(--text, #18243a)", textDecoration: "none", fontWeight: 700, marginBottom: 28 }}><ArrowLeft size={18}/> Back to dashboard</Link>
      <div style={{ padding: "clamp(22px, 5vw, 42px)", borderRadius: 24, border: "1px solid var(--line, #e2e8f0)", background: "var(--panel, #fff)", color: "var(--text, #18243a)", boxShadow: "0 18px 55px rgba(20,35,70,.08)" }}>
        <div style={{ width: 54, height: 54, display: "grid", placeItems: "center", borderRadius: 16, background: "rgba(36,109,242,.12)", color: "#246df2" }}><ArrowRight size={27}/></div>
        <p style={{ margin: "22px 0 7px", color: "#246df2", fontSize: 11, fontWeight: 850, letterSpacing: ".15em" }}>KIZZPAY WALLET</p>
        <h1 style={{ margin: "0 0 10px", fontSize: "clamp(27px, 5vw, 36px)", fontWeight: 850 }}>Withdraw funds</h1>
        <p style={{ margin: 0, color: "var(--muted, #667085)", lineHeight: 1.7 }}>This is your dedicated withdrawal page. Withdrawals are not enabled yet while the secure payout and reconciliation process is being completed.</p>
        <div style={{ display: "flex", alignItems: "flex-start", gap: 12, marginTop: 26, padding: 17, borderRadius: 14, background: "rgba(36,109,242,.08)" }}><ShieldCheck size={22} color="#246df2"/><div><b style={{ display: "block", marginBottom: 5 }}>Your funds remain protected</b><span style={{ color: "var(--muted, #667085)", fontSize: 13, lineHeight: 1.6 }}>No withdrawal request will be accepted until KizzPay can validate the destination, reserve the amount, process the payout and reconcile its final status.</span></div></div>
        <div style={{ display: "flex", alignItems: "center", gap: 9, marginTop: 20, color: "var(--muted, #667085)", fontSize: 13 }}><Clock3 size={18}/> Withdrawals coming soon</div>
        <Link href="/dashboard" style={{ display: "inline-flex", alignItems: "center", gap: 8, marginTop: 26, padding: "12px 18px", borderRadius: 11, background: "#246df2", color: "#fff", textDecoration: "none", fontWeight: 800 }}>Back to dashboard</Link>
      </div>
    </section>
  </main>;
}

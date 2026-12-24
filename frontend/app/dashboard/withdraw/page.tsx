"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, ArrowRight, Clock3, ShieldCheck } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";

export default function WithdrawPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [theme, setTheme] = useState<"light" | "dark">("light");
  useEffect(() => { if (!loading && !user) router.replace("/login"); }, [loading, user, router]);
  useEffect(() => {
    const syncTheme = () => setTheme(localStorage.getItem("kizzpay-dashboard-theme") === "dark" ? "dark" : "light");
    syncTheme();
    window.addEventListener("storage", syncTheme);
    window.addEventListener("kizzpay-theme-change", syncTheme);
    return () => { window.removeEventListener("storage", syncTheme); window.removeEventListener("kizzpay-theme-change", syncTheme); };
  }, []);
  if (loading || !user) return <main className="kp-loading"><div className="kp-loading-mark">K</div><span>Loading your KizzPay account...</span></main>;
  return <main className="kp-dashboard kp-wallet-flow-page" data-theme={theme}>
    <section className="kp-wallet-flow-inner">
      <Link href="/dashboard" className="kp-wallet-flow-back"><ArrowLeft size={18}/> Back to dashboard</Link>
      <div className="kp-wallet-flow-card">
        <div className="kp-wallet-flow-icon"><ArrowRight size={27}/></div>
        <p className="kp-wallet-flow-eyebrow">KIZZPAY WALLET</p>
        <h1 style={{ margin: "0 0 10px", fontSize: "clamp(27px, 5vw, 36px)", fontWeight: 850 }}>Withdraw funds</h1>
        <p className="kp-wallet-flow-intro">This is your dedicated withdrawal page. Withdrawals are not enabled yet while the secure payout and reconciliation process is being completed.</p>
        <div className="kp-wallet-flow-notice kp-wallet-flow-withdraw-notice"><ShieldCheck size={22} color="#246df2"/><div><b className="kp-wallet-flow-subheading">Your funds remain protected</b><span className="kp-wallet-flow-copy">No withdrawal request will be accepted until KizzPay can validate the destination, reserve the amount, process the payout and reconcile its final status.</span></div></div>
        <div className="kp-wallet-flow-coming-soon"><Clock3 size={18}/> Withdrawals coming soon</div>
        <Link href="/dashboard" className="kp-wallet-flow-primary-link">Back to dashboard</Link>
      </div>
    </section>
  </main>;
}

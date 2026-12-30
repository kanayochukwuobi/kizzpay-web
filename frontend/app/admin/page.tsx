"use client";


import AppLoading from "@/components/AppLoading";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { doc, getDoc } from "firebase/firestore";
import { signOut } from "firebase/auth";
import { auth, db } from "@/lib/firebase";
import { useAuth } from "@/components/AuthProvider";
import { recordSessionAuditEvent } from "@/lib/sessionAudit";
import {
  Activity, ArrowRight, BarChart3, Bell, ChevronRight, CircleHelp, ClipboardList,
  Gift, LayoutDashboard, LogOut, Megaphone, Package, Settings, Gamepad2,
  RadioTower, ShieldAlert, ShieldCheck, Users, WalletCards, Database, Tv, Phone, Zap, LockKeyhole, Banknote
} from "lucide-react";

type Overview = { services: number; activeServices: number; promotions: number; activePromotions: number };
const modules = [
  { href: "/admin/feature-controls", title: "Feature controls", description: "Manage platform access, withdrawal availability and the customer withdrawal fee.", icon: LockKeyhole, tag: "Available" },
  { href: "/admin/paystack-transfers", title: "Paystack transfer approvals", description: "Review transfers that still require Paystack business-owner OTP approval.", icon: Banknote, tag: "Super admin" },
  { href: "/admin/withdrawals", title: "Withdrawal register", description: "Review customer withdrawal requests, destinations, transfer outcomes and high-value holds.", icon: ClipboardList, tag: "Available" },
  { href: "/admin/services", title: "Service catalogue", description: "Add, organise and control the services customers see.", icon: Package, tag: "Available" },
  { href: "/admin/promotions", title: "Promotion banners", description: "Create campaigns and manage the dashboard carousel.", icon: Megaphone, tag: "Available" },
  { href: "/admin/airtime-networks", title: "Airtime networks", description: "Manage network names, logos, order and customer availability.", icon: RadioTower, tag: "Available" },
  { href: "/admin/data-plans", title: "Mobile data plans", description: "Manage network-specific data bundles, categories, prices and availability.", icon: Database, tag: "Available" },
  { href: "/admin/games", title: "Games catalogue", description: "Manage game artwork, player ID fields and game top-up packs.", icon: Gamepad2, tag: "Available" },
  { href: "/admin/gift-cards", title: "Gift Cards", description: "Manage gift card products, denominations, prices and artwork.", icon: Gift, tag: "Available" },
  { href: "/admin/foreign-numbers", title: "Foreign Numbers", description: "Manage international number options and prices.", icon: Phone, tag: "Available" },
  { href: "/admin/cable-tv", title: "Cable TV", description: "Manage TV providers, subscription options and prices.", icon: Tv, tag: "Available" },
  { href: "/admin/electricity", title: "Electricity", description: "Manage electricity providers, meter options and prices.", icon: Zap, tag: "Available" },
  { href: "/admin/security", title: "Security activity", description: "Review rate-limit events, failed sign-ins and blocked access attempts.", icon: ShieldAlert, tag: "Super admin" },
  { href: "/admin/paystack-resend-attempts", title: "OTP resend attempts", description: "Review immutable provider resend-attempt history and unknown outcomes.", icon: ClipboardList, tag: "Super admin" },
  { href: "/admin/refund-history", title: "Refund history", description: "Inspect individual provider refund records linked to a KizzPay payment.", icon: ClipboardList, tag: "Super admin" },
  { href: "/admin/refund-history-access", title: "Refund-history access audit", description: "Review who attempted to view sensitive refund history and when.", icon: ClipboardList, tag: "Super admin" },
  { href: "/admin/read-access-audit", title: "Admin read-access audit", description: "Review access to payment, withdrawal, transfer and audit records.", icon: ClipboardList, tag: "Super admin" },
  { href: "#users", title: "User management", description: "A dedicated user directory and account controls.", icon: Users, tag: "Coming next", disabled: true },
  { href: "#transactions", title: "Transactions", description: "Review transaction records when payment processing is connected.", icon: WalletCards, tag: "Not connected", disabled: true },
  { href: "#reports", title: "Reports & analytics", description: "Platform performance and operational reporting.", icon: BarChart3, tag: "Coming next", disabled: true },
  { href: "#settings", title: "Admin settings", description: "Portal preferences and administrator security.", icon: Settings, tag: "Coming next", disabled: true },
];

export default function AdminDashboardPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [checking, setChecking] = useState(true);
  const [authorized, setAuthorized] = useState(false);
  const [superAdminAccess, setSuperAdminAccess] = useState(false);
  const [accessError, setAccessError] = useState("");
  const [overviewError, setOverviewError] = useState("");
  const [overview, setOverview] = useState<Overview>({ services: 0, activeServices: 0, promotions: 0, activePromotions: 0 });
  const [dateLabel, setDateLabel] = useState("");

  const loadOverview = useCallback(async () => {
    if (!user) throw new Error("Administrator session is unavailable.");
    const token = await user.getIdToken();
    const base = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
    const response = await fetch(base + "/api/admin/overview", {
      headers: { Authorization: "Bearer " + token },
      cache: "no-store",
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || "Overview data could not be loaded.");
    setSuperAdminAccess(result.isSuperAdmin === true);
    setOverview({
      services: Number(result.services) || 0,
      activeServices: Number(result.activeServices) || 0,
      promotions: Number(result.promotions) || 0,
      activePromotions: Number(result.activePromotions) || 0,
    });
  }, [user]);

  useEffect(() => {
    setDateLabel(new Intl.DateTimeFormat("en-NG", { dateStyle: "full" }).format(new Date()));
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function verify() {
      if (loading) return;
      if (!user) { router.replace("/admin/login"); return; }
      try {
        const profile = await getDoc(doc(db, "users", user.uid));
        if (!profile.exists() || profile.data().role !== "admin") {
          await signOut(auth);
          router.replace("/admin/login");
          return;
        }
        if (cancelled) return;
        setAuthorized(true);
        try {
          await loadOverview();
        } catch (error) {
          console.error("Admin is verified, but overview data could not be loaded:", error);
          if (!cancelled) setOverviewError("Your admin session is valid, but overview data could not be loaded. Check Firestore read permissions and refresh.");
        }
      } catch (error) {
        console.error("Could not verify administrator profile:", error);
        if (!cancelled) setAccessError("KizzPay could not verify your administrator profile. Your session has not been signed out. Check your connection and try again.");
      } finally {
        if (!cancelled) setChecking(false);
      }
    }
    verify();
    return () => { cancelled = true; };
  }, [user, loading, router, loadOverview]);

  async function handleLogout() {
    try {
      if (auth.currentUser) {
        await recordSessionAuditEvent(auth.currentUser, "logout_initiated");
      }
      await signOut(auth);
      router.replace("/admin/login");
    } catch (error) {
      console.error("Admin logout error:", error);
      setAccessError("Unable to complete logout right now. Please try again.");
    }
  }

  if (loading || checking) return <AppLoading message="Verifying secure administrator access..." />;
  if (!authorized) return <main className="kp-portal-loading"><p>{accessError || "Unable to verify administrator access."}</p><button type="button" onClick={() => window.location.reload()}>Try again</button></main>;

  return (
    <main className="kp-portal">
      <aside className="kp-portal-sidebar">
        <Link href="/admin" className="kp-portal-brand"><span className="kp-portal-brand-mark"><ShieldCheck size={22} /></span><span>KizzPay <b>ADMIN</b></span></Link>
        <div className="kp-portal-nav-label">WORKSPACE</div>
        <Link href="/admin" className="kp-portal-nav-item active"><LayoutDashboard size={18} /> Overview</Link>
        <Link href="/admin/services" className="kp-portal-nav-item"><Package size={18} /> Services</Link>
        {superAdminAccess && <Link href="/admin/feature-controls" className="kp-portal-nav-item"><LockKeyhole size={18} /> Feature controls</Link>}
        <Link href="/admin/promotions" className="kp-portal-nav-item"><Megaphone size={18} /> Promotions</Link>
        <Link href="/admin/airtime-networks" className="kp-portal-nav-item"><RadioTower size={18} /> Airtime networks</Link>
        <Link href="/admin/data-plans" className="kp-portal-nav-item"><Database size={18} /> Data plans</Link>
        <Link href="/admin/games" className="kp-portal-nav-item"><Gamepad2 size={18} /> Games</Link>
        <Link href="/admin/gift-cards" className="kp-portal-nav-item"><Gift size={18} /> Gift Cards</Link>
        <Link href="/admin/foreign-numbers" className="kp-portal-nav-item"><Phone size={18} /> Foreign Numbers</Link>
        <Link href="/admin/cable-tv" className="kp-portal-nav-item"><Tv size={18} /> Cable TV</Link>
        <Link href="/admin/electricity" className="kp-portal-nav-item"><Zap size={18} /> Electricity</Link>
        {superAdminAccess && <Link href="/admin/security" className="kp-portal-nav-item"><ShieldAlert size={18} /> Security activity</Link>}
        {superAdminAccess && <Link href="/admin/paystack-transfers" className="kp-portal-nav-item"><Banknote size={18} /> Paystack approvals</Link>}
        {superAdminAccess && <Link href="/admin/refund-history" className="kp-portal-nav-item"><ClipboardList size={18} /> Refund history</Link>}
        {superAdminAccess && <Link href="/admin/refund-history-access" className="kp-portal-nav-item"><ClipboardList size={18} /> Refund access audit</Link>}
        {superAdminAccess && <Link href="/admin/read-access-audit" className="kp-portal-nav-item"><ClipboardList size={18} /> Admin read-access audit</Link>}
        <Link href="/admin/withdrawals" className="kp-portal-nav-item"><ClipboardList size={18} /> Withdrawals</Link>
        <div className="kp-portal-nav-label">PLATFORM</div>
        <span className="kp-portal-nav-item muted"><Users size={18} /> Users <small>SOON</small></span>
        <span className="kp-portal-nav-item muted"><WalletCards size={18} /> Transactions <small>SOON</small></span>
        <span className="kp-portal-nav-item muted"><BarChart3 size={18} /> Analytics <small>SOON</small></span>
        <div className="kp-portal-sidebar-bottom">
          <Link href="/dashboard" className="kp-portal-nav-item"><ArrowRight size={18} /> Customer view</Link>
          <button type="button" className="kp-portal-nav-item kp-portal-logout" onClick={handleLogout}><LogOut size={18} /> Sign out</button>
        </div>
      </aside>

      <section className="kp-portal-main">
        <header className="kp-portal-topbar">
          <div><span>ADMINISTRATION</span><b>Platform overview</b></div>
          <div className="kp-portal-top-actions"><span className="kp-portal-secure"><ShieldCheck size={15} /> Admin session</span><span className="kp-portal-avatar">{(user?.displayName || user?.email || "A").slice(0, 1).toUpperCase()}</span></div>
        </header>
        <div className="kp-portal-content">
          {overviewError && <section className="kp-portal-notice"><span><CircleHelp size={19} /></span><div><b>Overview data unavailable</b><p>{overviewError}</p></div></section>}
          <div className="kp-portal-welcome">
            <div><span className="kp-portal-kicker">KIZZPAY CONTROL CENTRE</span><h1>Good day, {user?.displayName?.split(" ")[0] || "Administrator"}.</h1><p>Manage the platform, keep services organised and oversee your content.</p></div>
            <span className="kp-portal-date">{dateLabel}</span>
          </div>

          <div className="kp-portal-stat-grid">
            <article className="kp-portal-stat"><span className="kp-portal-stat-icon"><Package size={19} /></span><small>Catalogue services</small><strong>{overview.services}</strong><p>{overview.activeServices} currently marked available</p></article>
            <article className="kp-portal-stat"><span className="kp-portal-stat-icon purple"><Megaphone size={19} /></span><small>Promotion banners</small><strong>{overview.promotions}</strong><p>{overview.activePromotions} currently active</p></article>
            <article className="kp-portal-stat"><span className="kp-portal-stat-icon teal"><Activity size={19} /></span><small>Platform status</small><strong>Operational</strong><p>Admin portal connected to Firebase</p></article>
          </div>

          <div className="kp-portal-section-heading"><div><h2>Administration modules</h2><p>Choose an area to manage.</p></div><span><ShieldCheck size={15} /> Restricted access</span></div>
          <div className="kp-portal-module-grid">
            {modules.filter((module) => !["/admin/security", "/admin/feature-controls", "/admin/paystack-transfers", "/admin/paystack-resend-attempts", "/admin/refund-history", "/admin/refund-history-access", "/admin/read-access-audit"].includes(module.href) || superAdminAccess).map((module) => {
              const Icon = module.icon;
              const content = <><span className="kp-portal-module-icon"><Icon size={21} /></span><span className="kp-portal-module-tag">{module.tag}</span><h3>{module.title}</h3><p>{module.description}</p><span className="kp-portal-module-link">{module.disabled ? "In development" : "Open module"} <ChevronRight size={16} /></span></>;
              return module.disabled
                ? <article className="kp-portal-module disabled" key={module.title}>{content}</article>
                : <Link className="kp-portal-module" href={module.href} key={module.title}>{content}</Link>;
            })}
          </div>

          <section className="kp-portal-notice"><span><CircleHelp size={19} /></span><div><b>Important: service availability</b><p>Only mark a service as Available after its provider connection, customer flow, validation and transaction handling have been implemented and tested. The portal does not create real transactions by itself.</p></div></section>
        </div>
      </section>
    </main>
  );
}

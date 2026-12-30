"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Activity, ArrowUpRight, Banknote, ClipboardList, Database, Gamepad2, Gift,
  LayoutDashboard, LockKeyhole, Megaphone, Package, Phone, RadioTower,
  ShieldAlert, ShieldCheck, Tv, WalletCards, Zap,
} from "lucide-react";
import { useAuth } from "@/components/AuthProvider";

type NavItem = {
  href: string;
  label: string;
  icon: typeof LayoutDashboard;
  superAdminOnly?: boolean;
};

const navGroups: { label: string; items: NavItem[] }[] = [
  { label: "Workspace", items: [{ href: "/admin", label: "Overview", icon: LayoutDashboard }] },
  {
    label: "Catalogue",
    items: [
      { href: "/admin/services", label: "Service catalogue", icon: Package },
      { href: "/admin/promotions", label: "Promotions", icon: Megaphone },
      { href: "/admin/airtime-networks", label: "Airtime networks", icon: RadioTower },
      { href: "/admin/data-plans", label: "Mobile data plans", icon: Database },
      { href: "/admin/games", label: "Games", icon: Gamepad2 },
      { href: "/admin/gift-cards", label: "Gift Cards", icon: Gift },
      { href: "/admin/foreign-numbers", label: "Foreign Numbers", icon: Phone },
      { href: "/admin/cable-tv", label: "Cable TV", icon: Tv },
      { href: "/admin/electricity", label: "Electricity", icon: Zap },
    ],
  },
  {
    label: "Financial operations",
    items: [
      { href: "/admin/withdrawals", label: "Withdrawal register", icon: WalletCards },
      { href: "/admin/feature-controls", label: "Feature controls", icon: LockKeyhole, superAdminOnly: true },
      { href: "/admin/paystack-transfers", label: "Paystack approvals", icon: Banknote, superAdminOnly: true },
      { href: "/admin/refund-history", label: "Refund history", icon: ClipboardList, superAdminOnly: true },
    ],
  },
  {
    label: "Security & audit",
    items: [
      { href: "/admin/security", label: "Security activity", icon: ShieldAlert, superAdminOnly: true },
      { href: "/admin/paystack-resend-attempts", label: "OTP resend attempts", icon: Activity, superAdminOnly: true },
      { href: "/admin/refund-history-access", label: "Refund access audit", icon: ClipboardList, superAdminOnly: true },
      { href: "/admin/read-access-audit", label: "Admin read-access audit", icon: ShieldCheck, superAdminOnly: true },
    ],
  },
];

const apiBase = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";

export default function AdminLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const pathname = usePathname() || "/admin";
  const { user, loading } = useAuth();
  const [superAdminAccess, setSuperAdminAccess] = useState(false);

  useEffect(() => {
    let current = true;
    setSuperAdminAccess(false);
    if (loading || !user || pathname === "/admin" || pathname === "/admin/login") {
      return () => { current = false; };
    }

    async function loadAccessLevel() {
      try {
        const activeUser = user;
        if (!activeUser) return;
        const token = await activeUser.getIdToken();
        const response = await fetch(apiBase + "/api/admin/overview", {
          headers: { Authorization: "Bearer " + token },
          cache: "no-store",
        });
        if (!response.ok) return;
        const result = await response.json().catch(() => ({}));
        if (current) setSuperAdminAccess(result.isSuperAdmin === true);
      } catch {
        // Privileged navigation remains hidden when the access lookup fails.
        if (current) setSuperAdminAccess(false);
      }
    }
    void loadAccessLevel();
    return () => { current = false; };
  }, [user, loading, pathname]);

  if (pathname === "/admin" || pathname === "/admin/login") return <>{children}</>;

  return (
    <div className="kp-admin-frame">
      <aside className="kp-admin-frame-rail" aria-label="Administrator navigation">
        <Link href="/admin" className="kp-admin-frame-brand">
          <span><ShieldCheck size={22} /></span>
          <span><b>KizzPay</b><small>ADMIN WORKSPACE</small></span>
        </Link>
        <nav className="kp-admin-frame-nav">
          {navGroups.map((group) => {
            const items = group.items.filter((item) => !item.superAdminOnly || superAdminAccess);
            if (items.length === 0) return null;
            return (
              <section className="kp-admin-frame-group" key={group.label}>
                <div className="kp-admin-frame-group-label">{group.label}</div>
                {items.map((item) => {
                  const Icon = item.icon;
                  const active = pathname === item.href || (item.href !== "/admin" && pathname.startsWith(item.href + "/"));
                  return (
                    <Link
                      href={item.href}
                      key={item.href}
                      className={"kp-admin-frame-link" + (active ? " active" : "")}
                      aria-current={active ? "page" : undefined}
                      title={item.label}
                    >
                      <Icon size={17} aria-hidden="true" />
                      <span>{item.label}</span>
                    </Link>
                  );
                })}
              </section>
            );
          })}
        </nav>
        <div className="kp-admin-frame-foot">
          <Link href="/dashboard"><ArrowUpRight size={16} /> Customer view</Link>
          <span><ShieldCheck size={14} /> Protected workspace</span>
        </div>
      </aside>
      <div className="kp-admin-frame-main">{children}</div>
    </div>
  );
}

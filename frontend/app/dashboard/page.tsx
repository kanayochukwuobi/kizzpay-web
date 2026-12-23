"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import Image from "next/image";
import {
  signOut,
  sendEmailVerification,
} from "firebase/auth";
import {
  LayoutDashboard,
  Phone,
  Globe,
  Smartphone,
  Gift,
  Users,
  Code2,
  Megaphone,
  CircleHelp,
  Wallet,
  Tv,
  Zap,
  Wifi,
  Gamepad2,
  Grid3X3,
  Bell,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Search,
  LogOut,
  Settings,
  UserRound,
  History,
  Sun,
  Moon,
  CheckCircle2,
  MailCheck,
  ShieldCheck,
  Sparkles,
  ArrowRight,
  ArrowDownLeft,
  ArrowUpRight,
  Pencil,
  Lock,
  Plus,
  Minus,
  X,
  Eye,
  EyeOff,
} from "lucide-react";

import { auth } from "@/lib/firebase";
import { useAuth } from "@/components/AuthProvider";
import { recordSessionAuditEvent } from "@/lib/sessionAudit";

type QuickService = { id: string; name: string; icon: typeof Smartphone; href: string; status: "active" | "coming_soon" | "disabled" };
type WalletAccountSummary = { walletType: "spend" | "savings"; currency: "NGN" | "USD" | "GBP"; balanceMinor: number; status: string };
type LatestTransaction = { id: string; type: string; description: string; currency: string; direction: "credit" | "debit"; amountMinor: number; createdAt: string; status: string };
const moreServicesShortcut: QuickService = { id: "more-services", name: "More Services", icon: Grid3X3, href: "/dashboard/services", status: "active" };
const fallbackQuickServices: QuickService[] = [
  { id: "airtime", name: "Airtime", icon: Smartphone, href: "/dashboard/services/airtime", status: "active" },
  { id: "data", name: "Mobile Data", icon: Globe, href: "/dashboard/services/data", status: "active" },
  { id: "electricity", name: "Electricity", icon: Zap, href: "/dashboard/services/unavailable?name=Electricity&status=coming_soon", status: "coming_soon" },
  { id: "cable-tv", name: "Cable TV", icon: Tv, href: "/dashboard/services/unavailable?name=Cable%20TV&status=coming_soon", status: "coming_soon" },
  { id: "foreign-numbers", name: "Foreign Numbers", icon: Phone, href: "/dashboard/services/unavailable?name=Foreign%20Numbers&status=coming_soon", status: "coming_soon" },
  { id: "gift-cards", name: "Gift Cards", icon: Gift, href: "/dashboard/services/unavailable?name=Gift%20Cards&status=coming_soon", status: "coming_soon" },
  { id: "games", name: "Games", icon: Gamepad2, href: "/dashboard/services/unavailable?name=Games&status=coming_soon", status: "coming_soon" },
];
const quickServiceIconMap: Record<string, typeof Smartphone> = {
  Smartphone, Wifi, Zap, Tv, Globe, Gift, Users, Gamepad2, Phone, Grid3X3,
};
const serviceRouteMap: Record<string, string> = {
  airtime: "/dashboard/services/airtime",
  "mobile data": "/dashboard/services/data",
  data: "/dashboard/services/data",
  electricity: "/dashboard/services/electricity",
  "cable tv": "/dashboard/services/cable-tv",
  games: "/dashboard/services/games",
  "gift cards": "/dashboard/services/gift-cards",
  "foreign numbers": "/dashboard/services/foreign-numbers",
};

function getServiceHref(
  name: string,
  status: QuickService["status"]
): string {
  const encodedName = encodeURIComponent(name);

  if (status !== "active") {
    return `/dashboard/services/unavailable?name=${encodedName}&status=${status}`;
  }

  return serviceRouteMap[name.trim().toLowerCase()] || "/dashboard/services";
}
const MIN_PREFERRED_SERVICES = 8;

type Promotion = {
  id: string;
  label: string;
  title: string;
  description: string;
  action: string;
  imageUrl: string;
  linkUrl: string;
  order: number;
};

export default function DashboardPage() {
  const { user, loading } = useAuth();
  const router = useRouter();

  const [emailVerified, setEmailVerified] = useState(false);
  const [spendBalanceMinor, setSpendBalanceMinor] = useState<number | null>(null);
  const [spendBalanceLoading, setSpendBalanceLoading] = useState(false);
  const [balanceVisible, setBalanceVisible] = useState(false);
  const [latestTransaction, setLatestTransaction] = useState<LatestTransaction | null>(null);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [message, setMessage] = useState("");
  const [fundingAmount, setFundingAmount] = useState("100");
  const [fundingBusy, setFundingBusy] = useState(false);
  const [fundingReference, setFundingReference] = useState("");
  const [fundingMessage, setFundingMessage] = useState("");
  const [fundingTone, setFundingTone] = useState<"success" | "warning" | "error" | "info">("info");
  const [showFundingForm, setShowFundingForm] = useState(false);

  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [themeReady, setThemeReady] = useState(false);
  const [promotions, setPromotions] = useState<Promotion[]>([]);
  const [activePromotion, setActivePromotion] = useState(0);
  const touchStartX = useRef<number | null>(null);
  const [profileOpen, setProfileOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [activeMobileTab, setActiveMobileTab] = useState("home");
  const [quickServices, setQuickServices] = useState<QuickService[]>(fallbackQuickServices);
  const [serviceCatalogueLoaded, setServiceCatalogueLoaded] = useState(false);
  const [serviceCatalogueCursor, setServiceCatalogueCursor] = useState<string | null>(null);
  const [serviceCatalogueHasMore, setServiceCatalogueHasMore] = useState(false);
  const [loadingMoreServices, setLoadingMoreServices] = useState(false);
  const [preferredServiceNames, setPreferredServiceNames] = useState<string[]>([]);
  const [preferencesLoaded, setPreferencesLoaded] = useState(false);
  const [editingPreferredServices, setEditingPreferredServices] = useState(false);
  const [draftPreferredServiceNames, setDraftPreferredServiceNames] = useState<string[]>([]);

  useEffect(() => {
    try {
      const savedReference = window.sessionStorage.getItem("kizzpay_pending_funding_reference");
      if (savedReference && /^kizzpay_[a-f0-9]{32}$/.test(savedReference)) {
        setFundingReference(savedReference);
        setFundingMessage("A payment is awaiting confirmation. Complete checkout if it is still open, then check its status here.");
        setFundingTone("info");
      }
    } catch {
      // Session storage may be unavailable; funding still works for this page session.
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function loadQuickServices() {
      try {
        const apiBase = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
        const response = await fetch(`${apiBase}/api/services/page`, { cache: "no-store" });
        if (!response.ok) throw new Error("Unable to load service catalogue");
        const data = await response.json();
        const services = (Array.isArray(data.services) ? data.services : [])
          .filter((item: any) => item && typeof item.name === "string" && ["active", "coming_soon", "disabled"].includes(item.status))
          .map((item: any): QuickService => {
            const status = item.status as QuickService["status"];
            const href = getServiceHref(item.name, status);
            return { id: String(item.id || item.name), name: item.name, icon: quickServiceIconMap[item.icon] || Smartphone, href, status };
          });
        if (!cancelled) {
          if (services.length) setQuickServices(services);
          setServiceCatalogueCursor(typeof data.nextCursor === "string" ? data.nextCursor : null);
          setServiceCatalogueHasMore(data.hasMore === true);
        }
      } catch (error) {
        console.warn("Dashboard services could not be loaded; using fallback shortcuts:", error);
      } finally {
        if (!cancelled) setServiceCatalogueLoaded(true);
      }
    }
    loadQuickServices();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!serviceCatalogueLoaded || !quickServices.length || preferencesLoaded) return;
    try {
      const saved = localStorage.getItem("kizzpay-preferred-services");
      const parsed = saved ? JSON.parse(saved) : [];
      const valid = Array.isArray(parsed)
        ? parsed.filter((name): name is string => typeof name === "string" && quickServices.some((service) => service.name === name))
        : [];
      const defaultOrder = ["Airtime", "Mobile Data", "Cable TV", "Electricity", "Gift Cards", "Exam PINs", "Foreign Numbers"];
      const fallbackOrder = quickServices.filter((service) => !defaultOrder.includes(service.name) && service.status !== "disabled").map((service) => service.name);
      const defaults = [...defaultOrder, ...fallbackOrder].filter((name) => quickServices.some((service) => service.name === name)).slice(0, MIN_PREFERRED_SERVICES - 1);
      const savedOptional = Array.from(new Set(valid.filter((name) => name !== moreServicesShortcut.name))).slice(0, MIN_PREFERRED_SERVICES - 1);
      const chosenOptional = savedOptional.length === MIN_PREFERRED_SERVICES - 1 ? savedOptional : defaults;
      setPreferredServiceNames([...chosenOptional, moreServicesShortcut.name]);
    } catch {
      const defaults = ["Airtime", "Mobile Data", "Cable TV", "Electricity", "Gift Cards", "Exam PINs", "Foreign Numbers"];
      const availableDefaults = defaults.filter((name) => quickServices.some((service) => service.name === name));
      const fill = quickServices.filter((service) => !availableDefaults.includes(service.name) && service.status !== "disabled").map((service) => service.name);
      setPreferredServiceNames([...availableDefaults, ...fill].slice(0, MIN_PREFERRED_SERVICES - 1).concat(moreServicesShortcut.name));
    } finally {
      setPreferencesLoaded(true);
    }
  }, [quickServices, preferencesLoaded, serviceCatalogueLoaded]);

  useEffect(() => {
    if (preferencesLoaded) localStorage.setItem("kizzpay-preferred-services", JSON.stringify(preferredServiceNames));
  }, [preferredServiceNames, preferencesLoaded]);

  const allQuickServices = [...quickServices, moreServicesShortcut];
  const preferredServices = allQuickServices.filter((service) => preferredServiceNames.includes(service.name));

  useEffect(() => {
    setEmailVerified(!!user?.emailVerified);
  }, [user]);

  useEffect(() => {
    if (!user || !emailVerified) {
      setSpendBalanceMinor(null);
      setSpendBalanceLoading(false);
      return;
    }

    const currentUser = user;
    let cancelled = false;

    async function loadSpendBalance() {
      setSpendBalanceLoading(true);
      setSpendBalanceMinor(null);
      try {
        const token = await currentUser.getIdToken();
        const apiBase = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
        const response = await fetch(`${apiBase}/api/wallets`, {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
        });
        const data = await response.json();
        if (!response.ok) {
          throw new Error(data.error || "Unable to load wallet balance.");
        }

        const spendWallet = (Array.isArray(data.wallets) ? data.wallets : [])
          .find((wallet: WalletAccountSummary) => wallet.walletType === "spend" && wallet.currency === "NGN");

        if (!spendWallet || !Number.isSafeInteger(spendWallet.balanceMinor) || spendWallet.balanceMinor < 0) {
          throw new Error("Spend balance is not available.");
        }

        if (!cancelled) setSpendBalanceMinor(spendWallet.balanceMinor);
      } catch (error) {
        console.warn("Dashboard spend balance could not be loaded:", error);
        if (!cancelled) setSpendBalanceMinor(null);
      } finally {
        if (!cancelled) setSpendBalanceLoading(false);
      }
    }

    loadSpendBalance();
    return () => { cancelled = true; };
  }, [user, emailVerified]);


  useEffect(() => {
    if (!user || !emailVerified) {
      setLatestTransaction(null);
      return;
    }
    let cancelled = false;
    async function loadLatestTransaction() {
      try {
        const token = await user!.getIdToken();
        const apiBase = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
        const response = await fetch(`${apiBase}/api/wallets/history?limit=1`, {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Unable to load latest transaction.");
        const records = Array.isArray(data.transactions) ? data.transactions : [];
        if (!cancelled) setLatestTransaction(records[0] || null);
      } catch (error) {
        console.warn("Dashboard latest transaction could not be loaded:", error);
        if (!cancelled) setLatestTransaction(null);
      }
    }
    loadLatestTransaction();
    return () => { cancelled = true; };
  }, [user, emailVerified]);

  useEffect(() => {
    let cancelled = false;
    async function loadPromotions() {
      try {
        const apiBase = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
        const response = await fetch(`${apiBase}/api/promotions/page?placement=dashboard`, { cache: "no-store" });
        if (!response.ok) throw new Error("Unable to load promotions");
        const data = await response.json();
        if (!cancelled) {
          setPromotions(Array.isArray(data.promotions) ? data.promotions : []);
          setActivePromotion(0);
        }
      } catch (error) {
        console.warn("KizzPay promotions could not be loaded:", error);
        if (!cancelled) setPromotions([]);
      }
    }
    loadPromotions();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (promotions.length < 2) return;
    const timer = window.setInterval(() => {
      setActivePromotion((current) => (current + 1) % promotions.length);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [promotions.length]);


  useEffect(() => {
  const savedTheme = localStorage.getItem("kizzpay-dashboard-theme");

  if (savedTheme === "light" || savedTheme === "dark") {
    setTheme(savedTheme);
  }

  document.documentElement.dataset.theme = savedTheme === "dark" ? "dark" : "light";
  document.body.dataset.theme = savedTheme === "dark" ? "dark" : "light";
  setThemeReady(true);
}, []);

useEffect(() => {
  if (themeReady) {
    localStorage.setItem("kizzpay-dashboard-theme", theme);
    document.documentElement.dataset.theme = theme;
    document.body.dataset.theme = theme;
    window.dispatchEvent(new Event("kizzpay-theme-change"));
  }
}, [theme, themeReady]);

  useEffect(() => {
    if (!loading && !user) {
      router.replace("/login");
    }
  }, [loading, user, router]);

  async function resendVerification() {
    if (!user) return;

    setBusy(true);
    setMessage("");

    try {
      await sendEmailVerification(user);
      setMessage("A new verification email has been sent.");
    } catch (error) {
      console.error("Verification email error:", error);
      setMessage(
        "We couldn't send the email right now. Please try again."
      );
    } finally {
      setBusy(false);
    }
  }

  async function refreshVerification() {
    if (!user) return;

    setRefreshing(true);
    setMessage("");

    try {
      await user.reload();

      const refreshedUser = auth.currentUser;

      if (!refreshedUser) {
        setMessage("Your session could not be refreshed. Please log in again.");
        return;
      }

      const verified = refreshedUser.emailVerified;

      // Refresh the ID token so the backend receives the updated email_verified claim.
      if (verified) {
        await refreshedUser.getIdToken(true);
      }

      setEmailVerified(verified);

      if (verified) {
        setMessage("Your email has been successfully verified.");
      } else {
        setMessage(
          "Your email is not verified yet. Open the link in your inbox and try again."
        );
      }
    } catch (error) {
      console.error("Verification refresh error:", error);
      setMessage(
        "Unable to contact Firebase right now. Check your connection and try again."
      );
    } finally {
      setRefreshing(false);
    }
  }

  async function refreshDashboardWallet() {
    if (!user) return;
    const token = await user.getIdToken();
    const apiBase = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
    const [walletResponse, historyResponse] = await Promise.all([
      fetch(`${apiBase}/api/wallets`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" }),
      fetch(`${apiBase}/api/wallets/history?limit=1`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" }),
    ]);
    const [walletData, historyData] = await Promise.all([walletResponse.json(), historyResponse.json()]);
    if (!walletResponse.ok) throw new Error(walletData.error || "Wallet balance refresh failed.");
    if (!historyResponse.ok) throw new Error(historyData.error || "Transaction refresh failed.");
    const spendWallet = (Array.isArray(walletData.wallets) ? walletData.wallets : [])
      .find((wallet: WalletAccountSummary) => wallet.walletType === "spend" && wallet.currency === "NGN");
    if (!spendWallet || !Number.isSafeInteger(spendWallet.balanceMinor) || spendWallet.balanceMinor < 0) {
      throw new Error("The verified spend balance could not be read.");
    }
    setSpendBalanceMinor(spendWallet.balanceMinor);
    const records = Array.isArray(historyData.transactions) ? historyData.transactions : [];
    setLatestTransaction(records[0] || null);
  }

  async function initializeFunding() {
    if (!user || fundingBusy) return;
    const trimmedAmount = fundingAmount.trim();
    const parsedAmount = Number(trimmedAmount);
    if (!Number.isFinite(parsedAmount) || parsedAmount < 100 || !/^\d+(?:\.\d{1,2})?$/.test(trimmedAmount)) {
      setFundingTone("error");
      setFundingMessage("Enter a valid amount of at least ₦100.00, with no more than two decimal places.");
      return;
    }
    // Open checkout during the click gesture so the browser does not block it.
    const checkoutWindow = window.open("about:blank", "_blank");
    if (!checkoutWindow) {
      setFundingTone("error");
      setFundingMessage("Your browser blocked the checkout tab. Allow pop-ups for this site and try again.");
      return;
    }
    checkoutWindow.opener = null;
    setFundingBusy(true);
    setFundingTone("info");
    setFundingMessage("Creating a secure Paystack Test Mode checkout...");
    try {
      const token = await user.getIdToken();
      const apiBase = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
      const response = await fetch(`${apiBase}/api/wallet-funding/initialize`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ amount: trimmedAmount }),
        cache: "no-store",
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Unable to start wallet funding.");
      if (typeof data.authorizationUrl !== "string") throw new Error("Paystack did not return a checkout link.");
      const checkoutUrl = new URL(data.authorizationUrl);
      if (checkoutUrl.protocol !== "https:" || checkoutUrl.hostname !== "checkout.paystack.com" || checkoutUrl.username || checkoutUrl.password) {
        throw new Error("Paystack did not return an approved secure checkout link.");
      }
      if (typeof data.reference !== "string" || !/^kizzpay_[a-f0-9]{32}$/.test(data.reference)) {
        throw new Error("The payment reference returned by the server was invalid.");
      }
      setFundingReference(data.reference);
      window.sessionStorage.setItem("kizzpay_pending_funding_reference", data.reference);
      checkoutWindow.location.href = checkoutUrl.toString();
      setFundingTone("info");
      setFundingMessage("Paystack Test Mode checkout opened in a new tab. Complete the test payment, return here, and check its status.");
    } catch (error) {
      checkoutWindow.close();
      setFundingTone("error");
      setFundingMessage(error instanceof Error ? error.message : "Unable to start wallet funding.");
    } finally {
      setFundingBusy(false);
    }
  }

  async function verifyFunding() {
    if (!user || !fundingReference || fundingBusy) return;
    setFundingBusy(true);
    setFundingTone("info");
    setFundingMessage("Checking the payment with KizzPay's server and Paystack...");
    try {
      const token = await user.getIdToken();
      const apiBase = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
      const response = await fetch(`${apiBase}/api/wallet-funding/verify`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ reference: fundingReference }),
        cache: "no-store",
      });
      const data = await response.json();
      if (!response.ok && response.status !== 202) throw new Error(data.error || "Unable to verify this payment.");
      if (data.status === "credited") {
        window.sessionStorage.removeItem("kizzpay_pending_funding_reference");
        setFundingReference("");
        setFundingTone("success");
        setFundingMessage(data.alreadyCredited
          ? "This payment was already credited. Your KizzPay balance has been refreshed."
          : "Payment verified successfully. Your KizzPay spend wallet has been credited.");
        try {
          await refreshDashboardWallet();
        } catch (refreshError) {
          setFundingMessage("Payment was verified and credited, but the dashboard could not refresh the latest balance. Reload the page to see the updated ledger balance.");
          console.error("Dashboard wallet refresh after funding failed:", refreshError);
        }
      } else {
        setFundingTone("warning");
        setFundingMessage("Paystack has not confirmed a successful payment yet. Your wallet has not been credited. You can check again shortly.");
      }
    } catch (error) {
      setFundingTone("error");
      setFundingMessage(error instanceof Error ? error.message : "Unable to verify this payment.");
    } finally {
      setFundingBusy(false);
    }
  }

  async function logout() {
    try {
      if (auth.currentUser) await recordSessionAuditEvent(auth.currentUser, "logout_initiated");
      await signOut(auth);
      router.replace("/login");
    } catch (error) {
      console.error("Logout error:", error);
      setMessage("Unable to log out right now. Please try again.");
    }
  }

  function changePromotion(direction: number) {
    if (promotions.length < 2) return;
    setActivePromotion((current) => (current + direction + promotions.length) % promotions.length);
  }

  function handlePromoTouchStart(event: React.TouchEvent<HTMLElement>) {
    touchStartX.current = event.touches[0]?.clientX ?? null;
  }

  function handlePromoTouchEnd(event: React.TouchEvent<HTMLElement>) {
    if (touchStartX.current === null) return;
    const delta = (event.changedTouches[0]?.clientX ?? touchStartX.current) - touchStartX.current;
    touchStartX.current = null;
    if (Math.abs(delta) > 45) changePromotion(delta < 0 ? 1 : -1);
  }

  function toggleTheme() {
    setTheme((current) => current === "dark" ? "light" : "dark");
  }

  const mustHaveServiceNames = [moreServicesShortcut.name];

  function normalizeDashboardSelection(names: string[]) {
    const availableNames = new Set(quickServices.map((service) => service.name));
    const selected = Array.from(new Set(names)).filter(
      (name) => name !== moreServicesShortcut.name && availableNames.has(name)
    ).slice(0, MIN_PREFERRED_SERVICES - 1);
    const preferredOrder = [
      "Airtime", "Mobile Data", "Cable TV", "Electricity",
      "Gift Cards", "Exam PINs", "Foreign Numbers",
    ];
    for (const name of [...preferredOrder, ...quickServices.map((service) => service.name)]) {
      if (selected.length >= MIN_PREFERRED_SERVICES - 1) break;
      if (availableNames.has(name) && !selected.includes(name)) selected.push(name);
    }
    return [...selected, moreServicesShortcut.name];
  }

  function openPreferredServicesEditor() {
    setDraftPreferredServiceNames(normalizeDashboardSelection(preferredServiceNames));
    setEditingPreferredServices(true);
  }

  async function loadMoreCatalogueServices() {
    if (!serviceCatalogueCursor || loadingMoreServices) return;
    setLoadingMoreServices(true);
    try {
      const apiBase = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
      const response = await fetch(`${apiBase}/api/services/page?cursor=${encodeURIComponent(serviceCatalogueCursor)}`, { cache: "no-store" });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || "More services could not be loaded.");
      const incoming = (Array.isArray(result.services) ? result.services : [])
        .filter((item: any) => item && typeof item.name === "string" && ["active", "coming_soon", "disabled"].includes(item.status))
        .map((item: any): QuickService => {
          const status = item.status as QuickService["status"];
          const href = getServiceHref(item.name, status);
          return { id: String(item.id || item.name), name: item.name, icon: quickServiceIconMap[item.icon] || Smartphone, href, status };
        });
      setQuickServices((current) => {
        const known = new Set(current.map((service) => service.id));
        return [...current, ...incoming.filter((service: QuickService) => !known.has(service.id))];
      });
      setServiceCatalogueCursor(typeof result.nextCursor === "string" ? result.nextCursor : null);
      setServiceCatalogueHasMore(result.hasMore === true);
    } catch (error) {
      console.error("More dashboard services could not be loaded:", error);
    } finally {
      setLoadingMoreServices(false);
    }
  }

  function removeDashboardService(name: string) {
    if (mustHaveServiceNames.includes(name)) return;
    setDraftPreferredServiceNames((current) => current.filter((item) => item !== name));
  }

  function addDashboardService(name: string) {
    setDraftPreferredServiceNames((current) => {
      if (current.includes(name) || current.length >= MIN_PREFERRED_SERVICES) return current;
      return [...current.filter((item) => item !== moreServicesShortcut.name), name, moreServicesShortcut.name];
    });
  }

  function savePreferredServices() {
    if (draftPreferredServiceNames.length !== MIN_PREFERRED_SERVICES) return;
    const normalized = normalizeDashboardSelection(draftPreferredServiceNames);
    setPreferredServiceNames(normalized);
    setEditingPreferredServices(false);
  }

  if (loading || !user) {
    return (
      <main className="kp-loading">
        <div className="kp-loading-mark">K</div>
        <span>Loading your KizzPay account...</span>
      </main>
    );
  }

  const firstName = user.displayName?.trim().split(" ")[0] || "there";
  const fullName = user.displayName || "KizzPay customer";
  const initials = fullName
    .split(" ")
    .map((part) => part.charAt(0))
    .join("")
    .slice(0, 2)
    .toUpperCase();

  // Keep the existing email-verification gate.
  if (!emailVerified) {
    return (
      <main className="dashboard-page">
        <header className="dashboard-nav">
          <Link href="/" className="dashboard-brand">
            <Image
              src="/images/kizzpay-logo.png"
              alt="KizzPay"
              width={40}
              height={40}
            />
            <b>Kizz<span>Pay</span></b>
          </Link>

          <button onClick={logout} className="dashboard-logout">
            <LogOut size={16} />
            Log out
          </button>
        </header>

        <section className="dashboard-content">
          <div className="dashboard-welcome">
            <span className="auth-step">YOUR KIZZPAY ACCOUNT</span>
            <h1>Welcome{user.displayName ? `, ${firstName}` : ""}.</h1>
            <p>
              Your KizzPay account is ready. Verify your email to complete
              your account setup.
            </p>
          </div>

          <div className="verify-card">
            <div className="verify-icon">
              <MailCheck />
            </div>

            <div>
              <h2>Verify your email address</h2>
              <p>
                We sent a verification link to <b>{user.email}</b>.
                Verify your email to continue.
              </p>

              <div className="verify-actions">
                <button onClick={resendVerification} disabled={busy}>
                  {busy ? "Sending..." : "Resend verification email"}
                </button>

                <button
                  className="verify-refresh"
                  onClick={refreshVerification}
                  disabled={refreshing}
                >
                  {refreshing ? "Checking..." : "I've verified my email"}
                </button>
              </div>

              {message && (
                <small className="verify-message" role="status">
                  {message}
                </small>
              )}
            </div>
          </div>

          <div className="account-card">
            <div className="account-card-title">
              <ShieldCheck />
              <div>
                <b>Account overview</b>
                <span>Your profile information</span>
              </div>
            </div>

            <div className="account-row">
              <span>Full name</span>
              <b>{fullName}</b>
            </div>

            <div className="account-row">
              <span>Email address</span>
              <b>{user.email}</b>
            </div>

            <div className="account-row">
              <span>Email status</span>
              <b className="status-pending">Pending verification</b>
            </div>

            <div className="account-row">
              <span>Account type</span>
              <b>Customer</b>
            </div>
          </div>

          <Link href="/" className="back-home">
            Explore KizzPay <ArrowRight size={16} />
          </Link>
        </section>
      </main>
    );
  }

  const currentPromotion = promotions[activePromotion] ?? null;

  return (
    <main className="kp-dashboard" data-theme={theme}>
      {/* DESKTOP SIDEBAR */}
      <aside className="kp-sidebar">
        <Link href="/" className="kp-brand">
          <Image
            src="/images/kizzpay-logo.png"
            alt="KizzPay"
            width={38}
            height={38}
          />
          <span>KizzPay</span>
        </Link>

        <nav className="kp-side-nav">
          <Link href="#overview" className="kp-side-link active">
            <LayoutDashboard size={19} />
            <span>Dashboard</span>
          </Link>
          <Link href="/dashboard/services" className="kp-side-link">
            <Grid3X3 size={19} />
            <span>All Services</span>
          </Link>

          <div className="kp-nav-heading">CONNECTIVITY</div>

          <Link href="/dashboard/services/unavailable?name=Virtual%20Numbers&status=coming_soon" className="kp-side-link">
            <Phone size={19} />
            <span>Virtual Numbers</span>
          </Link>
          <Link href="/dashboard/services/unavailable?name=Proxies&status=coming_soon" className="kp-side-link">
            <Globe size={19} />
            <span>Proxies</span>
            <small className="kp-new-tag">NEW</small>
          </Link>
          <Link href="/dashboard/services/unavailable?name=Data-only%20eSIM&status=coming_soon" className="kp-side-link">
            <Smartphone size={19} />
            <span>Data-only eSIM</span>
          </Link>

          <div className="kp-nav-heading">MARKETPLACE</div>

          <Link href="/dashboard/services/unavailable?name=Gift%20Cards&status=coming_soon" className="kp-side-link">
            <Gift size={19} />
            <span>Gift Cards</span>
          </Link>
          <Link href="/dashboard/services/unavailable?name=Social%20Media%20Accounts&status=coming_soon" className="kp-side-link">
            <Users size={19} />
            <span>Accounts</span>
          </Link>

          <div className="kp-nav-heading">EARN</div>

          <Link href="/dashboard/services/unavailable?name=Reseller%20Services&status=coming_soon" className="kp-side-link">
            <Code2 size={19} />
            <span>Reseller</span>
          </Link>
          <Link href="/dashboard/services/unavailable?name=Bounties&status=coming_soon" className="kp-side-link">
            <Megaphone size={19} />
            <span>Bounties</span>
            <small className="kp-new-tag">NEW</small>
          </Link>

          <div className="kp-nav-heading">SUPPORT</div>

          <Link href="#account" className="kp-side-link">
            <CircleHelp size={19} />
            <span>Help</span>
          </Link>
        </nav>

        <div className="kp-sidebar-bottom">
          <button className="kp-theme-switch" onClick={toggleTheme}>
            {theme === "dark" ? <Sun size={19} /> : <Moon size={19} />}
            <span>{theme === "dark" ? "Light mode" : "Dark mode"}</span>
            <span className="kp-switch-track">
              <span />
            </span>
          </button>
        </div>
      </aside>

      {/* MAIN CONTENT */}
      <section className="kp-main">
        <header className="kp-topbar">
          <div className="kp-mobile-brand">
            <Image
              src="/images/kizzpay-logo.png"
              alt="KizzPay"
              width={38}
              height={38}
            />
            <div>
              <b>KizzPay</b>
              <span>Pay Smart. Live Better.</span>
            </div>
          </div>

          <div className="kp-desktop-brand">KizzPay</div>

          <div className="kp-topbar-actions">
            <button
              className="kp-mobile-theme"
              onClick={toggleTheme}
              aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
            >
              {theme === "dark" ? <Sun size={19} /> : <Moon size={19} />}
            </button>

            <button
              className="kp-notification"
              aria-label="Notifications"
              title="Notifications"
            >
              <Bell size={20} />
              <i />
            </button>

            <div className="kp-profile-wrap">
              <button
                className="kp-profile-button"
                onClick={() => setProfileOpen((open) => !open)}
                aria-expanded={profileOpen}
              >
                <span className="kp-avatar">{initials}</span>
                <ChevronDown size={16} />
              </button>

              {profileOpen && (
                <>
                  <button
                    className="kp-menu-backdrop"
                    aria-label="Close profile menu"
                    onClick={() => setProfileOpen(false)}
                  />
                  <div className="kp-profile-menu">
                    <div className="kp-profile-details">
                      <b>{fullName}</b>
                      <span>{user.email}</span>
                    </div>

                    <Link href="#account" onClick={() => setProfileOpen(false)}>
                      <UserRound size={17} />
                      Profile settings
                    </Link>
                    <Link href="#account" onClick={() => setProfileOpen(false)}>
                      <Users size={17} />
                      Referrals
                    </Link>
                    <Link href="#account" onClick={() => setProfileOpen(false)}>
                      <CircleHelp size={17} />
                      Help
                    </Link>
                    <button onClick={logout} className="kp-menu-logout">
                      <LogOut size={17} />
                      Log out
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </header>

        <div className="kp-content" id="overview">
          {/* MOBILE GREETING */}
          {/* <div className="kp-mobile-greeting">
            <span>Good day,</span>
            <h1>{firstName}</h1>
          </div> */}

          {/* DESKTOP SPENDABLE BALANCE */}
          <section className="kp-welcome kp-balance-banner">
            <div className="kp-balance-copy">
              
              <div className="kp-greeting-line">
                <h1>Hi, <span className="kp-greeting-name">{firstName.toUpperCase()}</span></h1>
                <button type="button" className="kp-greeting-visibility" onClick={() => setBalanceVisible((visible) => !visible)} aria-label={balanceVisible ? "Hide balance" : "Show balance"} title={balanceVisible ? "Hide balance" : "Show balance"}>
                  {balanceVisible ? <EyeOff size={17} /> : <Eye size={17} />}
                </button>
              </div>
              <div className="kp-balance-value-row">
                {!balanceVisible ? <p className="kp-balance-hidden">••••••</p> : spendBalanceLoading ? <p>Loading wallet balance...</p> : spendBalanceMinor !== null ? <p className="kp-balance-number"><span className="kp-currency-symbol">₦</span><span>{new Intl.NumberFormat("en-NG", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(spendBalanceMinor / 100)}</span></p> : <p>Wallet balance unavailable</p>}
              </div>
            </div>

            <div className="kp-balance-actions">
              <button type="button" className="kp-fund-button" onClick={() => { setFundingMessage(""); setShowFundingForm(true); }}>
                <Wallet size={18} />
                Fund Wallet
              </button>
              <button type="button" className="kp-withdraw-button" disabled title="Secure withdrawals are not available yet">
                <ArrowRight size={18} />
                Withdraw
              </button>
            </div>
          </section>

          <Link href="/dashboard/history" className="kp-latest-transaction kp-latest-transaction-desktop">
            <span className={latestTransaction ? `kp-latest-transaction-icon ${latestTransaction.direction}` : "kp-latest-transaction-icon"}>
              {latestTransaction ? (latestTransaction.direction === "credit" ? <ArrowDownLeft size={17} /> : <ArrowUpRight size={17} />) : <History size={17} />}
            </span>
            <span className="kp-latest-transaction-copy">
              <b>{latestTransaction ? latestTransaction.description.replaceAll("_", " ") : "Transaction history"}</b>
              <small>{latestTransaction ? `${latestTransaction.status.replaceAll("_", " ")} · ${new Date(latestTransaction.createdAt).toLocaleString("en-NG", { dateStyle: "medium", timeStyle: "short" })}` : "Your latest activity will appear here."}</small>
            </span>
            {latestTransaction && <strong className={latestTransaction.direction}>{latestTransaction.direction === "credit" ? "+" : "−"}{new Intl.NumberFormat("en-NG", { style: "currency", currency: latestTransaction.currency, minimumFractionDigits: 2 }).format(latestTransaction.amountMinor / 100)}</strong>}
            <span className="kp-latest-transaction-link">Transactions <ArrowRight size={14} /></span>
          </Link>

          {/* MOBILE SPENDABLE BALANCE */}
          <section className="kp-mobile-wallet" id="wallet">
            <div className="kp-mobile-wallet-copy">
              
              <div className="kp-mobile-greeting-line">
                <p>Hi, {firstName.toUpperCase()}</p>
                <button type="button" className="kp-greeting-visibility" onClick={() => setBalanceVisible((visible) => !visible)} aria-label={balanceVisible ? "Hide balance" : "Show balance"} title={balanceVisible ? "Hide balance" : "Show balance"}>
                  {balanceVisible ? <EyeOff size={17} /> : <Eye size={17} />}
                </button>
              </div>
              <div className="kp-mobile-balance-value-row">
                {!balanceVisible ? <h2 className="kp-balance-hidden">••••••</h2> : spendBalanceLoading ? <h2>Loading wallet balance...</h2> : spendBalanceMinor !== null ? <h2 className="kp-balance-number"><span className="kp-currency-symbol">₦</span><span>{new Intl.NumberFormat("en-NG", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(spendBalanceMinor / 100)}</span></h2> : <h2>Wallet balance unavailable</h2>}
              </div>
            </div>

            <div className="kp-wallet-art" aria-hidden="true">
              <div className="kp-wallet-orbit" />
              <Wallet size={75} strokeWidth={1.3} />
            </div>

            <div className="kp-wallet-actions">
              <button type="button" onClick={() => { setFundingMessage(""); setShowFundingForm(true); }}>
                <Wallet size={18} />
                Fund Wallet
              </button>
              <button type="button" disabled title="Secure withdrawals are not available yet">
                <ArrowRight size={18} />
                Withdraw
              </button>
            </div>
          </section>

          {showFundingForm && (
            <div role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !fundingBusy) setShowFundingForm(false); }}
              style={{ position: "fixed", inset: 0, zIndex: 1000, display: "grid", placeItems: "center", padding: 18, background: "rgba(4, 12, 30, .68)", backdropFilter: "blur(7px)" }}>
              <section role="dialog" aria-modal="true" aria-labelledby="kp-funding-title"
                style={{ width: "min(100%, 490px)", maxHeight: "min(90vh, 680px)", overflowY: "auto", padding: 24, borderRadius: 20, border: "1px solid var(--line, #dce3ef)", background: theme === "dark" ? "#172238" : "#ffffff", color: theme === "dark" ? "#f1f5ff" : "#18243a", boxShadow: "0 24px 80px rgba(0,0,0,.3)" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 14 }}>
                  <div>
                    <span style={{ color: "#4385ff", fontSize: 11, fontWeight: 800, letterSpacing: ".14em" }}>SECURE WALLET FUNDING</span>
                    <h2 id="kp-funding-title" style={{ margin: "8px 0 5px", fontSize: 23 }}>Fund your spend wallet</h2>
                    <p style={{ margin: 0, color: theme === "dark" ? "#bdc9dc" : "#667085", fontSize: 13, lineHeight: 1.55 }}>Add money to your NGN wallet using Paystack Test Mode. Minimum funding is ₦100.00.</p>
                  </div>
                  <button type="button" onClick={() => setShowFundingForm(false)} disabled={fundingBusy} aria-label="Close funding form"
                    style={{ flex: "0 0 auto", width: 36, height: 36, borderRadius: 10, border: "1px solid var(--line, #dce3ef)", background: "transparent", color: "inherit", cursor: fundingBusy ? "not-allowed" : "pointer" }}><X size={17} /></button>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 18, padding: "10px 12px", borderRadius: 11, background: theme === "dark" ? "rgba(67,133,255,.13)" : "rgba(7,91,255,.07)", color: theme === "dark" ? "#dce8ff" : "#234b8d", fontSize: 12 }}>
                  <ShieldCheck size={17} /> Payments are verified by the KizzPay server before your balance changes.
                </div>
                <label style={{ display: "grid", gap: 8, marginTop: 19, fontSize: 13, fontWeight: 700 }}>
                  Amount (NGN)
                  <input inputMode="decimal" autoComplete="off" value={fundingAmount} onChange={(event) => setFundingAmount(event.target.value)} placeholder="Enter amount, e.g. 1000" disabled={fundingBusy}
                    style={{ width: "100%", minHeight: 48, boxSizing: "border-box", borderRadius: 11, border: "1px solid var(--line, #dce3ef)", padding: "0 13px", background: theme === "dark" ? "#101a2b" : "#ffffff", color: "inherit", font: "inherit", outlineColor: "#4385ff" }} />
                </label>
                <button type="button" onClick={initializeFunding} disabled={fundingBusy}
                  style={{ width: "100%", minHeight: 48, marginTop: 13, border: 0, borderRadius: 11, padding: "0 18px", background: "#075bff", color: "#ffffff", fontWeight: 800, cursor: fundingBusy ? "wait" : "pointer", opacity: fundingBusy ? .7 : 1 }}>
                  {fundingBusy ? "Please wait..." : "Continue to Paystack"}
                </button>
                {fundingReference && (
                  <div style={{ marginTop: 15, padding: 13, borderRadius: 12, border: "1px solid var(--line, #dce3ef)" }}>
                    <p style={{ margin: "0 0 10px", fontSize: 13, lineHeight: 1.5 }}>After completing checkout, return here to verify the payment. Your balance will not change until verification succeeds.</p>
                    <button type="button" onClick={verifyFunding} disabled={fundingBusy}
                      style={{ width: "100%", minHeight: 43, border: "1px solid #4385ff", borderRadius: 10, background: "transparent", color: theme === "dark" ? "#9fc0ff" : "#075bff", fontWeight: 750, cursor: fundingBusy ? "wait" : "pointer" }}>
                      {fundingBusy ? "Verifying..." : "I've completed payment — check status"}
                    </button>
                    <small style={{ display: "block", marginTop: 8, color: theme === "dark" ? "#aab8cc" : "#667085" }}>Reference: {fundingReference.slice(0, 17)}…</small>
                  </div>
                )}
                {fundingMessage && <p role="status" aria-live="polite" style={{ margin: "14px 0 0", fontSize: 13, lineHeight: 1.6, color: fundingTone === "error" ? (theme === "dark" ? "#ffaaaa" : "#b42318") : fundingTone === "success" ? (theme === "dark" ? "#a8d4ff" : "#175cd3") : fundingTone === "warning" ? (theme === "dark" ? "#ffd58a" : "#946200") : (theme === "dark" ? "#bdc9dc" : "#667085") }}>{fundingMessage}</p>}
                <p style={{ margin: "15px 0 0", color: theme === "dark" ? "#aab8cc" : "#667085", fontSize: 11, lineHeight: 1.5 }}>Test Mode only. Never share your password, payment credentials, or verification codes.</p>
              </section>
            </div>
          )}

          <Link href="/dashboard/history" className="kp-latest-transaction kp-latest-transaction-mobile">
            <span className={latestTransaction ? `kp-latest-transaction-icon ${latestTransaction.direction}` : "kp-latest-transaction-icon"}>
              {latestTransaction ? (latestTransaction.direction === "credit" ? <ArrowDownLeft size={17} /> : <ArrowUpRight size={17} />) : <History size={17} />}
            </span>
            <span className="kp-latest-transaction-copy">
              <b>{latestTransaction ? latestTransaction.description.replaceAll("_", " ") : "Transaction history"}</b>
              <small>{latestTransaction ? `${latestTransaction.status.replaceAll("_", " ")} · ${new Date(latestTransaction.createdAt).toLocaleString("en-NG", { dateStyle: "medium", timeStyle: "short" })}` : "Your latest activity will appear here."}</small>
            </span>
            {latestTransaction && <strong className={latestTransaction.direction}>{latestTransaction.direction === "credit" ? "+" : "−"}{new Intl.NumberFormat("en-NG", { style: "currency", currency: latestTransaction.currency, minimumFractionDigits: 2 }).format(latestTransaction.amountMinor / 100)}</strong>}
            <span className="kp-latest-transaction-link">Transactions <ArrowRight size={14} /></span>
          </Link>

          {/* QUICK ACTIONS + PROMOTIONS */}
          <section className="kp-feature-grid">
            <div className="kp-panel kp-quick-panel">
              <div className="kp-panel-heading">
                <div>
                  <h2>Quick Services</h2>
                  <p>Your favourite services, ready when you need them.</p>
                </div>
                <div className="kp-quick-heading-actions">
                  <button type="button" className="kp-edit-preferred" onClick={openPreferredServicesEditor}><Pencil size={12} strokeWidth={2.1} /><span>Edit</span></button>
                  <Link href="/dashboard/services" className="kp-view-all-services">All services <ArrowRight size={15} /></Link>
                </div>
              </div>

              <div className="kp-quick-grid">
                {preferredServices.map((service) => {
                  const Icon = service.icon;

                  return (
                    <Link
                      href={service.href}
                      className="kp-quick-item"
                      key={service.name}
                    >
                      <span><Icon size={23} /></span>
                      <b>{service.name}</b>
                    </Link>
                  );
                })}
              </div>
            </div>

            <div className="kp-panel kp-promo-panel">
              {currentPromotion ? (
                <a
                  className="kp-promo-art kp-art-backend kp-promo-card-link"
                  href={currentPromotion.linkUrl || undefined}
                  target={currentPromotion.linkUrl ? "_blank" : undefined}
                  rel={currentPromotion.linkUrl ? "noopener noreferrer" : undefined}
                  aria-label={currentPromotion.linkUrl ? `Open ${currentPromotion.title}` : currentPromotion.title}
                  onTouchStart={handlePromoTouchStart}
                  onTouchEnd={handlePromoTouchEnd}
                  style={currentPromotion.imageUrl ? { backgroundImage: `url("${currentPromotion.imageUrl}")` } : undefined}
                >
                  <div className="kp-promo-copy kp-promo-glass">
                    <h3>{currentPromotion.title}</h3>
                    <p>{currentPromotion.description}</p>
                  </div>
                </a>
              ) : <div className="kp-promo-art kp-art-backend"><p className="kp-promo-empty">Featured promotions will appear here.</p></div>}
            </div>
          </section>

          {/* MOBILE QUICK SERVICES */}
          <section className="kp-mobile-services" id="services">
            <div className="kp-mobile-section-heading">
              <div><h2>Quick Services</h2><p>Your preferred shortcuts</p></div>
              <button type="button" className="kp-edit-preferred kp-mobile-edit-preferred" onClick={openPreferredServicesEditor}><Pencil size={12} strokeWidth={2.1} /><span>Edit</span></button>
            </div>

            <div className="kp-mobile-service-grid">
              {preferredServices.map((service) => {
                const Icon = service.icon;

                return (
                  <Link
                    href={service.href}
                    className="kp-mobile-service"
                    key={service.name}
                  >
                    <Icon size={29} strokeWidth={2.1} />
                    <span>{service.name}</span>
                  </Link>
                );
              })}
            </div>
          </section>

          {editingPreferredServices && (
            <div
              className="kp-preferred-overlay"
              role="presentation"
              onMouseDown={(event) => {
                if (event.target === event.currentTarget) setEditingPreferredServices(false);
              }}
            >
              <section className="kp-preferred-modal" role="dialog" aria-modal="true" aria-labelledby="kp-preferred-title">
                <header className="kp-preferred-modal-heading">
                  <span id="kp-preferred-title">PERSONALISE YOUR DASHBOARD</span>
                  <button type="button" aria-label="Close editor" onClick={() => setEditingPreferredServices(false)}>
                    <X size={18} />
                  </button>
                </header>

                <section className="kp-preferred-section" aria-labelledby="kp-dashboard-services-title">
                  <div className="kp-preferred-section-heading">
                    <div>
                      <h3 id="kp-dashboard-services-title">Services in dashboard</h3>
                      <p className="kp-preferred-warning">You must keep exactly 8 services in your dashboard.</p>
                    </div>
                    <span>{draftPreferredServiceNames.length} / 8</span>
                  </div>
                  <div className="kp-preferred-dashboard-grid">
                    {allQuickServices
                      .filter((service) => draftPreferredServiceNames.includes(service.name))
                      .map((service) => {
                        const Icon = service.icon;
                        const pinned = mustHaveServiceNames.includes(service.name);
                        return (
                          <div className="kp-preferred-tile selected" key={service.id}>
                            <span className="kp-preferred-tile-icon"><Icon size={20} /></span>
                            <strong>{service.name}</strong>
                            {pinned ? (
                              <span className="kp-preferred-tile-lock" aria-label="Permanent service"><Lock size={13} /></span>
                            ) : (
                              <button
                                type="button"
                                className="kp-preferred-tile-action remove"
                                aria-label={`Remove ${service.name} from dashboard`}
                                onClick={() => removeDashboardService(service.name)}
                              >
                                <Minus size={15} />
                              </button>
                            )}
                          </div>
                        );
                      })}
                  </div>
                </section>

                <section className="kp-preferred-section kp-preferred-add-section" aria-labelledby="kp-other-services-title">
                  <div className="kp-preferred-section-heading">
                    <div><h3 id="kp-other-services-title">Others</h3><p>Add a service here to replace one of your dashboard icons.</p></div>
                    <span>{allQuickServices.filter((service) => !draftPreferredServiceNames.includes(service.name) && service.name !== moreServicesShortcut.name).length} available</span>
                  </div>
                  <div className="kp-preferred-explore-grid">
                    {allQuickServices
                      .filter((service) => !draftPreferredServiceNames.includes(service.name) && service.name !== moreServicesShortcut.name)
                      .map((service) => {
                        const Icon = service.icon;
                        const atLimit = draftPreferredServiceNames.length >= MIN_PREFERRED_SERVICES;
                        return (
                          <div className="kp-preferred-tile available" key={service.id}>
                            <span className="kp-preferred-tile-icon"><Icon size={19} /></span>
                            <span className="kp-preferred-tile-copy">
                              <strong>{service.name}</strong>
                              <small>{service.status === "active" ? "Available" : service.status === "coming_soon" ? "Coming soon" : "Currently unavailable"}</small>
                            </span>
                            <button
                              type="button"
                              className="kp-preferred-tile-action add"
                              aria-label={`Add ${service.name} to dashboard`}
                              onClick={() => addDashboardService(service.name)}
                              disabled={atLimit}
                            >
                              <Plus size={15} />
                            </button>
                          </div>
                        );
                      })}
                    {allQuickServices.filter((service) => !draftPreferredServiceNames.includes(service.name) && service.name !== moreServicesShortcut.name).length === 0 && (
                      <p className="kp-preferred-empty">All available services are already in your dashboard.</p>
                    )}
                  </div>
                  {serviceCatalogueHasMore && (
                    <button type="button" className="kp-portal-secondary" onClick={loadMoreCatalogueServices} disabled={loadingMoreServices}>
                      {loadingMoreServices ? "Loading..." : "Load more services"}
                    </button>
                  )}
                </section>

                <footer className="kp-preferred-modal-footer">
                  <span>8 dashboard icons · More Services is permanent</span>
                  <button type="button" onClick={savePreferredServices} disabled={draftPreferredServiceNames.length !== MIN_PREFERRED_SERVICES}>
                    Save changes
                  </button>
                </footer>
              </section>
            </div>
          )}

                    {/* MOBILE PROMOTION */}
          <section className="kp-mobile-promo" aria-label="Featured promotion">
            {currentPromotion ? (
              <a
                className="kp-mobile-promo-art kp-mobile-promo-card-link"
                href={currentPromotion.linkUrl || undefined}
                target={currentPromotion.linkUrl ? "_blank" : undefined}
                rel={currentPromotion.linkUrl ? "noopener noreferrer" : undefined}
                aria-label={currentPromotion.linkUrl ? `Open ${currentPromotion.title}` : currentPromotion.title}
                onTouchStart={handlePromoTouchStart}
                onTouchEnd={handlePromoTouchEnd}
                style={currentPromotion.imageUrl ? { backgroundImage: `url("${currentPromotion.imageUrl}")` } : undefined}
              >
                <div className="kp-mobile-promo-copy kp-promo-glass">
                  <h3>{currentPromotion.title}</h3>
                  <p>{currentPromotion.description}</p>
                </div>
              </a>
            ) : <div className="kp-mobile-promo-art"><p className="kp-promo-empty">Featured promotions will appear here.</p></div>}
          </section>

          {/* ACCOUNT INFORMATION */}
          <section className="kp-account-strip" id="account">
            <div className="kp-account-icon"><UserRound size={20} /></div>
            <div>
              <b>{fullName}</b>
              <span>{user.email}</span>
            </div>
            <span className="kp-account-verified">
              <CheckCircle2 size={15} /> Verified
            </span>
            <button onClick={logout} className="kp-account-logout">
              <LogOut size={16} /> Log out
            </button>
          </section>

          <footer className="kp-footer">
            © {new Date().getFullYear()} KizzPay. All rights reserved.
          </footer>
        </div>
      </section>

      {/* MOBILE SETTINGS PANEL */}
{settingsOpen && (
  <div
    className="kp-settings-overlay"
    onClick={() => setSettingsOpen(false)}
  >
    <section
      className="kp-settings-panel"
      onClick={(event) => event.stopPropagation()}
    >
      <div className="kp-settings-heading">
        <div>
          <span>ACCOUNT</span>
          <h2>Settings</h2>
        </div>

        <button
          onClick={() => setSettingsOpen(false)}
          aria-label="Close settings"
        >
          <X size={22} />
        </button>
      </div>

      <div className="kp-settings-user">
        <span className="kp-avatar">{initials}</span>
        <div>
          <b>{fullName}</b>
          <span>{user.email}</span>
        </div>
      </div>

      <div className="kp-settings-option">
        <span className="kp-settings-option-icon">
          <ShieldCheck size={20} />
        </span>
        <div>
          <b>Account verification</b>
          <span>Your email address is verified</span>
        </div>
        <span className="kp-account-verified">
          <CheckCircle2 size={15} /> Verified
        </span>
      </div>

      <button
        className="kp-settings-option kp-settings-theme"
        onClick={toggleTheme}
      >
        <span className="kp-settings-option-icon">
          {theme === "dark" ? <Sun size={20} /> : <Moon size={20} />}
        </span>
        <div>
          <b>Appearance</b>
          <span>Switch to {theme === "dark" ? "light" : "dark"} mode</span>
        </div>
        <span className="kp-settings-theme-label">
          {theme === "dark" ? "Dark" : "Light"}
        </span>
      </button>

      <button
        className="kp-settings-logout"
        onClick={logout}
      >
        <LogOut size={19} />
        Log out
      </button>
    </section>
  </div>
)}

{/* MOBILE BOTTOM NAVIGATION */}
<nav className="kp-bottom-nav" aria-label="Main navigation">
  <Link
    href="#overview"
    className={activeMobileTab === "home" ? "active" : ""}
    onClick={() => setActiveMobileTab("home")}
    aria-current={activeMobileTab === "home" ? "page" : undefined}
  >
    <LayoutDashboard size={21} strokeWidth={activeMobileTab === "home" ? 2.4 : 2} />
    <span>Home</span>
  </Link>

  <Link
    href="/dashboard/wallet"
    className={activeMobileTab === "wallet" ? "active" : ""}
    onClick={() => setActiveMobileTab("wallet")}
    aria-current={activeMobileTab === "wallet" ? "page" : undefined}
  >
    <Wallet size={21} strokeWidth={activeMobileTab === "wallet" ? 2.4 : 2} />
    <span>Wallet</span>
  </Link>

  <Link
    href="/dashboard/services"
    className="kp-bottom-services"
  >
    <span className="kp-bottom-services-icon"><Grid3X3 size={23} strokeWidth={2.2} /></span>
    <small>Services</small>
  </Link>

  <Link
    href="/dashboard/history"
    className={activeMobileTab === "history" ? "active" : ""}
    onClick={() => setActiveMobileTab("history")}
    aria-current={activeMobileTab === "history" ? "page" : undefined}
  >
    <History size={21} strokeWidth={activeMobileTab === "history" ? 2.4 : 2} />
    <span>History</span>
  </Link>

  <button
    type="button"
    className={activeMobileTab === "settings" ? "active" : ""}
    onClick={() => {
      setActiveMobileTab("settings");
      setSettingsOpen(true);
    }}
    aria-haspopup="dialog"
    aria-expanded={settingsOpen}
  >
    <Settings size={21} strokeWidth={activeMobileTab === "settings" ? 2.4 : 2} />
    <span>Settings</span>
  </button>
</nav>
    </main>
  );
}
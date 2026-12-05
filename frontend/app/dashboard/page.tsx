"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import Image from "next/image";
import {
  signOut,
  sendEmailVerification,
} from "firebase/auth";
import { doc, updateDoc } from "firebase/firestore";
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
  X,
} from "lucide-react";

import { auth, db } from "@/lib/firebase";
import { useAuth } from "@/components/AuthProvider";

const quickServices = [
  { name: "TV", icon: Tv },
  { name: "Airtime", icon: Smartphone },
  { name: "Data", icon: Wifi },
  { name: "Electricity", icon: Zap },
];

const mobileServices = [
  { name: "Airtime", icon: Smartphone },
  { name: "Data", icon: Globe },
  { name: "Electricity", icon: Zap },
  { name: "Cable TV", icon: Tv },
  { name: "Foreign Numbers", icon: Phone },
  { name: "Gift Cards", icon: Gift },
  { name: "Games", icon: Gamepad2 },
  { name: "More Services", icon: Grid3X3 },
];

const promotions = [
  {
    label: "VIRTUAL NUMBERS",
    title: "Stay connected, wherever you are.",
    description:
      "Explore international numbers and keep your digital world within reach.",
    action: "Explore numbers",
    artwork: "numbers",
    image: "/images/bonus-rewards.png",
  },
  {
    label: "GIFT CARDS",
    title: "Your favourite digital gift cards.",
    description:
      "Discover digital gift cards for the things you enjoy.",
    action: "Explore gift cards",
    artwork: "gifts",
    image: "/images/gift-cards.png",
  },
  {
    label: "DATA-ONLY eSIM",
    title: "Travel connected with KizzPay.",
    description:
      "Explore data-only eSIM options for your next journey.",
    action: "Explore eSIM",
    artwork: "esim",
  },
];

export default function DashboardPage() {
  const { user, loading } = useAuth();
  const router = useRouter();

  const [emailVerified, setEmailVerified] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [message, setMessage] = useState("");

  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [themeReady, setThemeReady] = useState(false);
  const [activePromotion, setActivePromotion] = useState(0);
  const [profileOpen, setProfileOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [activeMobileTab, setActiveMobileTab] = useState("home");
  const [activitySearch, setActivitySearch] = useState("");
  const [pageSize, setPageSize] = useState("10");

  useEffect(() => {
    setEmailVerified(!!user?.emailVerified);
  }, [user]);

  useEffect(() => {
  const savedTheme = localStorage.getItem("kizzpay-dashboard-theme");

  if (savedTheme === "light" || savedTheme === "dark") {
    setTheme(savedTheme);
  }

  setThemeReady(true);
}, []);

useEffect(() => {
  if (themeReady) {
    localStorage.setItem("kizzpay-dashboard-theme", theme);
  }
}, [theme, themeReady]);

  useEffect(() => {
    if (!loading && !user) {
      router.replace("/login");
    }
  }, [loading, user, router]);

  useEffect(() => {
    if (!user) return;

    updateDoc(doc(db, "users", user.uid), {
      emailVerified: user.emailVerified,
    }).catch((error) => {
      console.warn("Could not update verification status:", error);
    });
  }, [user]);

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
      setEmailVerified(verified);

      if (verified) {
        try {
          await updateDoc(doc(db, "users", refreshedUser.uid), {
            emailVerified: true,
          });
        } catch (error) {
          console.warn("Firestore verification update failed:", error);
        }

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

  async function logout() {
    try {
      await signOut(auth);
      router.replace("/login");
    } catch (error) {
      console.error("Logout error:", error);
      setMessage("Unable to log out right now. Please try again.");
    }
  }

  function changePromotion(direction: number) {
    setActivePromotion(
      (current) =>
        (current + direction + promotions.length) % promotions.length
    );
  }

  function toggleTheme() {
    setTheme((current) => current === "dark" ? "light" : "dark");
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

  const currentPromotion = promotions[activePromotion];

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

          <div className="kp-nav-heading">CONNECTIVITY</div>

          <Link href="#services" className="kp-side-link">
            <Phone size={19} />
            <span>Virtual Numbers</span>
          </Link>
          <Link href="#services" className="kp-side-link">
            <Globe size={19} />
            <span>Proxies</span>
            <small className="kp-new-tag">NEW</small>
          </Link>
          <Link href="#services" className="kp-side-link">
            <Smartphone size={19} />
            <span>Data-only eSIM</span>
          </Link>

          <div className="kp-nav-heading">MARKETPLACE</div>

          <Link href="#services" className="kp-side-link">
            <Gift size={19} />
            <span>Gift Cards</span>
          </Link>
          <Link href="#services" className="kp-side-link">
            <Users size={19} />
            <span>Accounts</span>
          </Link>

          <div className="kp-nav-heading">EARN</div>

          <Link href="#services" className="kp-side-link">
            <Code2 size={19} />
            <span>Reseller</span>
          </Link>
          <Link href="#services" className="kp-side-link">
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

          {/* DESKTOP WELCOME */}
          <section className="kp-welcome">
            <div>
              <h1>Good day, {fullName}</h1>
              <p>Balances and recent activity.</p>
            </div>

            <button className="kp-fund-button" disabled title="Wallet funding is not connected yet">
              <Wallet size={18} />
              Fund account
            </button>
          </section>

          {/* DESKTOP SUMMARY CARDS */}
          <section className="kp-summary-grid">
            <article className="kp-summary-card">
              <div>
                <span>USD balance</span>
                <div className="kp-summary-icon"><Wallet size={20} /></div>
              </div>
              <strong>—</strong>
              <small>Wallet integration pending</small>
            </article>

            <article className="kp-summary-card">
              <div>
                <span>NGN balance</span>
                <div className="kp-summary-icon"><Wallet size={20} /></div>
              </div>
              <strong>—</strong>
              <small>Wallet integration pending</small>
            </article>

            <article className="kp-summary-card">
              <div>
                <span>Purchased numbers</span>
                <div className="kp-summary-icon"><Phone size={20} /></div>
              </div>
              <strong>—</strong>
              <small>Account data not connected</small>
            </article>

            <article className="kp-summary-card">
              <div>
                <span>Purchased accounts</span>
                <div className="kp-summary-icon"><Users size={20} /></div>
              </div>
              <strong>—</strong>
              <small>Account data not connected</small>
            </article>
          </section>

          {/* MOBILE WALLET CARD */}
          <section className="kp-mobile-wallet" id="wallet">
            <div className="kp-mobile-wallet-copy">
              <span>MY WALLET</span>
              <p>Good day,</p>
              <h2>{firstName}</h2>
              <strong>—</strong>
              <small>Wallet balance unavailable</small>
            </div>

            <div className="kp-wallet-art" aria-hidden="true">
              <div className="kp-wallet-orbit" />
              <Wallet size={75} strokeWidth={1.3} />
            </div>

            <div className="kp-wallet-actions">
              <button disabled title="Wallet funding is not connected yet">
                <Wallet size={18} />
                Fund Wallet
              </button>
              <button disabled title="Withdrawals are not connected yet">
                <ArrowRight size={18} />
                Withdraw
              </button>
            </div>
          </section>

          {/* QUICK ACTIONS + PROMOTIONS */}
          <section className="kp-feature-grid">
            <div className="kp-panel kp-quick-panel">
              <div className="kp-panel-heading">
                <div>
                  <h2>Quick actions</h2>
                  <p>Airtime, data, power, and TV from your wallet.</p>
                </div>
              </div>

              <div className="kp-quick-grid">
                {quickServices.map((service) => {
                  const Icon = service.icon;

                  return (
                    <Link
                      href="#services"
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
              <div className="kp-panel-heading">
                <div>
                  <h2>Promos &amp; offers</h2>
                  <p>Campaigns and bonuses worth catching.</p>
                </div>

                <div className="kp-promo-arrows">
                  <button
                    onClick={() => changePromotion(-1)}
                    aria-label="Previous promotion"
                  >
                    <ChevronLeft size={21} />
                  </button>
                  <button
                    onClick={() => changePromotion(1)}
                    aria-label="Next promotion"
                  >
                    <ChevronRight size={21} />
                  </button>
                </div>
              </div>

              <div className={`kp-promo-art kp-art-${currentPromotion.artwork}`}>
                <div className="kp-promo-copy">
                  <span>{currentPromotion.label}</span>
                  <h3>{currentPromotion.title}</h3>
                  <p>{currentPromotion.description}</p>
                  <Link href="#services">
                    {currentPromotion.action} <ArrowRight size={15} />
                  </Link>
                </div>

                <div className="kp-promo-illustration" aria-hidden="true">
                  {currentPromotion.artwork === "numbers" ? (
                    <div className="kp-phone-art">
                      <Phone size={48} />
                      <span>+1&nbsp; ••• ••• ••••</span>
                    </div>
                  ) : currentPromotion.artwork === "gifts" ? (
                    <Gift size={105} strokeWidth={1.1} />
                  ) : (
                    <div className="kp-esim-art">
                      <Smartphone size={86} strokeWidth={1.1} />
                      <Wifi size={33} />
                    </div>
                  )}
                </div>
              </div>

              <div className="kp-promo-dots">
                {promotions.map((promotion, index) => (
                  <button
                    key={promotion.label}
                    className={index === activePromotion ? "active" : ""}
                    onClick={() => setActivePromotion(index)}
                    aria-label={`Show promotion ${index + 1}`}
                  />
                ))}
              </div>
            </div>
          </section>

          {/* MOBILE QUICK SERVICES */}
          <section className="kp-mobile-services" id="services">
            <div className="kp-mobile-section-heading">
              <h2>Quick Services</h2>
            </div>

            <div className="kp-mobile-service-grid">
              {mobileServices.map((service) => {
                const Icon = service.icon;

                return (
                  <Link
                    href="#services"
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

          {/* MOBILE PROMOTION */}
          <section className="kp-mobile-promo" aria-label="KizzPay featured promotions">
            <div className={`kp-mobile-promo-art kp-mobile-promo-slide-${currentPromotion.artwork}`}>
              {currentPromotion.image && (
                <Image
                  src={currentPromotion.image}
                  alt=""
                  fill
                  sizes="(max-width: 760px) 100vw, 0px"
                  className="kp-mobile-promo-image"
                  priority={activePromotion === 0}
                />
              )}
              <div className="kp-mobile-promo-topline">
                <span className="kp-mobile-promo-kicker">KIZZPAY EXCLUSIVE</span>
                <span className="kp-mobile-promo-featured"><Sparkles size={11} /> FEATURED</span>
              </div>
              <div className="kp-mobile-promo-copy">
                <span className="kp-mobile-promo-category">{currentPromotion.label}</span>
                <h3>{currentPromotion.title}</h3>
                <p>{currentPromotion.description}</p>
                <Link href="#services">
                  {currentPromotion.action}
                  <span><ArrowRight size={15} /></span>
                </Link>
              </div>
              <span className="kp-mobile-promo-index">{String(activePromotion + 1).padStart(2, "0")}</span>
            </div>

            <div className="kp-mobile-promo-controls">
              <div className="kp-mobile-promo-progress" aria-hidden="true">
                <span style={{ width: `${((activePromotion + 1) / promotions.length) * 100}%` }} />
              </div>
              <span className="kp-mobile-promo-count">
                <b>{String(activePromotion + 1).padStart(2, "0")}</b> / {String(promotions.length).padStart(2, "0")}
              </span>
              <div className="kp-mobile-promo-arrows">
                <button onClick={() => changePromotion(-1)} aria-label="Previous promotion">
                  <ChevronLeft size={17} />
                </button>
                <button onClick={() => changePromotion(1)} aria-label="Next promotion">
                  <ChevronRight size={17} />
                </button>
              </div>
            </div>
          </section>

          {/* RECENT ACTIVITY */}
          <section className="kp-panel kp-activity-panel" id="activity">
            <div className="kp-activity-heading">
              <div>
                <h2 className="kp-desktop-activity-title">Recent activity</h2>
<h2 className="kp-mobile-activity-title">Recent Transactions</h2>
<p className="kp-desktop-activity-description">
  Wallet credits and debits from your account.
</p>
              </div>

              <div className="kp-activity-tools">
                <label className="kp-activity-search">
                  <Search size={17} />
                  <input
                    type="search"
                    placeholder="Search activity"
                    value={activitySearch}
                    onChange={(event) => setActivitySearch(event.target.value)}
                  />
                  {activitySearch && (
                    <button
                      onClick={() => setActivitySearch("")}
                      aria-label="Clear search"
                    >
                      <X size={14} />
                    </button>
                  )}
                </label>

                <select
                  value={pageSize}
                  onChange={(event) => setPageSize(event.target.value)}
                  aria-label="Rows per page"
                >
                  <option value="10">10 / page</option>
                  <option value="20">20 / page</option>
                  <option value="50">50 / page</option>
                </select>
              </div>
            </div>

            <div className="kp-activity-table-wrap">
              <table className="kp-activity-table">
                <thead>
                  <tr>
                    <th>DATE</th>
                    <th>TYPE</th>
                    <th>AMOUNT</th>
                    <th>TITLE</th>
                    <th>STATUS</th>
                    <th>REFERENCE</th>
                  </tr>
                </thead>
              </table>

              <div className="kp-empty-activity">
                <span><History size={24} /></span>
                <b>
  {activitySearch
    ? "No matching activity"
    : "No transactions yet"}
</b>
                <p>
                  {activitySearch
                    ? "Try another search term."
                    : "Fund your wallet or use a service and your activity will appear here."}
                </p>
              </div>
            </div>

            <div className="kp-table-footer">
              <span>Showing 0 of 0 activities</span>
              <div>
                <button disabled aria-label="Previous page"><ChevronLeft size={17} /></button>
                <span>1</span>
                <button disabled aria-label="Next page"><ChevronRight size={17} /></button>
              </div>
            </div>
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
    href="#wallet"
    className={activeMobileTab === "wallet" ? "active" : ""}
    onClick={() => setActiveMobileTab("wallet")}
    aria-current={activeMobileTab === "wallet" ? "page" : undefined}
  >
    <Wallet size={21} strokeWidth={activeMobileTab === "wallet" ? 2.4 : 2} />
    <span>Wallet</span>
  </Link>

  <Link
    href="#services"
    className={`kp-bottom-services ${activeMobileTab === "services" ? "active" : ""}`}
    onClick={() => setActiveMobileTab("services")}
    aria-current={activeMobileTab === "services" ? "page" : undefined}
  >
    <span className="kp-bottom-services-icon"><Grid3X3 size={23} strokeWidth={2.2} /></span>
    <small>Services</small>
  </Link>

  <Link
    href="#activity"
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
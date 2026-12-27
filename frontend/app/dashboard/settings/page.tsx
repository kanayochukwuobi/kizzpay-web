"use client";

import AppLoading from "@/components/AppLoading";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import Image from "next/image";
import { useRouter } from "next/navigation";
import {
  sendPasswordResetEmail,
  signOut,
  updateProfile,
} from "firebase/auth";
import {
  ArrowLeft, ArrowRight, CheckCircle2, ChevronRight, CircleHelp,
  CreditCard, Copy, Fingerprint, Gift, Grid3X3, History,
  LayoutDashboard, LockKeyhole, LogOut, Mail, MessageSquareText,
  Monitor, Moon, Settings, ShieldCheck, Sun, UserRound, Wallet, X,
} from "lucide-react";
import { auth } from "@/lib/firebase";
import { useAuth } from "@/components/AuthProvider";
import { recordSessionAuditEvent } from "@/lib/sessionAudit";
import { useKizzPayTheme, type ThemePreference } from "@/lib/useKizzPayTheme";

type SettingsView = "main" | "profile" | "login" | "payment" | "referrals" | "theme" | "feedback";
type CustomerProfile = {
  fullName: string;
  phone: string;
  email: string;
  emailVerified: boolean;
  createdAt: string | null;
  kycStatus: "verified" | "not_verified";
  accountId: string;
};
type ReferralInfo = {
  code: string;
  status: "inactive";
  referralCount: number;
  earnedMinor: number;
  currency: "NGN";
  rewardsActive: boolean;
};

const API_BASE = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";

function formatMemberDate(value: string | null) {
  if (!value) return "Not available";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Not available"
    : new Intl.DateTimeFormat("en-NG", { month: "long", year: "numeric" }).format(date);
}

function money(amountMinor: number, currency = "NGN") {
  return new Intl.NumberFormat("en-NG", {
    style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 2,
  }).format(amountMinor / 100);
}

function SettingsCard({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <section className={`kp-settings-card ${className}`}>{children}</section>;
}

function SettingsRow({
  icon, title, description, onClick, trailing, danger = false,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  onClick?: () => void;
  trailing?: ReactNode;
  danger?: boolean;
}) {
  const content = <>
    <span className={danger ? "kp-settings-row-icon danger" : "kp-settings-row-icon"}>{icon}</span>
    <span className="kp-settings-row-copy"><b>{title}</b><small>{description}</small></span>
    <span className="kp-settings-row-trailing">{trailing || <ChevronRight size={18} />}</span>
  </>;
  return onClick
    ? <button type="button" className={danger ? "kp-settings-row danger" : "kp-settings-row"} onClick={onClick}>{content}</button>
    : <div className="kp-settings-row">{content}</div>;
}

export default function CustomerSettingsPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const { theme, preference, setPreference } = useKizzPayTheme();
  const [view, setView] = useState<SettingsView>("main");
  const [profile, setProfile] = useState<CustomerProfile | null>(null);
  const [draftName, setDraftName] = useState("");
  const [draftPhone, setDraftPhone] = useState("");
  const [profileLoading, setProfileLoading] = useState(true);
  const [pinAvailable, setPinAvailable] = useState(false);
  const [pinIsSet, setPinIsSet] = useState(false);
  const [pinLoading, setPinLoading] = useState(false);
  const [currentPin, setCurrentPin] = useState("");
  const [newPin, setNewPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [referral, setReferral] = useState<ReferralInfo | null>(null);
  const [referralLoading, setReferralLoading] = useState(false);
  const [feedbackCategory, setFeedbackCategory] = useState<"suggestion" | "bug" | "other">("suggestion");
  const [feedbackMessage, setFeedbackMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [messageKind, setMessageKind] = useState<"success" | "error" | "info">("info");

  useEffect(() => {
    if (!loading && !user) router.replace("/login");
  }, [loading, user, router]);

  async function getToken() {
    if (!user) throw new Error("Please sign in again.");
    return user.getIdToken();
  }

  async function loadProfile() {
    if (!user) return;
    setProfileLoading(true);
    try {
      const token = await getToken();
      const response = await fetch(API_BASE + "/api/profile", {
        headers: { Authorization: "Bearer " + token }, cache: "no-store",
      });
      const result = await response.json();
      if (!response.ok || !result.profile) throw new Error(result.error || "Your profile could not be loaded.");
      const next = result.profile as CustomerProfile;
      setProfile(next);
      setDraftName(next.fullName || "");
      setDraftPhone(next.phone || "");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Your profile could not be loaded.");
      setMessageKind("error");
    } finally {
      setProfileLoading(false);
    }
  }

  useEffect(() => {
    if (user) void loadProfile();
  }, [user]);

  useEffect(() => {
    if (view !== "payment" || !user) return;
    let cancelled = false;
    async function loadPinStatus() {
      setPinLoading(true);
      try {
        const token = await getToken();
        const response = await fetch(API_BASE + "/api/security/transaction-pin/status", {
          headers: { Authorization: "Bearer " + token }, cache: "no-store",
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "Transaction PIN status is unavailable.");
        if (!cancelled) {
          setPinAvailable(result.available === true);
          setPinIsSet(result.isSet === true);
        }
      } catch (error) {
        if (!cancelled) {
          setPinAvailable(false);
          setMessage(error instanceof Error ? error.message : "Transaction PIN status is unavailable.");
          setMessageKind("error");
        }
      } finally {
        if (!cancelled) setPinLoading(false);
      }
    }
    void loadPinStatus();
    return () => { cancelled = true; };
  }, [view, user]);

  useEffect(() => {
    if (view !== "referrals" || !user) return;
    let cancelled = false;
    async function loadReferral() {
      setReferralLoading(true);
      try {
        const token = await getToken();
        const response = await fetch(API_BASE + "/api/referrals/me", {
          method: "POST",
          headers: { Authorization: "Bearer " + token }, cache: "no-store",
        });
        const result = await response.json();
        if (!response.ok || !result.referral) throw new Error(result.error || "Referral details are unavailable.");
        if (!cancelled) setReferral(result.referral as ReferralInfo);
      } catch (error) {
        if (!cancelled) {
          setMessage(error instanceof Error ? error.message : "Referral details are unavailable.");
          setMessageKind("error");
        }
      } finally {
        if (!cancelled) setReferralLoading(false);
      }
    }
    void loadReferral();
    return () => { cancelled = true; };
  }, [view, user]);

  function openView(next: SettingsView) {
    setMessage("");
    setMessageKind("info");
    setView(next);
  }

  function notify(text: string, kind: "success" | "error" | "info" = "info") {
    setMessage(text);
    setMessageKind(kind);
  }

  async function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!user || busy) return;
    setBusy(true);
    notify("");
    try {
      const token = await getToken();
      const response = await fetch(API_BASE + "/api/profile", {
        method: "PATCH",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({ fullName: draftName, phone: draftPhone }),
        cache: "no-store",
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Your profile could not be saved.");
      if (auth.currentUser && result.profile?.fullName) {
        try { await updateProfile(auth.currentUser, { displayName: result.profile.fullName }); }
        catch { /* The server profile is authoritative; display-name sync is best effort. */ }
      }
      setProfile((current) => current ? { ...current, ...result.profile } : current);
      setDraftName(result.profile.fullName);
      setDraftPhone(result.profile.phone);
      notify("Your profile details have been saved.", "success");
    } catch (error) {
      notify(error instanceof Error ? error.message : "Your profile could not be saved.", "error");
    } finally {
      setBusy(false);
    }
  }

  async function sendPasswordReset() {
    if (!user?.email || busy) return;
    setBusy(true);
    try {
      await sendPasswordResetEmail(auth, user.email);
      notify("Password reset instructions have been sent to your email address.", "success");
    } catch (error) {
      notify(error instanceof Error ? error.message : "A password reset email could not be sent.", "error");
    } finally {
      setBusy(false);
    }
  }

  async function saveTransactionPin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!user || busy) return;
    if (!/^\d{4}$/.test(newPin) || !/^\d{4}$/.test(confirmPin)
      || (pinIsSet && !/^\d{4}$/.test(currentPin))) {
      notify("Enter a four-digit PIN in each required field.", "error");
      return;
    }
    setBusy(true);
    try {
      const token = await getToken();
      const response = await fetch(API_BASE + "/api/security/transaction-pin", {
        method: pinIsSet ? "PUT" : "POST",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify(pinIsSet
          ? { currentPin, newPin, confirmPin }
          : { pin: newPin, confirmPin }),
        cache: "no-store",
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Your transaction PIN could not be saved.");
      setPinIsSet(true);
      setCurrentPin("");
      setNewPin("");
      setConfirmPin("");
      notify(pinIsSet ? "Your transaction PIN has been changed." : "Your transaction PIN has been set.", "success");
    } catch (error) {
      notify(error instanceof Error ? error.message : "Your transaction PIN could not be saved.", "error");
    } finally {
      setBusy(false);
    }
  }

  async function copyValue(value: string, label: string) {
    try {
      await navigator.clipboard.writeText(value);
      notify(label + " copied.", "success");
    } catch {
      notify("Copy is not available in this browser. Please select the text manually.", "error");
    }
  }

  async function submitFeedback(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!user || busy) return;
    setBusy(true);
    try {
      const token = await getToken();
      const response = await fetch(API_BASE + "/api/customer-feedback", {
        method: "POST",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({ category: feedbackCategory, message: feedbackMessage }),
        cache: "no-store",
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Your feedback could not be submitted.");
      setFeedbackMessage("");
      notify("Thank you. Your feedback has been received.", "success");
    } catch (error) {
      notify(error instanceof Error ? error.message : "Your feedback could not be submitted.", "error");
    } finally {
      setBusy(false);
    }
  }

  async function logout() {
    try {
      if (auth.currentUser) await recordSessionAuditEvent(auth.currentUser, "logout_initiated");
      await signOut(auth);
      router.replace("/login");
    } catch {
      notify("Unable to sign out right now. Please try again.", "error");
    }
  }

  if (loading || !user) return <AppLoading message="Loading your settings..." />;

  const memberDate = formatMemberDate(profile?.createdAt || null);
  const titleForView: Record<SettingsView, string> = {
    main: "Settings", profile: "My Profile", login: "Login Settings",
    payment: "Bills / Payment Settings", referrals: "Refer & Earn",
    theme: "Theme", feedback: "Suggestion / Feedback",
  };

  return (
    <main className="kp-dashboard kp-settings-screen" data-theme={theme}>
      <aside className="kp-sidebar">
        <Link href="/" className="kp-brand">
          <Image src="/images/kizzpay-logo.png" alt="KizzPay" width={38} height={38} />
          <span>KizzPay</span>
        </Link>
        <nav className="kp-side-nav">
          <Link href="/dashboard" className="kp-side-link"><LayoutDashboard size={19}/><span>Dashboard</span></Link>
          <Link href="/dashboard/services" className="kp-side-link"><Grid3X3 size={19}/><span>All Services</span></Link>
          <div className="kp-nav-heading">ACCOUNT</div>
          <Link href="/dashboard/settings" className="kp-side-link active"><UserRound size={19}/><span>Settings</span></Link>
          <Link href="/dashboard/history" className="kp-side-link"><History size={19}/><span>Transactions</span></Link>
        </nav>
        <div className="kp-sidebar-bottom">
          <button className="kp-theme-switch" type="button" onClick={() => setPreference(theme === "dark" ? "light" : "dark")}>
            {theme === "dark" ? <Sun size={19}/> : <Moon size={19}/>}
            <span>{theme === "dark" ? "Light mode" : "Dark mode"}</span>
          </button>
        </div>
      </aside>

      <section className="kp-main">
        <header className="kp-topbar kp-settings-topbar">
          <div className="kp-mobile-brand">
            <Image src="/images/kizzpay-logo.png" alt="KizzPay" width={34} height={34}/>
            <div><b>KizzPay</b><span>Account settings</span></div>
          </div>
          <div className="kp-desktop-brand">Account Settings</div>
          <div className="kp-topbar-actions">
            <Link href="/dashboard" className="kp-settings-back-dashboard"><ArrowLeft size={17}/> Dashboard</Link>
            <span className="kp-avatar">{(profile?.fullName || user.displayName || user.email || "K").trim().charAt(0).toUpperCase()}</span>
          </div>
        </header>

        <div className="kp-content kp-settings-content">
          <div className="kp-settings-page-heading">
            <div>
              <span className="kp-settings-eyebrow">ACCOUNT CENTRE</span>
              <h1>{titleForView[view]}</h1>
              <p>{view === "main" ? "Manage your profile, security and preferences." : "Manage your KizzPay account securely."}</p>
            </div>
            {view !== "main" && <button type="button" className="kp-settings-back-button" onClick={() => openView("main")}><ArrowLeft size={17}/> Back to Settings</button>}
          </div>

          {message && <div role="status" aria-live="polite" className={"kp-settings-notice " + messageKind}>{message}</div>}

          {view === "main" && <>
            <div className="kp-settings-account-card">
              <span className="kp-avatar kp-settings-large-avatar">{(profile?.fullName || user.displayName || user.email || "K").trim().charAt(0).toUpperCase()}</span>
              <div className="kp-settings-account-copy">
                <b>{profile?.fullName || user.displayName || "KizzPay customer"}</b>
                <span>{user.email}</span>
                <small className={profile?.emailVerified ? "verified" : "unverified"}>
                  <CheckCircle2 size={13}/> {profile?.emailVerified ? "Email verified" : "Email not verified"}
                </small>
              </div>
              <span className="kp-settings-account-label">CUSTOMER ACCOUNT</span>
            </div>
            <SettingsCard className="kp-settings-list">
              <SettingsRow icon={<UserRound size={20}/>} title="My Profile" description="Update your personal details and view account information" onClick={() => openView("profile")}/>
              <SettingsRow icon={<LockKeyhole size={20}/>} title="Login Settings" description="KYC status, password reset and login security" onClick={() => openView("login")}/>
              <SettingsRow icon={<CreditCard size={20}/>} title="Bills / Payment Settings" description="Manage your transaction PIN and payment confirmation" onClick={() => openView("payment")}/>
              <SettingsRow icon={<Gift size={20}/>} title="Refer & Earn" description="Your referral code and reward information" onClick={() => openView("referrals")}/>
              <SettingsRow icon={<Monitor size={20}/>} title="Theme" description={preference === "system" ? "System default" : preference === "dark" ? "Dark mode" : "Light mode"} onClick={() => openView("theme")}/>
              <SettingsRow icon={<MessageSquareText size={20}/>} title="Suggestion / Feedback" description="Share an idea or report a problem" onClick={() => openView("feedback")}/>
              <SettingsRow icon={<LogOut size={20}/>} title="Sign Out" description="Sign out of your KizzPay account on this device" onClick={logout} danger/>
            </SettingsCard>
          </>}

          {view === "profile" && <SettingsCard className="kp-settings-detail-card">
            <div className="kp-settings-detail-user">
              <span className="kp-avatar kp-settings-large-avatar">{(profile?.fullName || "K").trim().charAt(0).toUpperCase()}</span>
              <div><b>{profile?.fullName || "Your profile"}</b><span>{profile?.email || user.email}</span></div>
            </div>
            {profileLoading ? <div className="kp-settings-empty">Loading your profile…</div> : <>
              <form className="kp-settings-form" onSubmit={saveProfile}>
                <label htmlFor="settings-fullname">Full name</label>
                <input id="settings-fullname" value={draftName} onChange={(event) => setDraftName(event.target.value)} autoComplete="name" minLength={2} maxLength={80} required/>
                <label htmlFor="settings-phone">Phone number</label>
                <input id="settings-phone" type="tel" inputMode="numeric" value={draftPhone} onChange={(event) => setDraftPhone(event.target.value.replace(/[^0-9\s()-]/g, ""))} autoComplete="tel-national" maxLength={14} required/>
                <p className="kp-settings-help">Use the Nigerian phone number registered to your account.</p>
                <button className="kp-settings-primary" type="submit" disabled={busy}>{busy ? "Saving…" : "Save Changes"}</button>
              </form>
              <div className="kp-settings-section-title">Account Details</div>
              <div className="kp-settings-info-row"><span>Member since</span><b>{memberDate}</b></div>
              <div className="kp-settings-info-row"><span>Email verification</span><b className={profile?.emailVerified ? "kp-status-ok" : "kp-status-pending"}>{profile?.emailVerified ? "Verified" : "Not verified"}</b></div>
              <div className="kp-settings-info-row">
                <span>Account ID</span>
                <button type="button" className="kp-settings-copy-value" onClick={() => void copyValue(profile?.accountId || user.uid, "Account ID")}>
                  {(profile?.accountId || user.uid).slice(0, 7)}…{(profile?.accountId || user.uid).slice(-5)} <Copy size={14}/>
                </button>
              </div>
            </>}
          </SettingsCard>}

          {view === "login" && <SettingsCard className="kp-settings-detail-card">
            <div className="kp-settings-subheading"><ShieldCheck size={20}/><div><b>Account Verification</b><small>Your current account verification status.</small></div></div>
            <div className="kp-settings-info-row"><span>KYC Verification</span><b className={profile?.kycStatus === "verified" ? "kp-status-ok" : "kp-status-pending"}>{profile?.kycStatus === "verified" ? "Verified" : "Not verified yet"}</b></div>
            <p className="kp-settings-help">Your identity verification status is shown here. Verification document submission is not enabled in this settings screen.</p>
            <div className="kp-settings-separator"/>
            <div className="kp-settings-subheading"><Fingerprint size={20}/><div><b>Fingerprint Login</b><small>Use a device passkey for quicker sign-in.</small></div><span className="kp-settings-pill muted">Not configured</span></div>
            <p className="kp-settings-help">Secure device passkey registration has not been connected yet. This option will remain unavailable until the full passkey challenge and verification flow is implemented.</p>
            <div className="kp-settings-separator"/>
            <div className="kp-settings-subheading"><Mail size={20}/><div><b>Change Password</b><small>We’ll email you a secure password reset link.</small></div></div>
            <button type="button" className="kp-settings-primary secondary" onClick={sendPasswordReset} disabled={busy}>{busy ? "Sending…" : "Send Password Reset Email"}</button>
          </SettingsCard>}

          {view === "payment" && <SettingsCard className="kp-settings-detail-card">
            <div className="kp-settings-subheading"><LockKeyhole size={20}/><div><b>Transaction PIN</b><small>Protect withdrawals and other sensitive wallet actions.</small></div><span className={pinIsSet ? "kp-settings-pill success" : "kp-settings-pill muted"}>{pinLoading ? "Checking…" : pinIsSet ? "PIN is set" : "Not set"}</span></div>
            {!pinAvailable ? <p className="kp-settings-help">Transaction PIN security is not currently available. Please contact support.</p> : <form className="kp-settings-form" onSubmit={saveTransactionPin}>
              {pinIsSet && <><label htmlFor="settings-current-pin">Current PIN</label><input id="settings-current-pin" type="password" inputMode="numeric" autoComplete="off" maxLength={4} pattern="[0-9]{4}" value={currentPin} onChange={(event) => setCurrentPin(event.target.value.replace(/\D/g, "").slice(0, 4))} required/></>}
              <label htmlFor="settings-new-pin">{pinIsSet ? "New PIN" : "Create a four-digit PIN"}</label>
              <input id="settings-new-pin" type="password" inputMode="numeric" autoComplete="new-password" maxLength={4} pattern="[0-9]{4}" value={newPin} onChange={(event) => setNewPin(event.target.value.replace(/\D/g, "").slice(0, 4))} required/>
              <label htmlFor="settings-confirm-pin">Confirm PIN</label>
              <input id="settings-confirm-pin" type="password" inputMode="numeric" autoComplete="new-password" maxLength={4} pattern="[0-9]{4}" value={confirmPin} onChange={(event) => setConfirmPin(event.target.value.replace(/\D/g, "").slice(0, 4))} required/>
              <p className="kp-settings-help">Your PIN is stored as a salted verifier on the server. It is never saved in your browser.</p>
              <button type="submit" className="kp-settings-primary" disabled={busy || pinLoading}>{busy ? "Saving…" : pinIsSet ? "Change PIN" : "Set Transaction PIN"}</button>
            </form>}
            <div className="kp-settings-separator"/>
            <div className="kp-settings-subheading"><Fingerprint size={20}/><div><b>Fingerprint Payment Confirmation</b><small>Confirm sensitive payments using your device.</small></div><span className="kp-settings-pill muted">Not available</span></div>
            <p className="kp-settings-help">Device biometric confirmation is not configured. Payments continue to use the existing transaction PIN and server-side checks.</p>
          </SettingsCard>}

          {view === "referrals" && <SettingsCard className="kp-settings-detail-card">
            {referralLoading ? <div className="kp-settings-empty">Loading your referral details…</div> : referral ? <>
              <div className="kp-settings-referral-card">
                <span>YOUR REFERRAL CODE</span>
                <b>{referral.code}</b>
                <button type="button" onClick={() => void copyValue(referral.code, "Referral code")}><Copy size={15}/> Copy Code</button>
              </div>
              <div className="kp-settings-referral-stats">
                <div><small>Referrals</small><b>{referral.referralCount}</b></div>
                <div><small>Earned</small><b>{money(referral.earnedMinor, referral.currency)}</b></div>
              </div>
              <div className="kp-settings-inactive-note"><Gift size={18}/><p><b>Referral rewards are not active yet.</b><span>Your code and statistics will start working when the KizzPay rewards programme goes live.</span></p></div>
            </> : <div className="kp-settings-empty">Referral details are unavailable.</div>}
          </SettingsCard>}

          {view === "theme" && <SettingsCard className="kp-settings-detail-card">
            <div className="kp-settings-section-title">Choose Your Appearance</div>
            {([
              ["light", "Light", "Use the standard light appearance", <Sun size={20}/>],
              ["dark", "Dark", "Use KizzPay’s dark appearance", <Moon size={20}/>],
              ["system", "System Default", "Follow your device appearance", <Monitor size={20}/>],
            ] as [ThemePreference, string, string, ReactNode][]).map(([value, label, description, icon]) =>
              <button type="button" key={value} className={preference === value ? "kp-settings-theme-choice selected" : "kp-settings-theme-choice"} onClick={() => setPreference(value)}>
                <span className="kp-settings-row-icon">{icon}</span><span><b>{label}</b><small>{description}</small></span>{preference === value && <CheckCircle2 size={19}/>}
              </button>
            )}
          </SettingsCard>}

          {view === "feedback" && <SettingsCard className="kp-settings-detail-card">
            <div className="kp-settings-subheading"><MessageSquareText size={20}/><div><b>Help improve KizzPay</b><small>Share a suggestion or tell us about a problem.</small></div></div>
            <form className="kp-settings-form" onSubmit={submitFeedback}>
              <label htmlFor="feedback-category">Feedback type</label>
              <select id="feedback-category" value={feedbackCategory} onChange={(event) => setFeedbackCategory(event.target.value as "suggestion" | "bug" | "other")}>
                <option value="suggestion">Suggestion</option><option value="bug">Report a problem</option><option value="other">Other</option>
              </select>
              <label htmlFor="feedback-message">Your message</label>
              <textarea id="feedback-message" minLength={10} maxLength={1500} rows={6} value={feedbackMessage} onChange={(event) => setFeedbackMessage(event.target.value)} placeholder="Tell us what you think…" required/>
              <div className="kp-settings-character-count">{feedbackMessage.length}/1500</div>
              <button type="submit" className="kp-settings-primary" disabled={busy || feedbackMessage.trim().length < 10}>{busy ? "Submitting…" : "Submit Feedback"}</button>
            </form>
          </SettingsCard>}
        </div>
      </section>

      <nav className="kp-bottom-nav" aria-label="Main navigation">
        <Link href="/dashboard"><LayoutDashboard size={21}/><span>Home</span></Link>
        <Link href="/dashboard/wallet"><Wallet size={21}/><span>Wallet</span></Link>
        <Link href="/dashboard/services" className="kp-bottom-services"><span className="kp-bottom-services-icon"><Grid3X3 size={21}/></span><small>Services</small></Link>
        <Link href="/dashboard/history"><History size={21}/><span>History</span></Link>
        <Link href="/dashboard/settings" className="active" aria-current="page"><Settings size={21}/><span>Settings</span></Link>
      </nav>
    </main>
  );
}

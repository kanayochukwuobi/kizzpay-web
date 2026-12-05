
"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import Image from "next/image";
import { signOut, sendEmailVerification } from "firebase/auth";
import { doc, updateDoc } from "firebase/firestore";
import {
  ArrowRight,
  CheckCircle2,
  LogOut,
  MailCheck,
  ShieldCheck,
} from "lucide-react";

import { auth, db } from "@/lib/firebase";
import { useAuth } from "@/components/AuthProvider";

export default function VerifyEmailPage() {
  const { user, loading } = useAuth();
  const router = useRouter();

  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [message, setMessage] = useState("");
  const [emailVerified, setEmailVerified] = useState(false);

  // Keep the local verification status synchronized with Firebase.
  useEffect(() => {
    if (user?.emailVerified) {
      setEmailVerified(true);
    } else {
      setEmailVerified(false);
    }
  }, [user]);

  // Redirect users who are not signed in.
  useEffect(() => {
    if (!loading && !user) {
      router.replace("/login");
    }
  }, [loading, user, router]);

  // Automatically redirect verified users to their dashboard.
  useEffect(() => {
    if (!emailVerified || !user) return;

    const timeout = setTimeout(() => {
      router.replace("/dashboard");
    }, 1000);

    return () => clearTimeout(timeout);
  }, [emailVerified, user, router]);

  // Keep the Firestore verification status synchronized.
  useEffect(() => {
    if (!user) return;

    updateDoc(doc(db, "users", user.uid), {
      emailVerified: user.emailVerified,
    }).catch((error) => {
      console.warn("Could not update verification status:", error);
    });
  }, [user]);

  // Resend the verification email.
  async function resend() {
    if (!user || busy) return;

    setBusy(true);
    setMessage("");

    try {
      await sendEmailVerification(user);

      setMessage(
        "A new verification email has been sent. Please check your inbox."
      );
    } catch (error) {
      console.error("Verification email error:", error);

      setMessage(
        "We couldn't send the email right now. Check your internet connection and try again."
      );
    } finally {
      setBusy(false);
    }
  }

  // Refresh Firebase authentication and check verification status.
  async function refresh() {
    if (!user || refreshing) return;

    setRefreshing(true);
    setMessage("");

    try {
      await user.reload();

      const refreshedUser = auth.currentUser;

      if (!refreshedUser) {
        setMessage(
          "Your session could not be refreshed. Please log in again."
        );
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
          console.warn(
            "Firestore verification update failed:",
            error
          );
        }

        setMessage(
          "Your email has been successfully verified. Opening your dashboard..."
        );
      } else {
        setMessage(
          "Your email is not verified yet. Open the verification link in your inbox, then try again."
        );
      }
    } catch (error) {
      console.error("Verification refresh error:", error);

      setMessage(
        "Unable to contact Firebase right now. Check your internet connection and try again."
      );
    } finally {
      setRefreshing(false);
    }
  }

  // Log out of the account.
  async function logout() {
    try {
      await signOut(auth);
      router.replace("/login");
    } catch (error) {
      console.error("Logout error:", error);

      setMessage("Unable to log out right now. Please try again.");
    }
  }

  // Loading state.
  if (loading || !user) {
    return (
      <main className="dashboard-loading">
        Loading your KizzPay account...
      </main>
    );
  }

  // Verified state.
  if (emailVerified) {
    return (
      <main className="dashboard-loading">
        <div>
          <CheckCircle2 size={30} />
          <p>Email verified. Opening your dashboard...</p>
        </div>
      </main>
    );
  }

  // Email verification page.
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

          <b>
            Kizz<span>Pay</span>
          </b>
        </Link>

        <button
          onClick={logout}
          className="dashboard-logout"
        >
          <LogOut size={16} />
          Log out
        </button>
      </header>

      <section className="dashboard-content">
        <div className="dashboard-welcome">
          <span className="auth-step">
            YOUR KIZZPAY ACCOUNT
          </span>

          <h1>
            Welcome
            {user.displayName
              ? `, ${user.displayName.split(" ")[0]}`
              : ""}
            .
          </h1>

          <p>
            Your KizzPay account is ready. We're bringing your
            digital essentials together in one place.
          </p>
        </div>

        <div className="verify-card">
          <div className="verify-icon">
            <MailCheck />
          </div>

          <div>
            <h2>Verify your email address</h2>

            <p>
              We sent a verification link to{" "}
              <b>{user.email}</b>. Verify your email to complete
              your account setup.
            </p>

            <div className="verify-actions">
              <button
                onClick={resend}
                disabled={busy || refreshing}
              >
                {busy
                  ? "Sending..."
                  : "Resend verification email"}
              </button>

              <button
                className="verify-refresh"
                onClick={refresh}
                disabled={refreshing || busy}
              >
                {refreshing
                  ? "Checking..."
                  : "I've verified my email"}
              </button>
            </div>

            {message && (
              <small
                className="verify-message"
                role="status"
                aria-live="polite"
              >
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
            <b>{user.displayName || "Not provided"}</b>
          </div>

          <div className="account-row">
            <span>Email address</span>
            <b>{user.email}</b>
          </div>

          <div className="account-row">
            <span>Email status</span>
            <b className="status-pending">
              Pending verification
            </b>
          </div>

          <div className="account-row">
            <span>Account type</span>
            <b>Customer</b>
          </div>
        </div>

        <Link href="/" className="back-home">
          Explore KizzPay
          <ArrowRight size={16} />
        </Link>
      </section>
    </main>
  );
}

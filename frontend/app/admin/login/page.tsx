"use client";


import AppLoading from "@/components/AppLoading";
import { useEffect, useState, type FormEvent } from "react";
import { signInWithEmailAndPassword, signOut } from "firebase/auth";
import { doc, getDoc } from "firebase/firestore";
import { useRouter } from "next/navigation";
import { Eye, EyeOff, LockKeyhole, ShieldCheck } from "lucide-react";
import { auth, db } from "@/lib/firebase";
import { useAuth } from "@/components/AuthProvider";
import { recordSessionAuditEvent } from "@/lib/sessionAudit";

export default function AdminLoginPage() {
  const router = useRouter();
  const { user, loading } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    async function checkExistingSession() {
      if (loading || !user) return;
      try {
        const profile = await getDoc(doc(db, "users", user.uid));
        await user.reload();
        if (!cancelled && profile.exists() && profile.data().role === "admin" && user.emailVerified) router.replace("/admin");
      } catch (err) {
        console.error("Could not verify admin session:", err);
      }
    }
    checkExistingSession();
    return () => { cancelled = true; };
  }, [loading, user, router]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setSubmitting(true);
    try {
      const credential = await signInWithEmailAndPassword(auth, email.trim(), password);
      await credential.user.reload();
      const profile = await getDoc(doc(db, "users", credential.user.uid));
      if (!profile.exists() || profile.data().role !== "admin" || !credential.user.emailVerified) {
        await signOut(auth);
        setError("This account does not have administrator access.");
        return;
      }
      await credential.user.getIdToken(true);
      await recordSessionAuditEvent(credential.user, "login_succeeded");
      router.replace("/admin");
    } catch (err) {
      console.error("Admin sign-in failed:", err);
      setError("Unable to sign in. Check your email and password, then try again.");
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) return <AppLoading message="Checking administrator session..." />;

  return (
    <main className="kp-portal-login">
      <section className="kp-portal-login-card">
        <div className="kp-portal-login-brand">
          <span className="kp-portal-brand-mark"><ShieldCheck size={25} /></span>
          <span>KizzPay <b>ADMIN</b></span>
        </div>
        <div className="kp-portal-login-intro">
          <span className="kp-portal-kicker">SECURE ADMINISTRATION</span>
          <h1>Welcome back.</h1>
          <p>Sign in to manage the KizzPay platform.</p>
        </div>
        <form onSubmit={handleSubmit} className="kp-portal-login-form">
          <label>Email address<input type="email" autoComplete="username" required value={email} onChange={(event) => setEmail(event.target.value)} placeholder="admin@yourdomain.com" /></label>
          <label>Password
            <span className="kp-portal-password-wrap">
              <input type={showPassword ? "text" : "password"} autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Enter your password" />
              <button type="button" onClick={() => setShowPassword((value) => !value)} aria-label={showPassword ? "Hide password" : "Show password"}>{showPassword ? <EyeOff size={18} /> : <Eye size={18} />}</button>
            </span>
          </label>
          {error && <p className="kp-portal-error" role="alert">{error}</p>}
          <button className="kp-portal-login-submit" type="submit" disabled={submitting}>
            <LockKeyhole size={17} /> {submitting ? "Verifying access..." : "Sign in to Admin"}
          </button>
        </form>
        <p className="kp-portal-login-foot"><ShieldCheck size={14} /> Protected by KizzPay administrator permissions</p>
      </section>
    </main>
  );
}

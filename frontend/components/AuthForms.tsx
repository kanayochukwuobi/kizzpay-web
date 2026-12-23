
"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  setPersistence,
  browserLocalPersistence,
  browserSessionPersistence,
  updateProfile,
  sendEmailVerification,
  sendPasswordResetEmail,
} from "firebase/auth";

import { doc, setDoc } from "firebase/firestore";

import {
  ArrowRight,
  Eye,
  EyeOff,
  Mail,
  Lock,
  User,
  AlertCircle,
  CheckCircle2,
  LoaderCircle,
} from "lucide-react";

import { auth, db } from "@/lib/firebase";
import { recordSessionAuditEvent } from "@/lib/sessionAudit";

// ------------------------------------------
// ERROR HANDLING
// ------------------------------------------

function getErrorMessage(error: unknown) {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String(error.code)
      : "";

  const messages: Record<string, string> = {
    "auth/email-already-in-use":
      "An account already exists with this email. Please sign in.",

    "auth/invalid-email":
      "Please enter a valid email address.",

    "auth/weak-password":
      "Your password is too weak. Use at least 6 characters.",

    "auth/user-not-found":
      "Incorrect email or password.",

    "auth/wrong-password":
      "Incorrect email or password.",

    "auth/invalid-credential":
      "Incorrect email or password.",

    "auth/invalid-login-credentials":
      "Incorrect email or password.",

    "auth/too-many-requests":
      "Sign-in has been temporarily limited for security. Wait before trying again, or use Forgot password if you cannot remember your password.",

    "auth/network-request-failed":
      "Network error. Check your internet connection.",

    "auth/operation-not-allowed":
      "Email and password authentication is not enabled in Firebase.",

    "auth/api-key-not-valid.-please-pass-a-valid-api-key.":
      "Firebase API configuration is invalid.",

    "permission-denied":
      "Permission denied. Check your Firestore security rules.",

    "unavailable":
      "The service is temporarily unavailable. Please try again.",
  };

  return messages[code] || "Something went wrong. Please try again.";
}

// ------------------------------------------
// ERROR MESSAGE
// ------------------------------------------

function ErrorMessage({ children }: { children: string }) {
  return (
    <div className="auth-error" role="alert">
      <AlertCircle size={16} />
      <span>{children}</span>
    </div>
  );
}

// ------------------------------------------
// SUCCESS MESSAGE
// ------------------------------------------

function SuccessMessage({ children }: { children: string }) {
  return (
    <div className="auth-success" role="status">
      <CheckCircle2 size={16} />
      <span>{children}</span>
    </div>
  );
}

// ------------------------------------------
// PASSWORD FIELD
// ------------------------------------------

function PasswordField({
  value,
  onChange,
  placeholder = "Enter your password",
  autoComplete = "current-password",
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  autoComplete?: string;
}) {
  const [visible, setVisible] = useState(false);

  return (
    <div className="auth-input-wrap">
      <Lock size={16} />

      <input
        type={visible ? "text" : "password"}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        autoComplete={autoComplete}
        required
      />

      <button
        type="button"
        className="password-toggle"
        onClick={() => setVisible(!visible)}
        aria-label={visible ? "Hide password" : "Show password"}
      >
        {visible ? <EyeOff size={16} /> : <Eye size={16} />}
      </button>
    </div>
  );
}

// ==========================================
// SIGNUP FORM
// ==========================================

export function SignupForm() {
  const router = useRouter();

  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");

  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function handleSignup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    setError("");

    // Validate full name
    if (fullName.trim().length < 2) {
      setError("Please enter your full name.");
      return;
    }

    // Nigerian local phone format for initial registration. SMS verification will be added later.
    const normalizedPhone = phone.replace(/[\s()-]/g, "");
    if (!/^0[789][0-9]{9}$/.test(normalizedPhone)) {
      setError("Enter a valid Nigerian phone number, for example 08012345678.");
      return;
    }

    // Validate password
    if (password.length < 6) {
      setError("Your password must contain at least 6 characters.");
      return;
    }

    // Confirm password
    if (password !== confirmPassword) {
      setError("Your passwords do not match.");
      return;
    }

    setLoading(true);

    try {
      // STEP 1: Create the Firebase Authentication account.
      const credential = await createUserWithEmailAndPassword(
        auth,
        email.trim(),
        password
      );

      const newUser = credential.user;

      // STEP 2: Save the customer profile before opening the verification page.
      // The profile is required by the application's account and authorization flows.
      await setDoc(doc(db, "users", newUser.uid), {
        uid: newUser.uid,
        fullName: fullName.trim(),
        email: email.trim().toLowerCase(),
        phone: normalizedPhone,
        role: "customer",
        emailVerified: false,
        createdAt: new Date().toISOString(),
      });

      // STEP 3: Update the Firebase display name.
      // A display-name failure should not prevent the saved account from continuing.
      try {
        await updateProfile(newUser, {
          displayName: fullName.trim(),
        });
      } catch (profileError) {
        console.error("KizzPay profile display-name update failed:", profileError);
      }

      // STEP 4: Send the verification email before navigating.
      // If sending fails, the verification page still offers a resend action.
      try {
        await sendEmailVerification(newUser);
      } catch (emailError) {
        console.error("KizzPay verification email failed:", emailError);
      }

      // STEP 5: All required account data is saved; continue to verification.
      router.replace("/verify-email");

    } catch (err) {
      console.error("KizzPay signup failed:", err);
      setError(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }

  return (
    <>
      <div className="auth-heading">
        <span className="auth-step">GET STARTED</span>

        <h2>Create your account</h2>

        <p>Enter your details to get started with KizzPay.</p>
      </div>

      <form className="auth-form" onSubmit={handleSignup}>
        {error && <ErrorMessage>{error}</ErrorMessage>}

        <label htmlFor="signup-name">Full name</label>

        <div className="auth-input-wrap">
          <User size={16} />

          <input
            id="signup-name"
            type="text"
            placeholder="Your full name"
            value={fullName}
            onChange={(event) => setFullName(event.target.value)}
            autoComplete="name"
            required
          />
        </div>

        <label htmlFor="signup-email">Email address</label>

        <div className="auth-input-wrap">
          <Mail size={16} />

          <input
            id="signup-email"
            type="email"
            placeholder="you@example.com"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            autoComplete="email"
            required
          />
        </div>

        <label htmlFor="signup-phone">Phone number</label>

        <div className="auth-input-wrap">
          <input
            id="signup-phone"
            type="tel"
            inputMode="numeric"
            placeholder="08012345678"
            value={phone}
            onChange={(event) => setPhone(event.target.value.replace(/[^0-9\s()-]/g, ""))}
            autoComplete="tel-national"
            maxLength={14}
            aria-describedby="signup-phone-hint"
            required
          />
        </div>
        <p className="password-hint" id="signup-phone-hint">Enter your Nigerian phone number. SMS verification will be introduced later.</p>

        <label htmlFor="signup-password">Password</label>

        <PasswordField
          value={password}
          onChange={setPassword}
          autoComplete="new-password"
        />

        <p className="password-hint">
          Use at least 6 characters.
        </p>

        <label htmlFor="signup-confirm">Confirm password</label>

        <PasswordField
          value={confirmPassword}
          onChange={setConfirmPassword}
          placeholder="Confirm your password"
          autoComplete="new-password"
        />

        <button
          className="auth-submit"
          type="submit"
          disabled={loading}
        >
          {loading ? (
            <>
              <LoaderCircle className="spin" size={17} />
              Creating account...
            </>
          ) : (
            <>
              Create account
              <ArrowRight size={17} />
            </>
          )}
        </button>
      </form>

      <p className="auth-switch">
        Already have an account?{" "}
        <Link href="/login">Sign in</Link>
      </p>
    </>
  );
}

// ==========================================
// LOGIN FORM
// ==========================================

export function LoginForm() {
  const router = useRouter();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  const [remember, setRemember] = useState(true);

  const [error, setError] = useState("");
  const [failedAttempts, setFailedAttempts] = useState(0);
  const [loading, setLoading] = useState(false);

  async function handleLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    setError("");
    setLoading(true);

    try {
      await setPersistence(
        auth,
        remember
          ? browserLocalPersistence
          : browserSessionPersistence
      );

      const credential = await signInWithEmailAndPassword(
        auth,
        email.trim(),
        password
      );

      setFailedAttempts(0);
      await credential.user.reload();

      if (!credential.user.emailVerified) {
        router.replace("/verify-email");
      } else {
        // Refresh the ID token so its email_verified claim is current.
        await credential.user.getIdToken(true);
        await recordSessionAuditEvent(credential.user, "login_succeeded");

        router.replace("/dashboard");
      }

    } catch (err) {
      console.error("KizzPay login error:", err);
      const code =
        typeof err === "object" && err !== null && "code" in err
          ? String(err.code)
          : "";

      if (
        code === "auth/invalid-credential" ||
        code === "auth/wrong-password" ||
        code === "auth/user-not-found" ||
        code === "auth/invalid-login-credentials"
      ) {
        setFailedAttempts((current) => current + 1);
      } else if (code === "auth/too-many-requests") {
        setFailedAttempts((current) => Math.max(current, 3));
      }

      setError(getErrorMessage(err));

    } finally {
      setLoading(false);
    }
  }

  return (
    <>
      <div className="auth-heading">
        <span className="auth-step">YOUR ACCOUNT</span>

        <h2>Welcome back</h2>

        <p>Sign in with your email address and password.</p>
      </div>

      <form className="auth-form" onSubmit={handleLogin}>
        {error && <ErrorMessage>{error}</ErrorMessage>}

        {failedAttempts >= 3 && (
          <div className="auth-warning" role="status">
            <AlertCircle size={16} />
            <span>
              We've noticed several unsuccessful sign-in attempts. Double-check your details.
              If you cannot remember your password, use Forgot password. Repeated attempts may
              be temporarily limited by our authentication provider for security.
            </span>
          </div>
        )}

        <label htmlFor="login-email">Email address</label>

        <div className="auth-input-wrap">
          <Mail size={16} />

          <input
            id="login-email"
            type="email"
            placeholder="you@example.com"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            autoComplete="email"
            required
          />
        </div>

        <div className="auth-label-row">
          <label htmlFor="login-password">Password</label>

          <Link href="/forgot-password" className="text-action">
            Forgot password?
          </Link>
        </div>

        <PasswordField
          value={password}
          onChange={setPassword}
        />

        <label className="remember-option">
          <input
            type="checkbox"
            checked={remember}
            onChange={(event) => setRemember(event.target.checked)}
          />

          Remember me
        </label>

        <button
          className="auth-submit"
          type="submit"
          disabled={loading}
        >
          {loading ? (
            <>
              <LoaderCircle className="spin" size={17} />
              Signing in...
            </>
          ) : (
            <>
              Sign in
              <ArrowRight size={17} />
            </>
          )}
        </button>
      </form>

      <p className="auth-switch">
        Don't have an account?{" "}
        <Link href="/signup">Create one</Link>
      </p>
    </>
  );
}

// ==========================================
// FORGOT PASSWORD FORM
// ==========================================

export function ForgotPasswordForm() {
  const [email, setEmail] = useState("");

  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  const [loading, setLoading] = useState(false);

  async function handleReset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    setError("");
    setSuccess("");
    setLoading(true);

    try {
      await sendPasswordResetEmail(auth, email.trim());

      setSuccess(
        "If an account exists for this email, a password reset link will be sent."
      );

    } catch (err) {
      console.error("KizzPay password reset error:", err);
      setError(getErrorMessage(err));

    } finally {
      setLoading(false);
    }
  }

  return (
    <>
      <div className="auth-heading">
        <span className="auth-step">PASSWORD RECOVERY</span>

        <h2>Reset your password</h2>

        <p>
          Enter the email address associated with your account.
        </p>
      </div>

      <form className="auth-form" onSubmit={handleReset}>
        {error && <ErrorMessage>{error}</ErrorMessage>}

        {success && <SuccessMessage>{success}</SuccessMessage>}

        <label htmlFor="reset-email">Email address</label>

        <div className="auth-input-wrap">
          <Mail size={16} />

          <input
            id="reset-email"
            type="email"
            placeholder="you@example.com"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            autoComplete="email"
            required
          />
        </div>

        <button
          className="auth-submit"
          type="submit"
          disabled={loading}
        >
          {loading ? (
            <>
              <LoaderCircle className="spin" size={17} />
              Sending...
            </>
          ) : (
            <>
              Send reset link
              <ArrowRight size={17} />
            </>
          )}
        </button>
      </form>

      <p className="auth-switch">
        Remember your password?{" "}
        <Link href="/login">Sign in</Link>
      </p>
    </>
  );
}

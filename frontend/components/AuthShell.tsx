
import Image from "next/image";
import Link from "next/link";
import type { ReactNode } from "react";
import {
  ArrowLeft,
  ShieldCheck,
  Zap,
  Globe2,
  CreditCard,
} from "lucide-react";

type AuthMode = "login" | "signup" | "forgot";

export default function AuthShell({
  mode,
  children,
}: {
  mode: AuthMode;
  children: ReactNode;
}) {
  const content = {
    login: {
      kicker: "WELCOME BACK",
      heading: "Your digital world,",
      highlight: "within reach.",
      description:
        "Sign in to access your KizzPay account and manage your digital essentials from one place.",
    },
    signup: {
      kicker: "JOIN KIZPAY",
      heading: "One account.",
      highlight: "Endless possibilities.",
      description:
        "Create your KizzPay account and discover a simpler way to access digital services.",
    },
    forgot: {
      kicker: "ACCOUNT RECOVERY",
      heading: "Let's get you",
      highlight: "back on track.",
      description:
        "Enter your email address and we'll send you a link to reset your password.",
    },
  }[mode];

  return (
    <main className="auth-page">
      <section className="auth-visual">
        <Link href="/" className="auth-brand">
          <Image
            src="/images/kizzpay-logo.png"
            alt="KizzPay"
            width={43}
            height={43}
            priority
          />
          <span>
            Kizz<span>Pay</span>
            <small>Your digital world, one place</small>
          </span>
        </Link>

        <div className="auth-visual-copy">
          <div className="auth-kicker">
            <i />
            {content.kicker}
          </div>

          <h1>
            {content.heading}
            <br />
            <span>{content.highlight}</span>
          </h1>

          <p>{content.description}</p>

          <div className="auth-benefits">
            <div>
              <ShieldCheck />
              <span>
                <b>Secure by design</b>
                <small>Your account is protected with Firebase Authentication.</small>
              </span>
            </div>

            <div>
              <Zap />
              <span>
                <b>Simple experiences</b>
                <small>Access your digital services in one place.</small>
              </span>
            </div>

            <div>
              <Globe2 />
              <span>
                <b>Digital convenience</b>
                <small>Explore services from wherever you are.</small>
              </span>
            </div>

            <div>
              <CreditCard />
              <span>
                <b>Everyday essentials</b>
                <small>A convenient home for your digital needs.</small>
              </span>
            </div>
          </div>
        </div>

        <div className="auth-visual-foot">
          © {new Date().getFullYear()} KizzPay. All rights reserved.
        </div>
      </section>

      <section className="auth-panel">
        <Link href="/" className="auth-back">
          <ArrowLeft size={15} />
          Back to home
        </Link>

        <div className="auth-form-wrap">{children}</div>

        <div className="auth-legal">
          By continuing, you agree to use KizzPay responsibly and keep your
          account credentials secure.
        </div>
      </section>
    </main>
  );
}

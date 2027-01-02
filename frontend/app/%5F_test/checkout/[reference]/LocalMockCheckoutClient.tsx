"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useAuth } from "@/components/AuthProvider";

export default function LocalMockCheckoutClient({ reference }: { reference: string }) {
  const { user, loading } = useAuth();
  const [completing, setCompleting] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const timeout = window.setTimeout(() => {
      window.location.replace("/dashboard/fund-wallet?cancelled=1");
    }, 10 * 60 * 1000);
    return () => window.clearTimeout(timeout);
  }, []);

  async function completeSimulatedPayment() {
    if (!user || completing) return;
    setCompleting(true);
    setError("");
    try {
      const token = await user.getIdToken();
      const api = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
      const response = await fetch(api + "/api/wallet-funding/test/complete", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ reference }),
        cache: "no-store",
      });
      const result = await response.json();
      if (!response.ok || result.status !== "success" || result.credited !== false) {
        throw new Error(result.error || "The simulated payment could not be completed.");
      }

      // Return through the same callback-verification path used by hosted checkout.
      // That existing verification flow alone is allowed to post the wallet ledger.
      window.location.replace(
        "/dashboard/fund-wallet?reference=" + encodeURIComponent(reference),
      );
    } catch (completionError) {
      setError(completionError instanceof Error
        ? completionError.message
        : "The simulated payment could not be completed. Please try again.");
      setCompleting(false);
    }
  }

  return (
    <main className="min-h-screen flex items-center justify-center px-5 py-12">
      <section className="w-full max-w-md rounded-2xl border border-white/10 bg-slate-950 p-7 text-white shadow-xl">
        <p className="text-xs uppercase tracking-[0.2em] text-sky-300">KizzPay local test</p>
        <h1 className="mt-3 text-2xl font-semibold">Simulated checkout</h1>
        <p className="mt-3 text-sm leading-6 text-slate-300">
          This is an emulator-only acceptance page. No payment network is contacted and no real money is requested.
        </p>
        <p className="mt-4 break-all rounded-lg bg-white/5 p-3 text-xs text-slate-400">
          Reference: {reference}
        </p>
        <p className="mt-4 text-sm leading-6 text-slate-300">
          Choose a successful test payment to exercise KizzPay verification and wallet crediting. You can also return without completing it to test abandonment.
        </p>

        <button
          type="button"
          onClick={completeSimulatedPayment}
          disabled={loading || !user || completing}
          className="mt-6 inline-flex w-full items-center justify-center rounded-xl bg-sky-500 px-4 py-3 font-semibold text-slate-950 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {completing ? "Confirming simulated payment..." : "Simulate successful payment"}
        </button>

        {!loading && !user && (
          <p className="mt-3 text-sm text-amber-300">
            Sign in to your local KizzPay account to complete this test payment.
          </p>
        )}
        {error && (
          <p role="alert" className="mt-3 text-sm text-rose-300">{error}</p>
        )}

        <p className="mt-5 text-xs leading-5 text-slate-400">
          To test abandonment instead, return to KizzPay or leave this page open. It will return automatically after ten minutes.
        </p>
        <Link
          href="/dashboard/fund-wallet?cancelled=1"
          className="mt-4 inline-flex w-full items-center justify-center rounded-xl border border-white/15 px-4 py-3 font-semibold text-white"
        >
          Return to KizzPay without paying
        </Link>
      </section>
    </main>
  );
}

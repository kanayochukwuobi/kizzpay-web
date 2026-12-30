"use client";

import { useEffect } from "react";
import Link from "next/link";

export default function LocalMockCheckoutPage({ params }: { params: { reference: string } }) {
  const reference = params.reference;
  useEffect(() => {
    const timeout = window.setTimeout(() => {
      window.location.replace("/dashboard/fund-wallet?cancelled=1");
    }, 5 * 60 * 1000);
    return () => window.clearTimeout(timeout);
  }, []);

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
        <p className="mt-4 text-sm text-slate-300">
          Leave this page to test the abandoned-checkout return flow. This page will also return automatically after five minutes.
        </p>
        <Link
          href="/dashboard/fund-wallet?cancelled=1"
          className="mt-6 inline-flex w-full items-center justify-center rounded-xl bg-sky-500 px-4 py-3 font-semibold text-slate-950"
        >
          Return to KizzPay
        </Link>
      </section>
    </main>
  );
}

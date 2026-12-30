"use client";

import AppLoading from "@/components/AppLoading";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, ClipboardList, Clock3, RefreshCw, ShieldCheck } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";

type TransferAttempt = {
  id: string;
  requestId: string;
  actorUid: string;
  operation: "otp_resend";
  startedAt: string;
  receiptStatus: "missing" | "recorded" | "invalid";
  providerOutcome: "provider_acknowledged" | "provider_outcome_unknown" | "unknown";
  completedAt: string | null;
};

type AttemptPage = {
  attempts: TransferAttempt[];
  hasMore: boolean;
  nextCursor: string | null;
  pageSize: number;
};

const apiBase = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";

function dateLabel(value: string | null) {
  if (!value) return "Not recorded";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Time unavailable" : date.toLocaleString("en-NG");
}

function outcomeLabel(attempt: TransferAttempt) {
  if (attempt.receiptStatus === "missing") return "Result receipt missing · outcome unknown";
  if (attempt.receiptStatus === "invalid") return "Invalid result receipt · outcome unknown";
  if (attempt.providerOutcome === "provider_acknowledged") return "Provider acknowledged request";
  return "Provider outcome unknown";
}

export default function AdminPaystackResendAttemptsPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [checking, setChecking] = useState(true);
  const [desktop, setDesktop] = useState(true);
  const [attempts, setAttempts] = useState<TransferAttempt[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const updateViewport = () => setDesktop(window.matchMedia("(min-width: 1024px)").matches);
    updateViewport();
    window.addEventListener("resize", updateViewport);
    return () => window.removeEventListener("resize", updateViewport);
  }, []);

  const requestPage = useCallback(async (cursor?: string): Promise<AttemptPage> => {
    if (!user) throw new Error("Your super-admin session has expired. Sign in again.");
    const token = await user.getIdToken();
    const query = cursor ? "?cursor=" + encodeURIComponent(cursor) : "";
    const response = await fetch(apiBase + "/api/admin/paystack-transfer-attempts/page" + query, {
      headers: { Authorization: "Bearer " + token },
      cache: "no-store",
    });
    const result = await response.json().catch(() => ({}));
    if (response.status === 401) {
      router.replace("/admin/login");
      throw new Error("Your administrator session has expired. Sign in again.");
    }
    if (response.status === 403) {
      router.replace("/admin");
      throw new Error("This journal is restricted to the configured super administrator.");
    }
    if (!response.ok) throw new Error(result.error || "Resend attempt history could not be loaded.");
    return result as AttemptPage;
  }, [user, router]);

  const loadFirstPage = useCallback(async (showBusy = true) => {
    if (showBusy) setBusy(true);
    setError("");
    try {
      const result = await requestPage();
      setAttempts(Array.isArray(result.attempts) ? result.attempts : []);
      setNextCursor(typeof result.nextCursor === "string" ? result.nextCursor : null);
      setHasMore(result.hasMore === true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Resend attempt history could not be loaded.");
      throw caught;
    } finally {
      if (showBusy) setBusy(false);
    }
  }, [requestPage]);

  const loadMore = useCallback(async () => {
    if (!nextCursor || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await requestPage(nextCursor);
      const incoming = Array.isArray(result.attempts) ? result.attempts : [];
      setAttempts((current) => {
        const ids = new Set(current.map((item) => item.id));
        return [...current, ...incoming.filter((item) => !ids.has(item.id))];
      });
      setNextCursor(typeof result.nextCursor === "string" ? result.nextCursor : null);
      setHasMore(result.hasMore === true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Older attempts could not be loaded.");
    } finally {
      setBusy(false);
    }
  }, [nextCursor, busy, requestPage]);

  useEffect(() => {
    if (loading) return;
    if (!user) {
      router.replace("/admin/login");
      setChecking(false);
      return;
    }
    let cancelled = false;
    async function load() {
      try {
        const result = await requestPage();
        if (cancelled) return;
        setAttempts(Array.isArray(result.attempts) ? result.attempts : []);
        setNextCursor(typeof result.nextCursor === "string" ? result.nextCursor : null);
        setHasMore(result.hasMore === true);
      } catch (caught) {
        if (!cancelled) setError(caught instanceof Error ? caught.message : "Resend attempt history could not be loaded.");
      } finally {
        if (!cancelled) setChecking(false);
      }
    }
    void load();
    return () => { cancelled = true; };
  }, [user, loading, router, requestPage]);

  if (loading || checking) return <AppLoading message="Verifying owner-only audit access..." />;

  if (!desktop) {
    return (
      <main className="kp-portal-loading">
        <ShieldCheck size={25} />
        <h2>Desktop access required</h2>
        <p>Paystack resend-attempt history is restricted to the owner-only desktop administration portal.</p>
        <Link href="/admin">Return to admin overview</Link>
      </main>
    );
  }

  return (
    <main className="kp-portal-subpage">
      <header className="kp-portal-sub-topbar">
        <Link href="/admin"><ArrowLeft size={18} /> Admin overview</Link>
        <span><ShieldCheck size={17} /> Owner-only · Read-only</span>
      </header>

      <div className="kp-portal-sub-content">
        <div className="kp-portal-sub-heading">
          <div>
            <span className="kp-portal-kicker">PAYSTACK · AUDIT JOURNAL</span>
            <h1>OTP resend attempts</h1>
            <p>Review the recorded operator, request time and provider-response classification. This page cannot resend, approve or change a transfer.</p>
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Link href="/admin/paystack-transfers" className="kp-portal-secondary">Transfer approvals</Link>
            <button type="button" className="kp-portal-secondary" onClick={() => loadFirstPage(true).catch(() => {})} disabled={busy}>
              <RefreshCw size={16} /> {busy ? "Refreshing..." : "Refresh"}
            </button>
          </div>
        </div>

        {error && <p className="kp-portal-feedback" role="alert">{error}</p>}

        <section className="kp-portal-notice">
          <span><Clock3 size={19} /></span>
          <div>
            <b>How to interpret this journal</b>
            <p>A provider acknowledgement means the resend endpoint returned its expected acknowledgement. It does not prove SMS delivery or OTP receipt. A missing receipt or interrupted response is shown as unknown and must not be treated as a failed provider action.</p>
          </div>
        </section>

        <section className="kp-portal-panel">
          <div className="kp-portal-panel-heading">
            <div><h2><ClipboardList size={18} /> Recent resend attempts</h2><p>Newest attempts first · 50 records per page · no financial or provider payload details.</p></div>
          </div>
          {attempts.length === 0 ? (
            <p className="kp-portal-empty">{error ? "The journal could not be loaded. Resolve the access or configuration issue above and refresh." : "No OTP resend attempts have been recorded."}</p>
          ) : attempts.map((attempt) => (
            <article className="kp-portal-promo-row" key={attempt.id}>
              <div className="kp-portal-promo-placeholder"><ClipboardList size={20} /></div>
              <div className="kp-portal-promo-copy">
                <b>{outcomeLabel(attempt)}</b>
                <span>Started: {dateLabel(attempt.startedAt)}</span>
                <span>Result recorded: {dateLabel(attempt.completedAt)}</span>
                <span>Operator UID: {attempt.actorUid}</span>
                <span>Withdrawal request ID: {attempt.requestId}</span>
                <span>Attempt ID: {attempt.id}</span>
              </div>
              <span className="kp-portal-status">{attempt.receiptStatus === "recorded" ? "Recorded" : "Review"}</span>
            </article>
          ))}
          {hasMore && <div style={{ display: "flex", justifyContent: "center", paddingTop: 16 }}>
            <button type="button" className="kp-portal-secondary" onClick={loadMore} disabled={busy}>
              {busy ? "Loading..." : "Load older attempts"}
            </button>
          </div>}
        </section>

        <section className="kp-portal-notice">
          <span><ShieldCheck size={19} /></span>
          <div>
            <b>Privacy and retention</b>
            <p>OTP values, transfer codes, provider payloads, amounts and bank details are not shown. The attempt collections are backend-only. They do not yet have a deployed TTL policy, so records are not automatically deleted by this feature.</p>
          </div>
        </section>
      </div>
    </main>
  );
}

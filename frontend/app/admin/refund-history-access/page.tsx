"use client";

import AppLoading from "@/components/AppLoading";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, ClipboardList, RefreshCw, ShieldCheck } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";

type AccessEvent = {
  id: string;
  action: string;
  outcome: string;
  statusCode: number;
  actorUid: string | null;
  paymentId: string | null;
  occurredAt: string;
};
type AccessPage = {
  events: AccessEvent[];
  hasMore: boolean;
  nextCursor: string | null;
  pageSize: number;
  retentionDays: number;
};

const apiBase = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";

function timeLabel(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Time unavailable" : date.toLocaleString("en-NG");
}
function outcomeLabel(value: string) {
  switch (value) {
    case "allowed": return "Read allowed";
    case "unauthenticated": return "Not signed in";
    case "forbidden": return "Access denied";
    case "invalid_request": return "Invalid reference";
    case "not_found": return "Payment not found";
    case "rate_limited": return "Rate limited";
    case "unavailable": return "Read unavailable";
    default: return value.replaceAll("_", " ");
  }
}

export default function AdminRefundHistoryAccessPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [checking, setChecking] = useState(true);
  const [desktop, setDesktop] = useState(true);
  const [events, setEvents] = useState<AccessEvent[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [retentionDays, setRetentionDays] = useState(90);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const updateViewport = () => setDesktop(window.matchMedia("(min-width: 1024px)").matches);
    updateViewport();
    window.addEventListener("resize", updateViewport);
    return () => window.removeEventListener("resize", updateViewport);
  }, []);

  const requestPage = useCallback(async (cursor?: string): Promise<AccessPage> => {
    if (!user) throw new Error("Your super-admin session has expired. Sign in again.");
    const token = await user.getIdToken();
    const query = cursor ? "?cursor=" + encodeURIComponent(cursor) : "";
    const response = await fetch(apiBase + "/api/admin/refund-history-access/page" + query, {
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
      throw new Error("The access audit is restricted to the configured super administrator.");
    }
    if (!response.ok) throw new Error(result.error || "Refund-history access audit could not be loaded.");
    return result as AccessPage;
  }, [user, router]);

  const loadFirstPage = useCallback(async () => {
    setBusy(true);
    setError("");
    try {
      const result = await requestPage();
      setEvents(Array.isArray(result.events) ? result.events : []);
      setNextCursor(typeof result.nextCursor === "string" ? result.nextCursor : null);
      setHasMore(result.hasMore === true);
      setRetentionDays(Number.isInteger(result.retentionDays) ? result.retentionDays : 90);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The access audit could not be loaded.");
    } finally {
      setBusy(false);
    }
  }, [requestPage]);

  const loadMore = useCallback(async () => {
    if (!nextCursor || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await requestPage(nextCursor);
      const incoming = Array.isArray(result.events) ? result.events : [];
      setEvents((current) => {
        const ids = new Set(current.map((item) => item.id));
        return [...current, ...incoming.filter((item) => !ids.has(item.id))];
      });
      setNextCursor(typeof result.nextCursor === "string" ? result.nextCursor : null);
      setHasMore(result.hasMore === true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Older access records could not be loaded.");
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
      await loadFirstPage();
      if (!cancelled) setChecking(false);
    }
    void load();
    return () => { cancelled = true; };
  }, [user, loading, router, loadFirstPage]);

  if (loading || checking) return <AppLoading message="Verifying super-administrator access..." />;
  if (!desktop) return (
    <main className="kp-portal-loading">
      <ShieldCheck size={25} />
      <h2>Desktop access required</h2>
      <p>Refund-history access records are restricted to the super-admin desktop review portal.</p>
      <Link href="/admin">Return to admin overview</Link>
    </main>
  );

  return (
    <main className="kp-portal-subpage">
      <header className="kp-portal-sub-topbar">
        <Link href="/admin"><ArrowLeft size={18} /> Admin overview</Link>
        <span><ShieldCheck size={17} /> Super admin · Read-only</span>
      </header>
      <div className="kp-portal-sub-content">
        <div className="kp-portal-sub-heading">
          <div>
            <span className="kp-portal-kicker">PRIVACY · ACCESS AUDIT</span>
            <h1>Refund-history access</h1>
            <p>See which authenticated account attempted to inspect refund history, the access outcome and the hashed payment record identifier. This page cannot change audit records.</p>
          </div>
          <button type="button" className="kp-portal-secondary" onClick={() => void loadFirstPage()} disabled={busy}>
            <RefreshCw size={16} /> {busy ? "Refreshing..." : "Refresh audit"}
          </button>
        </div>
        {error && <p className="kp-portal-feedback" role="alert">{error}</p>}
        <section className="kp-portal-panel">
          <div className="kp-portal-panel-heading">
            <div><h2><ClipboardList size={18} /> Recent read attempts</h2><p>Newest first · 50 records per page · {retentionDays}-day retention policy.</p></div>
          </div>
          {events.length === 0 ? (
            <p className="kp-portal-empty">{error ? "Access events could not be loaded. Resolve the issue above and refresh." : "No refund-history read attempts have been recorded."}</p>
          ) : events.map((event) => (
            <article className="kp-portal-promo-row" key={event.id}>
              <div className="kp-portal-promo-placeholder"><ShieldCheck size={20} /></div>
              <div className="kp-portal-promo-copy">
                <b>{outcomeLabel(event.outcome)} · HTTP {event.statusCode}</b>
                <span>Time: {timeLabel(event.occurredAt)}</span>
                <span>{event.actorUid ? "Account UID: " + event.actorUid : "Unauthenticated request"}</span>
                <span>Payment ID hash: {event.paymentId || "Not supplied or invalid"}</span>
                <span>Audit event: {event.id}</span>
              </div>
              <span className="kp-portal-status">{event.outcome === "allowed" ? "Allowed" : "Review"}</span>
            </article>
          ))}
          {hasMore && <div style={{ display: "flex", justifyContent: "center", paddingTop: 16 }}>
            <button type="button" className="kp-portal-secondary" onClick={() => void loadMore()} disabled={busy}>
              {busy ? "Loading..." : "Load older events"}
            </button>
          </div>}
        </section>
        <section className="kp-portal-notice">
          <span><ShieldCheck size={19} /></span>
          <div>
            <b>Retention and privacy</b>
            <p>Each event stores the trusted Firebase UID, HTTP outcome, timestamp and a SHA-256 payment document ID. Raw payment references, IP addresses, browser details and refund/provider fields are excluded. The intended retention is {retentionDays} days; automatic deletion begins only after the Firestore TTL configuration is deployed and verified.</p>
          </div>
        </section>
      </div>
    </main>
  );
}

"use client";


import AppLoading from "@/components/AppLoading";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { doc, getDoc } from "firebase/firestore";
import { signOut } from "firebase/auth";
import { ArrowLeft, RefreshCw, ShieldAlert, ShieldCheck } from "lucide-react";
import { auth, db } from "@/lib/firebase";
import { useAuth } from "@/components/AuthProvider";

type SecurityEvent = {
  id: string;
  category: string;
  action?: string | null;
  attemptedAction?: string | null;
  outcome?: string | null;
  severity: string;
  statusCode: number;
  method: string;
  path: string;
  actorUid: string | null;
  resourceType?: string | null;
  resourceId?: string | null;
  changedFields?: string[];
  ipHash: string | null;
  userAgent: string;
  occurredAt: string;
  droppedPreviousWindow: number;
};

export default function AdminSecurityPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [checking, setChecking] = useState(true);
  const [authorized, setAuthorized] = useState(false);
  const [events, setEvents] = useState<SecurityEvent[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [notice, setNotice] = useState("");
  const [pageLoadFailed, setPageLoadFailed] = useState(false);

  const requestPage = useCallback(async (cursor?: string) => {
    if (!user) throw new Error("Your administrator session has expired. Sign in again.");
    const token = await user.getIdToken();
    const base = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
    const query = cursor ? "?cursor=" + encodeURIComponent(cursor) : "";
    const response = await fetch(base + "/api/admin/security-events/page" + query, {
      headers: { Authorization: "Bearer " + token },
      cache: "no-store",
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (response.status === 403) router.replace("/admin");
      else if (response.status === 401) router.replace("/admin/login");
      throw new Error(result.error || "Security events could not be loaded.");
    }
    return result;
  }, [user, router]);

  const loadFirstPage = useCallback(async () => {
    const result = await requestPage();
    setEvents(Array.isArray(result.events) ? result.events as SecurityEvent[] : []);
    setNextCursor(typeof result.nextCursor === "string" ? result.nextCursor : null);
    setHasMore(result.hasMore === true);
    setPageLoadFailed(false);
    setNotice("");
  }, [requestPage]);

  const loadMore = useCallback(async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const result = await requestPage(nextCursor);
      const incoming = Array.isArray(result.events) ? result.events as SecurityEvent[] : [];
      setEvents((current) => {
        const known = new Set(current.map((event) => event.id));
        return [...current, ...incoming.filter((event) => !known.has(event.id))];
      });
      setNextCursor(typeof result.nextCursor === "string" ? result.nextCursor : null);
      setHasMore(result.hasMore === true);
      setNotice("");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not load more security events.");
    } finally {
      setLoadingMore(false);
    }
  }, [nextCursor, loadingMore, requestPage]);

  useEffect(() => {
    let cancelled = false;
    async function verify() {
      if (loading) return;
      if (!user) { router.replace("/admin/login"); return; }
      try {
        const profile = await getDoc(doc(db, "users", user.uid));
        if (!profile.exists() || profile.data().role !== "admin") {
          await signOut(auth);
          router.replace("/admin/login");
          return;
        }
        if (cancelled) return;
        setAuthorized(true);
        try {
          await loadFirstPage();
        } catch (error) {
          if (!cancelled) {
            setPageLoadFailed(true);
            setNotice(error instanceof Error ? error.message : "Security events could not be loaded.");
          }
        }
      } catch (error) {
        if (!cancelled) setNotice(error instanceof Error ? error.message : "Administrator access could not be verified.");
      } finally {
        if (!cancelled) setChecking(false);
      }
    }
    verify();
    return () => { cancelled = true; };
  }, [user, loading, router, loadFirstPage]);

  if (loading || checking) return <AppLoading message="Verifying secure administrator access..." />;
  if (!authorized) return <main className="kp-portal-loading">{notice || "Unable to verify administrator access."}</main>;

  return (
    <main className="kp-portal-subpage">
      <header className="kp-portal-sub-topbar">
        <Link href="/admin"><ArrowLeft size={18} /> Admin overview</Link>
        <span><ShieldCheck size={17} /> KizzPay Admin</span>
      </header>
      <div className="kp-portal-sub-content">
        <div className="kp-portal-sub-heading">
          <div>
            <span className="kp-portal-kicker">PLATFORM SECURITY</span>
            <h1>Security activity</h1>
            <p>Review administrative changes, account session activity, blocked requests, authentication failures and server errors.</p>
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Link href="/admin/payment-reconciliation" className="kp-portal-secondary">Payment reconciliation</Link>
            <Link href="/admin/read-access-audit" className="kp-portal-secondary">Read-access audit</Link>
            <button type="button" className="kp-portal-secondary" onClick={() => loadFirstPage().catch((error) => {
                setPageLoadFailed(true);
                setNotice(error instanceof Error ? error.message : "Refresh failed.");
              })}>
              <RefreshCw size={16} /> Refresh
            </button>
          </div>
        </div>
        {notice && <p className="kp-portal-feedback" role="status">{notice}</p>}
        {events.some((event) => event.droppedPreviousWindow > 0) && <p className="kp-portal-feedback" role="status">
          The security-log write cap was reached in a previous minute. Some additional unique events were counted but not individually stored.
        </p>}
        <section className="kp-portal-panel">
          <div className="kp-portal-panel-heading">
            <div><h2><ShieldAlert size={18} /> Recent security events</h2><p>Access requires the owner Firebase UID and verified email configured on the backend.</p></div>
          </div>
          {events.length === 0 ? (
            <p className="kp-portal-empty">{pageLoadFailed ? "Security events are unavailable until the owner access or event-log configuration issue shown above is resolved." : "No security events have been recorded yet."}</p>
          ) : events.map((event) => (
            <article className="kp-portal-promo-row" key={event.id}>
              <div className="kp-portal-promo-placeholder"><ShieldAlert size={20} /></div>
              <div className="kp-portal-promo-copy">
                <b>{(event.action || event.category).split("_").join(" ")} · HTTP {event.statusCode}</b>
                <span>{event.method} {event.path} · {event.occurredAt ? new Date(event.occurredAt).toLocaleString() : "Time unavailable"}</span>
                <span>{event.actorUid ? "Account: " + event.actorUid : "Unauthenticated request"}{event.ipHash ? " · Network hash: " + event.ipHash.slice(0, 12) : ""}</span>
                {event.outcome && <span>Outcome: {event.outcome.split("_").join(" ")}{event.attemptedAction ? " · Attempted: " + event.attemptedAction.split("_").join(" ") : ""}</span>}
                {event.resourceType && <span>Resource: {event.resourceType}{event.resourceId ? " · ID: " + event.resourceId : ""}</span>}
                {event.changedFields && event.changedFields.length > 0 && <span>Changed fields: {event.changedFields.join(", ")}</span>}
                {event.userAgent && <span>{event.userAgent}</span>}
              </div>
              <span className="kp-portal-status">{event.severity}</span>
            </article>
          ))}
          {hasMore && <div style={{ display: "flex", justifyContent: "center", paddingTop: 16 }}>
            <button type="button" className="kp-portal-secondary" onClick={loadMore} disabled={loadingMore}>
              {loadingMore ? "Loading..." : "Load older events"}
            </button>
          </div>}
        </section>
        <section className="kp-portal-notice">
          <span><ShieldCheck size={19} /></span>
          <div><b>Privacy and retention</b><p>Raw IP addresses and authentication tokens are not stored in this log. Network hashes are available only when SECURITY_LOG_HMAC_SECRET is configured. Events receive a 90-day expiry timestamp, but this does not enable automatic deletion by itself. A separate Firestore TTL policy for the securityEvents collection must be configured and verified.</p></div>
        </section>
      </div>
    </main>
  );
}

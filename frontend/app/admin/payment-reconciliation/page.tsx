"use client";


import AppLoading from "@/components/AppLoading";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, RefreshCw, ShieldCheck } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";

type ReconciliationRecord = {
  id: string;
  reference: string;
  ownerUid: string;
  amountMinor: number | null;
  currency: string;
  paymentStatus: string;
  checkoutState: string | null;
  refundStatus: string | null;
  refundAmountMinor: number | null;
  refundSettlementRequired: boolean;
  ledgerStatus: string;
  paymentLedgerLinkStatus: string;
  fundingRequestLinkStatus: string;
  paymentDocumentIdentityStatus: string;
  paymentReferenceUniquenessStatus: string;
  ledgerId: string | null;
  classification: string;
  createdAt: string | null;
  updatedAt: string | null;
};

type FundingRequestReconciliationRecord = {
  id: string;
  reference: string;
  ownerUid: string;
  amountMinor: number | null;
  currency: string;
  requestStatus: string;
  integrity: string;
  duplicateReferenceStatus: string;
  createdAt: string | null;
};

type WebhookEventReconciliationRecord = {
  id: string;
  eventType: string;
  reference: string;
  status: string;
  queueState: string;
  outcome: string | null;
  parentIntegrity: string;
  deliveryUniquenessStatus: string;
  parentKind: string;
  attemptCount: number | null;
  lastErrorCode: string | null;
  receivedAt: string | null;
  lastAttemptAt: string | null;
  completedAt: string | null;
  failedAt: string | null;
  nextAttemptAt: number | null;
  needsReview: boolean;
};

function formatAmount(amountMinor: number | null, currency: string) {
  if (amountMinor === null || currency !== "NGN") return "Amount unavailable";
  return new Intl.NumberFormat("en-NG", {
    style: "currency",
    currency: "NGN",
    minimumFractionDigits: 2,
  }).format(amountMinor / 100);
}

function label(value: string) {
  return value.replaceAll("_", " ");
}

export default function AdminPaymentReconciliationPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [records, setRecords] = useState<ReconciliationRecord[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [fundingRequestRecords, setFundingRequestRecords] = useState<FundingRequestReconciliationRecord[]>([]);
  const [fundingRequestNextCursor, setFundingRequestNextCursor] = useState<string | null>(null);
  const [fundingRequestHasMore, setFundingRequestHasMore] = useState(false);
  const [webhookEventRecords, setWebhookEventRecords] = useState<WebhookEventReconciliationRecord[]>([]);
  const [webhookEventNextCursor, setWebhookEventNextCursor] = useState<string | null>(null);
  const [webhookEventHasMore, setWebhookEventHasMore] = useState(false);
  const [checking, setChecking] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadingFundingRequestsMore, setLoadingFundingRequestsMore] = useState(false);
  const [loadingWebhookEventsMore, setLoadingWebhookEventsMore] = useState(false);
  const [notice, setNotice] = useState("");

  const requestPage = useCallback(async (cursor?: string) => {
    if (!user) throw new Error("Your administrator session has expired. Sign in again.");
    const token = await user.getIdToken();
    const base = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
    const query = cursor ? "?cursor=" + encodeURIComponent(cursor) : "";
    const response = await fetch(base + "/api/admin/payment-reconciliation/page" + query, {
      headers: { Authorization: "Bearer " + token },
      cache: "no-store",
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (response.status === 403) {
        router.replace("/admin");
        throw new Error("This reconciliation view is restricted to authorized super administrators.");
      }
      if (response.status === 401) router.replace("/admin/login");
      throw new Error(result.error || "Payment reconciliation could not be loaded.");
    }
    return result;
  }, [user, router]);

  const requestFundingRequestPage = useCallback(async (cursor?: string) => {
    if (!user) throw new Error("Your administrator session has expired. Sign in again.");
    const token = await user.getIdToken();
    const base = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
    const query = cursor ? "?cursor=" + encodeURIComponent(cursor) : "";
    const response = await fetch(base + "/api/admin/payment-reconciliation/funding-requests/page" + query, {
      headers: { Authorization: "Bearer " + token },
      cache: "no-store",
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (response.status === 403) {
        router.replace("/admin");
        throw new Error("Funding-request reconciliation is restricted to authorized super administrators.");
      }
      if (response.status === 401) router.replace("/admin/login");
      throw new Error(result.error || "Funding-request reconciliation could not be loaded.");
    }
    return result;
  }, [user, router]);

  const requestWebhookEventPage = useCallback(async (cursor?: string) => {
    if (!user) throw new Error("Your administrator session has expired. Sign in again.");
    const token = await user.getIdToken();
    const base = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
    const query = cursor ? "?cursor=" + encodeURIComponent(cursor) : "";
    const response = await fetch(base + "/api/admin/payment-reconciliation/webhook-events/page" + query, {
      headers: { Authorization: "Bearer " + token },
      cache: "no-store",
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (response.status === 403) {
        router.replace("/admin");
        throw new Error("Webhook event reconciliation is restricted to authorized super administrators.");
      }
      if (response.status === 401) router.replace("/admin/login");
      throw new Error(result.error || "Webhook event reconciliation could not be loaded.");
    }
    return result;
  }, [user, router]);

  const loadFirstPage = useCallback(async () => {
    const [paymentResult, fundingRequestResult, webhookEventResult] = await Promise.allSettled([
      requestPage(),
      requestFundingRequestPage(),
      requestWebhookEventPage(),
    ]);
    if (paymentResult.status === "rejected") throw paymentResult.reason;

    const paymentData = paymentResult.value;
    setRecords(Array.isArray(paymentData.records) ? paymentData.records as ReconciliationRecord[] : []);
    setNextCursor(typeof paymentData.nextCursor === "string" ? paymentData.nextCursor : null);
    setHasMore(paymentData.hasMore === true);

    const sectionErrors: string[] = [];
    if (fundingRequestResult.status === "fulfilled") {
      const data = fundingRequestResult.value;
      setFundingRequestRecords(Array.isArray(data.records)
        ? data.records as FundingRequestReconciliationRecord[] : []);
      setFundingRequestNextCursor(typeof data.nextCursor === "string" ? data.nextCursor : null);
      setFundingRequestHasMore(data.hasMore === true);
    } else {
      setFundingRequestRecords([]);
      setFundingRequestNextCursor(null);
      setFundingRequestHasMore(false);
      sectionErrors.push("Funding-request history is temporarily unavailable.");
    }

    if (webhookEventResult.status === "fulfilled") {
      const data = webhookEventResult.value;
      setWebhookEventRecords(Array.isArray(data.records)
        ? data.records as WebhookEventReconciliationRecord[] : []);
      setWebhookEventNextCursor(typeof data.nextCursor === "string" ? data.nextCursor : null);
      setWebhookEventHasMore(data.hasMore === true);
    } else {
      setWebhookEventRecords([]);
      setWebhookEventNextCursor(null);
      setWebhookEventHasMore(false);
      sectionErrors.push("Webhook event history is temporarily unavailable.");
    }
    setNotice(sectionErrors.join(" "));
  }, [requestPage, requestFundingRequestPage, requestWebhookEventPage]);

  const loadMore = useCallback(async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const result = await requestPage(nextCursor);
      setRecords((current) => {
        const known = new Set(current.map((record) => record.id));
        const incoming = Array.isArray(result.records) ? result.records as ReconciliationRecord[] : [];
        return [...current, ...incoming.filter((record) => !known.has(record.id))];
      });
      setNextCursor(typeof result.nextCursor === "string" ? result.nextCursor : null);
      setHasMore(result.hasMore === true);
      setNotice("");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not load more payments.");
    } finally {
      setLoadingMore(false);
    }
  }, [nextCursor, loadingMore, requestPage]);

  const loadMoreFundingRequests = useCallback(async () => {
    if (!fundingRequestNextCursor || loadingFundingRequestsMore) return;
    setLoadingFundingRequestsMore(true);
    try {
      const result = await requestFundingRequestPage(fundingRequestNextCursor);
      setFundingRequestRecords((current) => {
        const known = new Set(current.map((record) => record.id));
        const incoming = Array.isArray(result.records)
          ? result.records as FundingRequestReconciliationRecord[] : [];
        return [...current, ...incoming.filter((record) => !known.has(record.id))];
      });
      setFundingRequestNextCursor(typeof result.nextCursor === "string" ? result.nextCursor : null);
      setFundingRequestHasMore(result.hasMore === true);
      setNotice("");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not load more funding requests.");
    } finally {
      setLoadingFundingRequestsMore(false);
    }
  }, [fundingRequestNextCursor, loadingFundingRequestsMore, requestFundingRequestPage]);

  const loadMoreWebhookEvents = useCallback(async () => {
    if (!webhookEventNextCursor || loadingWebhookEventsMore) return;
    setLoadingWebhookEventsMore(true);
    try {
      const result = await requestWebhookEventPage(webhookEventNextCursor);
      setWebhookEventRecords((current) => {
        const known = new Set(current.map((record) => record.id));
        const incoming = Array.isArray(result.records)
          ? result.records as WebhookEventReconciliationRecord[] : [];
        return [...current, ...incoming.filter((record) => !known.has(record.id))];
      });
      setWebhookEventNextCursor(typeof result.nextCursor === "string" ? result.nextCursor : null);
      setWebhookEventHasMore(result.hasMore === true);
      setNotice("");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not load more webhook events.");
    } finally {
      setLoadingWebhookEventsMore(false);
    }
  }, [webhookEventNextCursor, loadingWebhookEventsMore, requestWebhookEventPage]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      if (loading) return;
      if (!user) { router.replace("/admin/login"); return; }
      try {
        await loadFirstPage();
      } catch (error) {
        if (!cancelled) setNotice(error instanceof Error ? error.message : "Payment reconciliation could not be loaded.");
      } finally {
        if (!cancelled) setChecking(false);
      }
    }
    load();
    return () => { cancelled = true; };
  }, [user, loading, router, loadFirstPage]);

  if (loading || checking) return <AppLoading message="Verifying secure administrator access..." />;

  return (
    <main className="kp-portal-subpage">
      <header className="kp-portal-sub-topbar">
        <Link href="/admin/security"><ArrowLeft size={18} /> Security activity</Link>
        <span><ShieldCheck size={17} /> Owner-only</span>
      </header>
      <div className="kp-portal-sub-content">
        <div className="kp-portal-sub-heading">
          <div>
            <span className="kp-portal-kicker">PAYMENTS AND LEDGER</span>
            <h1>Payment reconciliation</h1>
            <p>Read-only comparison of wallet funding records against their matching ledger entries.</p>
          </div>
          <button type="button" className="kp-portal-secondary" onClick={() => loadFirstPage().catch((error) => setNotice(error instanceof Error ? error.message : "Refresh failed."))}>
            <RefreshCw size={16} /> Refresh
          </button>
        </div>
        {notice && <p className="kp-portal-feedback" role="status">{notice}</p>}
        <section className="kp-portal-notice">
          <span><ShieldCheck size={19} /></span>
          <div><b>Read-only safety</b><p>This page does not contact Paystack, change payment records, post ledger entries, or adjust wallet balances. A flagged record requires separate investigation.</p></div>
        </section>
        <section className="kp-portal-panel">
          <div className="kp-portal-panel-heading">
            <div><h2>Wallet funding records</h2><p>Customer identifiers and payment references are masked.</p></div>
          </div>
          {records.length === 0 ? (
            <p className="kp-portal-empty">No wallet funding records were found, or owner access is not configured.</p>
          ) : records.map((record) => (
            <article className="kp-portal-promo-row" key={record.id}>
              <div className="kp-portal-promo-placeholder"><ShieldCheck size={20} /></div>
              <div className="kp-portal-promo-copy">
                <b>{formatAmount(record.amountMinor, record.currency)} · {label(record.classification)}</b>
                <span>Payment: {label(record.paymentStatus)} · Ledger: {label(record.ledgerStatus)}</span>
                <span>Saved payment-to-ledger link: {label(record.paymentLedgerLinkStatus)}</span>
                <span>Funding request link: {label(record.fundingRequestLinkStatus)}</span>
                <span>Payment document identity: {label(record.paymentDocumentIdentityStatus)}</span>
                <span>Payment reference uniqueness: {label(record.paymentReferenceUniquenessStatus)}</span>
                {record.checkoutState === "abandoned" && (
                  <span>Checkout: abandoned · Payment outcome: {label(record.paymentStatus)}</span>
                )}
                {record.refundStatus && (
                  <span>
                    Refund: {label(record.refundStatus)} · Amount: {formatAmount(record.refundAmountMinor, record.currency)}
                    {record.refundSettlementRequired ? " · Wallet reconciliation required" : ""}
                  </span>
                )}
                <span>Reference: {record.reference} · Customer: {record.ownerUid}</span>
                <span>{record.createdAt ? "Created " + new Date(record.createdAt).toLocaleString() : "Creation time unavailable"}</span>
                {record.ledgerId && <span>Ledger ID: {record.ledgerId}</span>}
              </div>
              <span className="kp-portal-status">{
                record.classification === "reconciled"
                  && record.ledgerStatus === "matching"
                  && record.paymentLedgerLinkStatus === "matching"
                  && ["matching", "not_recorded"].includes(record.fundingRequestLinkStatus)
                  && record.paymentDocumentIdentityStatus === "matching"
                  && record.paymentReferenceUniquenessStatus === "unique"
                  ? "matched" : "review"
              }</span>
            </article>
          ))}
          {hasMore && <div style={{ display: "flex", justifyContent: "center", paddingTop: 16 }}>
            <button type="button" className="kp-portal-secondary" onClick={loadMore} disabled={loadingMore}>
              {loadingMore ? "Loading..." : "Load older payments"}
            </button>
          </div>}
        </section>

        <section className="kp-portal-panel">
          <div className="kp-portal-panel-heading">
            <div>
              <h2>Funding-request reservations</h2>
              <p>Reverse check of each idempotency reservation against its payment parent.</p>
            </div>
          </div>
          {fundingRequestRecords.length === 0 ? (
            <p className="kp-portal-empty">No funding-request reservation records were found.</p>
          ) : fundingRequestRecords.map((record) => (
            <article className="kp-portal-promo-row" key={record.id}>
              <div className="kp-portal-promo-placeholder"><ShieldCheck size={20} /></div>
              <div className="kp-portal-promo-copy">
                <b>{formatAmount(record.amountMinor, record.currency)} · {label(record.integrity)}</b>
                <span>Reservation: {label(record.requestStatus)} · Duplicate reference: {label(record.duplicateReferenceStatus)}</span>
                <span>Reference: {record.reference} · Customer: {record.ownerUid}</span>
                <span>{record.createdAt ? "Created " + new Date(record.createdAt).toLocaleString() : "Creation time unavailable"}</span>
              </div>
              <span className="kp-portal-status">{record.integrity === "matching" && record.duplicateReferenceStatus === "unique" ? "matched" : "review"}</span>
            </article>
          ))}
          {fundingRequestHasMore && <div style={{ display: "flex", justifyContent: "center", paddingTop: 16 }}>
            <button type="button" className="kp-portal-secondary" onClick={loadMoreFundingRequests} disabled={loadingFundingRequestsMore}>
              {loadingFundingRequestsMore ? "Loading..." : "Load older reservations"}
            </button>
          </div>}
        </section>

        <section className="kp-portal-panel">
          <div className="kp-portal-panel-heading">
            <div>
              <h2>Webhook event inbox</h2>
              <p>Read-only queue health, parent-record checks and retry history. Signed payloads and worker lease tokens are never displayed.</p>
            </div>
          </div>
          {webhookEventRecords.length === 0 ? (
            <p className="kp-portal-empty">No retained webhook events were found in this page.</p>
          ) : webhookEventRecords.map((record) => (
            <article className="kp-portal-promo-row" key={record.id}>
              <div className="kp-portal-promo-placeholder"><ShieldCheck size={20} /></div>
              <div className="kp-portal-promo-copy">
                <b>{record.eventType} · {label(record.queueState)}</b>
                <span>Queue: {label(record.status)} · Parent: {record.parentKind} / {label(record.parentIntegrity)}</span>
                <span>Logical delivery: {label(record.deliveryUniquenessStatus)}</span>
                {record.outcome && <span>Worker outcome: {label(record.outcome)}</span>}
                <span>Attempts: {record.attemptCount ?? "Unavailable"} · Reference: {record.reference}</span>
                {record.lastErrorCode && <span>Last error: {label(record.lastErrorCode)}</span>}
                <span>{record.receivedAt ? "Received " + new Date(record.receivedAt).toLocaleString() : "Receipt time unavailable"}</span>
                {record.failedAt && <span>{"Failed " + new Date(record.failedAt).toLocaleString()}</span>}
                {record.completedAt && <span>{"Completed " + new Date(record.completedAt).toLocaleString()}</span>}
                {record.lastAttemptAt && <span>{"Last attempt " + new Date(record.lastAttemptAt).toLocaleString()}</span>}
                {record.nextAttemptAt !== null && <span>{"Next retry / lease expiry " + new Date(record.nextAttemptAt).toLocaleString()}</span>}
              </div>
              <span className="kp-portal-status">{record.needsReview ? "review" : "recorded"}</span>
            </article>
          ))}
          {webhookEventHasMore && <div style={{ display: "flex", justifyContent: "center", paddingTop: 16 }}>
            <button type="button" className="kp-portal-secondary" onClick={loadMoreWebhookEvents} disabled={loadingWebhookEventsMore}>
              {loadingWebhookEventsMore ? "Loading..." : "Load older webhook events"}
            </button>
          </div>}
        </section>
      </div>
    </main>
  );
}

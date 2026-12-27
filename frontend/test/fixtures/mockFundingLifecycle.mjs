/**
 * TEST-ONLY reference model for checkout lifecycle behaviour.
 * It does not call a payment provider, make network requests, or handle credentials.
 */
import {
  getFundingCheckoutDeadline,
  hasFundingCheckoutExpired,
} from "../../lib/fundingAttemptState.mjs";

export function createMockFundingLifecycle({ now = () => Date.now() } = {}) {
  const attempts = new Map();
  const ledger = new Map();
  let activeReference = null;
  let phase = "fund_form";

  function requireAttempt(reference) {
    const attempt = attempts.get(reference);
    if (!attempt) throw new Error("Mock funding attempt not found.");
    return attempt;
  }

  function snapshot() {
    return {
      phase,
      activeReference,
      canStartNewAttempt: activeReference === null && [...attempts.values()].every(
        (attempt) => attempt.status === "credited"
          || attempt.customerCheckoutState !== "abandoned"
          || attempt.abandonmentPersisted,
      ),
      attempts: [...attempts.values()].map((attempt) => ({ ...attempt })),
      ledgerEntries: [...ledger.values()].map((entry) => ({ ...entry })),
      creditCount: ledger.size,
    };
  }

  function beginAttempt({ reference, amountMinor }) {
    if (activeReference !== null) {
      throw new Error("A checkout is already active.");
    }
    const unresolvedAbandonment = [...attempts.values()].some(
      (attempt) => attempt.customerCheckoutState === "abandoned"
        && !attempt.abandonmentPersisted
        && attempt.status !== "credited",
    );
    if (unresolvedAbandonment) {
      throw new Error("The previous checkout closure has not been recorded yet.");
    }
    if (typeof reference !== "string" || !reference.trim() || attempts.has(reference)) {
      throw new Error("A unique mock reference is required.");
    }
    if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
      throw new Error("A positive mock amount is required.");
    }

    attempts.set(reference, {
      reference,
      amountMinor,
      status: "initializing",
      providerStatus: "not_started",
      customerCheckoutState: "open",
      abandonmentReason: null,
      abandonmentPersisted: false,
      checkoutLoadedAt: null,
      checkoutDeadline: null,
      ledgerEntryId: null,
    });
    activeReference = reference;
    phase = "initializing";
    return snapshot();
  }

  function checkoutLoaded(reference) {
    const attempt = requireAttempt(reference);
    if (activeReference !== reference || phase !== "initializing") {
      throw new Error("Only the active initializing attempt can open checkout.");
    }
    const loadedAt = now();
    const deadline = getFundingCheckoutDeadline(loadedAt);
    if (deadline === null) throw new Error("The mock clock returned an invalid timestamp.");

    attempt.checkoutLoadedAt = loadedAt;
    attempt.checkoutDeadline = deadline;
    attempt.providerStatus = "pending";
    attempt.status = "pending";
    phase = "checkout";
    return snapshot();
  }

  function markAbandoned(reference, reason, { persisted = true } = {}) {
    const attempt = requireAttempt(reference);
    if (attempt.status === "credited" || attempt.customerCheckoutState === "completed") {
      return false;
    }

    attempt.status = "abandoned";
    attempt.customerCheckoutState = "abandoned";
    attempt.abandonmentReason = reason;
    attempt.abandonmentPersisted = attempt.abandonmentPersisted || persisted;

    if (activeReference === reference) {
      activeReference = null;
      phase = "fund_form";
    }
    return true;
  }

  function expireCheckout() {
    if (phase !== "checkout" || activeReference === null) return false;
    const attempt = requireAttempt(activeReference);
    if (!hasFundingCheckoutExpired(attempt.checkoutDeadline, now())) return false;
    return markAbandoned(activeReference, "timeout");
  }

  function providerResult(reference, providerStatus) {
    const attempt = requireAttempt(reference);
    if (providerStatus === "success") {
      if (attempt.status === "credited") return false;
      attempt.providerStatus = "success";
      attempt.status = "credited";
      attempt.customerCheckoutState = "completed";
      attempt.abandonmentPersisted = true;
      const ledgerId = "mock-ledger-" + reference;
      if (!ledger.has(reference)) {
        ledger.set(reference, {
          ledgerId,
          reference,
          amountMinor: attempt.amountMinor,
        });
      }
      attempt.ledgerEntryId = ledger.get(reference).ledgerId;
      if (activeReference === reference) {
        activeReference = null;
        phase = "fund_form";
      }
      return true;
    }

    if (providerStatus === "pending") {
      attempt.providerStatus = "pending";
      if (attempt.customerCheckoutState !== "abandoned") attempt.status = "pending";
      return true;
    }

    if (providerStatus === "failed") {
      attempt.providerStatus = "failed";
      attempt.status = "failed";
      if (activeReference === reference) {
        activeReference = null;
        phase = "fund_form";
      }
      return true;
    }

    throw new Error("Unsupported mock provider result.");
  }

  function confirmAbandonmentPersisted(reference) {
    const attempt = requireAttempt(reference);
    if (attempt.customerCheckoutState !== "abandoned" || attempt.status === "credited") {
      return false;
    }
    attempt.abandonmentPersisted = true;
    return true;
  }

  return Object.freeze({
    beginAttempt,
    checkoutLoaded,
    markAbandoned,
    expireCheckout,
    browserBack: (reference, options) => markAbandoned(reference, "browser_back", options),
    leavePage: (reference, options) => markAbandoned(reference, "leave_page", options),
    cancelCheckout: (reference, options) => markAbandoned(reference, "cancelled", options),
    providerResult,
    confirmAbandonmentPersisted,
    snapshot,
  });
}

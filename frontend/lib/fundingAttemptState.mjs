export function getFundingAttemptDisposition(status) {
  if (status === "abandoned") return "release_form";
  if (status === "failed" || status === "cancelled") return "offer_retry";
  return "keep_reference";
}

export function getFundingVerificationFailure(timedOut, errorMessage) {
  if (timedOut) {
    return {
      status: "warning",
      message: "This payment status check took too long. No wallet credit was made by this check. You can try checking again.",
    };
  }
  return {
    status: "error",
    message: typeof errorMessage === "string" && errorMessage.trim()
      ? errorMessage
      : "Unable to verify this payment. Please try again.",
  };
}


export const FUNDING_CHECKOUT_TIMEOUT_MS = 10 * 60 * 1000;

export function getFundingCheckoutDeadline(checkoutLoadedAt) {
  if (!Number.isSafeInteger(checkoutLoadedAt) || checkoutLoadedAt < 0) return null;
  return checkoutLoadedAt + FUNDING_CHECKOUT_TIMEOUT_MS;
}

export function hasFundingCheckoutExpired(deadline, now = Date.now()) {
  return Number.isSafeInteger(deadline) && Number.isFinite(now) && deadline <= now;
}


export function getFundingSuccessMessage(refundStatus) {
  if (refundStatus === "failed") {
    return "KizzPay verified your payment and credited your spending wallet. Paystack could not process the refund request, so no refund was issued and the original payment remains credited.";
  }
  return "KizzPay verified your payment and has credited your spending wallet.";
}

export function getFundingRefundPendingMessage(previouslyCredited) {
  if (previouslyCredited === true) {
    return "Paystack has recorded a refund request for this payment, but it has not been processed yet. The original wallet credit remains unchanged; KizzPay will not add another wallet credit while the refund is pending.";
  }
  return "Paystack has recorded a refund request, but it has not been marked as processed yet. KizzPay will not credit this funding request while the refund is pending.";
}

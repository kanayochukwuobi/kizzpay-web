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

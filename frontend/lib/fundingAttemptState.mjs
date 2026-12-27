export function getFundingAttemptDisposition(status) {
  if (status === "abandoned") return "release_form";
  if (status === "failed" || status === "cancelled") return "offer_retry";
  return "keep_reference";
}

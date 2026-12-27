export type FundingAttemptDisposition = "release_form" | "offer_retry" | "keep_reference";
export type FundingVerificationFailure = {
  status: "warning" | "error";
  message: string;
};
export function getFundingAttemptDisposition(status: string): FundingAttemptDisposition;
export function getFundingVerificationFailure(
  timedOut: boolean,
  errorMessage: string | null,
): FundingVerificationFailure;

export type FundingAttemptDisposition = "release_form" | "offer_retry" | "keep_reference";
export type FundingVerificationFailure = {
  status: "warning" | "error";
  message: string;
};
export const FUNDING_CHECKOUT_TIMEOUT_MS: number;
export function getFundingAttemptDisposition(status: string): FundingAttemptDisposition;
export function getFundingVerificationFailure(
  timedOut: boolean,
  errorMessage: string | null,
): FundingVerificationFailure;
export function getFundingCheckoutDeadline(checkoutLoadedAt: number): number | null;
export function hasFundingCheckoutExpired(deadline: number | null, now?: number): boolean;
export function getFundingSuccessMessage(refundStatus: string | null): string;
export function getFundingRefundPendingMessage(previouslyCredited: boolean | null | undefined): string;

export type FundingAttemptDisposition = "release_form" | "offer_retry" | "keep_reference";
export function getFundingAttemptDisposition(status: string): FundingAttemptDisposition;

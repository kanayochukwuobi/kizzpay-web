"use client";

import AppLoading from "@/components/AppLoading";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, CheckCircle2, ShieldCheck, Wallet } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";

type AuthUserLike = {
  getIdToken: () => Promise<string>;
};

type WalletAccountSummary = {
  walletType: "spend" | "savings";
  currency: "NGN" | "USD" | "GBP";
  balanceMinor: number;
  status: string;
};

type WithdrawalBeneficiary = {
  id: string;
  bankCode: string;
  bankName: string;
  accountName: string;
  accountNumberLast4: string;
  currency: "NGN";
  createdAt: string;
};

type WithdrawalRecord = {
  id: string;
  reference: string;
  amountMinor: number;
  feeMinor: number;
  transferAmountMinor: number;
  currency: "NGN";
  status: string;
  beneficiary: {
    bankName: string;
    accountName: string;
    accountNumberLast4: string;
  };
  createdAt: string;
  settledAt?: string | null;
};

type WithdrawalActionResult = {
  status: "pending" | "successful" | "failed" | "reversed" | string;
  message: string;
  request: WithdrawalRecord;
};

const apiBase = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";

async function apiRequest<T>(
  user: AuthUserLike,
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const token = await user.getIdToken();
  const headers = new Headers(init.headers);
  headers.set("Authorization", "Bearer " + token);
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");

  const response = await fetch(apiBase + path, {
    ...init,
    headers,
    cache: "no-store",
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = typeof payload?.error === "string"
      ? payload.error
      : "The withdrawal service is temporarily unavailable.";
    throw new Error(message);
  }
  return payload as T;
}

function formatNaira(amountMinor: number) {
  return new Intl.NumberFormat("en-NG", {
    style: "currency",
    currency: "NGN",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amountMinor / 100);
}

function parseNairaAmount(value: string): number | null {
  const cleaned = value.trim().replaceAll(",", "");
  if (!/^\d+(?:\.\d{1,2})?$/.test(cleaned)) return null;
  const amount = Number(cleaned);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const minor = Math.round(amount * 100);
  return Number.isSafeInteger(minor) && minor > 0 ? minor : null;
}

export default function WithdrawPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [balanceMinor, setBalanceMinor] = useState<number | null>(null);
  const [balanceLoading, setBalanceLoading] = useState(true);
  const [balanceError, setBalanceError] = useState("");
  const [withdrawalEnabled, setWithdrawalEnabled] = useState(false);
  const [withdrawalFeeMinor, setWithdrawalFeeMinor] = useState<number | null>(null);
  const [withdrawalMinimumMinor, setWithdrawalMinimumMinor] = useState<number | null>(null);
  const [settingsLoading, setSettingsLoading] = useState(true);
  const [amount, setAmount] = useState("");
  const [showReview, setShowReview] = useState(false);

  const [beneficiaries, setBeneficiaries] = useState<WithdrawalBeneficiary[]>([]);
  const [selectedBeneficiaryId, setSelectedBeneficiaryId] = useState("");
  const [beneficiaryLoading, setBeneficiaryLoading] = useState(true);
  const [addingTestAccount, setAddingTestAccount] = useState(false);
  const [beneficiaryError, setBeneficiaryError] = useState("");

  const [pinStatus, setPinStatus] = useState<{ available: boolean; isSet: boolean } | null>(null);
  const [pinStatusLoading, setPinStatusLoading] = useState(true);
  const [pinStatusError, setPinStatusError] = useState("");
  const [transactionPin, setTransactionPin] = useState("");
  const [confirmTransactionPin, setConfirmTransactionPin] = useState("");
  const [submissionNotice, setSubmissionNotice] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [submissionError, setSubmissionError] = useState("");
  const [submissionKey, setSubmissionKey] = useState("");
  const [actionResult, setActionResult] = useState<WithdrawalActionResult | null>(null);

  useEffect(() => {
    if (!loading && !user) router.replace("/login");
  }, [loading, user, router]);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    setPinStatusLoading(true);
    setPinStatusError("");
    apiRequest<{ available: boolean; isSet: boolean }>(user, "/api/security/transaction-pin/status")
      .then((status) => {
        if (!cancelled) setPinStatus(status);
      })
      .catch((error) => {
        if (!cancelled) {
          setPinStatus({ available: false, isSet: false });
          setPinStatusError(error instanceof Error ? error.message : "Transaction PIN security is unavailable.");
        }
      })
      .finally(() => {
        if (!cancelled) setPinStatusLoading(false);
      });
    return () => { cancelled = true; };
  }, [user]);

  useEffect(() => {
    const syncTheme = () => setTheme(
      localStorage.getItem("kizzpay-dashboard-theme") === "dark" ? "dark" : "light",
    );
    syncTheme();
    window.addEventListener("storage", syncTheme);
    window.addEventListener("kizzpay-theme-change", syncTheme);
    return () => {
      window.removeEventListener("storage", syncTheme);
      window.removeEventListener("kizzpay-theme-change", syncTheme);
    };
  }, []);

  useEffect(() => {
    if (!user) return;
    const controller = new AbortController();
    let cancelled = false;

    async function loadSpendBalance() {
      setBalanceLoading(true);
      setBalanceError("");
      try {
        const data = await apiRequest<{ wallets?: WalletAccountSummary[] }>(user!, "/api/wallets", {
          signal: controller.signal,
        });
        const spendWallet = (Array.isArray(data.wallets) ? data.wallets : [])
          .find((wallet) => wallet.walletType === "spend" && wallet.currency === "NGN");
        if (!spendWallet || !Number.isSafeInteger(spendWallet.balanceMinor)
          || spendWallet.balanceMinor < 0) {
          throw new Error("Your Spend Wallet balance is unavailable.");
        }
        if (!cancelled) setBalanceMinor(spendWallet.balanceMinor);
      } catch (error) {
        if (cancelled || (error instanceof Error && error.name === "AbortError")) return;
        if (!cancelled) setBalanceError(error instanceof Error ? error.message : "Unable to load your wallet balance.");
      } finally {
        if (!cancelled) setBalanceLoading(false);
      }
    }

    void loadSpendBalance();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [user]);

  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;

    async function loadWithdrawalSettings() {
      setSettingsLoading(true);
      try {
        const response = await fetch(apiBase + "/api/platform/features", {
          cache: "no-store",
          signal: controller.signal,
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Unable to load withdrawal settings.");
        const fee = data.withdrawalFeeMinor;
        if (!cancelled) {
          setWithdrawalEnabled(data.withdrawalEnabled === true);
          setWithdrawalFeeMinor(Number.isSafeInteger(fee) && fee >= 0 ? fee : 0);
          const minimum = data.withdrawalMinimumMinor;
          setWithdrawalMinimumMinor(Number.isSafeInteger(minimum) && minimum > 0 ? minimum : null);
        }
      } catch {
        if (!cancelled) {
          setWithdrawalEnabled(false);
          setWithdrawalFeeMinor(null);
          setWithdrawalMinimumMinor(null);
        }
      } finally {
        if (!cancelled) setSettingsLoading(false);
      }
    }

    void loadWithdrawalSettings();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, []);

  useEffect(() => {
    if (!user) return;
    const controller = new AbortController();
    let cancelled = false;

    async function loadBeneficiaries() {
      setBeneficiaryLoading(true);
      setBeneficiaryError("");
      try {
        const data = await apiRequest<{ beneficiaries?: WithdrawalBeneficiary[] }>(
          user!,
          "/api/withdrawals/beneficiaries",
          { signal: controller.signal },
        );
        if (cancelled) return;
        const saved = Array.isArray(data.beneficiaries) ? data.beneficiaries : [];
        setBeneficiaries(saved);
        setSelectedBeneficiaryId(saved[0]?.id || "");
      } catch (error) {
        if (!cancelled && !(error instanceof Error && error.name === "AbortError")) {
          setBeneficiaryError(error instanceof Error ? error.message : "Saved Test Mode bank account could not be loaded.");
        }
      } finally {
        if (!cancelled) setBeneficiaryLoading(false);
      }
    }

    void loadBeneficiaries();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [user]);

  const amountMinor = useMemo(() => parseNairaAmount(amount), [amount]);
  const amountError = useMemo(() => {
    if (!amount.trim()) return "";
    if (amountMinor === null) return "Enter a valid amount.";
    if (withdrawalMinimumMinor === null) return "The minimum withdrawal is not configured.";
    if (amountMinor < withdrawalMinimumMinor) {
      return `Minimum withdrawal is ${formatNaira(withdrawalMinimumMinor)}.`;
    }
    if (withdrawalFeeMinor === null) return "Withdrawal fee is unavailable.";
    if (amountMinor <= withdrawalFeeMinor) {
      return "The amount must be greater than the withdrawal fee.";
    }
    if (balanceMinor !== null && amountMinor > balanceMinor) {
      return "Amount exceeds your available balance.";
    }
    return "";
  }, [amount, amountMinor, balanceMinor, withdrawalMinimumMinor, withdrawalFeeMinor]);

  const receiveAmountMinor = amountMinor !== null && withdrawalFeeMinor !== null
    ? amountMinor - withdrawalFeeMinor : null;
  const selectedBeneficiary = beneficiaries.find((item) => item.id === selectedBeneficiaryId) || null;
  const canContinue = !settingsLoading && !balanceLoading && withdrawalEnabled
    && balanceMinor !== null && amountMinor !== null && !amountError
    && selectedBeneficiary !== null && receiveAmountMinor !== null && receiveAmountMinor > 0
    && !pinStatusLoading && pinStatus?.available === true;

  async function refreshWalletBalance() {
    if (!user) return;
    try {
      const data = await apiRequest<{ wallets?: WalletAccountSummary[] }>(user, "/api/wallets");
      const spendWallet = (data.wallets || []).find(
        (wallet) => wallet.walletType === "spend" && wallet.currency === "NGN",
      );
      if (spendWallet && Number.isSafeInteger(spendWallet.balanceMinor) && spendWallet.balanceMinor >= 0) {
        setBalanceMinor(spendWallet.balanceMinor);
        setBalanceError("");
      }
    } catch (error) {
      setBalanceError(error instanceof Error ? error.message : "Wallet balance refresh failed.");
    }
  }

  async function addTestBankAccount() {
    if (!user || addingTestAccount) return;
    setAddingTestAccount(true);
    setBeneficiaryError("");
    try {
      const data = await apiRequest<{ beneficiary: WithdrawalBeneficiary }>(
        user,
        "/api/withdrawals/beneficiaries/test-account",
        { method: "POST", body: JSON.stringify({}) },
      );
      setBeneficiaries((current) => {
        const next = [data.beneficiary, ...current.filter((item) => item.id !== data.beneficiary.id)];
        return next;
      });
      setSelectedBeneficiaryId(data.beneficiary.id);
    } catch (error) {
      setBeneficiaryError(error instanceof Error ? error.message : "The Paystack test bank account could not be verified.");
    } finally {
      setAddingTestAccount(false);
    }
  }

  function openReview() {
    setSubmissionError("");
    setSubmissionKey(window.crypto.randomUUID());
    setShowReview(true);
  }

  async function submitTestWithdrawal() {
    if (!user || !selectedBeneficiary || !submissionKey || submitting || !canContinue
      || !/^\d{4}$/.test(transactionPin)) return;
    if (!pinStatus?.isSet && transactionPin !== confirmTransactionPin) {
      setSubmissionError("The PIN entries do not match.");
      return;
    }
    setSubmitting(true);
    setSubmissionError("");
    setSubmissionNotice("");
    try {
      if (!pinStatus?.isSet) {
        await apiRequest(user, "/api/security/transaction-pin", {
          method: "POST",
          body: JSON.stringify({ pin: transactionPin, confirmPin: confirmTransactionPin }),
        });
        setPinStatus({ available: true, isSet: true });
        setConfirmTransactionPin("");
      }

      const result = await apiRequest<WithdrawalActionResult>(
        user,
        "/api/withdrawals/requests",
        {
          method: "POST",
          headers: { "Idempotency-Key": submissionKey },
          body: JSON.stringify({
            amount,
            beneficiaryId: selectedBeneficiary.id,
            pin: transactionPin,
          }),
        },
      );
      setActionResult(result);
      setShowReview(false);
      setSubmissionNotice(result.status === "successful"
        ? "Withdrawal completed. See History for the record."
        : "Withdrawal submitted and awaiting confirmation. See History for its status.");
      setAmount("");
      setTransactionPin("");
      setConfirmTransactionPin("");
      await refreshWalletBalance();
    } catch (error) {
      setSubmissionError(error instanceof Error ? error.message : "The Test Mode withdrawal could not be submitted.");
    } finally {
      setSubmitting(false);
    }
  }



  if (loading || !user) return <AppLoading message="Loading your KizzPay account..." />;

  return (
    <main className="kp-dashboard kp-wallet-flow-page kp-withdraw-page" data-theme={theme}>
      <div className="kp-wallet-flow-inner kp-withdraw-inner">
        <header className="kp-wallet-page-header kp-customer-page-header kp-withdraw-page-header">
          <Link href="/dashboard" className="kp-wallet-flow-back" aria-label="Back to dashboard">
            <ArrowLeft size={23} />
          </Link>
          <h1>Withdraw funds</h1>
          <Link href="/dashboard/withdraw/history" className="kp-withdraw-top-history">History</Link>
        </header>

        <section className="kp-withdraw-card">
          <div className="kp-withdraw-source-card">
            <span className="kp-withdraw-source-icon"><Wallet size={21} /></span>
            <div className="kp-withdraw-source-copy">
              <strong>Spend Wallet</strong>
              <span>NGN · Nigerian Naira</span>
            </div>
            <div className="kp-withdraw-balance">
              <small>Available balance</small>
              <strong>
                {balanceLoading ? "Loading..." : balanceMinor === null ? "Unavailable" : formatNaira(balanceMinor)}
              </strong>
            </div>
          </div>

          {balanceError ? <p className="kp-withdraw-inline-error" role="alert">{balanceError}</p> : null}

          <label className="kp-withdraw-field">
            <span>Enter amount</span>
            <div className="kp-withdraw-amount-input">
              <span>₦</span>
              <input
                type="text"
                inputMode="decimal"
                autoComplete="off"
                value={amount}
                onChange={(event) => setAmount(event.target.value)}
                placeholder="0.00"
                aria-label="Withdrawal amount in Nigerian naira"
                aria-invalid={Boolean(amountError)}
                disabled={!withdrawalEnabled || settingsLoading || Boolean(actionResult?.status === "pending")}
              />
              <small>NGN</small>
            </div>
          </label>
          {amountError ? <p className="kp-withdraw-field-hint" role="alert">{amountError}</p> : null}

          <p className="kp-withdraw-field-hint kp-withdraw-muted-hint">
            The fee is deducted from the amount you enter. The amount shown below is what remains after the fee.
          </p>
          <p className="kp-withdraw-field-hint kp-withdraw-muted-hint">
            Minimum withdrawal: {settingsLoading ? "Loading..." : withdrawalMinimumMinor === null ? "Unavailable" : formatNaira(withdrawalMinimumMinor)}.
          </p>

          <div className="kp-withdraw-fee-row">
            <span>Withdrawal fee</span>
            <strong>
              {settingsLoading ? "Loading..." : withdrawalFeeMinor === null ? "Unavailable" : formatNaira(withdrawalFeeMinor)}
            </strong>
          </div>

          <div className="kp-withdraw-net-row">
            <span>You will receive</span>
            <strong>
              {receiveAmountMinor === null || receiveAmountMinor < 0 ? "—" : formatNaira(receiveAmountMinor)}
            </strong>
          </div>

          <div className="kp-withdraw-destination">
            <div className="kp-withdraw-section-heading">
              <div>
                <h2>Destination account</h2>
                <p>Only the official Paystack Test Mode bank account is available while testing.</p>
              </div>
              <ShieldCheck size={20} />
            </div>

            <div className="kp-withdraw-test-account">
              <div>
                <strong>Zenith Bank · Test Mode</strong>
                <span>Account number · 1000000001</span>
              </div>
              <span className="kp-withdraw-test-tag">TEST</span>
            </div>

            {beneficiaryLoading ? (
              <p className="kp-withdraw-status">Checking your saved Test Mode beneficiary...</p>
            ) : selectedBeneficiary ? (
              <div className="kp-withdraw-beneficiary">
                <div>
                  <small>Verified account name</small>
                  <strong>{selectedBeneficiary.accountName}</strong>
                  <span>{selectedBeneficiary.bankName} ···· {selectedBeneficiary.accountNumberLast4}</span>
                </div>
                <CheckCircle2 size={19} />
              </div>
            ) : (
              <button
                type="button"
                className="kp-withdraw-secondary-action"
                onClick={addTestBankAccount}
                disabled={!withdrawalEnabled || settingsLoading || addingTestAccount}
              >
                {addingTestAccount ? "Verifying test account..." : "Verify and add test bank account"}
              </button>
            )}

            {beneficiaryError ? <p className="kp-withdraw-inline-error" role="alert">{beneficiaryError}</p> : null}
            <p className="kp-withdraw-footnote">
              This is a simulated Paystack test beneficiary. No real bank account is used and no real money moves.
            </p>
          </div>

          {!settingsLoading && !withdrawalEnabled ? (
            <p className="kp-withdraw-status" role="status">Withdrawals are currently unavailable.</p>
          ) : null}

          <button
            type="button"
            className="kp-fund-button"
            onClick={openReview}
            disabled={!canContinue || Boolean(actionResult?.status === "pending")}
          >
            Continue
          </button>
          <p className="kp-withdraw-helper">
            Review the destination, amount and fee before submitting your Test Mode withdrawal.
          </p>
        </section>

        {submissionNotice ? (
          <p className="kp-withdraw-status" role="status">{submissionNotice}</p>
        ) : null}
        {pinStatusError ? (
          <p className="kp-withdraw-inline-error" role="alert">{pinStatusError}</p>
        ) : null}
        {!pinStatusLoading && pinStatus?.available === false && !pinStatusError ? (
          <p className="kp-withdraw-inline-error" role="alert">
            Transaction PIN security is not configured on this development backend. Withdrawal submission is disabled until it is configured.
          </p>
        ) : null}

        {showReview ? (
          <div
            className="kp-withdraw-review-backdrop"
            role="presentation"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget && !submitting) setShowReview(false);
            }}
          >
            <section
              className="kp-withdraw-review-dialog"
              role="dialog"
              aria-modal="true"
              aria-labelledby="kp-withdraw-review-title"
            >
              <h2 id="kp-withdraw-review-title">Review withdrawal</h2>
              <p>Check the destination and amounts before submitting this test transfer.</p>

              <div className="kp-withdraw-review-beneficiary">
                <span>Destination account</span>
                <strong>{selectedBeneficiary?.accountName || "Not verified"}</strong>
                <small>{selectedBeneficiary?.bankName} ···· {selectedBeneficiary?.accountNumberLast4}</small>
              </div>

              <div className="kp-withdraw-review-lines">
                <div><span>Amount entered</span><strong>{amountMinor === null ? "—" : formatNaira(amountMinor)}</strong></div>
                <div><span>Withdrawal fee</span><strong>{withdrawalFeeMinor === null ? "—" : formatNaira(withdrawalFeeMinor)}</strong></div>
                <div className="kp-withdraw-review-net">
                  <span>You will receive</span>
                  <strong>{receiveAmountMinor === null ? "—" : formatNaira(receiveAmountMinor)}</strong>
                </div>
              </div>

              <p className="kp-withdraw-review-notice">
                Test Mode only. This submits a simulated transfer through Paystack and does not move real money.
              </p>

              <label className="kp-withdraw-field kp-withdraw-pin-field">
                <span>{pinStatus?.isSet ? "Transaction PIN" : "Create a four-digit transaction PIN"}</span>
                <input
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={4}
                  value={transactionPin}
                  onChange={(event) => setTransactionPin(event.target.value.replace(/\D/g, "").slice(0, 4))}
                  placeholder="••••"
                  aria-label="Four-digit transaction PIN"
                />
              </label>
              {!pinStatus?.isSet ? (
                <label className="kp-withdraw-field kp-withdraw-pin-field">
                  <span>Confirm transaction PIN</span>
                  <input
                    type="password"
                    inputMode="numeric"
                    autoComplete="off"
                    maxLength={4}
                    value={confirmTransactionPin}
                    onChange={(event) => setConfirmTransactionPin(event.target.value.replace(/\D/g, "").slice(0, 4))}
                    placeholder="••••"
                    aria-label="Confirm four-digit transaction PIN"
                  />
                </label>
              ) : null}
              <p className="kp-withdraw-pin-helper">
                This PIN confirms your withdrawal. Keep it private; it is never shown to an administrator.
              </p>
              {submissionError ? <p className="kp-withdraw-inline-error" role="alert">{submissionError}</p> : null}

              <div className="kp-withdraw-review-actions">
                <button
                  type="button"
                  className="kp-withdraw-secondary-action"
                  onClick={() => setShowReview(false)}
                  disabled={submitting}
                >
                  Back to edit
                </button>
                <button
                  type="button"
                  className="kp-fund-button"
                  onClick={submitTestWithdrawal}
                  disabled={submitting || !canContinue || !submissionKey
                    || !/^\d{4}$/.test(transactionPin)
                    || (!pinStatus?.isSet && transactionPin !== confirmTransactionPin)}
                >
                  {submitting ? "Submitting test transfer..." : "Submit test withdrawal"}
                </button>
              </div>
            </section>
          </div>
        ) : null}
      </div>
    </main>
  );
}

/**
 * Paystack Test Mode adapter for KizzPay wallet funding and withdrawal transfers.
 *
 * This adapter accepts Paystack Test Mode secret or restricted API keys only. It never logs credentials
 * or provider response bodies. Live payment processing is intentionally
 * unsupported by this module.
 */

const PAYSTACK_API = "https://api.paystack.co";
const REFUND_PAGE_SIZE = 100;
// Two pages keep the per-refund Firestore journal transaction bounded.
const MAX_REFUND_PAGES = 2;

function providerError(code = "PAYMENT_PROVIDER_UNAVAILABLE") {
  const error = new Error("The payment provider is temporarily unavailable.");
  error.code = code;
  return error;
}

function requireTestSecret(secretKey) {
  if (typeof secretKey !== "string" || !/^(?:sk|rk)_test_[A-Za-z0-9]+$/.test(secretKey)) {
    throw new TypeError("A valid Paystack Test Mode API key is required.");
  }
}

function validEmail(email) {
  return typeof email === "string"
    && email.length <= 254
    && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function parseTransactionMetadata(value) {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return { metadata: value, malformed: false };
  }
  if (typeof value === "string" && value.trim()) {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? { metadata: parsed, malformed: false }
        : { metadata: {}, malformed: true };
    } catch {
      return { metadata: {}, malformed: true };
    }
  }
  return { metadata: {}, malformed: false };
}

function safeMinorUnits(value) {
  const parsed = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

async function readPaystackResponse(response, { allowNoData = false, includeMeta = false } = {}) {
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw providerError();
  }
  if (!response.ok || payload?.status !== true || (!allowNoData && !payload?.data)) {
    const code = response.status === 401 || response.status === 403
      ? "PAYMENT_PROVIDER_AUTHORIZATION_FAILED"
      : response.status === 429
        ? "PAYMENT_PROVIDER_RATE_LIMITED"
        : "PAYMENT_PROVIDER_UNAVAILABLE";
    throw providerError(code);
  }
  if (allowNoData) return payload;
  return includeMeta ? { data: payload.data, meta: payload.meta } : payload.data;
}

export function createPaystackTestProvider({ secretKey, callbackUrl, fetchImpl = globalThis.fetch }) {
  requireTestSecret(secretKey);
  if (typeof fetchImpl !== "function") {
    throw new TypeError("A fetch implementation is required.");
  }

  async function request(path, options = {}, responseOptions = {}) {
    let response;
    try {
      response = await fetchImpl(`${PAYSTACK_API}${path}`, {
        ...options,
        headers: {
          Authorization: `Bearer ${secretKey}`,
          Accept: "application/json",
          ...(options.headers || {}),
        },
        signal: options.signal || AbortSignal.timeout(15000),
      });
    } catch {
      throw providerError();
    }
    if (path.startsWith("/transfer/verify/") && response.status === 404) {
      throw providerError("TRANSFER_NOT_FOUND");
    }
    return readPaystackResponse(response, responseOptions);
  }

  return Object.freeze({
    name: "paystack_test",

    async listBanks() {
      const data = await request("/bank?currency=NGN");
      if (!Array.isArray(data)) throw providerError("PAYMENT_PROVIDER_RESPONSE_INVALID");
      return Object.freeze(data
        .filter((bank) => bank && bank.active === true
          && typeof bank.code === "string" && /^[A-Za-z0-9_-]{1,16}$/.test(bank.code)
          && typeof bank.name === "string" && bank.name.trim().length > 0)
        .map((bank) => Object.freeze({
          code: bank.code,
          name: bank.name.trim().slice(0, 100),
          longName: typeof bank.longname === "string" ? bank.longname.trim().slice(0, 120) : bank.name.trim().slice(0, 100),
        })));
    },

    async resolveBankAccount({ accountNumber, bankCode }) {
      if (typeof accountNumber !== "string" || !/^\d{10}$/.test(accountNumber)
        || typeof bankCode !== "string" || !/^[A-Za-z0-9_-]{1,16}$/.test(bankCode)) {
        throw new TypeError("A valid ten-digit account number and bank code are required.");
      }
      const query = new URLSearchParams({ account_number: accountNumber, bank_code: bankCode });
      const data = await request("/bank/resolve?" + query.toString());
      if (data.account_number !== accountNumber
        || typeof data.account_name !== "string" || data.account_name.trim().length < 2
        || data.account_name.trim().length > 120) {
        throw providerError("PAYMENT_PROVIDER_RESPONSE_INVALID");
      }
      return Object.freeze({
        accountNumber,
        accountName: data.account_name.trim(),
      });
    },

    async createTransferRecipient({ accountNumber, bankCode, accountName, bankName }) {
      if (typeof accountNumber !== "string" || !/^\d{10}$/.test(accountNumber)
        || typeof bankCode !== "string" || !/^[A-Za-z0-9_-]{1,16}$/.test(bankCode)
        || typeof accountName !== "string" || accountName.trim().length < 2
        || accountName.trim().length > 120
        || typeof bankName !== "string" || bankName.trim().length < 2 || bankName.trim().length > 100) {
        throw new TypeError("Verified Nigerian bank account details are required.");
      }
      const data = await request("/transferrecipient", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "nuban",
          name: accountName.trim(),
          account_number: accountNumber,
          bank_code: bankCode,
          currency: "NGN",
        }),
      });
      const details = data.details && typeof data.details === "object" ? data.details : {};
      if (data.domain !== "test"
        || data.type !== "nuban" || data.currency !== "NGN"
        || typeof data.recipient_code !== "string" || !/^RCP_[A-Za-z0-9_-]{4,100}$/.test(data.recipient_code)
        || !Number.isSafeInteger(data.id) || data.id <= 0
        || details.account_number !== accountNumber
        || details.bank_code !== bankCode
        || (typeof data.name === "string" && data.name.trim().toLowerCase() !== accountName.trim().toLowerCase())) {
        throw providerError("PAYMENT_PROVIDER_RESPONSE_INVALID");
      }
      return Object.freeze({
        recipientCode: data.recipient_code,
        recipientId: data.id,
        accountName: accountName.trim(),
        bankCode,
        bankName: typeof details.bank_name === "string" && details.bank_name.trim()
          ? details.bank_name.trim().slice(0, 100) : bankName.trim(),
        accountNumberLast4: accountNumber.slice(-4),
        domain: data.domain,
      });
    },

    async initiateTransfer({ reference, amountMinor, recipientCode }) {
      if (typeof reference !== "string" || !/^kizzpay_wd_[a-f0-9]{32}$/.test(reference)) {
        throw new TypeError("A valid KizzPay withdrawal reference is required.");
      }
      if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
        throw new TypeError("A positive NGN transfer amount is required.");
      }
      if (typeof recipientCode !== "string" || !/^RCP_[A-Za-z0-9_-]{4,100}$/.test(recipientCode)) {
        throw new TypeError("A valid saved transfer recipient is required.");
      }
      const data = await request("/transfer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source: "balance",
          amount: amountMinor,
          reference,
          recipient: recipientCode,
          reason: "KizzPay Test Mode withdrawal",
        }),
      });
      const status = typeof data.status === "string" ? data.status.toLowerCase() : "";
      if (data.domain !== "test" || data.reference !== reference
        || data.amount !== amountMinor || data.currency !== "NGN"
        || !["success", "pending", "otp", "failed", "reversed"].includes(status)) {
        throw providerError("PAYMENT_PROVIDER_RESPONSE_INVALID");
      }
      return Object.freeze({
        reference,
        amountMinor,
        currency: "NGN",
        status,
        transferCode: typeof data.transfer_code === "string"
          && /^TRF_[A-Za-z0-9_-]{4,100}$/.test(data.transfer_code) ? data.transfer_code : null,
        domain: data.domain,
      });
    },

    async finalizeTransfer({ transferCode, otp, expectedReference, expectedAmountMinor }) {
      if (typeof transferCode !== "string" || !/^TRF_[A-Za-z0-9_-]{4,100}$/.test(transferCode)
        || typeof otp !== "string" || !/^\d{6}$/.test(otp)
        || typeof expectedReference !== "string" || !/^kizzpay_wd_[a-f0-9]{32}$/.test(expectedReference)
        || !Number.isSafeInteger(expectedAmountMinor) || expectedAmountMinor <= 0) {
        throw new TypeError("Valid Test Mode transfer approval details are required.");
      }
      const data = await request("/transfer/finalize_transfer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ transfer_code: transferCode, otp }),
      });
      const status = typeof data.status === "string" ? data.status.toLowerCase() : "";
      if (data.domain !== "test" || data.transfer_code !== transferCode
        || data.reference !== expectedReference || data.amount !== expectedAmountMinor
        || data.currency !== "NGN" || !["success", "pending", "otp"].includes(status)) {
        throw providerError("PAYMENT_PROVIDER_RESPONSE_INVALID");
      }
      return Object.freeze({
        domain: data.domain,
        transferCode: data.transfer_code,
        reference: data.reference,
        amountMinor: data.amount,
        currency: data.currency,
        status,
      });
    },

    async resendTransferOtp({ transferCode }) {
      if (typeof transferCode !== "string" || !/^TRF_[A-Za-z0-9_-]{4,100}$/.test(transferCode)) {
        throw new TypeError("A valid Test Mode transfer code is required.");
      }
      await request("/transfer/resend_otp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ transfer_code: transferCode, reason: "resend_otp" }),
      }, { allowNoData: true });
      return Object.freeze({ requested: true });
    },

    async verifyTransfer({
      reference, expectedAmountMinor, expectedRecipientCode, expectedBankCode, expectedAccountNumberLast4,
    }) {
      if (typeof reference !== "string" || !/^kizzpay_wd_[a-f0-9]{32}$/.test(reference)) {
        throw new TypeError("A valid KizzPay withdrawal reference is required.");
      }
      if (!Number.isSafeInteger(expectedAmountMinor) || expectedAmountMinor <= 0
        || typeof expectedRecipientCode !== "string" || !/^RCP_[A-Za-z0-9_-]{4,100}$/.test(expectedRecipientCode)
        || typeof expectedBankCode !== "string" || !/^[A-Za-z0-9_-]{1,16}$/.test(expectedBankCode)
        || typeof expectedAccountNumberLast4 !== "string" || !/^\d{4}$/.test(expectedAccountNumberLast4)) {
        throw new TypeError("Valid expected transfer details are required.");
      }
      const data = await request("/transfer/verify/" + encodeURIComponent(reference));
      const status = typeof data.status === "string" ? data.status.toLowerCase() : "unknown";
      const recipient = data.recipient && typeof data.recipient === "object" ? data.recipient : null;
      const details = recipient?.details && typeof recipient.details === "object" ? recipient.details : null;
      const recipientMismatch = !recipient || recipient.domain !== "test"
        || recipient.type !== "nuban" || recipient.currency !== "NGN"
        || recipient.recipient_code !== expectedRecipientCode
        || details?.bank_code !== expectedBankCode
        || typeof details?.account_number !== "string"
        || !details.account_number.endsWith(expectedAccountNumberLast4);
      const reason = data.domain !== "test" ? "wrong_provider_environment"
        : data.reference !== reference ? "reference_mismatch"
          : data.amount !== expectedAmountMinor ? "amount_mismatch"
            : data.currency !== "NGN" ? "currency_mismatch"
              : recipientMismatch ? "recipient_mismatch" : null;
      const normalizedStatus = reason !== null ? "pending"
        : status === "success" ? "successful"
          : status === "failed" || status === "abandoned" ? "failed"
            : status === "reversed" ? "reversed"
              : "pending";
      return Object.freeze({
        verified: normalizedStatus === "successful",
        status: normalizedStatus,
        providerStatus: status,
        reason,
        reference: typeof data.reference === "string" ? data.reference : null,
        amountMinor: Number.isSafeInteger(data.amount) ? data.amount : null,
        currency: typeof data.currency === "string" ? data.currency : null,
        transferCode: typeof data.transfer_code === "string"
          && /^TRF_[A-Za-z0-9_-]{4,100}$/.test(data.transfer_code) ? data.transfer_code : null,
        recipientCode: typeof recipient?.recipient_code === "string"
          && /^RCP_[A-Za-z0-9_-]{4,100}$/.test(recipient.recipient_code)
          ? recipient.recipient_code : null,
        domain: typeof data.domain === "string" ? data.domain : null,
      });
    },

    async initialize({ reference, amountMinor, currency, customerUid, customerEmail }) {
      if (typeof reference !== "string" || !/^kizzpay_[a-f0-9]{32}$/.test(reference)) {
        throw new TypeError("A valid KizzPay payment reference is required.");
      }
      if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0 || currency !== "NGN") {
        throw new TypeError("Paystack Test Mode requires a positive NGN amount in minor units.");
      }
      if (typeof customerUid !== "string" || !customerUid.trim()) {
        throw new TypeError("An authenticated customer is required.");
      }
      if (!validEmail(customerEmail)) {
        throw new TypeError("A verified customer email is required for Paystack checkout.");
      }

      const data = await request("/transaction/initialize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: customerEmail,
          amount: amountMinor,
          currency: "NGN",
          reference,
          ...(callbackUrl ? { callback_url: callbackUrl } : {}),
          metadata: {
            customer_uid: customerUid.trim(),
            kizzpay_reference: reference,
            ...(callbackUrl ? {
              cancel_action: (() => {
                const cancelUrl = new URL(callbackUrl);
                cancelUrl.searchParams.set("cancelled", "1");
                cancelUrl.searchParams.set("reference", reference);
                return cancelUrl.toString();
              })(),
            } : {}),
          },
        }),
      });

      let checkoutUrl;
      try {
        checkoutUrl = new URL(data.authorization_url);
      } catch {
        throw providerError();
      }
      if (data.reference !== reference
        || typeof data.access_code !== "string" || !data.access_code.trim()
        || checkoutUrl.protocol !== "https:"
        || checkoutUrl.hostname !== "checkout.paystack.com"
        || (checkoutUrl.port && checkoutUrl.port !== "443")
        || checkoutUrl.username || checkoutUrl.password) {
        throw providerError();
      }

      return Object.freeze({
        reference,
        status: "pending",
        authorizationUrl: data.authorization_url,
        accessCode: typeof data.access_code === "string" && data.access_code.trim()
          ? data.access_code.trim() : null,
        message: "Continue to Paystack Test Mode checkout.",
      });
    },

    async listRefundsForTransaction({
      transactionId, expectedAmountMinor, expectedCurrency = "NGN",
    }) {
      if (!Number.isSafeInteger(transactionId) || transactionId <= 0
        || !Number.isSafeInteger(expectedAmountMinor) || expectedAmountMinor <= 0 || expectedCurrency !== "NGN") {
        throw new TypeError("Valid Test Mode transaction details are required for refund lookup.");
      }

      const parsePageNumber = (value) => {
        const parsed = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
        return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
      };
      const readPage = async (pageNumber) => {
        const response = await request(
          `/refund?transaction=${encodeURIComponent(String(transactionId))}&perPage=${REFUND_PAGE_SIZE}&page=${pageNumber}`,
          {},
          { includeMeta: true },
        );
        if (!response || !Array.isArray(response.data) || !response.meta || typeof response.meta !== "object") {
          throw providerError("PAYMENT_PROVIDER_RESPONSE_INVALID");
        }
        const meta = {
          total: parsePageNumber(response.meta.total),
          skipped: parsePageNumber(response.meta.skipped),
          perPage: parsePageNumber(response.meta.perPage),
          page: parsePageNumber(response.meta.page),
          pageCount: parsePageNumber(response.meta.pageCount),
        };
        const expectedSkipped = (pageNumber - 1) * REFUND_PAGE_SIZE;
        const expectedRecordCount = meta.total === null
          ? null : Math.min(REFUND_PAGE_SIZE, Math.max(0, meta.total - expectedSkipped));
        if (Object.values(meta).some((value) => value === null)
          || meta.perPage !== REFUND_PAGE_SIZE || meta.page !== pageNumber
          || meta.skipped !== expectedSkipped
          || response.data.length !== expectedRecordCount) {
          throw providerError("PAYMENT_PROVIDER_RESPONSE_INVALID");
        }
        return { records: response.data, meta };
      };

      const firstPage = await readPage(1);
      const expectedPageCount = Math.ceil(firstPage.meta.total / REFUND_PAGE_SIZE);
      const emptyPageCountIsValid = firstPage.meta.total === 0
        && [0, 1].includes(firstPage.meta.pageCount);
      if ((!emptyPageCountIsValid && firstPage.meta.pageCount !== expectedPageCount)
        || firstPage.meta.pageCount > MAX_REFUND_PAGES) {
        throw providerError("PAYMENT_PROVIDER_RESPONSE_INVALID");
      }

      const allRecords = [...firstPage.records];
      for (let pageNumber = 2; pageNumber <= firstPage.meta.pageCount; pageNumber += 1) {
        const page = await readPage(pageNumber);
        if (page.meta.total !== firstPage.meta.total
          || page.meta.perPage !== firstPage.meta.perPage
          || page.meta.pageCount !== firstPage.meta.pageCount) {
          throw providerError("PAYMENT_PROVIDER_RESPONSE_INVALID");
        }
        allRecords.push(...page.records);
      }
      if (allRecords.length !== firstPage.meta.total) {
        throw providerError("PAYMENT_PROVIDER_RESPONSE_INVALID");
      }

      const supportedRefundStatuses = new Set([
        "pending", "processing", "needs-attention", "failed", "processed",
      ]);
      const seenRefundIds = new Set();
      const refunds = allRecords.map((item) => {
        const transaction = item && item.transaction && typeof item.transaction === "object"
          ? item.transaction.id : item?.transaction;
        const status = String(item?.status || "").toLowerCase();
        if (!item || !Number.isSafeInteger(item.id) || item.id <= 0 || seenRefundIds.has(item.id)
          || Number(transaction) !== transactionId || item.domain !== "test"
          || item.currency !== expectedCurrency || safeMinorUnits(item.amount) === null
          || !supportedRefundStatuses.has(status)) {
          throw providerError("PAYMENT_PROVIDER_RESPONSE_INVALID");
        }
        const providerTimestampValue = item.updatedAt ?? item.updated_at
          ?? item.createdAt ?? item.created_at;
        const providerTimestampMs = typeof providerTimestampValue === "string"
          ? Date.parse(providerTimestampValue) : Number.NaN;
        const amountMinor = safeMinorUnits(item.amount);
        const refundReference = typeof item.reference === "string"
          && /^[A-Za-z0-9_-]{8,64}$/.test(item.reference) ? item.reference : null;
        const providerUpdatedAt = Number.isFinite(providerTimestampMs)
          ? new Date(providerTimestampMs).toISOString() : null;
        seenRefundIds.add(item.id);
        return Object.freeze({
          providerRefundId: item.id,
          transactionId,
          status: status.replaceAll("-", "_"),
          amountMinor,
          currency: item.currency,
          domain: item.domain,
          refundReference,
          providerUpdatedAt,
        });
      });
      const processed = refunds.filter((item) => item.status === "processed");
      const active = refunds.filter((item) => ["pending", "processing", "needs_attention"].includes(item.status));
      const failed = refunds.filter((item) => item.status === "failed");
      const sumAmounts = (items) => {
        let total = 0;
        for (const item of items) {
          const next = total + item.amountMinor;
          if (!Number.isSafeInteger(next)) throw providerError("PAYMENT_PROVIDER_RESPONSE_INVALID");
          total = next;
        }
        return total;
      };
      const processedAmountMinor = sumAmounts(processed);
      const activeAmountMinor = sumAmounts(active);
      const refundAmountMinor = processedAmountMinor + activeAmountMinor;
      if (!Number.isSafeInteger(refundAmountMinor) || refundAmountMinor > expectedAmountMinor) {
        throw providerError("PAYMENT_PROVIDER_RESPONSE_INVALID");
      }
      const allRefundVersionsAvailable = refunds.every((item) => item.providerUpdatedAt !== null);
      const latest = allRefundVersionsAvailable
        ? [...refunds].sort((a, b) =>
          Date.parse(b.providerUpdatedAt) - Date.parse(a.providerUpdatedAt))[0] || null
        : null;
      const status = active.some((item) => item.status === "needs_attention") ? "needs_attention"
        : active.some((item) => String(item.status).toLowerCase() === "processing") ? "processing"
          : active.length ? "pending"
            : processedAmountMinor >= expectedAmountMinor ? "processed"
              : processedAmountMinor > 0 ? "partially_refunded"
                : failed.length ? "failed" : "none";
      return Object.freeze({
        status,
        refundAmountMinor,
        processedAmountMinor,
        refundReference: latest?.refundReference || null,
        refundProviderUpdatedAt: latest?.providerUpdatedAt || null,
        refundCount: refunds.length,
        transactionId,
        transactionAmountMinor: expectedAmountMinor,
        refunds: Object.freeze(refunds),
        domain: "test",
        currency: expectedCurrency,
      });
    },

    async verify({ reference, expectedAmountMinor, expectedCurrency, expectedCustomerUid }) {
      if (typeof reference !== "string" || !/^kizzpay_[a-f0-9]{32}$/.test(reference)) {
        throw new TypeError("A valid KizzPay payment reference is required.");
      }

      const data = await request(`/transaction/verify/${encodeURIComponent(reference)}`);
      const { metadata, malformed: metadataMalformed } = parseTransactionMetadata(data.metadata);
      const amountMinor = safeMinorUnits(data.amount);
      const requestedAmountMinor = safeMinorUnits(data.requested_amount);
      const reportedFeeMinor = safeMinorUnits(data.fees);
      const feeWasReported = data.fees !== undefined && data.fees !== null;
      const requestedAmountMatches = requestedAmountMinor === null || requestedAmountMinor === expectedAmountMinor;
      const exactAmountMatch = amountMinor === expectedAmountMinor && requestedAmountMatches;
      // Paystack's requested_amount is the merchant's original charge. With
      // customer-paid fees, amount is gross. Some Test Mode responses omit fees;
      // the exact requested_amount still proves the base amount in that case.
      // If Paystack supplies fees, retain the stricter gross-minus-fee check.
      const customerPaidFeeMatch = amountMinor !== null && amountMinor > expectedAmountMinor
        && requestedAmountMinor === expectedAmountMinor
        && (!feeWasReported || (reportedFeeMinor !== null
          && amountMinor - reportedFeeMinor === expectedAmountMinor));
      const amountMatches = exactAmountMatch || customerPaidFeeMatch;
      const feeMinor = reportedFeeMinor ?? (customerPaidFeeMatch ? amountMinor - expectedAmountMinor : null);
      const amountMatchMode = exactAmountMatch ? "exact_amount"
        : customerPaidFeeMatch ? "customer_paid_fee" : "mismatch";
      let reason = null;
      if (data.reference !== reference) reason = "reference_mismatch";
      else if (data.domain !== "test") reason = "wrong_provider_environment";
      else if (!amountMatches) reason = "amount_mismatch";
      else if (data.currency !== expectedCurrency || expectedCurrency !== "NGN") reason = "currency_mismatch";
      else if (metadataMalformed) reason = "provider_metadata_invalid";
      else if (typeof metadata.customer_uid === "string" && metadata.customer_uid !== expectedCustomerUid) reason = "owner_metadata_mismatch";
      else if (typeof metadata.kizzpay_reference === "string" && metadata.kizzpay_reference !== reference) reason = "kizzpay_reference_mismatch";
      else if (data.status !== "success") reason = data.status === "reversed" ? "transaction_reversed" : "transaction_not_successful";

      const providerStatus = typeof data.status === "string" ? data.status.toLowerCase() : "unknown";
      const terminalStatus = providerStatus === "failed" ? "failed"
        : providerStatus === "abandoned" ? "abandoned"
          : providerStatus === "reversed" && reason === "transaction_reversed" ? "reversed"
            : providerStatus === "success" && reason === null ? "successful"
              : "pending";

      return Object.freeze({
        verified: terminalStatus === "successful",
        status: terminalStatus,
        providerStatus,
        reason,
        reference: typeof data.reference === "string" ? data.reference : null,
        transactionId: Number.isSafeInteger(data.id) && data.id > 0 ? data.id : null,
        amountMinor,
        requestedAmountMinor,
        feeMinor,
        amountMatches,
        amountMatchMode,
        currency: typeof data.currency === "string" ? data.currency : null,
        domain: typeof data.domain === "string" ? data.domain : null,
      });
    },
  });
}

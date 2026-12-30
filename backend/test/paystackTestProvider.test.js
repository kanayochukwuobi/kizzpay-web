import test from "node:test";
import assert from "node:assert/strict";
import { createPaystackTestProvider } from "../src/payments/paystackTestProvider.js";

const payment = {
  reference: "kizzpay_0123456789abcdef0123456789abcdef",
  amountMinor: 250000,
  currency: "NGN",
  customerUid: "customer-a",
  customerEmail: "customer@example.com",
};

function jsonResponse(data, { status = 200, ok = true, meta = undefined } = {}) {
  return {
    ok,
    status,
    async json() {
      return { status: true, data, ...(meta === undefined ? {} : { meta }) };
    },
  };
}

test("Paystack adapter refuses non-Test Mode credentials", () => {
  assert.throws(
    () => createPaystackTestProvider({ secretKey: "sk_live_not_allowed", fetchImpl: async () => {} }),
    /Paystack Test Mode API key/,
  );
  assert.throws(
    () => createPaystackTestProvider({ secretKey: "", fetchImpl: async () => {} }),
    /Paystack Test Mode API key/,
  );
});

test("Paystack adapter accepts a restricted Test Mode API key", async () => {
  let authorization;
  const provider = createPaystackTestProvider({
    secretKey: "rk_test_example123",
    fetchImpl: async (_url, options) => {
      authorization = options.headers.Authorization;
      return jsonResponse({
        reference: payment.reference,
        authorization_url: "https://checkout.paystack.com/test-access",
        access_code: "test-access-code",
      });
    },
  });
  await provider.initialize(payment);
  assert.equal(authorization, "Bearer rk_test_example123");
});

test("Paystack initialization includes the configured callback URL", async () => {
  let body;
  const provider = createPaystackTestProvider({
    secretKey: "sk_test_example123",
    callbackUrl: "https://app.example.com/dashboard/fund-wallet",
    fetchImpl: async (_url, options) => {
      body = JSON.parse(options.body);
      return jsonResponse({
        reference: payment.reference,
        authorization_url: "https://checkout.paystack.com/test-access",
        access_code: "test-access-code",
      });
    },
  });
  await provider.initialize(payment);
  assert.equal(body.callback_url, "https://app.example.com/dashboard/fund-wallet");
});

test("Paystack Test Mode initialization sends NGN minor units and owner metadata", async () => {
  let captured;
  const provider = createPaystackTestProvider({
    secretKey: "sk_test_example123",
    fetchImpl: async (url, options) => {
      captured = { url, options };
      return jsonResponse({
        reference: payment.reference,
        authorization_url: "https://checkout.paystack.com/test-access",
        access_code: "test-access-code",
      });
    },
  });

  const result = await provider.initialize(payment);
  const body = JSON.parse(captured.options.body);

  assert.equal(captured.url, "https://api.paystack.co/transaction/initialize");
  assert.equal(captured.options.method, "POST");
  assert.equal(captured.options.headers.Authorization, "Bearer sk_test_example123");
  assert.equal(body.email, payment.customerEmail);
  assert.equal(body.amount, payment.amountMinor);
  assert.equal(body.currency, "NGN");
  assert.equal(body.reference, payment.reference);
  assert.deepEqual(body.metadata, {
    customer_uid: payment.customerUid,
    kizzpay_reference: payment.reference,
  });
  assert.equal(result.status, "pending");
  assert.equal(result.authorizationUrl, "https://checkout.paystack.com/test-access");
  assert.equal(result.accessCode, "test-access-code");
});


test("Paystack initialization rejects HTTPS URLs outside the official checkout host", async () => {
  for (const authorizationUrl of [
    "https://evil.example/checkout",
    "https://checkout.paystack.com.evil.example/session",
    "http://checkout.paystack.com/session",
    "https://user@checkout.paystack.com/session",
  ]) {
    const provider = createPaystackTestProvider({
      secretKey: "sk_test_example123",
      fetchImpl: async () => jsonResponse({
        reference: payment.reference,
        authorization_url: authorizationUrl,
        access_code: "test-access-code",
      }),
    });
    await assert.rejects(provider.initialize(payment), {
      code: "PAYMENT_PROVIDER_UNAVAILABLE",
    });
  }
});

test("Paystack initialization rejects a missing popup access code", async () => {
  const provider = createPaystackTestProvider({
    secretKey: "sk_test_example123",
    fetchImpl: async () => jsonResponse({
      reference: payment.reference,
      authorization_url: "https://checkout.paystack.com/test-access",
    }),
  });
  await assert.rejects(provider.initialize(payment), { code: "PAYMENT_PROVIDER_UNAVAILABLE" });
});

test("Paystack Test Mode initialization rejects missing customer email", async () => {
  const provider = createPaystackTestProvider({
    secretKey: "sk_test_example123",
    fetchImpl: async () => {
      throw new Error("must not call provider");
    },
  });
  await assert.rejects(
    provider.initialize({ ...payment, customerEmail: undefined }),
    /verified customer email/,
  );
});

test("Paystack verification requires successful status and exact owner, reference, amount and currency", async () => {
  const provider = createPaystackTestProvider({
    secretKey: "sk_test_example123",
    fetchImpl: async (url) => {
      assert.equal(
        url,
        `https://api.paystack.co/transaction/verify/${payment.reference}`,
      );
      return jsonResponse({
        reference: payment.reference,
        domain: "test",
        amount: payment.amountMinor,
        requested_amount: payment.amountMinor,
        fees: 0,
        currency: "NGN",
        status: "success",
        metadata: {
          customer_uid: payment.customerUid,
          kizzpay_reference: payment.reference,
        },
      });
    },
  });

  const result = await provider.verify({
    reference: payment.reference,
    expectedAmountMinor: payment.amountMinor,
    expectedCurrency: "NGN",
    expectedCustomerUid: payment.customerUid,
  });
  assert.equal(result.verified, true);
  assert.equal(result.reference, payment.reference);
  assert.equal(result.amountMinor, payment.amountMinor);
  assert.equal(result.currency, "NGN");
});

test("Paystack verification accepts blank optional metadata when the unique Test Mode reference and amount match", async () => {
  const provider = createPaystackTestProvider({
    secretKey: "sk_test_example123",
    fetchImpl: async () => jsonResponse({
      id: 987654, reference: payment.reference, domain: "test",
      amount: payment.amountMinor, requested_amount: payment.amountMinor, fees: 0,
      currency: "NGN", status: "success", metadata: "",
    }),
  });
  const result = await provider.verify({
    reference: payment.reference, expectedAmountMinor: payment.amountMinor,
    expectedCurrency: "NGN", expectedCustomerUid: payment.customerUid,
  });
  assert.equal(result.verified, true);
  assert.equal(result.transactionId, 987654);
  assert.equal(result.amountMatchMode, "exact_amount");
});

test("Paystack Test Mode refund lookup filters by the provider transaction ID and validates every refund row", async () => {
  let refundStatus = "processed";
  const provider = createPaystackTestProvider({
    secretKey: "sk_test_example123",
    fetchImpl: async (url) => {
      assert.equal(url, "https://api.paystack.co/refund?transaction=987654&perPage=100&page=1");
      return jsonResponse([{
        id: 123, transaction: 987654, domain: "test", currency: "NGN",
        amount: 250000, status: refundStatus, reference: "refund_ref_123",
        customer_note: "must not persist", merchant_note: "also private",
        createdAt: "2026-12-30T09:00:00.000Z", updatedAt: "2026-12-30T09:05:00.000Z",
      }], { meta: { total: 1, skipped: 0, perPage: "100", page: 1, pageCount: 1 } });
    },
  });
  const expected = { transactionId: 987654, expectedAmountMinor: 250000, expectedCurrency: "NGN" };
  const processed = await provider.listRefundsForTransaction(expected);
  assert.equal(processed.status, "processed");
  assert.equal(processed.refundAmountMinor, 250000);
  assert.equal(processed.refundReference, "refund_ref_123");
  assert.equal(processed.refundProviderUpdatedAt, "2026-12-30T09:05:00.000Z");
  assert.equal(processed.transactionId, 987654);
  assert.equal(processed.transactionAmountMinor, 250000);
  assert.equal(processed.refundCount, 1);
  assert.deepEqual(processed.refunds, [{
    providerRefundId: 123,
    transactionId: 987654,
    status: "processed",
    amountMinor: 250000,
    currency: "NGN",
    domain: "test",
    refundReference: "refund_ref_123",
    providerUpdatedAt: "2026-12-30T09:05:00.000Z",
  }]);
  assert.equal(processed.refunds[0].customer_note, undefined);
  assert.equal(processed.refunds[0].merchant_note, undefined);
  refundStatus = "pending";
  const pending = await provider.listRefundsForTransaction(expected);
  assert.equal(pending.status, "pending");
  assert.equal(pending.refundAmountMinor, 250000);
});

test("Paystack Test Mode refund lookup rejects a missing numeric transaction ID", async () => {
  const provider = createPaystackTestProvider({
    secretKey: "sk_test_example123",
    fetchImpl: async () => {
      throw new Error("provider request must not be made");
    },
  });
  await assert.rejects(
    provider.listRefundsForTransaction({
      expectedAmountMinor: 250000,
      expectedCurrency: "NGN",
    }),
    /Valid Test Mode transaction details/,
  );
});

test("Paystack Test Mode refund lookup collects every page before classifying refunds", async () => {
  const requestedPages = [];
  const provider = createPaystackTestProvider({
    secretKey: "sk_test_example123",
    fetchImpl: async (url) => {
      requestedPages.push(url);
      const page = Number(new URL(url).searchParams.get("page"));
      const firstPageRecords = Array.from({ length: 100 }, (_, index) => ({
        id: 201 + index, transaction: 987654, domain: "test", currency: "NGN",
        amount: 1000, status: "processed", reference: `refund_part_${201 + index}`,
        createdAt: "2026-12-30T08:00:00.000Z", updatedAt: "2026-12-30T08:05:00.000Z",
      }));
      return page === 1
        ? jsonResponse(firstPageRecords, {
          meta: { total: 101, skipped: 0, perPage: "100", page: 1, pageCount: 2 },
        })
        : jsonResponse([{
          id: 301, transaction: 987654, domain: "test", currency: "NGN",
          amount: 150000, status: "processed", reference: "refund_part_301",
          createdAt: "2026-12-30T08:00:00.000Z", updatedAt: "2026-12-30T08:05:00.000Z",
        }], { meta: { total: 101, skipped: 100, perPage: "100", page: 2, pageCount: 2 } });
    },
  });
  const result = await provider.listRefundsForTransaction({
    transactionId: 987654, expectedAmountMinor: 250000, expectedCurrency: "NGN",
  });
  assert.equal(requestedPages.length, 2);
  assert.deepEqual(requestedPages.map((url) => new URL(url).searchParams.get("page")), ["1", "2"]);
  assert.equal(result.status, "processed");
  assert.equal(result.refundAmountMinor, 250000);
  assert.equal(result.refundCount, 101);
  assert.equal(result.refundReference, "refund_part_201");
});

test("Paystack Test Mode refund lookup rejects histories beyond the bounded journal size", async () => {
  const provider = createPaystackTestProvider({
    secretKey: "sk_test_example123",
    fetchImpl: async () => jsonResponse(Array.from({ length: 100 }, (_, index) => ({
      id: index + 1, transaction: 987654, domain: "test", currency: "NGN",
      amount: 100, status: "processed", reference: "refund_record_" + (index + 1),
      createdAt: "2026-12-30T08:00:00.000Z", updatedAt: "2026-12-30T08:05:00.000Z",
    })), { meta: { total: 201, skipped: 0, perPage: 100, page: 1, pageCount: 3 } }),
  });
  await assert.rejects(
    provider.listRefundsForTransaction({
      transactionId: 987654, expectedAmountMinor: 250000, expectedCurrency: "NGN",
    }),
    { code: "PAYMENT_PROVIDER_RESPONSE_INVALID" },
  );
});

test("Paystack Test Mode refund lookup fails closed when pagination is incomplete or exceeds its bound", async () => {
  const provider = createPaystackTestProvider({
    secretKey: "sk_test_example123",
    fetchImpl: async (url) => {
      const page = Number(new URL(url).searchParams.get("page"));
      const firstPageRecords = Array.from({ length: 100 }, (_, index) => ({
        id: 1000 + index, transaction: 987654, domain: "test", currency: "NGN",
        amount: 1, status: "processed",
      }));
      return page === 1
        ? jsonResponse(firstPageRecords, { meta: { total: 1001, skipped: 0, perPage: 100, page: 1, pageCount: 11 } })
        : jsonResponse([], { meta: { total: 1001, skipped: 100, perPage: 100, page, pageCount: 11 } });
    },
  });
  await assert.rejects(
    provider.listRefundsForTransaction({
      transactionId: 987654, expectedAmountMinor: 250000, expectedCurrency: "NGN",
    }),
    { code: "PAYMENT_PROVIDER_RESPONSE_INVALID" },
  );
});

test("Paystack Test Mode refund lookup rejects inconsistent page metadata and impossible totals", async () => {
  const provider = createPaystackTestProvider({
    secretKey: "sk_test_example123",
    fetchImpl: async (_url) => jsonResponse([{
      id: 301, transaction: 987654, domain: "test", currency: "NGN",
      amount: 260000, status: "processed", reference: "refund_too_large",
    }], { meta: { total: 1, skipped: 0, perPage: 100, page: 1, pageCount: 1 } }),
  });
  await assert.rejects(
    provider.listRefundsForTransaction({
      transactionId: 987654, expectedAmountMinor: 250000, expectedCurrency: "NGN",
    }),
    { code: "PAYMENT_PROVIDER_RESPONSE_INVALID" },
  );
});

test("Paystack verification accepts customer-paid fees while matching the original requested amount", async () => {
  const provider = createPaystackTestProvider({
    secretKey: "sk_test_example123",
    fetchImpl: async () => jsonResponse({
      reference: payment.reference, domain: "test", amount: payment.amountMinor + 2000,
      requested_amount: payment.amountMinor, fees: 2000, currency: "NGN", status: "success",
      metadata: { customer_uid: payment.customerUid, kizzpay_reference: payment.reference },
    }),
  });
  const result = await provider.verify({
    reference: payment.reference, expectedAmountMinor: payment.amountMinor,
    expectedCurrency: "NGN", expectedCustomerUid: payment.customerUid,
  });
  assert.equal(result.verified, true);
  assert.equal(result.amountMinor, payment.amountMinor + 2000);
  assert.equal(result.requestedAmountMinor, payment.amountMinor);
  assert.equal(result.feeMinor, 2000);
  assert.equal(result.amountMatches, true);
  assert.equal(result.amountMatchMode, "customer_paid_fee");
});

test("Paystack verification accepts a customer-paid fee when Test Mode omits the fees field", async () => {
  const provider = createPaystackTestProvider({
    secretKey: "sk_test_example123",
    fetchImpl: async () => jsonResponse({
      reference: payment.reference,
      domain: "test",
      amount: payment.amountMinor + 153,
      requested_amount: payment.amountMinor,
      currency: "NGN",
      status: "success",
      metadata: { customer_uid: payment.customerUid, kizzpay_reference: payment.reference },
    }),
  });
  const result = await provider.verify({
    reference: payment.reference,
    expectedAmountMinor: payment.amountMinor,
    expectedCurrency: "NGN",
    expectedCustomerUid: payment.customerUid,
  });
  assert.equal(result.verified, true);
  assert.equal(result.amountMatches, true);
  assert.equal(result.amountMatchMode, "customer_paid_fee");
  assert.equal(result.amountMinor, payment.amountMinor + 153);
  assert.equal(result.requestedAmountMinor, payment.amountMinor);
  assert.equal(result.feeMinor, 153);
});

test("Paystack verification accepts the exact requested amount when KizzPay absorbs fees", async () => {
  const provider = createPaystackTestProvider({
    secretKey: "sk_test_example123",
    fetchImpl: async () => jsonResponse({
      reference: payment.reference, domain: "test", amount: payment.amountMinor,
      requested_amount: payment.amountMinor, fees: 2000, currency: "NGN", status: "success",
      metadata: { customer_uid: payment.customerUid, kizzpay_reference: payment.reference },
    }),
  });
  const result = await provider.verify({
    reference: payment.reference, expectedAmountMinor: payment.amountMinor,
    expectedCurrency: "NGN", expectedCustomerUid: payment.customerUid,
  });
  assert.equal(result.verified, true);
  assert.equal(result.amountMatchMode, "exact_amount");
});

test("Paystack verification rejects an unexplained gross amount and non-Test Mode response", async () => {
  let transaction = {
    reference: payment.reference, domain: "test", amount: payment.amountMinor + 2000,
    requested_amount: payment.amountMinor, fees: 1999, currency: "NGN", status: "success",
    metadata: { customer_uid: payment.customerUid, kizzpay_reference: payment.reference },
  };
  const provider = createPaystackTestProvider({
    secretKey: "sk_test_example123", fetchImpl: async () => jsonResponse(transaction),
  });
  const expected = {
    reference: payment.reference, expectedAmountMinor: payment.amountMinor,
    expectedCurrency: "NGN", expectedCustomerUid: payment.customerUid,
  };
  const badFee = await provider.verify(expected);
  assert.equal(badFee.verified, false);
  assert.equal(badFee.reason, "amount_mismatch");
  transaction = { ...transaction, fees: 2000, domain: "live" };
  const wrongEnvironment = await provider.verify(expected);
  assert.equal(wrongEnvironment.verified, false);
  assert.equal(wrongEnvironment.reason, "wrong_provider_environment");
});

test("Paystack verification refuses owner, amount, currency and unsuccessful-status mismatches", async () => {
  let transaction = {
    reference: payment.reference,
    amount: payment.amountMinor,
    currency: "NGN",
    status: "success",
    metadata: {
      customer_uid: "different-customer",
      kizzpay_reference: payment.reference,
    },
  };
  const provider = createPaystackTestProvider({
    secretKey: "sk_test_example123",
    fetchImpl: async () => jsonResponse(transaction),
  });
  const expected = {
    reference: payment.reference,
    expectedAmountMinor: payment.amountMinor,
    expectedCurrency: "NGN",
    expectedCustomerUid: payment.customerUid,
  };

  assert.equal((await provider.verify(expected)).verified, false);
  transaction = {
    ...transaction,
    amount: payment.amountMinor + 1,
    metadata: { customer_uid: payment.customerUid, kizzpay_reference: payment.reference },
  };
  assert.equal((await provider.verify(expected)).verified, false);
  transaction = {
    ...transaction,
    amount: payment.amountMinor,
    currency: "USD",
  };
  assert.equal((await provider.verify(expected)).verified, false);
  transaction = {
    ...transaction,
    currency: "NGN",
    status: "failed",
  };
  assert.equal((await provider.verify(expected)).verified, false);
});

test("Paystack provider hides network and API errors", async () => {
  const networkFailure = createPaystackTestProvider({
    secretKey: "sk_test_example123",
    fetchImpl: async () => {
      throw new Error("private network detail");
    },
  });
  await assert.rejects(
    networkFailure.verify({
      reference: payment.reference,
      expectedAmountMinor: payment.amountMinor,
      expectedCurrency: "NGN",
      expectedCustomerUid: payment.customerUid,
    }),
    { code: "PAYMENT_PROVIDER_UNAVAILABLE", message: "The payment provider is temporarily unavailable." },
  );

  const apiFailure = createPaystackTestProvider({
    secretKey: "sk_test_example123",
    fetchImpl: async () => ({
      ok: false,
      async json() { return { status: false, message: "private provider response" }; },
    }),
  });
  await assert.rejects(
    apiFailure.verify({
      reference: payment.reference,
      expectedAmountMinor: payment.amountMinor,
      expectedCurrency: "NGN",
      expectedCustomerUid: payment.customerUid,
    }),
    { code: "PAYMENT_PROVIDER_UNAVAILABLE" },
  );
});


test("Paystack verification exposes failed and abandoned as distinct provider outcomes", async () => {
  let providerTransactionStatus = "failed";
  const provider = createPaystackTestProvider({
    secretKey: "sk_test_example123",
    fetchImpl: async () => jsonResponse({
      reference: payment.reference,
      amount: payment.amountMinor,
      currency: "NGN",
      status: providerTransactionStatus,
      metadata: {
        customer_uid: payment.customerUid,
        kizzpay_reference: payment.reference,
      },
    }),
  });
  const expected = {
    reference: payment.reference,
    expectedAmountMinor: payment.amountMinor,
    expectedCurrency: "NGN",
    expectedCustomerUid: payment.customerUid,
  };

  const failed = await provider.verify(expected);
  assert.equal(failed.status, "failed");
  assert.equal(failed.providerStatus, "failed");
  assert.equal(failed.verified, false);

  providerTransactionStatus = "abandoned";
  const abandoned = await provider.verify(expected);
  assert.equal(abandoned.status, "abandoned");
  assert.equal(abandoned.providerStatus, "abandoned");
  assert.equal(abandoned.verified, false);
});


const testWithdrawal = {
  reference: "kizzpay_wd_0123456789abcdef0123456789abcdef",
  amountMinor: 125000,
  recipientCode: "RCP_abc12345",
  accountNumber: "1000000001",
  accountNumberLast4: "0001",
  bankCode: "057",
};

test("Paystack Test Mode lists active Nigerian banks only", async () => {
  const provider = createPaystackTestProvider({
    secretKey: "sk_test_example123",
    fetchImpl: async (url) => {
      assert.equal(url, "https://api.paystack.co/bank?currency=NGN");
      return jsonResponse([
        { active: true, code: "057", name: "Zenith Bank", longname: "Zenith Bank Plc" },
        { active: false, code: "999", name: "Inactive Bank" },
        { active: true, code: "bad code", name: "Invalid Bank" },
      ]);
    },
  });
  assert.deepEqual(await provider.listBanks(), [{
    code: "057", name: "Zenith Bank", longName: "Zenith Bank Plc",
  }]);
});

test("Paystack Test Mode resolves only a ten-digit bank account and returns its verified name", async () => {
  const provider = createPaystackTestProvider({
    secretKey: "sk_test_example123",
    fetchImpl: async (url) => {
      assert.equal(
        url,
        "https://api.paystack.co/bank/resolve?account_number=1000000001&bank_code=057",
      );
      return jsonResponse({ account_number: "1000000001", account_name: "John Doe" });
    },
  });
  const result = await provider.resolveBankAccount({
    accountNumber: testWithdrawal.accountNumber,
    bankCode: testWithdrawal.bankCode,
  });
  assert.deepEqual(result, {
    accountNumber: "1000000001",
    accountName: "John Doe",
  });
});

test("Paystack Test Mode creates a verified NUBAN transfer recipient", async () => {
  let requestBody;
  const provider = createPaystackTestProvider({
    secretKey: "sk_test_example123",
    fetchImpl: async (url, options) => {
      assert.equal(url, "https://api.paystack.co/transferrecipient");
      requestBody = JSON.parse(options.body);
      return jsonResponse({
        domain: "test",
        type: "nuban",
        currency: "NGN",
        name: "John Doe",
        id: 12345678,
        recipient_code: testWithdrawal.recipientCode,
        details: {
          account_number: testWithdrawal.accountNumber,
          bank_code: testWithdrawal.bankCode,
          bank_name: "Zenith Bank",
        },
      });
    },
  });
  const result = await provider.createTransferRecipient({
    accountNumber: testWithdrawal.accountNumber,
    bankCode: testWithdrawal.bankCode,
    accountName: "John Doe",
    bankName: "Zenith Bank",
  });
  assert.deepEqual(requestBody, {
    type: "nuban",
    name: "John Doe",
    account_number: "1000000001",
    bank_code: "057",
    currency: "NGN",
  });
  assert.deepEqual(result, {
    recipientCode: testWithdrawal.recipientCode,
    recipientId: 12345678,
    accountName: "John Doe",
    bankCode: "057",
    bankName: "Zenith Bank",
    accountNumberLast4: "0001",
    domain: "test",
  });
});

test("Paystack recipient creation rejects a live-domain or mismatched bank response", async () => {
  const provider = createPaystackTestProvider({
    secretKey: "sk_test_example123",
    fetchImpl: async () => jsonResponse({
      domain: "live",
      type: "nuban",
      currency: "NGN",
      name: "John Doe",
      recipient_code: testWithdrawal.recipientCode,
      details: {
        account_number: testWithdrawal.accountNumber,
        bank_code: testWithdrawal.bankCode,
      },
    }),
  });
  await assert.rejects(provider.createTransferRecipient({
    accountNumber: testWithdrawal.accountNumber,
    bankCode: testWithdrawal.bankCode,
    accountName: "John Doe",
    bankName: "Zenith Bank",
  }), { code: "PAYMENT_PROVIDER_RESPONSE_INVALID" });
});

test("Paystack Test Mode initiates a transfer using the net amount and recipient reference", async () => {
  let body;
  const provider = createPaystackTestProvider({
    secretKey: "sk_test_example123",
    fetchImpl: async (url, options) => {
      assert.equal(url, "https://api.paystack.co/transfer");
      body = JSON.parse(options.body);
      return jsonResponse({
        domain: "test",
        reference: testWithdrawal.reference,
        amount: testWithdrawal.amountMinor,
        currency: "NGN",
        status: "success",
        transfer_code: "TRF_abcdef123456",
      });
    },
  });
  const result = await provider.initiateTransfer({
    reference: testWithdrawal.reference,
    amountMinor: testWithdrawal.amountMinor,
    recipientCode: testWithdrawal.recipientCode,
  });
  assert.deepEqual(body, {
    source: "balance",
    amount: 125000,
    reference: testWithdrawal.reference,
    recipient: testWithdrawal.recipientCode,
    reason: "KizzPay Test Mode withdrawal",
  });
  assert.equal(result.status, "success");
  assert.equal(result.domain, "test");
  assert.equal(result.transferCode, "TRF_abcdef123456");
});

test("Paystack transfer verification checks the exact destination and amount", async () => {
  const provider = createPaystackTestProvider({
    secretKey: "sk_test_example123",
    fetchImpl: async (url) => {
      assert.equal(url, "https://api.paystack.co/transfer/verify/" + testWithdrawal.reference);
      return jsonResponse({
        domain: "test",
        reference: testWithdrawal.reference,
        amount: testWithdrawal.amountMinor,
        currency: "NGN",
        status: "success",
        transfer_code: "TRF_abcdef123456",
        recipient: {
          domain: "test",
          type: "nuban",
          currency: "NGN",
          recipient_code: testWithdrawal.recipientCode,
          details: {
            account_number: testWithdrawal.accountNumber,
            bank_code: testWithdrawal.bankCode,
            bank_name: "Zenith Bank",
          },
        },
      });
    },
  });
  const result = await provider.verifyTransfer({
    reference: testWithdrawal.reference,
    expectedAmountMinor: testWithdrawal.amountMinor,
    expectedRecipientCode: testWithdrawal.recipientCode,
    expectedBankCode: testWithdrawal.bankCode,
    expectedAccountNumberLast4: testWithdrawal.accountNumberLast4,
  });
  assert.equal(result.verified, true);
  assert.equal(result.status, "successful");
  assert.equal(result.recipientCode, testWithdrawal.recipientCode);
  assert.equal(result.amountMinor, testWithdrawal.amountMinor);
  assert.equal(result.currency, "NGN");
  assert.equal(result.domain, "test");
});

test("Paystack transfer verification refuses wrong environment, recipient, account, or amount", async () => {
  let details = {
    domain: "test",
    reference: testWithdrawal.reference,
    amount: testWithdrawal.amountMinor,
    currency: "NGN",
    status: "success",
    recipient: {
      domain: "test",
      type: "nuban",
      currency: "NGN",
      recipient_code: testWithdrawal.recipientCode,
      details: { account_number: testWithdrawal.accountNumber, bank_code: testWithdrawal.bankCode },
    },
  };
  const provider = createPaystackTestProvider({
    secretKey: "sk_test_example123",
    fetchImpl: async () => jsonResponse(details),
  });
  const expected = {
    reference: testWithdrawal.reference,
    expectedAmountMinor: testWithdrawal.amountMinor,
    expectedRecipientCode: testWithdrawal.recipientCode,
    expectedBankCode: testWithdrawal.bankCode,
    expectedAccountNumberLast4: testWithdrawal.accountNumberLast4,
  };
  assert.equal((await provider.verifyTransfer(expected)).verified, true);
  details = { ...details, domain: "live" };
  assert.equal((await provider.verifyTransfer(expected)).status, "pending");
  details = {
    ...details, domain: "test",
    recipient: {
      ...details.recipient,
      recipient_code: "RCP_other123",
    },
  };
  assert.equal((await provider.verifyTransfer(expected)).status, "pending");
  details = {
    ...details,
    recipient: {
      ...details.recipient,
      recipient_code: testWithdrawal.recipientCode,
      details: { account_number: "1234567890", bank_code: testWithdrawal.bankCode },
    },
  };
  assert.equal((await provider.verifyTransfer(expected)).status, "pending");
  details = {
    ...details,
    amount: testWithdrawal.amountMinor + 1,
    recipient: {
      ...details.recipient,
      details: { account_number: testWithdrawal.accountNumber, bank_code: testWithdrawal.bankCode },
    },
  };
  assert.equal((await provider.verifyTransfer(expected)).status, "pending");
});

test("Paystack transfer verification reports missing references without exposing provider messages", async () => {
  const provider = createPaystackTestProvider({
    secretKey: "sk_test_example123",
    fetchImpl: async () => ({
      ok: false,
      status: 404,
      async json() { return { status: false, message: "private transfer details" }; },
    }),
  });
  await assert.rejects(provider.verifyTransfer({
    reference: testWithdrawal.reference,
    expectedAmountMinor: testWithdrawal.amountMinor,
    expectedRecipientCode: testWithdrawal.recipientCode,
    expectedBankCode: testWithdrawal.bankCode,
    expectedAccountNumberLast4: testWithdrawal.accountNumberLast4,
  }), {
    code: "TRANSFER_NOT_FOUND",
    message: "The payment provider is temporarily unavailable.",
  });
});


test("Paystack Test Mode finalizes a transfer using the business OTP and stored transfer code", async () => {
  let captured;
  const provider = createPaystackTestProvider({
    secretKey: "sk_test_example123",
    fetchImpl: async (url, options) => {
      assert.equal(url, "https://api.paystack.co/transfer/finalize_transfer");
      captured = {
        method: options.method,
        body: JSON.parse(options.body),
        authorization: options.headers.Authorization,
      };
      return jsonResponse({
        domain: "test",
        transfer_code: "TRF_abcdef123456",
        reference: testWithdrawal.reference,
        amount: testWithdrawal.amountMinor,
        currency: "NGN",
        status: "success",
      });
    },
  });
  const result = await provider.finalizeTransfer({
    transferCode: "TRF_abcdef123456",
    otp: "123456",
    expectedReference: testWithdrawal.reference,
    expectedAmountMinor: testWithdrawal.amountMinor,
  });
  assert.deepEqual(captured, {
    method: "POST",
    body: { transfer_code: "TRF_abcdef123456", otp: "123456" },
    authorization: "Bearer sk_test_example123",
  });
  assert.equal(result.domain, "test");
  assert.equal(result.status, "success");
  assert.equal(result.reference, testWithdrawal.reference);
});

test("Paystack Test Mode refuses OTP finalization for mismatched reference, amount, code or environment", async () => {
  let responseData = {
    domain: "test",
    transfer_code: "TRF_abcdef123456",
    reference: testWithdrawal.reference,
    amount: testWithdrawal.amountMinor,
    currency: "NGN",
    status: "success",
  };
  const provider = createPaystackTestProvider({
    secretKey: "sk_test_example123",
    fetchImpl: async () => jsonResponse(responseData),
  });
  const expected = {
    transferCode: "TRF_abcdef123456",
    otp: "123456",
    expectedReference: testWithdrawal.reference,
    expectedAmountMinor: testWithdrawal.amountMinor,
  };
  await provider.finalizeTransfer(expected);

  for (const patch of [
    { domain: "live" },
    { transfer_code: "TRF_other123456" },
    { reference: "kizzpay_wd_" + "d".repeat(32) },
    { amount: testWithdrawal.amountMinor + 100 },
    { currency: "USD" },
  ]) {
    responseData = { ...responseData, ...patch };
    await assert.rejects(provider.finalizeTransfer(expected), {
      code: "PAYMENT_PROVIDER_RESPONSE_INVALID",
    });
    responseData = {
      domain: "test",
      transfer_code: "TRF_abcdef123456",
      reference: testWithdrawal.reference,
      amount: testWithdrawal.amountMinor,
      currency: "NGN",
      status: "success",
    };
  }
  await assert.rejects(provider.finalizeTransfer({ ...expected, otp: "12x456" }), /Valid Test Mode transfer approval details/);
  await assert.rejects(provider.finalizeTransfer({ ...expected, otp: "12345" }), /Valid Test Mode transfer approval details/);
});

test("Paystack Test Mode can request an OTP resend without storing or returning the OTP", async () => {
  let captured;
  const provider = createPaystackTestProvider({
    secretKey: "sk_test_example123",
    fetchImpl: async (url, options) => {
      assert.equal(url, "https://api.paystack.co/transfer/resend_otp");
      captured = JSON.parse(options.body);
      return { ok: true, status: 200, async json() { return { status: true, message: "OTP resent" }; } };
    },
  });
  const result = await provider.resendTransferOtp({ transferCode: "TRF_abcdef123456" });
  assert.deepEqual(captured, {
    transfer_code: "TRF_abcdef123456",
    reason: "resend_otp",
  });
  assert.deepEqual(result, { requested: true });
  assert.equal(Object.hasOwn(result, "otp"), false);
});

test("Paystack Test Mode transfer verification recognises an expired abandoned OTP as failed", async () => {
  const provider = createPaystackTestProvider({
    secretKey: "sk_test_example123",
    fetchImpl: async () => jsonResponse({
      domain: "test",
      reference: testWithdrawal.reference,
      amount: testWithdrawal.amountMinor,
      currency: "NGN",
      status: "abandoned",
      recipient: {
        domain: "test",
        type: "nuban",
        currency: "NGN",
        recipient_code: testWithdrawal.recipientCode,
        details: {
          account_number: testWithdrawal.accountNumber,
          bank_code: testWithdrawal.bankCode,
        },
      },
    }),
  });
  const result = await provider.verifyTransfer({
    reference: testWithdrawal.reference,
    expectedAmountMinor: testWithdrawal.amountMinor,
    expectedRecipientCode: testWithdrawal.recipientCode,
    expectedBankCode: testWithdrawal.bankCode,
    expectedAccountNumberLast4: testWithdrawal.accountNumberLast4,
  });
  assert.equal(result.status, "failed");
  assert.equal(result.providerStatus, "abandoned");
});

test("Paystack Test Mode refund lookup rejects a page response whose page metadata does not match the request", async () => {
  const provider = createPaystackTestProvider({
    secretKey: "sk_test_example123",
    fetchImpl: async () => jsonResponse([], {
      meta: { total: 1, skipped: 0, perPage: 100, page: 2, pageCount: 1 },
    }),
  });
  await assert.rejects(
    provider.listRefundsForTransaction({
      transactionId: 987654, expectedAmountMinor: 250000, expectedCurrency: "NGN",
    }),
    { code: "PAYMENT_PROVIDER_RESPONSE_INVALID" },
  );
});

test("Paystack Test Mode refund lookup rejects unsupported refund states instead of ignoring them", async () => {
  const provider = createPaystackTestProvider({
    secretKey: "sk_test_example123",
    fetchImpl: async () => jsonResponse([{
      id: 401, transaction: 987654, domain: "test", currency: "NGN",
      amount: 250000, status: "completed", reference: "refund_unknown_status",
    }], { meta: { total: 1, skipped: 0, perPage: 100, page: 1, pageCount: 1 } }),
  });
  await assert.rejects(
    provider.listRefundsForTransaction({
      transactionId: 987654, expectedAmountMinor: 250000, expectedCurrency: "NGN",
    }),
    { code: "PAYMENT_PROVIDER_RESPONSE_INVALID" },
  );
});



test("Paystack refund lookup supports snake_case timestamps and exposes no version for unversioned rows", async () => {
  let refund = {
    id: 501, transaction: 987654, domain: "test", currency: "NGN",
    amount: 250000, status: "failed", reference: "refund_snake_case_501",
    created_at: "2026-12-30T10:00:00.000Z",
    updated_at: "2026-12-30T10:15:00.000Z",
  };
  const provider = createPaystackTestProvider({
    secretKey: "sk_test_example123",
    fetchImpl: async () => jsonResponse([refund], {
      meta: { total: 1, skipped: 0, perPage: 100, page: 1, pageCount: 1 },
    }),
  });
  const expected = { transactionId: 987654, expectedAmountMinor: 250000, expectedCurrency: "NGN" };
  const versioned = await provider.listRefundsForTransaction(expected);
  assert.equal(versioned.status, "failed");
  assert.equal(versioned.refundProviderUpdatedAt, "2026-12-30T10:15:00.000Z");

  refund = {
    id: 502, transaction: 987654, domain: "test", currency: "NGN",
    amount: 250000, status: "failed", reference: "refund_missing_timestamp",
  };
  const unversioned = await provider.listRefundsForTransaction(expected);
  assert.equal(unversioned.status, "failed");
  assert.equal(unversioned.refundProviderUpdatedAt, null);
});

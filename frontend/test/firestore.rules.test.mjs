import { readFile } from "node:fs/promises";
import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails,
} from "@firebase/rules-unit-testing";
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
} from "firebase/firestore";

const projectId = "demo-kizzpay-firestore-rules";
let testEnv;

before(async () => {
  testEnv = await initializeTestEnvironment({
    projectId,
    firestore: {
      rules: await readFile(new URL("../../firestore.rules", import.meta.url), "utf8"),
    },
  });

  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, "users/admin-user"), {
      uid: "admin-user",
      role: "admin",
      email: "admin@example.test",
      emailVerified: true,
    });
    await setDoc(doc(db, "dataPlans/plan-1"), { name: "Test plan" });
    await setDoc(doc(db, "serviceCatalog/airtime"), {
      name: "Airtime",
      category: "Airtime & Data",
      status: "active",
    });
    await setDoc(doc(db, "privateServiceProductConfig/provider"), {
      providerSecret: "emulator-only-fixture",
    });
    await setDoc(doc(db, "customerReferralProfiles/customer-user"), {
      ownerUid: "customer-user", code: "KIZZABC123", status: "inactive",
    });
    await setDoc(doc(db, "customerReferralCodeOwners/KIZZABC123"), { ownerUid: "customer-user" });
    await setDoc(doc(db, "customerFeedback/feedback-1"), {
      ownerUid: "customer-user", category: "suggestion", message: "Emulator fixture", status: "new",
    });
    await setDoc(doc(db, "customerFeedbackQuotas/customer-user"), { dayKey: "2026-12-27", count: 1 });
    await setDoc(doc(db, "customerTransactionPins/customer-user"), {
      pinSalt: "emulator-test-salt",
      pinHash: "emulator-test-hash",
      failedAttempts: 0,
      lockedUntil: 0,
    });
    await setDoc(doc(db, "walletAccounts/customer-user"), { balance: 5000 });
    await setDoc(doc(db, "walletLedger/entry-1"), { ownerUid: "customer-user" });
    await setDoc(doc(db, "walletPayments/payment-1"), {
      ownerUid: "customer-user", checkoutAccessCode: "emulator-only-fixture",
    });
    await setDoc(doc(db, "walletPaymentRefunds/refund-1"), {
      paymentId: "emulator-hashed-payment-id", providerRefundId: 123,
      status: "processed", amountMinor: 1000, currency: "NGN", domain: "test",
    });
    await setDoc(doc(db, "refundHistoryAccessEvents/access-1"), {
      schemaVersion: 1, eventId: "access-1", action: "refund_history_read_attempt",
      outcome: "authorized", method: "GET",
      path: "/api/admin/refund-history/page", actorUid: "admin-user",
      paymentId: "a".repeat(64), occurredAt: "2026-12-30T14:00:00.000Z",
      expiresAt: new Date("2027-03-30T14:00:00.000Z"),
    });
    await setDoc(doc(db, "adminReadAccessEvents/read-1"), {
      schemaVersion: 1, eventId: "read-1", action: "payment_reconciliation_page",
      resourceType: "walletPayments", method: "GET",
      path: "/api/admin/payment-reconciliation/page", actorUid: "admin-user",
      occurredAt: "2026-12-30T14:00:00.000Z",
      expiresAt: new Date("2027-03-30T14:00:00.000Z"),
    });
    await setDoc(doc(db, "walletFundingRequests/request-1"), {
      ownerUid: "customer-user", status: "ready",
    });
    await setDoc(doc(db, "withdrawalBeneficiaries/beneficiary-1"), {
      ownerUid: "customer-user", recipientCode: "RCP_emulator_only",
      bankName: "Zenith Bank", accountNumberLast4: "0001",
    });
    await setDoc(doc(db, "withdrawalRequests/withdrawal-1"), {
      ownerUid: "customer-user", reference: "kizzpay_wd_0123456789abcdef0123456789abcdef",
      status: "reserved", amountMinor: 200000,
    });
    await setDoc(doc(db, "withdrawalReversalCases/withdrawal-1"), {
      requestId: "withdrawal-1", status: "review_required", source: "paystack_webhook",
    });
    await setDoc(doc(db, "withdrawalReversalSignals/signal-1"), {
      requestId: "withdrawal-1", eventType: "transfer.reversed",
    });
    await setDoc(doc(db, "paystackTransferAttempts/attempt-1"), {
      schemaVersion: 1, attemptId: "attempt-1", requestId: "withdrawal-1",
      actorUid: "admin-user", operation: "otp_resend", status: "started",
    });
    await setDoc(doc(db, "paystackTransferAttemptResults/attempt-1"), {
      schemaVersion: 1, attemptId: "attempt-1", requestId: "withdrawal-1",
      actorUid: "admin-user", operation: "otp_resend", outcome: "provider_acknowledged",
    });
    await setDoc(doc(db, "paystackWebhookEvents/event-1"), {
      eventType: "charge.success", reference: "kizzpay_0123456789abcdef0123456789abcdef",
      status: "pending",
    });
    await setDoc(doc(db, "dataPlanCategories/mtn__daily"), { label: "Daily" });
    await setDoc(doc(db, "catalogueMigrationState/dataPlanCategories"), { status: "ready" });
  });
});

after(async () => {
  await testEnv?.cleanup();
});

test("customers can read only their own profile", async () => {
  const db = testEnv.authenticatedContext("customer-user").firestore();
  await assertSucceeds(getDoc(doc(db, "users/customer-user")));
  await assertFails(getDoc(doc(db, "users/admin-user")));
});

test("customer profile creation enforces the customer role and phone format", async () => {
  const db = testEnv.authenticatedContext("new-user").firestore();
  await assertSucceeds(setDoc(doc(db, "users/new-user"), {
    uid: "new-user",
    fullName: "Test Customer",
    email: "customer@example.test",
    phone: "08012345678",
    role: "customer",
    emailVerified: false,
  }));
  await assertFails(setDoc(doc(db, "users/attacker"), {
    uid: "attacker",
    fullName: "Test Admin",
    email: "attacker@example.test",
    phone: "08012345678",
    role: "admin",
    emailVerified: true,
  }));
  await assertFails(setDoc(doc(db, "users/bad-phone"), {
    uid: "bad-phone",
    fullName: "Bad Phone",
    email: "bad@example.test",
    phone: "12345",
    role: "customer",
    emailVerified: false,
  }));
});

test("customers cannot promote themselves or change protected profile fields", async () => {
  const db = testEnv.authenticatedContext("customer-user").firestore();
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), "users/customer-user"), {
      uid: "customer-user",
      fullName: "Customer",
      email: "customer@example.test",
      phone: "08012345678",
      role: "customer",
      emailVerified: false,
    });
  });
  await assertFails(updateDoc(doc(db, "users/customer-user"), { role: "admin" }));
  await assertFails(updateDoc(doc(db, "users/customer-user"), { emailVerified: true }));
  await assertSucceeds(updateDoc(doc(db, "users/customer-user"), { fullName: "Updated Customer" }));
});

test("wallet and migration records deny all client access, including admins", async () => {
  const customerDb = testEnv.authenticatedContext("customer-user").firestore();
  const adminDb = testEnv.authenticatedContext("admin-user", { email_verified: true }).firestore();
  for (const db of [customerDb, adminDb]) {
    await assertFails(getDoc(doc(db, "customerTransactionPins/customer-user")));
    await assertFails(setDoc(doc(db, "customerTransactionPins/forged"), {
      pinSalt: "forged", pinHash: "forged",
    }));
    await assertFails(updateDoc(doc(db, "customerTransactionPins/customer-user"), {
      failedAttempts: 0,
    }));
    await assertFails(getDoc(doc(db, "walletAccounts/customer-user")));
    await assertFails(setDoc(doc(db, "walletAccounts/forged"), { balance: 999999 }));
    await assertFails(getDoc(doc(db, "walletLedger/entry-1")));
    await assertFails(getDoc(doc(db, "walletPayments/payment-1")));
    await assertFails(setDoc(doc(db, "walletPayments/forged"), { ownerUid: "customer-user" }));
    await assertFails(getDoc(doc(db, "walletPaymentRefunds/refund-1")));
    await assertFails(getDocs(collection(db, "walletPaymentRefunds")));
    await assertFails(setDoc(doc(db, "walletPaymentRefunds/forged"), { providerRefundId: 999 }));
    await assertFails(updateDoc(doc(db, "walletPaymentRefunds/refund-1"), { status: "failed" }));
    await assertFails(deleteDoc(doc(db, "walletPaymentRefunds/refund-1")));
    await assertFails(getDoc(doc(db, "refundHistoryAccessEvents/access-1")));
    await assertFails(getDocs(collection(db, "refundHistoryAccessEvents")));
    await assertFails(setDoc(doc(db, "refundHistoryAccessEvents/forged"), { outcome: "allowed" }));
    await assertFails(updateDoc(doc(db, "refundHistoryAccessEvents/access-1"), { outcome: "forbidden" }));
    await assertFails(deleteDoc(doc(db, "refundHistoryAccessEvents/access-1")));
    await assertFails(getDoc(doc(db, "adminReadAccessEvents/read-1")));
    await assertFails(getDocs(collection(db, "adminReadAccessEvents")));
    await assertFails(setDoc(doc(db, "adminReadAccessEvents/forged"), { outcome: "authorized" }));
    await assertFails(updateDoc(doc(db, "adminReadAccessEvents/read-1"), { actorUid: "forged" }));
    await assertFails(deleteDoc(doc(db, "adminReadAccessEvents/read-1")));
    await assertFails(getDoc(doc(db, "walletFundingRequests/request-1")));
    await assertFails(setDoc(doc(db, "walletFundingRequests/forged"), { ownerUid: "customer-user" }));
    await assertFails(getDoc(doc(db, "withdrawalBeneficiaries/beneficiary-1")));
    await assertFails(getDocs(collection(db, "withdrawalBeneficiaries")));
    await assertFails(setDoc(doc(db, "withdrawalBeneficiaries/forged"), {
      ownerUid: "customer-user", recipientCode: "RCP_forged",
    }));
    await assertFails(getDoc(doc(db, "withdrawalRequests/withdrawal-1")));
    await assertFails(getDocs(collection(db, "withdrawalRequests")));
    await assertFails(setDoc(doc(db, "withdrawalRequests/forged"), {
      ownerUid: "customer-user", amountMinor: 1, status: "successful",
    }));
    await assertFails(updateDoc(doc(db, "withdrawalRequests/withdrawal-1"), {
      status: "successful",
    }));
    await assertFails(getDoc(doc(db, "withdrawalReversalCases/withdrawal-1")));
    await assertFails(getDocs(collection(db, "withdrawalReversalCases")));
    await assertFails(setDoc(doc(db, "withdrawalReversalCases/forged"), { status: "review_required" }));
    await assertFails(updateDoc(doc(db, "withdrawalReversalCases/withdrawal-1"), { status: "compensated" }));
    await assertFails(deleteDoc(doc(db, "withdrawalReversalCases/withdrawal-1")));
    await assertFails(getDoc(doc(db, "withdrawalReversalSignals/signal-1")));
    await assertFails(setDoc(doc(db, "withdrawalReversalSignals/forged"), { eventType: "transfer.reversed" }));
    for (const collectionName of ["paystackTransferAttempts", "paystackTransferAttemptResults"]) {
      await assertFails(getDoc(doc(db, collectionName + "/attempt-1")));
      await assertFails(getDocs(collection(db, collectionName)));
      await assertFails(setDoc(doc(db, collectionName + "/forged"), { operation: "otp_resend" }));
      await assertFails(updateDoc(doc(db, collectionName + "/attempt-1"), { actorUid: "customer-user" }));
      await assertFails(deleteDoc(doc(db, collectionName + "/attempt-1")));
    }
    await assertFails(getDoc(doc(db, "paystackWebhookEvents/event-1")));
    await assertFails(setDoc(doc(db, "paystackWebhookEvents/forged"), { status: "pending" }));
    await assertFails(getDoc(doc(db, "dataPlanCategories/mtn__daily")));
    await assertFails(getDoc(doc(db, "catalogueMigrationState/dataPlanCategories")));
  }
});

test("admin catalogue and private provider records are backend-only for all browser clients", async () => {
  const customerDb = testEnv.authenticatedContext("customer-user").firestore();
  const unverifiedAdminDb = testEnv.authenticatedContext("admin-user", { email_verified: false }).firestore();
  const adminDb = testEnv.authenticatedContext("admin-user", { email_verified: true }).firestore();

  const protectedCatalogueCollections = [
    "serviceCatalog",
    "airtimeNetworks",
    "dataPlans",
    "serviceProducts",
    "games",
    "gamePacks",
    "promotions",
  ];

  for (const collectionName of protectedCatalogueCollections) {
    for (const db of [customerDb, unverifiedAdminDb, adminDb]) {
      await assertFails(getDoc(doc(db, collectionName, "test-record")));
    }
    await assertFails(getDocs(collection(adminDb, collectionName)));
  }

  for (const db of [customerDb, unverifiedAdminDb, adminDb]) {
    await assertFails(getDoc(doc(db, "privateServiceProductConfig/provider")));
    await assertFails(getDocs(collection(db, "privateServiceProductConfig")));
  }

  for (const collectionName of ["paystackTransferAttempts", "paystackTransferAttemptResults"]) {
    await assertFails(getDoc(doc(adminDb, collectionName + "/attempt-1")));
    await assertFails(getDocs(collection(adminDb, collectionName)));
  }
});

test("catalogue mutations are backend-only and browser writes are denied", async () => {
  const customerDb = testEnv.authenticatedContext("customer-user").firestore();
  const adminDb = testEnv.authenticatedContext("admin-user", { email_verified: true }).firestore();

  await assertFails(getDoc(doc(customerDb, "serviceCatalog/airtime")));
  await assertFails(setDoc(doc(customerDb, "serviceCatalog/new"), {
    name: "New service", category: "Airtime & Data", status: "active",
  }));
  await assertFails(setDoc(doc(adminDb, "serviceCatalog/data"), {
    name: "Data", category: "Airtime & Data", status: "active",
  }));
  await assertFails(setDoc(doc(adminDb, "serviceCatalog/invalid"), {
    name: "Invalid", category: "Unknown category", status: "active",
    providerSecret: "must-not-be-public",
  }));
  await assertFails(setDoc(doc(adminDb, "dataPlans/new-plan"), { name: "Client write blocked" }));
});

test("admin catalogue records deny all browser reads and writes", async () => {
  const customerDb = testEnv.authenticatedContext("customer-user").firestore();
  const unverifiedAdminDb = testEnv.authenticatedContext("admin-user", { email_verified: false }).firestore();
  const adminDb = testEnv.authenticatedContext("admin-user", { email_verified: true }).firestore();

  const validRecords = [
    ["airtimeNetworks", "mtn", {
      name: "MTN", code: "MTN", logoUrl: "", prefixes: ["0803"],
      status: "active", active: true, sortOrder: 1,
    }],
    ["serviceProducts", "gift-card", {
      service: "gift_cards", name: "Test Gift Card", description: "",
      imageUrl: "", category: "Retail", price: 10, currency: "USD",
      sortOrder: 1, active: true,
    }],
    ["games", "test-game", {
      name: "Test Game", description: "", imageUrl: "",
      playerIdLabel: "Player ID", playerIdHint: "", instructions: "",
      active: true, sortOrder: 1,
    }],
    ["gamePacks", "test-pack", {
      gameId: "test-game", name: "Small Pack", description: "",
      price: 100, currency: "NGN", active: true, sortOrder: 1,
    }],
    ["promotions", "test-promo", {
      label: "OFFER", title: "Test offer", description: "",
      action: "Explore", imageUrl: "", linkUrl: "",
      placement: "dashboard", order: 1, active: true,
    }],
  ];

  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    for (const [collectionName, id, record] of validRecords) {
      await setDoc(doc(db, collectionName, id), record);
    }
  });

  for (const [collectionName, id, record] of validRecords) {
    await assertFails(getDoc(doc(customerDb, collectionName, id)));
    await assertFails(getDoc(doc(unverifiedAdminDb, collectionName, id)));
    await assertFails(getDoc(doc(adminDb, collectionName, id)));
    await assertFails(getDocs(collection(adminDb, collectionName)));
    await assertFails(setDoc(doc(customerDb, collectionName, id), record));
    await assertFails(setDoc(doc(unverifiedAdminDb, collectionName, id), record));
    await assertFails(setDoc(doc(adminDb, collectionName, id), record));
    await assertFails(updateDoc(doc(adminDb, collectionName, id), { active: false }));
    await assertFails(deleteDoc(doc(adminDb, collectionName, id)));
  }

  await assertFails(setDoc(doc(adminDb, "privateServiceProductConfig/new"), { metadata: "browser write blocked" }));
  await assertFails(updateDoc(doc(adminDb, "privateServiceProductConfig/provider"), { metadata: "browser write blocked" }));
  await assertFails(deleteDoc(doc(adminDb, "privateServiceProductConfig/provider")));
  await assertFails(setDoc(doc(adminDb, "serviceProducts/secret-leak"), {
    service: "gift_cards", name: "Invalid", price: 1, active: true,
    providerSecret: "must-not-be-public",
  }));
  await assertFails(getDoc(doc(customerDb, "unlistedCollection/private-record")));
  await assertFails(setDoc(doc(customerDb, "unlistedCollection/private-record"), {
    value: "no matching allow rule",
  }));
});


test("referral, feedback and quota documents are inaccessible to browser clients", async () => {
  const customerDb = testEnv.authenticatedContext("customer-user").firestore();
  const adminDb = testEnv.authenticatedContext("admin-user", { email_verified: true }).firestore();
  for (const db of [customerDb, adminDb]) {
    await assertFails(getDoc(doc(db, "customerReferralProfiles/customer-user")));
    await assertFails(getDoc(doc(db, "customerReferralCodeOwners/KIZZABC123")));
    await assertFails(getDoc(doc(db, "customerFeedback/feedback-1")));
    await assertFails(getDoc(doc(db, "customerFeedbackQuotas/customer-user")));
    await assertFails(setDoc(doc(db, "customerFeedback/forged"), {
      ownerUid: "customer-user", category: "suggestion", message: "forged", status: "new",
    }));
    await assertFails(setDoc(doc(db, "customerReferralProfiles/forged"), {
      ownerUid: "customer-user", code: "KIZZFORGED",
    }));
  }
});

test("security event records are inaccessible to all browser clients", async () => {
  const customerDb = testEnv.authenticatedContext("customer-user").firestore();
  const adminDb = testEnv.authenticatedContext("admin-user", { email_verified: true }).firestore();
  for (const db of [customerDb, adminDb]) {
    await assertFails(getDoc(doc(db, "securityEvents/event-1")));
    await assertFails(setDoc(doc(db, "securityEvents/event-1"), {
      category: "rate_limit",
      statusCode: 429,
    }));
  }
});

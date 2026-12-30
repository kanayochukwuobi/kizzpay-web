import test from "node:test";
import assert from "node:assert/strict";
import { createFirestoreWalletReadStore } from "../src/wallet/firestoreWalletReadStore.js";
import { buildWalletBalanceDocumentId, buildWalletBalanceMigrationDocumentId } from "../src/wallet/walletBalanceIds.js";

function fakeDb(documents) {
  let queriedOwner;
  return {
    get queriedOwner() { return queriedOwner; },
    collection(name) {
      assert.equal(name, "walletLedger");
      return {
        doc(id) {
          const item = documents.find((document) => document.id === id);
          return {
            async get() {
              return {
                id,
                exists: Boolean(item),
                data: () => item?.data,
              };
            },
          };
        },
        where(field, operator, value) {
          assert.equal(field, "ownerUid");
          assert.equal(operator, "==");
          queriedOwner = value;
          let requestedLimit;
          let cursorSnapshot = null;
          const query = {
            orderBy(field, direction) {
              assert.equal(field, "postedAt");
              assert.equal(direction, "desc");
              return query;
            },
            startAfter(snapshot) {
              cursorSnapshot = snapshot;
              return query;
            },
            limit(value) {
              requestedLimit = value;
              return query;
            },
            async get() {
              let selected = [...documents].filter((item) => item.data.ownerUid === queriedOwner);
              selected.sort((a, b) => Date.parse(b.data.postedAt) - Date.parse(a.data.postedAt));
              if (cursorSnapshot) {
                const cursorIndex = selected.findIndex((item) => item.id === cursorSnapshot.id);
                selected = cursorIndex < 0 ? [] : selected.slice(cursorIndex + 1);
              }
              if (requestedLimit !== undefined) selected = selected.slice(0, requestedLimit);
              return {
                docs: selected.map((item) => ({
                  id: item.id,
                  data: () => item.data,
                })),
              };
            },
          };
          return query;
        },
      };
    },
  };
}

function fakeSummaryDb(ownerUid, {
  migrationStatus = "complete",
  ledgerRecords = [],
  historicalRecords = {},
  historicalReadFailureCollection = null,
  reservedMinor = 0,
  omitSpendReservedMinor = false,
  userRecord = null,
} = {}) {
  const docs = new Map();
  let writeCount = 0;
  const migrationId = buildWalletBalanceMigrationDocumentId(ownerUid);
  if (migrationStatus) {
    docs.set(`walletBalanceMigrations/${migrationId}`, {
      ownerUid,
      status: migrationStatus,
      version: 1,
    });
  }
  if (userRecord) docs.set(`users/${ownerUid}`, structuredClone(userRecord));
  if (migrationStatus === "complete") {
    for (const [walletType, currency, balanceMinor] of [
      ["spend", "NGN", 12000],
      ["savings", "NGN", 0],
      ["savings", "USD", 2500],
      ["savings", "GBP", 0],
    ]) {
      const summary = { ownerUid, walletType, currency, balanceMinor };
      if (!(omitSpendReservedMinor && walletType === "spend" && currency === "NGN")) {
        summary.reservedMinor = walletType === "spend" && currency === "NGN" ? reservedMinor : 0;
      }
      docs.set(`walletAccounts/${buildWalletBalanceDocumentId(ownerUid, walletType, currency)}`, summary);
    }
  }
  const db = {
    collection(name) {
      return {
        doc(id) {
          const path = `${name}/${id}`;
          const value = docs.get(path);
          return {
            path,
            async get() {
              const current = docs.get(path);
              return { exists: current !== undefined, data: () => current };
            },
          };
        },
        where(field, operator, value) {
          assert.equal(field, "ownerUid");
          assert.equal(operator, "==");
          assert.equal(value, ownerUid);
          const query = {
            collectionName: name,
            limit(limitValue) { query.queryLimit = limitValue; return query; },
            __ownerQuery: true,
          };
          return query;
        },
      };
    },
    async runTransaction(callback) {
      const writes = [];
      const transaction = {
        async get(ref) {
          if (ref.__ownerQuery) {
            if (ref.collectionName === historicalReadFailureCollection) {
              throw new Error("temporary historical collection read failure");
            }
            const records = (ref.collectionName === "walletLedger"
              ? ledgerRecords : (historicalRecords[ref.collectionName] || []))
              .filter((record) => record.ownerUid === ownerUid);
            const selected = records.slice(0, ref.queryLimit || 1);
            return { empty: selected.length === 0, docs: selected };
          }
          const value = docs.get(ref.path);
          return { exists: value !== undefined, data: () => value };
        },
        set(ref, value) { writes.push({ path: ref.path, value }); },
        create(ref, value) { writes.push({ path: ref.path, value }); },
      };
      const result = await callback(transaction);
      for (const write of writes) {
        docs.set(write.path, write.value);
        writeCount += 1;
      }
      return result;
    },
    get writeCount() { return writeCount; },
    getDocument(path) { return docs.get(path); },
  };
  return db;
}

test("reads four migrated wallet balances from summary documents", async () => {
  const store = createFirestoreWalletReadStore({ db: fakeSummaryDb("customer-a") });
  const balances = await store.getOwnerWalletBalances("customer-a");
  assert.deepEqual(balances, [
    { walletType: "spend", currency: "NGN", balanceMinor: 12000 },
    { walletType: "savings", currency: "NGN", balanceMinor: 0 },
    { walletType: "savings", currency: "USD", balanceMinor: 2500 },
    { walletType: "savings", currency: "GBP", balanceMinor: 0 },
  ]);
});



test("blocks wallet reads when a completed marker coexists with legacy user balances", async () => {
  const ownerUid = "legacy-marked-wallet";
  const db = fakeSummaryDb(ownerUid, {
    migrationStatus: "complete",
    userRecord: { uid: ownerUid, legacyWallet: { balanceMinor: 0 } },
  });
  const store = createFirestoreWalletReadStore({ db });

  await assert.rejects(
    () => store.getOwnerWalletBalances(ownerUid),
    (error) => error.code === "WALLET_BALANCE_MIGRATION_REQUIRED",
  );
  assert.equal(db.writeCount, 0);
});

test("does not return available wallet balances when reservedMinor is absent", async () => {
  const store = createFirestoreWalletReadStore({
    db: fakeSummaryDb("legacy-summary-without-reservation", { omitSpendReservedMinor: true }),
  });
  await assert.rejects(
    () => store.getOwnerWalletBalances("legacy-summary-without-reservation"),
    (error) => error.code === "WALLET_BALANCE_SUMMARY_INVALID",
  );
});

test("returns spend wallet balance net of active withdrawal reservations", async () => {
  const store = createFirestoreWalletReadStore({
    db: fakeSummaryDb("customer-with-reservation", { reservedMinor: 4000 }),
  });
  const balances = await store.getOwnerWalletBalances("customer-with-reservation");
  assert.deepEqual(balances, [
    { walletType: "spend", currency: "NGN", balanceMinor: 8000 },
    { walletType: "savings", currency: "NGN", balanceMinor: 0 },
    { walletType: "savings", currency: "USD", balanceMinor: 2500 },
    { walletType: "savings", currency: "GBP", balanceMinor: 0 },
  ]);
});


test("does not initialize zero balances over a legacy wallet field in the user document", async () => {
  for (const userRecord of [
    { uid: "legacy-profile-balance", walletBalance: 7500 },
    { uid: "legacy-profile-balance", legacyWallet: { balanceMinor: 0 } },
    { uid: "legacy-profile-balance", walletAmount: 7500 },
    { uid: "legacy-profile-balance", legacyAccount: { availableBalance: 0 } },
  ]) {
    const ownerUid = "legacy-profile-balance";
    const db = fakeSummaryDb(ownerUid, { migrationStatus: null, userRecord });
    const store = createFirestoreWalletReadStore({ db });

    await assert.rejects(
      () => store.getOwnerWalletBalances(ownerUid),
      (error) => error.code === "WALLET_BALANCE_MIGRATION_REQUIRED",
    );
    assert.equal(db.writeCount, 0);
    assert.equal(
      db.getDocument(`walletBalanceMigrations/${buildWalletBalanceMigrationDocumentId(ownerUid)}`),
      undefined,
    );
    assert.equal(
      db.getDocument(`walletAccounts/${buildWalletBalanceDocumentId(ownerUid, "spend", "NGN")}`),
      undefined,
    );
  }
});

test("initializes four zero balances for a new account with no ledger history", async () => {
  const store = createFirestoreWalletReadStore({ db: fakeSummaryDb("new-customer", { migrationStatus: null }) });
  const balances = await store.getOwnerWalletBalances("new-customer");
  assert.deepEqual(balances.map((item) => item.balanceMinor), [0, 0, 0, 0]);
});

for (const collectionName of ["walletPayments", "walletFundingRequests", "withdrawalRequests"]) {
  test(`does not create zero wallet summaries when historical ${collectionName} records exist`, async () => {
    const ownerUid = "legacy-" + collectionName;
    const db = fakeSummaryDb(ownerUid, {
      migrationStatus: null,
      historicalRecords: {
        [collectionName]: [{ id: "historical-record", ownerUid }],
      },
    });
    const store = createFirestoreWalletReadStore({ db });
    await assert.rejects(
      () => store.getOwnerWalletBalances(ownerUid),
      (error) => error.code === "WALLET_BALANCE_MIGRATION_REQUIRED",
    );
    assert.equal(db.writeCount, 0);
    assert.equal(
      db.getDocument(`walletBalanceMigrations/${buildWalletBalanceMigrationDocumentId(ownerUid)}`),
      undefined,
    );
    for (const [walletType, currency] of [
      ["spend", "NGN"],
      ["savings", "NGN"],
      ["savings", "USD"],
      ["savings", "GBP"],
    ]) {
      assert.equal(
        db.getDocument(`walletAccounts/${buildWalletBalanceDocumentId(ownerUid, walletType, currency)}`),
        undefined,
      );
    }
  });
}

test("does not block a new owner because another owner has historical financial records", async () => {
  const ownerUid = "brand-new-owner";
  const db = fakeSummaryDb(ownerUid, {
    migrationStatus: null,
    historicalRecords: {
      walletPayments: [{ id: "other-payment", ownerUid: "different-owner" }],
      walletFundingRequests: [{ id: "other-request", ownerUid: "different-owner" }],
      withdrawalRequests: [{ id: "other-withdrawal", ownerUid: "different-owner" }],
    },
  });
  const store = createFirestoreWalletReadStore({ db });
  const balances = await store.getOwnerWalletBalances(ownerUid);
  assert.deepEqual(balances.map((item) => item.balanceMinor), [0, 0, 0, 0]);
  assert.equal(db.writeCount, 5);
});

test("fails closed without writing summaries when a historical collection cannot be checked", async () => {
  const ownerUid = "legacy-read-unavailable";
  const db = fakeSummaryDb(ownerUid, {
    migrationStatus: null,
    historicalReadFailureCollection: "walletFundingRequests",
  });
  const store = createFirestoreWalletReadStore({ db });
  await assert.rejects(
    () => store.getOwnerWalletBalances(ownerUid),
    (error) => error.code === "WALLET_BALANCE_MIGRATION_REQUIRED",
  );
  assert.equal(db.writeCount, 0);
  assert.equal(
    db.getDocument(`walletBalanceMigrations/${buildWalletBalanceMigrationDocumentId(ownerUid)}`),
    undefined,
  );
});

test("does not initialize a zero balance when an unmarked account has ledger history", async () => {
  const store = createFirestoreWalletReadStore({
    db: fakeSummaryDb("legacy-customer", {
      migrationStatus: null,
      ledgerRecords: [{ id: "old-ledger-record", ownerUid: "legacy-customer" }],
    }),
  });
  await assert.rejects(
    () => store.getOwnerWalletBalances("legacy-customer"),
    (error) => error.code === "WALLET_BALANCE_MIGRATION_REQUIRED",
  );
});

test("does not return wallet balances before migration is complete", async () => {
  const store = createFirestoreWalletReadStore({ db: fakeSummaryDb("customer-a", { migrationStatus: "running" }) });
  await assert.rejects(
    () => store.getOwnerWalletBalances("customer-a"),
    (error) => error.code === "WALLET_BALANCE_MIGRATION_REQUIRED",
  );
});

test("reads ledger records using the authenticated owner UID", async () => {
  const db = fakeDb([
    { id: "one", data: { ownerUid: "customer-a", transaction: { entries: [] } } },
    { id: "two", data: { ownerUid: "customer-b", transaction: { entries: [] } } },
  ]);
  const store = createFirestoreWalletReadStore({ db });
  const page = await store.listOwnerTransactionsPage("customer-a", { limit: 50 });
  assert.equal(db.queriedOwner, "customer-a");
  assert.deepEqual(page.records.map((record) => record.id), ["one"]);
  assert.equal(page.records[0].idempotencyKey, null);
});

test("rejects a missing owner UID before querying Firestore", async () => {
  const store = createFirestoreWalletReadStore({ db: fakeDb([]) });
  await assert.rejects(() => store.listOwnerTransactionsPage(" ", { limit: 50 }), /wallet owner/);
});

test("requires a Firestore database dependency", () => {
  assert.throws(() => createFirestoreWalletReadStore({ db: null }), /Firestore Admin/);
});


test("reads a single transaction directly and enforces its owner", async () => {
  const db = fakeDb([
    { id: "owned", data: { ownerUid: "customer-a", transaction: { entries: [] } } },
    { id: "private", data: { ownerUid: "customer-b", transaction: { entries: [] } } },
  ]);
  const store = createFirestoreWalletReadStore({ db });

  const owned = await store.getOwnerTransaction("customer-a", "owned");
  assert.equal(owned.id, "owned");
  assert.equal(owned.idempotencyKey, null);
  assert.equal(await store.getOwnerTransaction("customer-a", "private"), null);
  assert.equal(await store.getOwnerTransaction("customer-a", "missing"), null);
});

test("rejects invalid transaction IDs before querying Firestore", async () => {
  const store = createFirestoreWalletReadStore({ db: fakeDb([]) });
  await assert.rejects(() => store.getOwnerTransaction("customer-a", "bad/id"), /ledger transaction ID/);
});


test("limits latest transaction reads at the Firestore query", async () => {
  const db = fakeDb([
    { id: "old", data: { ownerUid: "customer-a", postedAt: "2026-12-18T10:00:00.000Z", transaction: {} } },
    { id: "new", data: { ownerUid: "customer-a", postedAt: "2026-12-20T10:00:00.000Z", transaction: {} } },
    { id: "other", data: { ownerUid: "customer-b", postedAt: "2026-12-21T10:00:00.000Z", transaction: {} } },
  ]);
  const store = createFirestoreWalletReadStore({ db });
  const page = await store.listOwnerTransactionsPage("customer-a", { limit: 1 });
  assert.deepEqual(page.records.map((record) => record.id), ["new"]);
});

test("rejects invalid bounded wallet history limits", async () => {
  const store = createFirestoreWalletReadStore({ db: fakeDb([]) });
  await assert.rejects(() => store.listOwnerTransactionsPage("customer-a", { limit: 101 }), /between 1 and 100/);
});


test("returns bounded cursor pages and advances after the last returned record", async () => {
  const db = fakeDb([
    { id: "one", data: { ownerUid: "customer-a", postedAt: "2026-12-21T10:00:00.000Z", transaction: { entries: [] } } },
    { id: "two", data: { ownerUid: "customer-a", postedAt: "2026-12-20T10:00:00.000Z", transaction: { entries: [] } } },
    { id: "three", data: { ownerUid: "customer-a", postedAt: "2026-12-19T10:00:00.000Z", transaction: { entries: [] } } },
  ]);
  const store = createFirestoreWalletReadStore({ db });
  const first = await store.listOwnerTransactionsPage("customer-a", { limit: 2 });
  assert.deepEqual(first.records.map((record) => record.id), ["one", "two"]);
  assert.equal(first.nextCursor, Buffer.from("two").toString("base64url"));

  const second = await store.listOwnerTransactionsPage("customer-a", { limit: 2, cursor: first.nextCursor });
  assert.deepEqual(second.records.map((record) => record.id), ["three"]);
  assert.equal(second.nextCursor, null);
});

test("rejects a cursor belonging to another customer", async () => {
  const db = fakeDb([
    { id: "private", data: { ownerUid: "customer-b", postedAt: "2026-12-20T10:00:00.000Z", transaction: {} } },
  ]);
  const store = createFirestoreWalletReadStore({ db });
  const cursor = Buffer.from("private").toString("base64url");
  await assert.rejects(() => store.listOwnerTransactionsPage("customer-a", { cursor }), /invalid for this account/);
});

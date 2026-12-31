import assert from "node:assert/strict";
import test from "node:test";
import { Timestamp } from "firebase-admin/firestore";
import { WALLET_PREFLIGHT_COLLECTIONS } from "../src/wallet/walletBalancePreflightCollector.js";
import {
  collectFirestoreWalletBalancePreflightSnapshot,
  WALLET_PREFLIGHT_FIELD_PROJECTIONS,
} from "../src/wallet/firestoreWalletBalancePreflightSource.js";

const READ_TIME = "2026-12-29T10:00:00.000Z";

function rowsFor(overrides = {}) {
  return Object.fromEntries(WALLET_PREFLIGHT_COLLECTIONS.map((collection) => [
    collection,
    overrides[collection] || [{
      id: collection + "-one",
      data: {
        ownerUid: "owner-a",
        contactEmail: "fixture@example.invalid",
        beneficiaryAccountNumber: "0000000000",
        providerAccessToken: "fixture-only-token",
        profilePhone: "+0000000000",
        profileMetadata: {
          archived: [{ unfamiliarWalletBalanceMirror: 7500 }],
          providerDetails: { privateToken: "fixture-secret-only" },
        },
      },
    }],
  ]));
}

function mockFirestore(rowsByCollection, options = {}) {
  const captured = { transactionOptions: null, pages: [], writes: 0 };
  const db = {
    collection(name) {
      return {
        doc(id) { return { collectionName: name, id }; },
        orderBy(field, direction) {
          return {
            collectionName: name,
            orderField: field,
            direction,
            pageLimit: null,
            cursor: null,
            selectedFields: null,
            select(...fieldPaths) {
              this.selectedFields = fieldPaths;
              return this;
            },
            limit(limit) {
              this.pageLimit = limit;
              return this;
            },
            startAfter(cursor) {
              this.cursor = cursor;
              return this;
            },
          };
        },
      };
    },
    async runTransaction(callback, transactionOptions) {
      captured.transactionOptions = transactionOptions;
      const transaction = {
        async get(query) {
          captured.pages.push({
            collection: query.collectionName,
            orderField: query.orderField,
            direction: query.direction,
            limit: query.pageLimit,
            cursor: query.cursor ?? null,
            selectedFields: query.selectedFields,
          });
          if (options.failCollection === query.collectionName) {
            throw new Error("injected read failure");
          }
          const rows = [...rowsByCollection[query.collectionName]]
            .sort((left, right) => left.id.localeCompare(right.id));
          const cursorIndex = query.cursor
            ? rows.findIndex((row) => row.id === query.cursor)
            : -1;
          const page = rows.slice(cursorIndex + 1, cursorIndex + 1 + query.pageLimit);
          return {
            docs: page.map((row) => ({
              id: row.id,
              data: () => query.selectedFields
                ? Object.fromEntries(query.selectedFields
                  .filter((field) => Object.hasOwn(row.data, field))
                  .map((field) => [field, row.data[field]]))
                : row.data,
            })),
            readTime: options.snapshotReadTime || transactionOptions.readTime,
          };
        },
      };
      return callback(transaction);
    },
  };
  return { db, captured };
}

test("uses a single Firestore read-only transaction for all collection pages", async () => {
  const rows = rowsFor({
    walletLedger: [
      { id: "ledger-a", data: { ownerUid: "owner-a", sequence: 1 } },
      { id: "ledger-b", data: { ownerUid: "owner-a", sequence: 2 } },
      { id: "ledger-c", data: { ownerUid: "owner-a", sequence: 3 } },
    ],
  });
  const { db, captured } = mockFirestore(rows);
  const snapshot = await collectFirestoreWalletBalancePreflightSnapshot({
    db,
    readTime: READ_TIME,
    pageSize: 2,
    validationNowMs: Date.parse(READ_TIME),
    clock: () => READ_TIME,
  });

  assert.equal(snapshot.complete, true);
  assert.equal(snapshot.snapshotTime, "2026-12-29T10:00:00.000000000Z");
  assert.equal(snapshot.collections.walletLedger.documents.length, 3);
  assert.equal(captured.transactionOptions.readOnly, true);
  assert.equal(captured.transactionOptions.readTime instanceof Timestamp, true);
  assert.equal(captured.pages.every((page) => page.direction === "asc"), true);
  assert.equal(captured.pages.every((page) => page.orderField !== undefined), true);
  assert.equal(captured.pages.some((page) => page.cursor === "ledger-b"), true);
  assert.equal(captured.writes, 0);
});


test("projects only analyzer fields for six financial collections and leaves users unprojected", async () => {
  const { db, captured } = mockFirestore(rowsFor());
  const snapshot = await collectFirestoreWalletBalancePreflightSnapshot({
    db,
    readTime: READ_TIME,
    validationNowMs: Date.parse(READ_TIME),
    clock: () => READ_TIME,
  });

  for (const collection of WALLET_PREFLIGHT_COLLECTIONS) {
    const page = captured.pages.find((item) => item.collection === collection);
    assert.ok(page, collection + " must be queried");
    const document = snapshot.collections[collection].documents[0];
    const data = document.data;

    if (collection === "users") {
      assert.equal(page.selectedFields, null);
      assert.deepEqual(data, {});
      assert.equal(document.legacyWalletFieldDetected, true);
      assert.equal(JSON.stringify(document).includes("fixture@example.invalid"), false);
      assert.equal(JSON.stringify(document).includes("0000000000"), false);
      assert.equal(JSON.stringify(document).includes("fixture-only-token"), false);
      assert.equal(JSON.stringify(document).includes("fixture-secret-only"), false);
      continue;
    }

    assert.deepEqual(page.selectedFields, [...WALLET_PREFLIGHT_FIELD_PROJECTIONS[collection]]);
    assert.deepEqual(Object.keys(data), ["ownerUid"]);
    assert.equal(data.contactEmail, undefined);
    assert.equal(data.beneficiaryAccountNumber, undefined);
    assert.equal(data.providerAccessToken, undefined);
    assert.equal(data.profilePhone, undefined);
  }
});

test("returns a false legacy-user verdict when no wallet-like key exists", async () => {
  const rows = rowsFor({
    users: [{
      id: "owner-clean",
      data: {
        displayName: "Fixture Customer",
        contactEmail: "customer@example.invalid",
        preferences: { theme: "dark" },
      },
    }],
  });
  const { db } = mockFirestore(rows);
  const snapshot = await collectFirestoreWalletBalancePreflightSnapshot({
    db,
    readTime: READ_TIME,
    validationNowMs: Date.parse(READ_TIME),
    clock: () => READ_TIME,
  });
  const userDocument = snapshot.collections.users.documents[0];
  assert.deepEqual(userDocument.data, {});
  assert.equal(userDocument.legacyWalletFieldDetected, false);
  assert.equal(JSON.stringify(userDocument).includes("customer@example.invalid"), false);
});

test("aborts the read-only transaction result when one collection read fails", async () => {
  const { db, captured } = mockFirestore(rowsFor(), { failCollection: "walletPayments" });
  await assert.rejects(
    () => collectFirestoreWalletBalancePreflightSnapshot({
      db,
      readTime: READ_TIME,
      validationNowMs: Date.parse(READ_TIME),
    clock: () => READ_TIME,
    }),
    (error) => error.code === "PREFLIGHT_READ_FAILED" && error.collection === "walletPayments",
  );
  assert.equal(captured.transactionOptions.readOnly, true);
});

test("fails closed when Firestore reports a different snapshot time", async () => {
  const { db } = mockFirestore(rowsFor(), {
    snapshotReadTime: Timestamp.fromDate(new Date("2026-12-29T10:00:01.000Z")),
  });
  await assert.rejects(
    () => collectFirestoreWalletBalancePreflightSnapshot({
      db,
      readTime: READ_TIME,
      validationNowMs: Date.parse(READ_TIME),
    clock: () => READ_TIME,
    }),
    (error) => error.code === "PREFLIGHT_PAGE_INVALID",
  );
});

test("rejects a Firestore database without transaction support", async () => {
  await assert.rejects(
    () => collectFirestoreWalletBalancePreflightSnapshot({
      db: { collection() {} },
      readTime: READ_TIME,
    }),
    (error) => error.code === "PREFLIGHT_CONFIGURATION_INVALID",
  );
});

test("rejects read times finer than Firestore microsecond precision", async () => {
  const { db } = mockFirestore(rowsFor());
  await assert.rejects(
    () => collectFirestoreWalletBalancePreflightSnapshot({
      db,
      readTime: "2026-12-29T09:59:59.000000001Z",
      validationNowMs: Date.parse(READ_TIME),
    clock: () => READ_TIME,
    }),
    (error) => error.code === "PREFLIGHT_READ_TIME_PRECISION_INVALID",
  );
});

test("rejects a read time outside Firestore's one-hour recent-read window", async () => {
  const { db } = mockFirestore(rowsFor());
  await assert.rejects(
    () => collectFirestoreWalletBalancePreflightSnapshot({
      db,
      readTime: "2026-12-29T08:00:00.000Z",
      validationNowMs: Date.parse(READ_TIME),
      clock: () => READ_TIME,
    }),
    (error) => error.code === "PREFLIGHT_READ_TIME_TOO_OLD",
  );
});

test("requires explicit PITR confirmation and earliest version metadata", async () => {
  const { db } = mockFirestore(rowsFor());
  await assert.rejects(
    () => collectFirestoreWalletBalancePreflightSnapshot({
      db,
      readTime: "2026-12-29T09:00:00.000Z",
      snapshotMode: "pitr",
      validationNowMs: Date.parse(READ_TIME),
      clock: () => READ_TIME,
    }),
    (error) => error.code === "PREFLIGHT_PITR_CONFIRMATION_REQUIRED",
  );
});

import test from "node:test";
import assert from "node:assert/strict";
import { assertLocalMockCheckoutEnvironment } from "../src/payments/localMockCheckoutGuard.js";

const safeEnvironment = {
  NODE_ENV: "development",
  ALLOW_LOCAL_MOCK_CHECKOUT: "true",
  FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080",
  FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
  FIREBASE_PROJECT_ID: "demo-kizzpay-local",
};

test("local mock checkout accepts only explicit loopback Firebase emulators and a demo project", () => {
  assert.deepEqual(
    assertLocalMockCheckoutEnvironment(safeEnvironment),
    {
      projectId: "demo-kizzpay-local",
      firestoreEmulatorHost: "127.0.0.1:8080",
      authEmulatorHost: "127.0.0.1:9099",
    },
  );
});

test("local mock checkout is disabled unless explicitly opted in", () => {
  assert.throws(
    () => assertLocalMockCheckoutEnvironment({ ...safeEnvironment, ALLOW_LOCAL_MOCK_CHECKOUT: "false" }),
    /ALLOW_LOCAL_MOCK_CHECKOUT=true/,
  );
});

test("local mock checkout refuses non-development environments", () => {
  for (const NODE_ENV of ["production", "test", ""]) {
    assert.throws(
      () => assertLocalMockCheckoutEnvironment({ ...safeEnvironment, NODE_ENV }),
      /only in development/,
    );
  }
});

test("local mock checkout refuses a missing or non-loopback Firestore emulator", () => {
  for (const FIRESTORE_EMULATOR_HOST of [undefined, "firestore.example.com:8080", "192.168.1.8:8080"]) {
    assert.throws(
      () => assertLocalMockCheckoutEnvironment({ ...safeEnvironment, FIRESTORE_EMULATOR_HOST }),
      /loopback Firestore emulator/,
    );
  }
});

test("local mock checkout refuses a missing or non-loopback Auth emulator", () => {
  for (const FIREBASE_AUTH_EMULATOR_HOST of [undefined, "auth.example.com:9099", "192.168.1.8:9099"]) {
    assert.throws(
      () => assertLocalMockCheckoutEnvironment({ ...safeEnvironment, FIREBASE_AUTH_EMULATOR_HOST }),
      /loopback Auth emulator/,
    );
  }
});

test("local mock checkout refuses real or malformed Firebase project IDs", () => {
  for (const FIREBASE_PROJECT_ID of ["kizzpay-61446", "production", "demo-", "demo-KizzPay"]) {
    assert.throws(
      () => assertLocalMockCheckoutEnvironment({ ...safeEnvironment, FIREBASE_PROJECT_ID }),
      /demo-\* Firebase project ID/,
    );
  }
});

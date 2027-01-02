import { applicationDefault, getApps, initializeApp } from "firebase-admin/app";
import { assertLocalMockCheckoutEnvironment } from "./payments/localMockCheckoutGuard.js";

let adminApp;

export function getFirebaseAdminApp() {
  if (adminApp) return adminApp;

  const projectId = typeof process.env.FIREBASE_PROJECT_ID === "string"
    ? process.env.FIREBASE_PROJECT_ID.trim()
    : "";
  const localMock = process.env.PAYMENT_PROVIDER === "local_mock";

  if (!projectId) {
    const error = new Error("FIREBASE_PROJECT_ID must be configured.");
    error.code = "FIREBASE_ADMIN_NOT_CONFIGURED";
    throw error;
  }

  // The only credential-free Admin SDK mode is the explicitly guarded local
  // simulator. The guard requires demo-* plus loopback Auth and Firestore.
  if (localMock) assertLocalMockCheckoutEnvironment(process.env);
  else if (!process.env.GOOGLE_APPLICATION_CREDENTIALS) {
    const error = new Error("Firebase Admin credentials and FIREBASE_PROJECT_ID must be configured.");
    error.code = "FIREBASE_ADMIN_NOT_CONFIGURED";
    throw error;
  }

  const existingDefaultApp = getApps().find((app) => app.name === "[DEFAULT]");
  if (existingDefaultApp) {
    if (existingDefaultApp.options.projectId !== projectId) {
      const error = new Error("The existing Firebase Admin app does not match FIREBASE_PROJECT_ID.");
      error.code = "FIREBASE_ADMIN_PROJECT_MISMATCH";
      throw error;
    }
    adminApp = existingDefaultApp;
    return adminApp;
  }

  adminApp = initializeApp(localMock
    ? { projectId }
    : { credential: applicationDefault(), projectId });
  return adminApp;
}

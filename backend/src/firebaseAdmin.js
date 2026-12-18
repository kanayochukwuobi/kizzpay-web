import { applicationDefault, getApps, initializeApp } from "firebase-admin/app";

let adminApp;

export function getFirebaseAdminApp() {
  if (adminApp) return adminApp;

  if (!process.env.GOOGLE_APPLICATION_CREDENTIALS) {
    const error = new Error("GOOGLE_APPLICATION_CREDENTIALS is not configured.");
    error.code = "FIREBASE_ADMIN_NOT_CONFIGURED";
    throw error;
  }

  adminApp = getApps().length
    ? getApps()[0]
    : initializeApp({
        credential: applicationDefault(),
        projectId: process.env.FIREBASE_PROJECT_ID,
      });

  return adminApp;
}

import {
  applicationDefault,
  DEFAULT_APP_NAME,
  getApps,
  initializeApp,
} from "firebase-admin/app";

let adminApp;

export function getFirebaseAdminApp() {
  if (adminApp) return adminApp;

  const projectId = typeof process.env.FIREBASE_PROJECT_ID === "string"
    ? process.env.FIREBASE_PROJECT_ID.trim()
    : "";

  if (!process.env.GOOGLE_APPLICATION_CREDENTIALS || !projectId) {
    const error = new Error(
      "Firebase Admin credentials and FIREBASE_PROJECT_ID must be configured.",
    );
    error.code = "FIREBASE_ADMIN_NOT_CONFIGURED";
    throw error;
  }

  // Ignore unrelated named apps. Reuse only the default app, and fail closed
  // if it was initialized without an explicit matching project ID.
  const existingDefaultApp = getApps().find(
    (app) => app.name === DEFAULT_APP_NAME,
  );

  if (existingDefaultApp) {
    if (existingDefaultApp.options.projectId !== projectId) {
      const error = new Error(
        "The existing Firebase Admin app does not match FIREBASE_PROJECT_ID.",
      );
      error.code = "FIREBASE_ADMIN_PROJECT_MISMATCH";
      throw error;
    }
    adminApp = existingDefaultApp;
    return adminApp;
  }

  adminApp = initializeApp({
    credential: applicationDefault(),
    projectId,
  });

  return adminApp;
}

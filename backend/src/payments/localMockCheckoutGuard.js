const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

function isLoopbackEndpoint(value) {
  if (typeof value !== "string" || !value.trim()) return false;
  try {
    const parsed = new URL(value.includes("://") ? value : "http://" + value);
    return LOOPBACK_HOSTS.has(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * Fail-closed guard for the browser checkout simulator.
 *
 * The simulator may only be enabled in local development while BOTH Firebase
 * emulators are explicitly configured on loopback and the project is a demo
 * project. This check is deliberately independent of PAYMENT_PROVIDER so a
 * typo or accidental provider setting cannot weaken the boundary.
 */
export function assertLocalMockCheckoutEnvironment(env = process.env) {
  if (env.NODE_ENV !== "development") {
    throw new Error("Local mock checkout is available only in development.");
  }
  if (env.ALLOW_LOCAL_MOCK_CHECKOUT !== "true") {
    throw new Error("Local mock checkout requires ALLOW_LOCAL_MOCK_CHECKOUT=true.");
  }
  if (!isLoopbackEndpoint(env.FIRESTORE_EMULATOR_HOST)) {
    throw new Error("Local mock checkout requires a loopback Firestore emulator.");
  }
  if (!isLoopbackEndpoint(env.FIREBASE_AUTH_EMULATOR_HOST)) {
    throw new Error("Local mock checkout requires a loopback Auth emulator.");
  }
  if (typeof env.FIREBASE_PROJECT_ID !== "string"
    || !/^demo-[a-z0-9-]{3,40}$/.test(env.FIREBASE_PROJECT_ID)) {
    throw new Error("Local mock checkout requires a demo-* Firebase project ID.");
  }
  return Object.freeze({
    projectId: env.FIREBASE_PROJECT_ID,
    firestoreEmulatorHost: env.FIRESTORE_EMULATOR_HOST,
    authEmulatorHost: env.FIREBASE_AUTH_EMULATOR_HOST,
  });
}

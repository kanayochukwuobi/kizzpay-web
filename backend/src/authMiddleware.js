import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import { getFirebaseAdminApp } from "./firebaseAdmin.js";

// Dependency-injected middleware factory keeps the production checks testable
// without contacting Firebase or requiring real user credentials in tests.
export function createAuthMiddleware({ initializeAdmin, verifyIdToken, getUserProfile, superAdminUid = process.env.SUPER_ADMIN_UID || "", superAdminEmail = process.env.SUPER_ADMIN_EMAIL || "" }) {
  const configuredSuperAdminUid = typeof superAdminUid === "string" ? superAdminUid.trim() : "";
  const configuredSuperAdminEmail = typeof superAdminEmail === "string" ? superAdminEmail.trim().toLowerCase() : "";

  async function requireFirebaseAuth(req, res, next) {
    const header = req.headers.authorization || "";
    const match = header.match(/^Bearer\s+(.+)$/i);
    const token = match?.[1]?.trim() || null;

    if (!token) {
      return res.status(401).json({ error: "Authentication is required." });
    }

    try {
      initializeAdmin();
    } catch (error) {
      console.error("Firebase Admin SDK initialization failed:", error?.message);
      return res.status(503).json({ error: "Secure authentication is not configured correctly." });
    }

    try {
      const decodedToken = await verifyIdToken(token);
      if (decodedToken.email_verified !== true) {
        return res.status(403).json({ error: "Please verify your email address first." });
      }
      req.firebaseUser = decodedToken;
      return next();
    } catch (error) {
      console.warn("Firebase ID token verification failed:", error?.code || error?.message);
      return res.status(401).json({ error: "Your session is invalid or has expired. Please sign in again." });
    }
  }

  async function requireAdmin(req, res, next) {
    try {
      initializeAdmin();
      const profile = await getUserProfile(req.firebaseUser.uid);
      if (!profile?.exists || profile.data()?.role !== "admin") {
        return res.status(403).json({ error: "Administrator access is required." });
      }
      req.firebaseUserProfile = profile.data();
      return next();
    } catch (error) {
      console.error("Administrator role verification failed:", error?.code || error?.message);
      return res.status(503).json({ error: "Administrator permissions could not be verified." });
    }
  }

  async function requireSuperAdmin(req, res, next) {
    const verifiedEmail = typeof req.firebaseUser?.email === "string" ? req.firebaseUser.email.trim().toLowerCase() : "";
    if (!configuredSuperAdminUid || !configuredSuperAdminEmail
      || req.firebaseUser?.uid !== configuredSuperAdminUid
      || req.firebaseUser?.email_verified !== true
      || verifiedEmail !== configuredSuperAdminEmail) {
      return res.status(403).json({ error: "Super administrator access is required." });
    }
    try {
      initializeAdmin();
      const profile = await getUserProfile(req.firebaseUser.uid);
      if (!profile?.exists || profile.data()?.role !== "admin") {
        return res.status(403).json({ error: "Super administrator access is required." });
      }
      req.firebaseUserProfile = profile.data();
      return next();
    } catch (error) {
      console.error("Super administrator verification failed:", error?.code || error?.message);
      return res.status(503).json({ error: "Super administrator permissions could not be verified." });
    }
  }

  return { requireFirebaseAuth, requireAdmin, requireSuperAdmin };
}

// Always bind Auth and Firestore to the exact Admin app used by the
// payment and wallet services. This avoids accidental use of the SDK's
// implicit default app if another named Admin app is initialized in-process.
const middleware = createAuthMiddleware({
  initializeAdmin: () => getFirebaseAdminApp(),
  verifyIdToken: (token) => getAuth(getFirebaseAdminApp()).verifyIdToken(token, true),
  getUserProfile: (uid) => getFirestore(getFirebaseAdminApp()).collection("users").doc(uid).get(),
});

export const requireFirebaseAuth = middleware.requireFirebaseAuth;
export const requireAdmin = middleware.requireAdmin;
export const requireSuperAdmin = middleware.requireSuperAdmin;

import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import { getFirebaseAdminApp } from "./firebaseAdmin.js";

function getBearerToken(req) {
  const header = req.headers.authorization || "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() || null;
}

export async function requireFirebaseAuth(req, res, next) {
  const token = getBearerToken(req);
  if (!token) return res.status(401).json({ error: "Authentication is required." });

  try {
    getFirebaseAdminApp();
  } catch (error) {
    console.error("Firebase Admin SDK initialization failed:", error?.message);
    return res.status(503).json({ error: "Secure authentication is not configured correctly." });
  }

  try {
    const decodedToken = await getAuth().verifyIdToken(token, true);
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

export async function requireAdmin(req, res, next) {
  try {
    getFirebaseAdminApp();
    const profile = await getFirestore().collection("users").doc(req.firebaseUser.uid).get();
    if (!profile.exists || profile.data()?.role !== "admin") {
      return res.status(403).json({ error: "Administrator access is required." });
    }
    req.firebaseUserProfile = profile.data();
    return next();
  } catch (error) {
    console.error("Administrator role verification failed:", error?.code || error?.message);
    return res.status(503).json({ error: "Administrator permissions could not be verified." });
  }
}

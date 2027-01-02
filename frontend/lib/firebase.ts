import { getApp, getApps, initializeApp } from "firebase/app";
import { connectAuthEmulator, getAuth } from "firebase/auth";
import { connectFirestoreEmulator, getFirestore } from "firebase/firestore";

const firebaseConfig = {
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
  authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
  storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
};

const missing = Object.entries(firebaseConfig).filter(([, value]) => !value).map(([key]) => key);
if (typeof window !== "undefined" && missing.length) {
  console.warn(`KizzPay Firebase config is incomplete. Missing: ${missing.join(", ")}`);
}

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);

// Emulator connections are opt-in, browser-only, and demo-project-only.
// This prevents a local flag from redirecting a normal Firebase project.
const useEmulators = process.env.NODE_ENV === "development"
  && process.env.NEXT_PUBLIC_USE_FIREBASE_EMULATORS === "true"
  && typeof firebaseConfig.projectId === "string"
  && /^demo-[a-z0-9-]{3,40}$/.test(firebaseConfig.projectId);

if (typeof window !== "undefined" && useEmulators) {
  connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
  connectFirestoreEmulator(db, "127.0.0.1", 8080);
}

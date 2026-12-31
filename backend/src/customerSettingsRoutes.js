import express from "express";
import { randomBytes } from "node:crypto";

const PHONE_PATTERN = /^0[789][0-9]{9}$/;
const FEEDBACK_CATEGORIES = new Set(["suggestion", "bug", "other"]);
const FEEDBACK_LIMIT_PER_DAY = 3;

function settingsError(message, code, extra = {}) {
  return Object.assign(new Error(message), { code, ...extra });
}

function normalizedDate(value) {
  let date = null;
  if (value instanceof Date) date = value;
  else if (typeof value === "string" || typeof value === "number") date = new Date(value);
  else if (value && typeof value.toDate === "function") date = value.toDate();
  return date instanceof Date && Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function createReferralCode() {
  return "KIZZ" + randomBytes(5).toString("hex").slice(0, 6).toUpperCase();
}

async function getOrCreateReferralProfile(db, uid, serverTimestamp) {
  const profileRef = db.collection("customerReferralProfiles").doc(uid);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const code = createReferralCode();
    const ownerRef = db.collection("customerReferralCodeOwners").doc(code);
    const result = await db.runTransaction(async (transaction) => {
      const existingProfile = await transaction.get(profileRef);
      if (existingProfile.exists) return existingProfile.data();
      const existingOwner = await transaction.get(ownerRef);
      if (existingOwner.exists) return null;
      const createdAt = serverTimestamp();
      transaction.create(ownerRef, { ownerUid: uid, createdAt });
      transaction.create(profileRef, {
        ownerUid: uid,
        code,
        status: "inactive",
        createdAt,
        updatedAt: createdAt,
      });
      return { ownerUid: uid, code, status: "inactive", createdAt };
    });
    if (result) return result;
  }
  throw settingsError("A referral code could not be prepared. Please try again.", "REFERRAL_CODE_UNAVAILABLE");
}

async function writeFeedbackWithQuota(db, uid, { category, message }, now, serverTimestamp) {
  const currentTime = now;
  const dayKey = new Date(currentTime).toISOString().slice(0, 10);
  const quotaRef = db.collection("customerFeedbackQuotas").doc(uid);
  const feedbackRef = db.collection("customerFeedback").doc(randomBytes(16).toString("hex"));
  const timestamp = serverTimestamp();
  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(quotaRef);
    const current = snapshot.exists ? snapshot.data() : {};
    const count = current.dayKey === dayKey && Number.isSafeInteger(current.count) ? current.count : 0;
    if (count >= FEEDBACK_LIMIT_PER_DAY) {
      const nextDay = new Date(Date.UTC(
        new Date(currentTime).getUTCFullYear(),
        new Date(currentTime).getUTCMonth(),
        new Date(currentTime).getUTCDate() + 1,
      ));
      throw settingsError(
        "You've reached today's feedback limit. Please try again tomorrow.",
        "FEEDBACK_RATE_LIMITED",
        { retryAfterSeconds: Math.max(1, Math.ceil((nextDay.getTime() - currentTime) / 1000)) },
      );
    }
    transaction.set(quotaRef, { dayKey, count: count + 1, updatedAt: timestamp }, { merge: true });
    transaction.create(feedbackRef, { ownerUid: uid, category, message, status: "new", createdAt: timestamp });
    return { remainingToday: FEEDBACK_LIMIT_PER_DAY - count - 1 };
  });
}

export function createCustomerSettingsRouter({
  requireFirebaseAuth,
  getDb,
  serverTimestamp = () => new Date(),
  now = () => Date.now(),
}) {
  if (typeof requireFirebaseAuth !== "function" || typeof getDb !== "function"
    || typeof serverTimestamp !== "function" || typeof now !== "function") {
    throw new TypeError("Customer settings require authentication, Firestore, and timestamp dependencies.");
  }

  const router = express.Router();
  const profileChanges = new Map();
  function profileRateLimit(req, res, next) {
    const uid = req.firebaseUser.uid;
    const currentTime = now();
    const existing = profileChanges.get(uid);
    if (!existing || currentTime - existing.startedAt >= 10 * 60_000) {
      profileChanges.set(uid, { startedAt: currentTime, count: 0 });
    }
    const bucket = profileChanges.get(uid);
    bucket.count += 1;
    if (bucket.count > 6) {
      const retryAfterSeconds = Math.max(1, Math.ceil((bucket.startedAt + 10 * 60_000 - currentTime) / 1000));
      res.set("Retry-After", String(retryAfterSeconds));
      return res.status(429).set("Cache-Control", "no-store").json({
        error: "Too many profile changes. Please wait before trying again.",
      });
    }
    if (profileChanges.size > 10_000) {
      for (const [key, value] of profileChanges) {
        if (currentTime - value.startedAt >= 10 * 60_000) profileChanges.delete(key);
      }
    }
    return next();
  }

  router.get("/profile", requireFirebaseAuth, async (req, res) => {
    try {
      const uid = req.firebaseUser.uid;
      const snapshot = await getDb().collection("users").doc(uid).get();
      if (!snapshot.exists) {
        return res.status(404).set("Cache-Control", "no-store").json({ error: "Your customer profile could not be found." });
      }
      const data = snapshot.data() || {};
      return res.set("Cache-Control", "no-store").json({
        profile: {
          fullName: typeof data.fullName === "string" ? data.fullName : "",
          phone: typeof data.phone === "string" ? data.phone : "",
          email: req.firebaseUser.email || "",
          emailVerified: req.firebaseUser.email_verified === true,
          createdAt: normalizedDate(data.createdAt),
          kycStatus: data.kycStatus === "verified" ? "verified" : "not_verified",
          accountId: uid,
        },
      });
    } catch (error) {
      console.error("Customer profile read failed:", error?.code || "PROFILE_READ_FAILED");
      return res.status(503).set("Cache-Control", "no-store").json({ error: "Your profile is temporarily unavailable." });
    }
  });

  router.patch("/profile", requireFirebaseAuth, profileRateLimit, async (req, res) => {
    const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
    const allowedFields = ["fullName", "phone"];
    const suppliedFields = Object.keys(body);
    if (!suppliedFields.length || suppliedFields.some((key) => !allowedFields.includes(key))) {
      return res.status(400).set("Cache-Control", "no-store").json({ error: "Only your name and phone number can be updated here." });
    }
    const patch = {};
    if (Object.hasOwn(body, "fullName")) {
      if (typeof body.fullName !== "string") {
        return res.status(400).json({ error: "Enter a valid full name." });
      }
      const fullName = body.fullName.trim().replace(/\s+/g, " ");
      if (fullName.length < 2 || fullName.length > 80 || /[\u0000-\u001f\u007f]/.test(fullName)) {
        return res.status(400).json({ error: "Your full name must contain 2 to 80 valid characters." });
      }
      patch.fullName = fullName;
    }
    if (Object.hasOwn(body, "phone")) {
      const phone = typeof body.phone === "string" ? body.phone.replace(/[\s()-]/g, "") : "";
      if (!PHONE_PATTERN.test(phone)) {
        return res.status(400).json({ error: "Enter a valid Nigerian phone number, for example 08012345678." });
      }
      patch.phone = phone;
    }
    patch.updatedAt = serverTimestamp();
    try {
      const uid = req.firebaseUser.uid;
      const profileRef = getDb().collection("users").doc(uid);
      const existing = await profileRef.get();
      if (!existing.exists) return res.status(404).json({ error: "Your customer profile could not be found." });
      // Never accept role, email, verification, or account ownership from this endpoint.
      await profileRef.update(patch);
      const updated = { ...(existing.data() || {}), ...patch };
      return res.set("Cache-Control", "no-store").json({
        saved: true,
        profile: {
          fullName: typeof updated.fullName === "string" ? updated.fullName : "",
          phone: typeof updated.phone === "string" ? updated.phone : "",
        },
      });
    } catch (error) {
      console.error("Customer profile update failed:", error?.code || "PROFILE_UPDATE_FAILED");
      return res.status(503).set("Cache-Control", "no-store").json({ error: "Your profile could not be updated right now." });
    }
  });

  router.get("/referrals/me", requireFirebaseAuth, async (req, res) => {
    try {
      const snapshot = await getDb().collection("customerReferralProfiles").doc(req.firebaseUser.uid).get();
      const profile = snapshot.exists ? snapshot.data() || {} : {};
      return res.set("Cache-Control", "no-store").json({
        referral: {
          code: typeof profile.code === "string" ? profile.code : null,
          status: "inactive", referralCount: 0, earnedMinor: 0, currency: "NGN", rewardsActive: false,
        },
      });
    } catch (error) {
      console.error("Customer referral read failed:", error?.code || "REFERRAL_READ_FAILED");
      return res.status(503).set("Cache-Control", "no-store").json({ error: "Your referral details are temporarily unavailable." });
    }
  });

  router.post("/referrals/me", requireFirebaseAuth, async (req, res) => {
    try {
      const profile = await getOrCreateReferralProfile(getDb(), req.firebaseUser.uid, serverTimestamp);
      return res.set("Cache-Control", "no-store").json({
        referral: { code: profile.code, status: "inactive", referralCount: 0, earnedMinor: 0, currency: "NGN", rewardsActive: false },
      });
    } catch (error) {
      console.error("Customer referral creation failed:", error?.code || "REFERRAL_CREATE_FAILED");
      return res.status(503).set("Cache-Control", "no-store").json({ error: "Your referral details are temporarily unavailable." });
    }
  });

  router.post("/customer-feedback", requireFirebaseAuth, async (req, res) => {
    const category = req.body?.category;
    const message = typeof req.body?.message === "string" ? req.body.message.trim() : "";
    if (!FEEDBACK_CATEGORIES.has(category) || message.length < 10 || message.length > 1500
      || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(message)) {
      return res.status(400).set("Cache-Control", "no-store").json({
        error: "Choose a feedback category and enter a message between 10 and 1,500 characters.",
      });
    }
    try {
      const quota = await writeFeedbackWithQuota(
        getDb(), req.firebaseUser.uid, { category, message }, now(), serverTimestamp,
      );
      return res.status(201).set("Cache-Control", "no-store").json({
        submitted: true,
        remainingToday: quota.remainingToday,
      });
    } catch (error) {
      if (error?.code === "FEEDBACK_RATE_LIMITED") {
        res.set("Retry-After", String(error.retryAfterSeconds || 86400));
        return res.status(429).set("Cache-Control", "no-store").json({ error: error.message });
      }
      console.error("Customer feedback submission failed:", error?.code || "FEEDBACK_SUBMIT_FAILED");
      return res.status(503).set("Cache-Control", "no-store").json({ error: "Your feedback could not be submitted right now." });
    }
  });

  return router;
}

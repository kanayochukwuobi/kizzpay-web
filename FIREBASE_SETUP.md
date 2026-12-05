# KizzPay Firebase Authentication setup

## 1. Firebase Web App config
1. Open Firebase Console and select the existing KizzPay project.
2. Open Project settings (gear) → General → Your apps.
3. If there is no Web app, register one using the `</>` icon.
4. Copy its `firebaseConfig` values into `frontend/.env.local` using the keys in `frontend/.env.local.example`.
5. Keep the `NEXT_PUBLIC_` values limited to the Firebase Web App config. Do not put a service-account key here.

## 2. Email/password and email verification
Email/Password is already enabled. In Authentication → Settings → Authorized domains, make sure `localhost` is present for local development and add your production domain before deployment. The app sends verification emails after registration.

## 3. Firestore
Create a Cloud Firestore database if one does not already exist. The app creates a `users/{uid}` document after registration with `fullName`, `email`, `role: customer`, `emailVerified`, and timestamps.

Suggested Firestore rules (the Admin SDK bypasses these rules; browser clients can only read/write their own profile):

```text
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /users/{userId} {
      allow read: if request.auth != null && request.auth.uid == userId;
      allow create: if request.auth != null
        && request.auth.uid == userId
        && request.resource.data.uid == userId
        && request.resource.data.role == 'customer';
      allow update: if request.auth != null
        && request.auth.uid == userId
        && request.resource.data.uid == resource.data.uid
        && request.resource.data.role == resource.data.role;
      allow delete: if false;
    }
  }
}
```

## 4. Express Admin SDK
1. Firebase Console → Project settings → Service accounts → Generate new private key.
2. Store the downloaded JSON securely. Do not put it in the frontend or commit it to Git.
3. Copy `backend/.env.example` to `backend/.env` and set `FIREBASE_SERVICE_ACCOUNT_JSON` to the full JSON on one line. Keep `backend/.env` out of version control.
4. The Express API verifies Firebase ID tokens on `GET /api/me`.

## 5. Install and run
From the project root, install dependencies in all three package folders:

```powershell
npm install
npm --prefix frontend install
npm --prefix backend install
```

Then start both apps from the project root:

```powershell
npm run dev
```

Open `http://localhost:3000/signup` to create an account or `http://localhost:3000/login` to sign in. The root homepage navigation can be wired to these routes after the auth pages are confirmed.

## Security notes
- The app assigns the `customer` role itself. Never accept a role from a signup form or trust a role sent by a browser.
- The Firebase Web App config is designed to be used in browser code. The Admin service-account key is private and backend-only.
- Email verification is sent on registration. The dashboard shows verification status and provides a resend action.
- Password reset is handled by Firebase Auth from the login screen.

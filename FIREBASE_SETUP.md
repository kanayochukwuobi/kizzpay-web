# KizzPay Firebase setup

This repository uses Firebase Authentication and Cloud Firestore in the browser, plus the Firebase Admin SDK in the Express backend.

## 1. Firebase Web App configuration

1. Open Firebase Console and select the KizzPay Firebase project.
2. Open Project settings → General → Your apps. Register a Web app if one does not exist.
3. Copy the Web App configuration values into `frontend/.env.local`, using `frontend/.env.local.example` as the template.
4. These `NEXT_PUBLIC_FIREBASE_*` values are the browser SDK configuration. Never put a service-account private key in the frontend environment file.

## 2. Authentication

- Enable Email/Password under Firebase Authentication → Sign-in method.
- In Authentication → Settings → Authorized domains, ensure `localhost` is present for local development. Add the real production domain before deployment.
- KizzPay creates a `users/{uid}` profile after signup with `uid`, `fullName`, `email`, `phone`, `role: "customer"`, `emailVerified: false`, and `createdAt`.
- Email verification is required by the backend authentication middleware.

## 3. Firestore security rules

The repository's authoritative rules are in the root `firestore.rules` file. Review and publish that file in Firebase Console → Firestore Database → Rules (or through the project's configured Firebase CLI workflow, if one is added).

Do not replace it with a permissive sample. The rules restrict customer profile changes, deny browser access to wallet accounts and ledger entries, and restrict catalogue collections to verified administrators. The backend uses the Firebase Admin SDK, which bypasses Firestore Security Rules; server-side authentication and authorization must therefore remain enabled.

**Publishing rules is a separate deployment step.** A Git commit or pull does not publish rules to the Firebase project.

## 4. Firebase Admin SDK for the backend

1. In Firebase Console → Project settings → Service accounts, create a private key for the KizzPay project.
2. Store the downloaded JSON file outside the repository in a secure location. Never commit it, put it in the frontend, or paste its contents into chat.
3. Copy `backend/.env.example` to `backend/.env`.
4. Set `GOOGLE_APPLICATION_CREDENTIALS` to the absolute filesystem path of that JSON file. For Windows, a path such as `C:/secure/kizzpay/firebase-admin.json` is supported.
5. Set `FIREBASE_PROJECT_ID` to the same Firebase project ID used by the Web App configuration.

The current backend initialization reads Application Default Credentials from the file path in `GOOGLE_APPLICATION_CREDENTIALS`. It does **not** read a `FIREBASE_SERVICE_ACCOUNT_JSON` environment variable.

The backend authentication endpoints are:
- `GET /api/auth/me` — verifies the Firebase ID token and returns the authenticated account details.
- `GET /api/admin/auth-check` — additionally checks the administrator role.

## 5. Install and run

From the project root:

```powershell
npm install
npm --prefix frontend install
npm --prefix backend install
npm run dev
```

The frontend runs at `http://localhost:3000`; the backend health check is `http://localhost:5000/api/health`.

## Security notes

- Signup assigns the `customer` role. Never accept a privileged role from browser input.
- Keep backend service-account credentials and payment-provider secrets out of Git and the frontend.
- Do not enable live payment processing as part of local development. Keep payment-provider testing isolated from production credentials.

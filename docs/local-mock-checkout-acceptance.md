# Local mock checkout acceptance harness

This harness is for local browser acceptance testing only. It never contacts Paystack and must never use the development Firebase project or any real Firebase project.

## Required isolation

Use all of these together:

- `NODE_ENV=development`
- `PAYMENT_PROVIDER=local_mock`
- `ALLOW_LOCAL_MOCK_CHECKOUT=true`
- `FIREBASE_PROJECT_ID=demo-kizzpay-local`
- `FIRESTORE_EMULATOR_HOST=127.0.0.1:8080`
- `FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099`
- `NEXT_PUBLIC_FIREBASE_PROJECT_ID=demo-kizzpay-local`
- `NEXT_PUBLIC_USE_FIREBASE_EMULATORS=true`
- `NEXT_PUBLIC_ALLOW_LOCAL_MOCK_CHECKOUT=true`

Do not set `GOOGLE_APPLICATION_CREDENTIALS` for this local mock session. The backend Admin SDK uses credential-free initialization only after the strict demo-project and loopback-emulator guard succeeds.

## Start the emulators

From the repository root:

```powershell
npx firebase-tools emulators:start --only auth,firestore --project demo-kizzpay-local
```

The configured emulator endpoints are Auth at `127.0.0.1:9099` and Firestore at `127.0.0.1:8080`.

## Run the app

Set the variables above in the local backend and frontend development environments. Use the Firebase Web SDK's normal required placeholder config values with the demo project ID; do not copy credentials from the real development project. Start the backend and frontend using their normal development scripts.

Create a customer only in the Auth emulator, sign in through the local app, and use Fund Wallet. The provider returns a same-origin `/__test/checkout/<reference>` page. The page is clearly labelled as simulated and has a five-minute timeout. Selecting Return to KizzPay or leaving the page exercises the existing abandoned-checkout handling. No success/credit action is exposed by this acceptance page.

## Safety properties

- The backend rejects the mock provider outside development.
- Both Firebase emulator hosts must resolve to loopback.
- The Firebase project must match `demo-*`.
- The frontend only permits the exact same-origin loopback checkout route when both explicit public flags are enabled.
- The test route is server-guarded and returns 404 unless the development and emulator flags are set.
- The default provider remains disabled. Paystack Test Mode validation remains unchanged.

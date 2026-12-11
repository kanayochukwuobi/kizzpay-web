# Flutter Integration Handoff

This document is the implementation handoff for connecting the KizzPay Flutter customer app to the existing KizzPay web backend.

## Target architecture

- Web app: customer web experience and admin panel.
- Backend: existing KizzPay Express API and Firestore project.
- Flutter app: customer client consuming the same read-only configuration API.
- Admin: web admin panel only.

Do not build a second admin panel or a second catalogue in Flutter.

## First integration milestone

Configure the Flutter app with a single environment-specific API base URL and create typed API repositories for:

1. Services: `GET /api/services`
2. Airtime networks: `GET /api/airtime-networks`
3. Data plans: `GET /api/data-plans`, with optional network/category filters
4. Promotions: `GET /api/promotions?placement=dashboard`, `more_services`, or `airtime`

Parse the response fields defined in `SHARED_BACKEND_CONTRACT.md`. Keep Firestore collection names and admin write logic out of the Flutter UI.

## UI rules

- Preserve the current Flutter visual design unless a change is required to display backend data.
- Replace hardcoded service names, categories, order, and availability with the service API response.
- Preserve the four canonical categories and their order.
- Do not display disabled services.
- Display Coming Soon services as unavailable and prevent navigation into their purchase flow.
- Load network names, codes, logos, prefixes, and availability from the network API.
- Load data plans and categories from the data-plan API; do not hardcode plan prices or bundle lists.
- Load promotion images and copy from the promotion API, filtered by the page placement.
- Provide loading, empty, retry, and error states. Do not treat an API error as an empty catalogue.
- Do not show a purchase-success state for a demo flow.

## Authentication and profile

The mobile app must not switch Firebase projects as part of the catalogue API work. Authentication migration is a separate approved milestone.

When migration is approved, use Firebase Authentication in project `kizzpay-61446` and the same Firebase UID to read the corresponding `users/{uid}` profile. Do not create a new user document blindly if a matching account exists. Do not let the client change roles, verification status, wallet balances, or transaction records.

## Not part of this milestone

- Real airtime or data provider fulfillment.
- Wallet funding, withdrawal, or balance mutation.
- Payment gateway integration.
- Copying mobile user accounts or financial records.
- Deploying Firestore rules or changing production Firebase configuration.

These require separate implementation, security review, and explicit release approval.

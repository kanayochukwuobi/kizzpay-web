# KizzPay Service Catalogue Administration

The customer catalogue and service search read from the Firestore `serviceCatalog` collection through `GET /api/services`.

## Admin access setup

1. Sign in to KizzPay once so your Firebase Auth account and `users/{uid}` profile exist.
2. In Firebase Console, open Firestore Database and locate `users/{your-auth-uid}`.
3. Change the existing profile's `role` field from `customer` to `admin`. Do this only for trusted administrators, using the Firebase Console or another trusted Admin SDK process. Do not expose admin credentials in the frontend.
4. Publish the repository's updated `firestore.rules` rules.
5. Open `/admin/login`, sign in with that account, and use the Admin Overview to open Service Management or Promotion Banners.

The admin screen also checks the profile role before rendering. Firestore rules independently enforce the same role for catalogue writes. Customers can read the public catalogue but cannot create, edit, or delete catalogue entries.

## Add the starter catalogue

On the admin page, choose **Add starter catalogue**. This creates the initial catalogue entries if a service with the same name is not already present. It creates these categories in the required order:

1. Airtime & Data
2. Bills & Utilities
3. Digital & Fun
4. More

Starter entries are written to Firestore and marked **Coming Soon**. The admin starter list is only an initial seeding mechanism; the customer catalogue and search read the Firestore records through the API, not a hardcoded customer-facing list. Betting is not included.

## Add or edit a service

Use the form on `/admin/services`:

- **Service name**: customer-facing name.
- **Category**: one of the four approved categories.
- **Icon**: one of the supported Lucide icon names in the selector.
- **Display order**: lower numbers appear first within that category.
- **Description**: short service explanation.
- **Search keywords**: extra words that should match in service search.
- **Status**:
  - `coming_soon`: visible in All Services and Search with a Coming Soon label.
  - `active`: listed without the Coming Soon label.
  - `disabled`: hidden from customer catalogue and search, but retained in admin.

Changes are read by both customer pages from the same API. No frontend catalogue array needs editing when adding a service.

## Important: catalogue listing is not transaction processing

Changing a service to **Available** does not create a purchase flow. Before enabling it, implement and test its customer page, input validation, provider/API integration, price handling, transaction records, error handling, and any required reconciliation. Keep it Coming Soon until those pieces are ready.

## Service-product notes and provider credentials

The service-product manager's **Non-secret product notes** field is only for descriptive catalogue information such as provider SKUs, denominations, and package details. It is private to the super-admin service-product endpoint and is not included in customer catalogue responses. The backend rejects common structured credential formats and suppresses credential-like values when reading legacy records; this pattern check is a guardrail, not a complete secret scanner.

Never put API keys, passwords, access tokens, webhook secrets, private keys, or other credentials in this field or in Firestore catalogue documents. Provider credentials must remain server-side in the deployment's secret-management mechanism and must be read only by the specific backend integration that needs them. The current service-product notes field is not a provider-credential store or a provider integration configuration API.

## Firestore document fields

Collection: `serviceCatalog`

- `name` (string)
- `category` (string)
- `icon` (string)
- `description` (string)
- `keywords` (string)
- `status` (string: `active`, `coming_soon`, or `disabled`)
- `sortOrder` (number)
- `createdAt` and `updatedAt` (timestamps)

The backend endpoint reads only valid categories and the two customer-visible statuses, then sorts by category order and `sortOrder`.

## Admin portal

- `/admin/login` is the dedicated administrator sign-in page. It uses the existing Firebase Authentication account and checks `users/{uid}.role === 'admin'` before granting portal access.
- `/admin` is the central administration dashboard.
- `/admin/services` manages the customer-facing service catalogue.
- `/admin/promotions` creates and manages carousel banners. Each banner supports a label, headline, description, button text, image URL, destination URL, display order, and draft/active status.

The updated Firestore rules allow public reads for customer-facing promotions but restrict promotion writes to signed-in users whose Firestore profile role is `admin`. Publish `firestore.rules` in Firebase Console before using promotion management. The admin portal currently shows user management, transactions, analytics, and settings as planned modules; those are not implemented or connected yet.

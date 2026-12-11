# KizzPay Shared Backend Contract

## Purpose

The KizzPay web application is the canonical backend and administration standard. The Flutter application will connect to this same backend later; it must consume the existing web-managed data rather than introduce a second catalogue or a separate admin system.

This contract is for the web and mobile applications. It does not migrate Firebase projects, user accounts, or existing data.

## Source of truth

- Firebase project currently used by the web application: `kizzpay-61446`.
- Firestore is the source of truth for customer-facing configuration.
- The web admin panel is the management surface for catalogue data.
- The mobile app is a customer client and must not write administrative configuration.
- Do not change the Flutter Firebase project until the account/data migration plan has been reviewed and approved.

## Firestore collections

### `serviceCatalog/{serviceId}`

| Field | Type | Notes |
|---|---|---|
| `name` | string | Customer-facing service name |
| `category` | string | One of the four categories below |
| `description` | string | Short service description |
| `icon` | string | Icon key used by the web catalogue |
| `keywords` | string | Search keywords |
| `status` | string | `active`, `coming_soon`, or `disabled` |
| `sortOrder` | number | Order within the category |
| `createdAt` | timestamp | Creation time |
| `updatedAt` | timestamp | Last update time |

Category order and names:
1. Airtime & Data
2. Bills & Utilities
3. Digital & Fun
4. More

The catalogue currently includes Airtime, Mobile Data, Electricity, Cable TV, Internet, Insurance, Foreign Numbers, Data-only eSIM, Proxies, Gift Cards, Social Media Accounts, Games, Exam PINs, Bulk SMS, Flights, Reseller Services, and Crypto-to-Naira Conversion. Do not add Betting.

Client behaviour:
- `active`: show as available; only open a flow when that flow is implemented.
- `coming_soon`: show as unavailable and do not open a purchase flow.
- `disabled`: omit from customer-facing catalogue.
- Sort by category order, then `sortOrder`, then name.

### `airtimeNetworks/{networkId}`

| Field | Type | Notes |
|---|---|---|
| `name` | string | Display name |
| `code` | string | Stable code such as `MTN`, `AIRTEL`, `GLO`, `9MOBILE` |
| `logoUrl` | string | Optional HTTPS logo URL |
| `prefixes` | string[] | Nigerian mobile prefixes |
| `status` | string | `active`, `coming_soon`, or `disabled` |
| `sortOrder` | number | Display order |
| `createdAt` | timestamp | Creation time |
| `updatedAt` | timestamp | Last update time |

The admin starter records are MTN, Airtel, Glo, and 9mobile. Prefix matching is a convenience for network detection, not proof of number ownership or transaction success.

### `dataPlans/{planId}`

| Field | Type | Notes |
|---|---|---|
| `name` | string | Admin-defined plan name |
| `networkId` | string | Document ID of the related airtime network |
| `networkCode` | string | Stable network code |
| `networkName` | string | Display name snapshot |
| `dataAmount` | string | Bundle size |
| `validity` | string | Validity description |
| `price` | number | Price in Nigerian naira |
| `category` | string | Normalized category key |
| `categoryLabel` | string | Customer-facing category label |
| `categoryOrder` | number | Category order |
| `description` | string | Optional details |
| `featured` | boolean | Whether to highlight the plan |
| `sortOrder` | number | Order within category |
| `status` | string | `active` or `disabled` |
| `createdAt` | timestamp | Creation time |
| `updatedAt` | timestamp | Last update time |

Only active plans with a valid network, category, data amount, and positive price are returned by the customer API. Prices are configuration data, not proof that a purchase can be fulfilled.

### `promotions/{promotionId}`

| Field | Type | Notes |
|---|---|---|
| `label` | string | Short eyebrow label |
| `title` | string | Main heading |
| `description` | string | Supporting copy |
| `action` | string | CTA label |
| `imageUrl` | string | Public HTTPS image URL |
| `linkUrl` | string | Optional destination URL |
| `placement` | string | `dashboard`, `more_services`, `airtime`, or `both` |
| `order` | number | Display order |
| `active` | boolean | Whether it is published |
| `createdAt` | timestamp | Creation time |
| `updatedAt` | timestamp | Last update time |

Only active promotions with a title are returned. `both` means dashboard, More Services, and Airtime placements.

### `users/{uid}`

The existing web application's user profile remains authoritative. Authentication identity is Firebase Authentication UID. The Flutter client must use the same UID after the Firebase project migration is approved.

- A customer may read their own profile only.
- Customer profile edits must be limited to approved profile fields.
- Clients must never assign or change `role`, verification status, wallet balances, transaction state, or privileged flags.
- Admin role assignment must remain a trusted administrative operation.

Do not overwrite existing user documents with a guessed schema. Before mobile account migration, inspect the live web signup/profile implementation and preserve existing fields.

## Customer API

Base URL is the deployed KizzPay backend origin. Local development currently uses `http://localhost:5000`.

| Method and path | Purpose |
|---|---|
| `GET /api/health` | API health check |
| `GET /api/services` | Active and Coming Soon service catalogue |
| `GET /api/airtime-networks` | Configured network records and prefixes |
| `GET /api/data-plans` | Active plans and their categories |
| `GET /api/data-plans?networkId={id}` | Active plans for a network |
| `GET /api/data-plans?networkCode={code}` | Active plans for a network code |
| `GET /api/data-plans?category={key}` | Active plans in a category |
| `GET /api/promotions?placement={placement}` | Active promotions for a placement |

Responses are JSON objects:
- `/api/services`: `{ services: Service[] }`
- `/api/airtime-networks`: `{ networks: Network[] }`
- `/api/data-plans`: `{ plans: Plan[], categories: Category[] }`
- `/api/promotions`: `{ promotions: Promotion[] }`

The mobile app should use the API for customer configuration. It should show loading, empty, and recoverable error states; it must not silently substitute a hardcoded catalogue when the API fails.

## Security and transaction boundary

The customer API endpoints above are read-only configuration endpoints. Admin writes remain in the web admin panel and are protected by Firestore admin-role rules.

No actual airtime/data fulfillment or payment processing is established by these catalogue endpoints. Existing demo purchase screens must continue to be identified as demos until a real provider and payment integration is implemented.

Future wallet, funding, withdrawal, airtime, data, and bill transactions must be performed by trusted server-side code:
- verify Firebase ID tokens on every authenticated request;
- authorize the user and validate all inputs on the server;
- never accept a client-supplied wallet balance as authoritative;
- use an immutable ledger and atomic/idempotent transaction handling;
- protect provider credentials in server environment secrets;
- record provider references and reconcile uncertain outcomes.

## Migration gates

Before pointing Flutter at `kizzpay-61446`:
1. Register the Android app in the web Firebase project and generate fresh Flutter Firebase options.
2. Decide how existing mobile Authentication accounts will be migrated. Changing `firebase_options.dart` does not migrate users.
3. Inventory and map existing mobile Firestore user, wallet, transaction, and profile data. Do not copy sensitive or financial records blindly.
4. Review the web Firestore rules against every required mobile read/write. Do not deploy rule changes without review.
5. Test sign-in, verification, profile creation, and catalogue reads in a non-production test account.
6. Switch the mobile app only after the migration and rollback plan is approved.

## Compatibility policy

The web collection names and fields in this document are the canonical contract. If a field must change, update the web admin, API response, this document, and then the mobile client together. Avoid creating duplicate mobile-only collections for the same configuration.

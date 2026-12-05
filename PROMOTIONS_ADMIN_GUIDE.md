# Managing the KizzPay dashboard promotions

The dashboard carousel is loaded from the backend API at `GET /api/promotions`. Promotions are stored in the Firestore `promotions` collection, so an administrator can add, edit, reorder, or disable a banner in Firebase Console without changing frontend code or redeploying the website.

## Firestore document fields

Create one document per promotion in the `promotions` collection:

| Field | Type | Purpose |
|---|---|---|
| `active` | boolean | Set true to show it; false to hide it |
| `order` | number | Lower numbers appear first |
| `label` | string | Short category label, e.g. GIFT CARDS |
| `title` | string | Main banner heading |
| `description` | string | Supporting copy |
| `action` | string | CTA text |
| `imageUrl` | string | Public HTTPS URL for the banner artwork |
| `linkUrl` | string | Destination URL for the CTA |

Only active documents with a title are returned. The carousel advances automatically every five seconds. On mobile, users can swipe left or right to move between banners. The banner has a fixed display height and uses cover cropping, so the source image dimensions do not change the layout.

## Setup

1. Deploy the updated `firestore.rules` rules. Public read access is limited to `promotions`; client-side writes are denied.
2. Set `FIREBASE_PROJECT_ID` in the backend environment (for this project: `kizzpay-61446`).
3. Set `FRONTEND_URL` to the deployed frontend origin in production.
4. Start/redeploy the backend. The frontend calls `NEXT_PUBLIC_API_URL` when set, otherwise it uses `http://localhost:5000` for local development.
5. In Firebase Console, open Firestore Database, create the `promotions` collection, and add documents using the fields above. Use a publicly accessible HTTPS image URL (for example, a managed CDN/Cloudinary delivery URL).

The Firebase Console is the trusted admin editing surface in this implementation. Do not grant browser clients write access to the collection.

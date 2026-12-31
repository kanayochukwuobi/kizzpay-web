# KizzPay Web

KizzPay is a web platform under active development. This repository contains the Next.js customer/admin frontend and the Express backend.

## Stack

- Frontend: Next.js, React and Tailwind CSS
- Backend: Node.js and Express
- Authentication and data: Firebase Authentication and Cloud Firestore
- Wallet accounting: append-only ledger with private, materialized wallet balance summaries

## Current development scope

- Customer authentication and verified-admin authorization
- Administrator-managed service catalogue, airtime networks, data plans, games, products and promotions
- Authenticated wallet summary and paginated transaction-history APIs
- Wallet funding integration is disabled by default. The available Paystack adapter is restricted to Test Mode; this repository does not enable live payment processing.
- Service fulfilment/provider APIs are not yet enabled.

A feature appearing in the interface or having a backend route does not mean the corresponding external service is production-ready. Keep unfinished wallet actions and provider integrations disabled until their environment setup, migration, testing, security review and provider requirements are complete.

## Requirements

- Node.js 24.12.0 or newer for development and CI; production hosts must support the same runtime
- npm
- A Firebase project for authenticated development and Firestore-backed features

## Install

Run from the repository root:

```bash
npm install
npm --prefix frontend install
npm --prefix backend install
```

## Run both applications

```bash
npm run dev
```

- Frontend: http://localhost:3000
- Backend health check: http://localhost:5000/api/health

For backend environment variables, start with `backend/.env.example`. Keep Firebase Admin service-account files and all provider credentials outside the repository.

## Wallet balance migration

The backend uses the wallet ledger as the accounting source of truth and reads current balances from materialized summary documents. Before enabling ledger-writing wallet services for existing accounts, complete the historical balance backfill described in [backend/README.md](backend/README.md).

## Security and launch readiness

Before publishing or enabling real financial, identity, telecom or digital-asset services, complete the relevant security review, Firestore rules/index deployment, migration verification, provider testing, business/provider approvals and applicable legal/compliance requirements. Never commit secrets, service-account JSON files, or customer identity documents.

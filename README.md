# INDORAX

INDORAX is a testnet exchange prototype for a demo IDR ledger and USDC on
Optimism Sepolia. It uses Dynamic for embedded-wallet authentication and
provides a web app, API, and worker workspace.

## Current status

- IDR balances are fixture balances stored in PostgreSQL; they are not real
  money.
- USDC and ETH wallet balances are read from Optimism Sepolia.
- The Funds page offers a browser-only conversion simulation with demo
  balances. It does not call the API or move funds; live conversion is not
  enabled.
- The worker currently validates its configuration and reports a heartbeat;
  it does not process conversions.

Do not use this prototype to handle real deposits, withdrawals, or customer
funds.

## Project structure

- `apps/web` - React and Vite frontend.
- `apps/api` - Hono API for authentication, account synchronization, wallet
  balances, and Dynamic webhooks.
- `apps/worker` - conversion worker workspace; processing is not implemented
  yet.
- `packages/shared` - shared configuration and types.

## Requirements

- Node.js 22 or newer
- npm
- A Dynamic environment
- A PostgreSQL database
- An Optimism Sepolia RPC endpoint

## Local setup

From the repository root:

```powershell
Copy-Item .env.example .env
npm ci
```

Set the environment values in `.env` before starting the services:

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string used by the API and worker. |
| `DYNAMIC_ENVIRONMENT_ID` | Dynamic environment ID used by the API and webhook handler. |
| `VITE_DYNAMIC_ENVIRONMENT_ID` | Dynamic environment ID used by the web app. |
| `DYNAMIC_JWKS_URL` | Dynamic JSON Web Key Set URL used to verify access tokens. |
| `DYNAMIC_WEBHOOK_SECRET` | Secret used to verify signed Dynamic webhooks. |
| `DYNAMIC_DELEGATION_STORAGE_KEY_BASE64` | Base64-encoded 32-byte key for encrypting stored delegation material. |
| `DYNAMIC_DELEGATED_RSA_PRIVATE_KEY_PATH` | Path to the RSA private key used to decrypt delegation webhook payloads. The API also supports `DYNAMIC_DELEGATED_RSA_PRIVATE_KEY_PEM`. |
| `OWNER_DYNAMIC_USER_ID` | Dynamic user ID that identifies the treasury owner. |
| `TREASURY_WALLET_ADDRESS` | Canonical treasury wallet address checked by the webhook handler. |
| `OP_SEPOLIA_RPC_URL` | Optimism Sepolia RPC endpoint used for on-chain reads. |
| `CORS_ORIGINS` | Comma-separated web origins allowed to call the API, such as `http://localhost:5173`. |
| `VITE_API_URL` | API base URL for the web app. Leave empty when the API is served from the same origin. |

The database schema is in
[`apps/api/src/database/schema.sql`](apps/api/src/database/schema.sql). Apply
it only to a new, empty database, for example through the Neon SQL Editor.

Start the API and web app in separate terminals:

```powershell
npm run dev:api
npm run dev:web
```

The worker can be started separately with `npm run dev:worker`; it currently
only checks configuration and emits a heartbeat.

## Available scripts

| Command | Description |
| --- | --- |
| `npm run dev:web` | Start the Vite frontend. |
| `npm run dev:api` | Start the API in watch mode. |
| `npm run dev:worker` | Start the worker in watch mode. |
| `npm run build` | Build all workspaces. |
| `npm run typecheck` | Type-check all workspaces. |
| `npm test` | Run workspace tests that define a test script. |

## API endpoints

- `GET /api/health` - API, database, and Optimism Sepolia connectivity.
- `GET /api/config` - public network and conversion quote configuration.
- `POST /api/webhooks/dynamic` - Dynamic webhook receiver.
- `GET /api/auth/me` and `POST /api/auth/synchronize` - authenticated account
  operations.
- `GET /api/wallet/onchain` - authenticated Optimism Sepolia balances.
- `GET /api/owner/treasury-automation` - owner-only delegation status.

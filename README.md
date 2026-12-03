# Avicenna Polyclinics

Polyclinic POS and Admin Dashboard designed for ~20 concurrent users across 3 branches.

## Tech Stack

- **Frontend (`/client`)**: TypeScript, React, Vite, Tailwind CSS v4 (RTL/LTR ready)
- **Backend (`/server`)**: Node.js LTS, Express, TypeScript, Zod, `better-sqlite3` (raw SQL + `.sql` migrations)
- **Database**: Single central SQLite database in WAL mode
- **Monorepo**: npm workspaces (`client`, `server`) + `/docs`

## Repository Structure

```text
.
├── client/          # React + Vite + Tailwind frontend (@avicenna/client)
├── server/          # Express + SQLite backend (@avicenna/server)
├── docs/            # Architecture, schema, API, and deployment docs
├── .env.example     # Environment variable template
├── .gitignore
├── AGENTS.md        # Engineering and AI agent rules
└── package.json     # Root npm workspaces configuration
```

## Quick Start (Fresh Clone)

1. Install dependencies from the repository root:
   ```bash
   npm install
   ```
2. Configure environment variables by copying `.env.example` to `.env`:
   - **Bash / macOS / Linux:**
     ```bash
     cp .env.example .env
     ```
   - **PowerShell (Windows):**
     ```powershell
     Copy-Item .env.example .env
     ```
   > **Production note:** `.env.example` sets `NODE_ENV=development` for local work. Any production deployment **must** set `NODE_ENV=production`.
3. Apply database migrations:
   ```bash
   npm run migrate
   ```
4. Seed development demo data (development/test only):
   ```bash
   npm run seed
   ```
   This inserts the 3 demo branches (`BR1` Downtown, `BR2` Westbay, `BR3` Southside) and 3 clearly fictional `(Demo)` doctors per branch inside one transaction. It is safe to rerun (missing rows only, never overwriting existing rows), creates no users, reservations, or transactions, and refuses to run when `NODE_ENV=production` or when migrations are pending.
5. Create an initial manager account (interactive terminal required):
   ```bash
   npm run create-manager
   ```
   Or from the built production output (`npm run build` first):
   ```bash
   npm run create-manager:prod
   ```
   Prompts interactively for `Username` and `Full name`, shows the normalized username before creating the account, generates a random temporary password printed **once** after commit, sets `must_change_password=1` and `branch_id=NULL`, and writes a `"user.created"` `audit_log` entry in the same transaction. It refuses to run if the database file does not exist, migrations are pending/inconsistent, input/output is not an interactive TTY, or the username already exists (existing users are never overwritten).
6. Start both development servers:
   ```bash
   npm run dev
   ```
   - Backend API: `http://127.0.0.1:3001/api/health`
   - Frontend Vite app: `http://localhost:5173`
7. Run the test suite:
   ```bash
   npm test
   ```

## Available Scripts

- `npm run dev` — Run backend and frontend dev servers concurrently
- `npm run dev:server` — Run only `@avicenna/server`
- `npm run dev:client` — Run only `@avicenna/client`
- `npm run migrate` — Run pending `.sql` migrations via `tsx` (`server/src/db/migrations/`)
- `npm run migrate:prod` — Run pending `.sql` migrations from the built output (`server/dist/db/migrate.js`)
- `npm run seed` — Idempotently insert demo branches and `(Demo)` doctors (development/test only; refuses `NODE_ENV=production` and pending migrations)
- `npm run create-manager` — Interactively create a manager account (`tsx src/cli/createManager.ts`) with a one-time temporary password and `must_change_password=1`
- `npm run create-manager:prod` — Interactively create a manager account from the built output (`node dist/cli/createManager.js`)
- `npm test` — Run the Vitest suite
- `npm run typecheck` — Type-check both workspaces (`tsc --noEmit`)
- `npm run build` — Build both `@avicenna/server` (including `.sql` migrations) and `@avicenna/client`

## Database Migrations & Access Rules

Migrations never run automatically on server startup. On startup, the server checks migration status read-only and exits with an error if migrations are pending or inconsistent.

All application and script database connections **must** go through `openDatabase()` in `server/src/db/connection.ts` (which enforces `PRAGMA journal_mode = WAL;`, `PRAGMA foreign_keys = ON;`, `PRAGMA busy_timeout = 5000;`, and `PRAGMA recursive_triggers = ON;`). Never edit the SQLite database file directly with external tools, because database-level triggers (such as blocking `DELETE`, `INSERT OR REPLACE`, and `UPDATE OR REPLACE` on `reservations`) rely on `recursive_triggers = ON`.

> **Important:** Always back up the production SQLite database before running migrations:
>
> ```bash
> sqlite3 data/avicenna.sqlite ".backup 'data/avicenna-pre-migrate.sqlite'"
> ```
>
> (Or stop the server and copy `data/avicenna.sqlite` along with any `-wal`/`-shm` files to a safe backup location) before running `npm run migrate` or `npm run migrate:prod`.

## Production Deployment & Security Notes

- **HTTPS & Same-Origin Hosting**: Production **must** be served over HTTPS from a single origin for both the client and `/api` endpoints. When `NODE_ENV=production`, the Express server (`server/src/index.ts`) serves the built frontend from `client/dist` and falls back non-`/api` `GET`/`HEAD` requests to `client/dist/index.html` so deep-linking or refreshing routes like `/change-password` works directly; `/api` and `/api/*` paths never fall through to the SPA. Session cookies use `__Host-avicenna_session` with `HttpOnly`, `SameSite=Strict`, `Secure`, `Path=/`, and no `Domain` attribute.
- **Client Memory-Only State Boundary**: The signed-in user, selected branch, and all future patient/workspace data live strictly in React memory (`AuthProvider`, `BranchProvider`, and `WorkspaceDataProvider` in `client/src/workspace/WorkspaceDataContext.tsx`), never in `localStorage`, `sessionStorage`, URLs, or module globals. `WorkspaceDataProvider` remounts, aborts in-flight requests, and drops all cached state on user switch, branch switch, logout, or session expiry (`401`).
- **`CORS_ORIGIN` Allow-List (Not CORS Headers)**: `CORS_ORIGIN` configures the exact `scheme://host[:port]` allow-list checked against the `Origin` header on all state-changing `/api` requests (`POST`, `PUT`, `PATCH`, `DELETE`). The server never derives allowed origins from `Host`, never falls back to `Referer`, and emits **no** `Access-Control-*` CORS headers or custom `OPTIONS` preflight responses. Production refuses to start if `CORS_ORIGIN` is empty or contains `*`. Hosting the frontend on a separate origin from the API would require a deliberate change to CORS and cookie settings.
- **`TRUST_PROXY` Hop Count**: `TRUST_PROXY` defaults to `0` (disabled — `X-Forwarded-For` is ignored). When running behind a TLS-terminating reverse proxy (e.g. Nginx/Caddy on the same host), set `TRUST_PROXY=1` (the exact number of trusted proxy hops) so Express resolves client IP addresses accurately for rate limiting and forwards HTTPS metadata cleanly for `Secure` cookies. Leaving `TRUST_PROXY=0` behind a proxy causes all users to share the proxy's IP rate-limit bucket, while setting `TRUST_PROXY` higher than the real proxy hop count allows clients to spoof `X-Forwarded-For` and bypass IP rate limits.
- **Automatic Time Synchronization (NTP)**: Keep the server's OS clock synchronized with automatic time sync (e.g., `systemd-timesyncd`, `chrony`, or Windows Time / NTP) so `Africa/Cairo` timestamps remain accurate and monotonic, preventing `409 VOID_CLOCK_CONFLICT` when voiding bills shortly after creation.

## Verifying the Initial Scaffold

```bash
npm run typecheck
npm run build
git status
```

Then start the server (`npm run dev:server`) and check `http://127.0.0.1:3001/api/health` — it should return HTTP 200 with `{"status":"ok","database":"connected"}`.

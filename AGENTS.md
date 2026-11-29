# AGENTS.md

Engineering rules and project conventions for **Avicenna Polyclinics** (POS & Admin Dashboard serving ~20 users across 3 branches).

## Mandatory Rules

1. **TypeScript strict mode**
   - Enable `"strict": true` (plus `noUncheckedIndexedAccess` and `noFallthroughCasesInSwitch`) in every workspace `tsconfig.json`.
   - Never bypass type checking with unjustified `any`, `@ts-ignore`, `@ts-nocheck`, or unsafe type assertions.

2. **Validate all input on the server**
   - Validate every HTTP request body, query parameter, and route parameter on the server using `zod` schemas before executing business logic or database queries.
   - Client-side validation is for UX only; never trust unvalidated client payloads.

3. **Store money as integers in the smallest currency unit**
   - Currency is **EGP**, stored as **integer piastres** (`1 EGP = 100 piastres`, e.g. `250.50 EGP` -> `25050` in SQLite `INTEGER`).
   - Never use floating-point numbers (`REAL`, `FLOAT`, or JS decimal arithmetic on pounds) for storing, aggregating, or persisting monetary amounts.

4. **Store timestamps in Cairo local time**
   - Store timestamps in SQLite as local datetime strings without offset: `YYYY-MM-DD HH:mm:ss` in `Africa/Cairo` local time.
   - Always compute timestamps explicitly in `Africa/Cairo` (never rely on bare SQLite `CURRENT_TIMESTAMP`, which uses UTC).
   - Keep the 1-hour autumn DST fall-back ambiguity in mind when writing time-range queries or shift cutoffs.
   - Exception: `schema_migrations.applied_at` stores `Africa/Cairo` time in ISO 8601 format **including the dynamic IANA offset** (e.g. `2026-11-29T16:55:00+02:00` in winter, `+03:00` during summer DST), computed via the `Africa/Cairo` IANA time zone (never hardcode the offset).

5. **Never commit secrets**
   - Never commit `.env` files, API keys, JWT/session secrets, passwords, certificates, or SQLite database files (`*.db`, `*.sqlite*`, `data/`).
   - Document required variables in `.env.example` using safe placeholder values only.

6. **Work only on the step requested**
   - Stay strictly within the scope of the current task.
   - Do not invent or implement unrequested features, database tables, API endpoints, UI screens, or unrelated refactors.

## Architecture & Stack Conventions

- **Monorepo**: npm workspaces (`client`, `server`) plus `/docs`.
- **Backend (`/server`)**: Node.js LTS, Express, TypeScript (ESM), `better-sqlite3` with raw SQL and plain `.sql` migrations in `server/src/db/migrations/` (no ORM).
  - Always open SQLite with `PRAGMA journal_mode = WAL;`, `PRAGMA foreign_keys = ON;`, and `PRAGMA busy_timeout = 5000;`.
  - Always use parameterized SQL queries (`?` or named bindings); never interpolate user input into SQL strings.
  - Deployment topology is a single central server and single SQLite database serving all 3 branches over LAN/HTTPS; isolate branch-scoped records via `branch_id`.
- **Frontend (`/client`)**: React, Vite, TypeScript, Tailwind CSS v4 (`@tailwindcss/vite`).
  - Bilingual Arabic (RTL) + English (LTR) ready (English default initially).
  - Always use CSS/Tailwind logical properties (`ms-*`, `me-*`, `ps-*`, `pe-*`, `start-*`, `end-*`, `text-start`, `text-end`) instead of physical directional classes (`ml-*`, `mr-*`, `pl-*`, `pr-*`, `left-*`, `right-*`, `text-left`, `text-right`).

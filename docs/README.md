# Documentation Index

Documentation for **Avicenna Polyclinics** POS & Admin Dashboard.

## Planned Documents

- `architecture.md` — Single central server + SQLite WAL topology across 3 branches, workspace boundaries, and request lifecycle
- `database-schema.md` — Raw SQL schema, `.sql` migration conventions, `branch_id` isolation, integer piastres, and Cairo local timestamps
- `api-spec.md` — Express REST endpoints, Zod validation contracts, and error shapes
- `deployment.md` — LAN/HTTPS hosting, environment setup, backups, and operational runbook

## Agreed Baseline Conventions

- **Stack**: TypeScript (strict), React + Vite + Tailwind CSS v4 (`/client`), Node.js LTS + Express + `better-sqlite3` + Zod (`/server`).
- **Topology**: Single central server and SQLite WAL database serving ~20 users across 3 branches (`branch_id` scoping).
- **Money**: EGP stored as integer piastres (`1 EGP = 100 piastres`).
- **Timestamps**: `YYYY-MM-DD HH:mm:ss` strings in `Africa/Cairo` local time.
- **Validation**: All inputs validated server-side via Zod.
- **UI Direction**: Bilingual Arabic (RTL) + English (LTR) ready using logical Tailwind/CSS properties (`ms-*`, `me-*`, `ps-*`, `pe-*`, `text-start`, `text-end`).

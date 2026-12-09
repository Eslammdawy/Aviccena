# Manager CSV Export API

Specification for `GET /api/reports/bills.csv` and `GET /api/reports/payouts.csv` (Step 5.5a).

## Endpoints & Authorization

- **Method & Paths**:
  - `GET /api/reports/bills.csv`
  - `GET /api/reports/payouts.csv`
- **Access**: **Managers only** (`requireManagerOnly()`). Receptionists receive `403 MANAGER_ONLY` before any query parameters are parsed or validated, with zero database writes (no `audit_log` rows and no `sessions` idle-expiry extension).
- **Route-Audit Declaration**: Both routes are declared in `MULTI_BRANCH_MANAGER_API_ROUTES` (`server/src/middleware/routeAudit.ts`) and verified bidirectionally in `server/src/middleware/authorization.test.ts`.
- **Caching**: Always returns `Cache-Control: no-store`.

## Query Parameters & Strict Error Order

Both endpoints reuse the exact query validation rules from `createRevenueReportQuerySchema` (`server/src/schemas/reports.ts`):

- **Branch / Scope (mutually exclusive, required)**: Either `branchId` (positive safe integer) or `scope=all`. Never defaults to all branches.
- **Date Range (`fromDate` and `toDate`, both required)**: Valid `YYYY-MM-DD` dates, `fromDate <= toDate`, neither after today in `Africa/Cairo`, and at most **366 inclusive calendar days**.
- Unknown or duplicate query parameters are rejected with `400 VALIDATION_ERROR`.

Checks execute strictly in this order (every refusal returns structured JSON with `Cache-Control: no-store` and never CSV):

1. **Authentication**: Missing/invalid session -> `401 UNAUTHENTICATED`.
2. **Password-change gate**: `must_change_password = 1` -> `403 PASSWORD_CHANGE_REQUIRED`.
3. **Role**: Non-manager (`receptionist`) -> `403 MANAGER_ONLY`.
4. **Full query validation**: Combined `400 VALIDATION_ERROR`.
5. **Branch existence (when `branchId` is provided)**: Nonexistent branch -> `404 NOT_FOUND` (`"Branch not found"`).
6. **Concurrency limit**: At most **2** concurrent CSV exports across the server. A third concurrent request receives `429 EXPORT_BUSY` with `Retry-After: 5` before opening a snapshot.
7. **Snapshot open & row-limit check**: Opens a read-only WAL snapshot connection (`openReadOnlyDatabase`), starts a read transaction (`BEGIN DEFERRED`), and executes `COUNT(*)`. If `rowCount > 100,000`, the snapshot and slot are released and `409 EXPORT_TOO_LARGE` (`details: { maxRows: 100000 }`) is returned before any CSV bytes or audit rows are written.
8. **Pre-stream deadline check**: If `EXPORT_MAX_DURATION_SECONDS` (default `60`) has already elapsed before headers are sent, releases snapshot and slot and returns `503 EXPORT_TIMEOUT` with zero CSV bytes and zero audit rows.
9. **Audit write (main connection)**: Writes `"report.exported"` inside its own synchronous `runImmediateTransaction()` on the primary DB connection before sending any CSV bytes. If the audit write fails, no CSV bytes are sent and the snapshot and slot are released.
10. **Chunked streaming**: Sends HTTP `200`, `Content-Type: text/csv; charset=utf-8`, `Content-Disposition`, UTF-8 BOM, and the English header row, then streams data rows in 500-row chunks with `setImmediate` yields and `drain` backpressure handling.

## Response Headers & Safe Filenames

- `Content-Type`: `text/csv; charset=utf-8`
- `Cache-Control`: `no-store`
- `Content-Disposition`: `attachment; filename="<filename>"` using an ASCII-only filename containing only **letters, digits, underscores, hyphens, and dots** (`^[A-Za-z0-9._-]+$`):
  - All branches: `bills_all_<fromDate>_<toDate>.csv`, `payouts_all_<fromDate>_<toDate>.csv`
  - Single branch: `bills_<CODE>_<fromDate>_<toDate>.csv`, `payouts_<CODE>_<fromDate>_<toDate>.csv`
  - `<CODE>` is read from `branches.code`, uppercased with ASCII rules, and checked against `^[A-Z0-9]{2,10}$`; if invalid, falls back to `branch<branchId>` (e.g., `bills_branch12_2026-12-01_2026-12-09.csv`).

## Columns, Ordering, & Excluded Data

### `bills.csv`

- **Scope & ordering**: One row per bill in `[fromDate, toDate]` by `business_date` (including voided bills), ordered by `business_date ASC, unixepoch(created_at) ASC, id ASC`.
- **Columns (17)**:
  1. `Reference`
  2. `Branch` (from `branches.name`)
  3. `Business date` (`YYYY-MM-DD`)
  4. `Recorded at` (`Africa/Cairo` ISO 8601 with dynamic `+02:00` / `+03:00` offset)
  5. `Doctor` (from `doctors.name`)
  6. `Patient source` (`"Doctor referral"`, `"Clinic"`, or `"Vezeeta"`)
  7. `Payment method` (`"Cash"`, `"Card"`, `"Insurance"`, or `"Bank transfer"`)
  8. `Amount (EGP)` (plain whole-EGP non-negative integer)
  9. `Clinic share (EGP)` (plain whole-EGP non-negative integer)
  10. `Vezeeta fees (EGP)` (plain whole-EGP non-negative integer)
  11. `Doctor share (EGP)` (plain whole-EGP non-negative integer)
  12. `Clinic rate (%)` (integer basis-point conversion, up to 2 decimals: `30`, `33.33`, `0.05`, `100`)
  13. `Vezeeta rate (%)`
  14. `Doctor rate (%)`
  15. `Booking reference` (`reservations.reference` or empty string `""` for walk-in bills)
  16. `Status` (`"Active"` or `"Voided"`)
  17. `Voided at` (`Africa/Cairo` ISO 8601 or empty string `""`)

### `payouts.csv`

- **Scope & ordering**: One row per payout in `[fromDate, toDate]` by `for_date` (including reversed payouts), ordered by `for_date ASC, unixepoch(created_at) ASC, id ASC`.
- **Columns (9)**:
  1. `Reference`
  2. `Branch` (from `branches.name`)
  3. `For date` (`YYYY-MM-DD`)
  4. `Recorded at` (`Africa/Cairo` ISO 8601 with dynamic offset)
  5. `Doctor` (from `doctors.name`)
  6. `Amount (EGP)` (plain whole-EGP non-negative integer)
  7. `Method` (`"Cash"` or `"Bank transfer"`)
  8. `Status` (`"Active"` or `"Reversed"`)
  9. `Reversed at` (`Africa/Cairo` ISO 8601 or empty string `""`)

### Strictly Excluded Data

Neither CSV file ever includes:

- Void reasons (`transactions.void_reason`) or reversal reasons (`doctor_payouts.reversal_reason`)
- Creator, voider, or reverser user IDs, usernames, or full names
- Idempotency keys (`idempotency_key`)
- Patient data (patient names, phone numbers, rooms, or reservation status)

### Stable Human-Readable Labels (`shared/csv-labels-fixture.json`)

Both CSV exports emit human-readable English labels defined once in `server/src/domain/csvExport.ts` using exhaustive `Record<CodeUnion, string>` maps and synced with `client/src/i18n/messages.ts` via `shared/csv-labels-fixture.json`:

- **Patient source**: `doctor_referral` -> `"Doctor referral"`, `clinic` -> `"Clinic"`, `vezeeta` -> `"Vezeeta"`
- **Payment / payout method**: `cash` -> `"Cash"`, `card` -> `"Card"`, `insurance` -> `"Insurance"`, `bank_transfer` -> `"Bank transfer"`
- **Status**: `"Active"`, `"Voided"`, `"Reversed"`
- **Stability guarantee**: Labels are part of the export format contract; any change to a label is a breaking format change and must update `shared/csv-labels-fixture.json` and this document. If an unknown code is encountered at runtime, the raw code is written (never silently blanked) and one warning is logged without any row data.

## CSV Encoding, Quoting, & Formula Protection

- **Encoding & Line Endings**: UTF-8 with leading Byte Order Mark (`\uFEFF` / `EF BB BF`) and `CRLF` (`\r\n`) line endings on every row.
- **Quoting (RFC 4180)**: Any field containing `,`, `"`, `\r`, or `\n` is enclosed in double quotes with internal `"` doubled (`""`).
- **Spreadsheet Formula Injection Protection (text columns only)**:
  - Applied to every text cell (including doctor names, branch names, references, dates, timestamps, and labels) **before** CSV quoting. Never applied to numeric integer/rate cells (which are strictly non-negative).
  - If the raw string starts with `\t` or `\r`, or if `value.trimStart()` starts with `=`, `+`, `-`, `@`, or full-width `＝`, `＋`, `－`, `＠`, prepend a single quote `'` to the **original** string without trimming, dropping, or modifying any character (e.g. `"\t=1"` -> `"'\t=1"`, `" =1"` -> `"' =1"`, `"=SUM(1,2)"` -> `"'=SUM(1,2)"` -> quoted `"'=SUM(1,2)"`).
  - Values already starting with `'` and ordinary Arabic or English text are written unchanged.

## Snapshot Isolation, Limits, & Audit Logging

- **Read-only WAL Snapshot (`openReadOnlyDatabase`)**: Each export opens a short-lived read-only SQLite connection (`query_only = ON`, `busy_timeout = 5000`, no schema/trigger setup) and holds a `BEGIN DEFERRED` read transaction pinned by the initial `COUNT(*)` so concurrent bills, voids, and payout reversals never change the exported rows or mismatch `rowCount`. **In-memory (`:memory:`) databases are not supported** for CSV exports and fail with a clear error.
- **Main Connection Safety**: The primary `db` connection never remains inside a transaction across `await` or `setImmediate` yields; `report.exported` and `report.export_aborted` execute in short synchronous `runImmediateTransaction()` blocks.
- **Row Cap**: `100,000` rows maximum (`409 EXPORT_TOO_LARGE` with `{ maxRows }`).
- **Concurrency Cap**: `2` concurrent exports maximum (`429 EXPORT_BUSY` with `Retry-After: 5`).
- **Maximum Duration (`EXPORT_MAX_DURATION_SECONDS`, default `60`, range `1..600`)**:
  - If exceeded before bytes are sent: returns `503 EXPORT_TIMEOUT`.
  - If exceeded mid-stream after headers are sent: stops reading, **destroys the response stream and socket** (never calls `res.end()`, so the client sees a failed/incomplete transfer), logs one warning containing only `report` and `elapsedSeconds`, writes `report.export_aborted`, and releases the snapshot and concurrency slot.
- **Client Disconnects**: Listening on `res.on("close")` stops reading immediately, rolls back and closes the snapshot connection, and releases the concurrency slot. Client disconnects are not recorded separately in `audit_log`.
- **Audit Actions (`entity: "report"`, `entity_id: NULL`)**:
  - `"report.exported"`: written before any CSV bytes are sent; `details`: `{ report: "bills" | "payouts", scope: "branch" | "all", branchId: number | null, rowCount: number }`.
  - `"report.export_aborted"`: written when a started export aborts due to deadline expiration or stream error (not client disconnect); `details`: `{ report: "bills" | "payouts", scope: "branch" | "all", branchId: number | null, rowsSent: number }`.

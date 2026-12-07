# Manager Payout-Balances Report API

Specification for `GET /api/reports/payout-balances` (Step 5.2).

## Endpoint & Authorization

- **Method & Path**: `GET /api/reports/payout-balances`
- **Access**: **Managers only** (`requireManagerOnly()`). Receptionists receive `403 MANAGER_ONLY` before any query parameters are parsed or validated, and with zero database writes (no `audit_log` rows and no `sessions` idle-expiry extension).
- **Caching**: Always returns `Cache-Control: no-store`.
- **Route-Audit Declaration**: Declared in `MULTI_BRANCH_MANAGER_API_ROUTES` (`server/src/middleware/routeAudit.ts`) alongside `GET /api/reports/revenue` and guarded by `requireManagerOnly()`. Verified bidirectionally in `server/src/middleware/authorization.test.ts`.

## Query Parameters

All query parameters are validated strictly in a single pass by `createPayoutBalancesReportQuerySchema` (`server/src/schemas/reports.ts`), using the exact same rules as `GET /api/reports/revenue`:

- **Branch / Scope (mutually exclusive, required)**:
  - Provide **either** `branchId` (positive safe integer matching an existing branch) **or** `scope=all` (every branch).
  - Never defaults to all branches.
  - Passing both, passing neither, or passing any `scope` value other than `"all"` (including `"branch"`) is rejected with `400 VALIDATION_ERROR`.
- **Date Range (`fromDate` and `toDate`, both required)**:
  - Canonical `YYYY-MM-DD` dates checked against the real calendar.
  - `fromDate` must not be after `toDate`.
  - Neither `fromDate` nor `toDate` may be after today in `Africa/Cairo`.
  - The inclusive calendar span (`countInclusiveCalendarDays(fromDate, toDate)`) must be at most **366 days** (allowing a full leap year).
- **Strictness & Privacy**:
  - Unknown query parameters and duplicate query parameters (arrays) are rejected with `400 VALIDATION_ERROR`.
  - Validation evaluates all rules together without echoing any submitted user input.

## Strict Request Processing & Error Order

`GET /api/reports/payout-balances` strictly executes checks in this order:

1. **Authentication**: Missing/invalid session -> `401 UNAUTHENTICATED`.
2. **Password-change gate**: `must_change_password = 1` -> `403 PASSWORD_CHANGE_REQUIRED`.
3. **Role**: Non-manager (`receptionist`) -> `403 MANAGER_ONLY` (runs before query parsing so receptionists learn nothing from validation errors, branch IDs, or dates).
4. **Full query validation**: All query rules checked together -> `400 VALIDATION_ERROR` with all failing field paths (e.g. a nonexistent `branchId` combined with an invalid or future date returns `400 VALIDATION_ERROR`, not `404`).
5. **Branch existence (when `branchId` is provided)**: Nonexistent branch -> `404 NOT_FOUND` (`"Branch not found"`). Zero transaction, payout, or doctor queries execute before steps 4 and 5 succeed.
6. **Report queries**: Executed inside a single SQLite read transaction snapshot (`deps.db.transaction(...)`).

## Balance Definitions & Daily Non-Netting Rule

- All calculations are performed **per `(branch, doctor, date)` first**, then aggregated across dates:
  - `owedAmount`: `SUM(doctor_amount)` over **non-voided** `transactions` (`voided_at IS NULL`) whose `business_date` equals `date`.
  - `paidAmount`: `SUM(amount)` over **non-reversed** `doctor_payouts` (`reversed_at IS NULL`) whose `for_date` equals `date`.
  - `balanceAmount`: `owedAmount - paidAmount` (negative means overpaid on that date, e.g. a bill was voided after a payout was recorded or a payout was recorded without bills).
- **No cross-day netting**: Every doctor-date contributes `max(0, balanceAmount)` to `outstandingAmount` and `max(0, -balanceAmount)` to `overpaidAmount`. One day's overpayment never cancels another day's debt.
- **Included vs. omitted doctors in `byDoctor`**:
  - **Included**: Every doctor who has at least one date in `[fromDate, toDate]` where `owedAmount !== 0 || paidAmount !== 0` (including inactive doctors with `doctorActive: false`, doctors with payouts but no bills as overpaid, and **fully settled doctors** where `owedAmount === paidAmount > 0` on every date). A fully settled doctor has `outstandingAmount: 0`, `overpaidAmount: 0`, `openDateCount: 0`, `oldestOpenDate: null`, and `dates: []`.
  - **Omitted**: Only doctors where `owedAmount === 0` and `paidAmount === 0` on **every** date in the period (no activity, voided-only bills with reversed-only payouts, or 100%-clinic-share bills where `doctor_amount = 0`).
  - Note for future UI screens: A screen may choose to hide settled doctors (`dates.length === 0`) as a **display choice only**; the API always includes them so `byDoctor` sums to `totals` across all four monetary fields.
- **Same name across branches**: Doctors in different branches with the same name are distinct `(branchId, doctorId)` rows.
- **No PII or internal metadata**: Never reads `reservations` and never returns patient names/phones, bill/payout creator or voider/reverser IDs, references, idempotency keys, void reasons, or reversal reasons.
- All monetary values are whole-EGP integers (`1` = `1 EGP`).

## Response Shape, `byDoctor` Ordering, & Discriminated `period` Type

- **`period`**: Same discriminated union as `GET /api/reports/revenue` (`PayoutBalancesReportPeriodDto` / `PayoutBalancesReportPeriod`):
  - Single branch: `{ fromDate, toDate, scope: "branch", branchId: number }`
  - All branches: `{ fromDate, toDate, scope: "all", branchId: null }`
- **`totals`**: `{ owedAmount, paidAmount, outstandingAmount, overpaidAmount }`
- **`byBranch`**: Array of `{ branchId, branchCode, branchName, owedAmount, paidAmount, outstandingAmount, overpaidAmount }`, containing one entry per branch in scope (zeros included), ordered by `branchCode COLLATE NOCASE ASC, id ASC`.
- **`byDoctor`**: Array of `{ branchId, branchCode, doctorId, doctorName, doctorActive, owedAmount, paidAmount, outstandingAmount, overpaidAmount, openDateCount, oldestOpenDate, dates }`, ordered in SQL by:
  1. `outstandingAmount DESC` (doctors owed money first)
  2. `overpaidAmount DESC` (overpaid doctors before fully settled doctors)
  3. `doctorName COLLATE NOCASE ASC`
  4. `doctorId ASC`
  - `openDateCount`: Count of dates in the period where `balanceAmount > 0` (`0` when none).
  - `oldestOpenDate`: Earliest `YYYY-MM-DD` date in the period where `balanceAmount > 0` (`null` when none; overpaid dates do not count).
  - `dates`: Array of `{ date, owedAmount, paidAmount, balanceAmount }` containing **only** dates where `balanceAmount !== 0`, ordered by `date ASC` (so a settled doctor has `dates: []`).

### Mathematical Identities

For every valid response:

1. In `totals`, every row of `byBranch`, and every row of `byDoctor`:
   `owedAmount - paidAmount === outstandingAmount - overpaidAmount`.
2. In every row of `doctor.dates`:
   `owedAmount - paidAmount === balanceAmount` (with `balanceAmount !== 0`).
3. Both `byBranch` and `byDoctor` sum to `totals` across all four fields (`owedAmount`, `paidAmount`, `outstandingAmount`, `overpaidAmount`).
4. For every doctor row: `openDateCount` equals the count of entries in `dates` with `balanceAmount > 0`, and `oldestOpenDate` equals the first such date (or `null`).

### Example Response (Invented Test Data)

```json
{
  "period": {
    "fromDate": "2026-12-01",
    "toDate": "2026-12-03",
    "scope": "branch",
    "branchId": 1
  },
  "totals": {
    "owedAmount": 2000,
    "paidAmount": 1850,
    "outstandingAmount": 400,
    "overpaidAmount": 250
  },
  "byBranch": [
    {
      "branchId": 1,
      "branchCode": "BR1",
      "branchName": "North Clinic",
      "owedAmount": 2000,
      "paidAmount": 1850,
      "outstandingAmount": 400,
      "overpaidAmount": 250
    }
  ],
  "byDoctor": [
    {
      "branchId": 1,
      "branchCode": "BR1",
      "doctorId": 10,
      "doctorName": "Dr. Nadia Karim",
      "doctorActive": true,
      "owedAmount": 1500,
      "paidAmount": 1250,
      "outstandingAmount": 400,
      "overpaidAmount": 150,
      "openDateCount": 1,
      "oldestOpenDate": "2026-12-03",
      "dates": [
        { "date": "2026-12-01", "owedAmount": 200, "paidAmount": 350, "balanceAmount": -150 },
        { "date": "2026-12-03", "owedAmount": 600, "paidAmount": 200, "balanceAmount": 400 }
      ]
    },
    {
      "branchId": 1,
      "branchCode": "BR1",
      "doctorId": 11,
      "doctorName": "Dr. Omar Selim",
      "doctorActive": false,
      "owedAmount": 0,
      "paidAmount": 100,
      "outstandingAmount": 0,
      "overpaidAmount": 100,
      "openDateCount": 0,
      "oldestOpenDate": null,
      "dates": [
        { "date": "2026-12-02", "owedAmount": 0, "paidAmount": 100, "balanceAmount": -100 }
      ]
    },
    {
      "branchId": 1,
      "branchCode": "BR1",
      "doctorId": 12,
      "doctorName": "Dr. Salma Hany",
      "doctorActive": true,
      "owedAmount": 500,
      "paidAmount": 500,
      "outstandingAmount": 0,
      "overpaidAmount": 0,
      "openDateCount": 0,
      "oldestOpenDate": null,
      "dates": []
    }
  ]
}
```

## Database Index (`012_payout_balances_report_indexes.sql`)

- `server/src/db/migrations/012_payout_balances_report_indexes.sql` adds `idx_doctor_payouts_for_date_report` on `(for_date, branch_id, doctor_id, reversed_at, amount)`.
- Paired with `idx_transactions_business_date_report` (Migration 011), `scope=all` date-range queries perform bounded covering index seeks on both `transactions` and `doctor_payouts`; single-branch queries use `idx_transactions_branch_date_summary` (Migration 009) and `idx_doctor_payouts_branch_for_date` (Migration 010).
- Verified via `EXPLAIN QUERY PLAN` in `server/src/routes/payoutBalancesReport.test.ts` so neither `transactions` nor `doctor_payouts` is ever full-scanned.

## Shared Contract Fixture & Type Sync

- `shared/payout-balances-fixture.json` holds hand-written test fixtures (`branchReport` and `allBranchesReport`) using invented names and amounts.
- `server/src/routes/payoutBalancesReport.test.ts` verifies that live serialized API responses have exact expected key sets and match the recursive key structure of `shared/payout-balances-fixture.json`.
- `client/src/api/payoutBalancesReportTypes.test.ts` verifies that `shared/payout-balances-fixture.json` satisfies the hand-written `PayoutBalancesReportResponse` type in `client/src/api/types.ts` (and asserts via `@ts-expect-error` that invalid `PayoutBalancesReportPeriod` combinations fail to compile).

## Manager Payout Balances Report Screen (`/reports/payouts`, Step 5.4)

- **Access & Sub-Navigation**:
  - Managers only (`ManagerOnlyRoute`). Receptionists visiting `/reports/payouts` are redirected to `/` with zero report or branch requests. Unknown `/reports/*` paths continue to redirect managers to `/reports/revenue`, and the header `"Reports"` link still points to `/reports/revenue`.
  - A labelled sub-navigation (`<nav aria-label="Reports navigation">`) inside `/reports` links to `"Revenue"` (`/reports/revenue`) and `"Payout balances"` (`/reports/payouts`) with `aria-current="page"`.
  - `/reports/payouts` is exempt from the `"Select branch"` blocking screen so a branchless manager can open it directly.
- **Shared Scope & Separate Per-Screen Period State**:
  - Report scope (`All branches` or a selected branch) and the cached branch list are shared in `WorkspaceDataProvider` across `/reports/revenue` and `/reports/payouts`.
  - Each report screen keeps its own period selection (preset, custom range, and `todayCairoAnchor`) and screen-specific display toggles in `WorkspaceDataProvider` (never in URLs or browser storage), cleared immediately on logout, `401`, and header branch change.
- **Screen-Specific Preset List & Default**:
  - Ordered presets on `/reports/payouts`: `Today`, `Yesterday`, `This week`, `Last 7 days`, `Last 31 days (including today)`, `This month (month to date)`, `Last month`, `Custom`.
  - **Default**: `"Last 31 days (including today)"` (`last_31_days`, defined as `fromDate = todayCairo - 30 days` through `toDate = todayCairo` using pure integer calendar maths), selected by default (`aria-pressed="true"`) in its natural position after `"Last 7 days"`.
  - Custom ranges enforce `fromDate <= toDate`, neither after Cairo `today`, and at most 366 inclusive days.
- **Display, Summary, & Tables**:
  - Heading: `"Payout balances, <scope>, <from> to <to>"` (using `formatReportDate()`, `dir="ltr"` for dates, `" (month to date)"` only when `this_month` spans the 1st of the current Cairo month through Cairo today), `"Out of date"` badge, and `"Updating"` status pill while reloading.
  - Summary cards (`Doctors' shares`, `Paid`, `Outstanding`, `Overpaid`): whenever `overpaidAmount > 0`, displays `"Overpaid"` in words with a warning icon and `"Paid more than the doctor earned on some days, for example after a bill was voided."`. Displays `"Today's figures are still changing."` whenever the loaded range includes Cairo today.
  - `By branch` table is shown only when `scope === "all"`, with a `Total` footer using `report.totals`.
  - `By doctor` table preserves the server's order (`outstandingAmount DESC, overpaidAmount DESC, doctorName COLLATE NOCASE ASC, doctorId ASC`), displays branch code beside `dir="auto"` doctor names with `"Inactive"` tags, and defaults `"Only doctors who need attention"` to ON with the hidden settled doctor count shown beside it. Rows are limited to 10 initially with `"Show all N doctors"`, while the `Total` footer always uses `report.totals` and is labelled `"Total (all N doctors)"` whenever any rows are hidden.
  - Every doctor row (including settled doctors) has an expand button (`aria-expanded`) revealing that doctor's daily table (`Date`, `Doctors' shares`, `Paid`, `Balance`), where negative balances appear in words with a warning icon (`"Overpaid by X EGP"`), and settled doctors (`dates: []`) show `"No open or overpaid days in this period — all days are settled."`.
  - Empty states (`role="status"`): `"No payouts or doctor earnings in this period."` when `byDoctor` is empty; `"No outstanding or overpaid balances in this period."` when activity exists (`byDoctor.length > 0`) but `outstandingAmount === 0` and `overpaidAmount === 0` (keeping headings, cards, and tables with zeros).
- **Cairo Date Rollover**:
  - On window focus or manual refresh, if the `Africa/Cairo` calendar date advances, active presets (including `last_31_days`) recompute for the new Cairo date and announce the update politely, while `custom` ranges remain untouched.

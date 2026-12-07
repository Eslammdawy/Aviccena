# Manager Revenue Report API

Specification for `GET /api/reports/revenue` (Step 5.1).

## Endpoint & Authorization

- **Method & Path**: `GET /api/reports/revenue`
- **Access**: **Managers only** (`requireManagerOnly()`). Receptionists receive `403 MANAGER_ONLY` before any query parameters are parsed or validated, and with zero database writes.
- **Caching**: Always returns `Cache-Control: no-store`.
- **Route-Audit Declaration**: Declared in `MULTI_BRANCH_MANAGER_API_ROUTES` (`server/src/middleware/routeAudit.ts`) as a manager-only route that may read across several branches (never branch-scoped via `requireBranchAccess`). Both registered `/api/reports/*` routes and `MULTI_BRANCH_MANAGER_API_ROUTES` entries are verified bidirectionally in `server/src/middleware/authorization.test.ts` — any unlisted multi-branch route, unregistered list entry, or wrong guard (such as `requireRole("manager")` returning `403 FORBIDDEN` instead of `requireManagerOnly()` returning `403 MANAGER_ONLY`) fails the audit. **Every future multi-branch manager route (for example, a cross-branch payout balances report) must be added to `MULTI_BRANCH_MANAGER_API_ROUTES`.**

## Query Parameters

All query parameters are validated strictly by `createRevenueReportQuerySchema` (`server/src/schemas/reports.ts`):

- **Branch / Scope (mutually exclusive, required)**:
  - Provide **either** `branchId` (positive safe integer matching an existing branch) **or** `scope=all` (every branch).
  - Never defaults to all branches.
  - Passing both `branchId` and `scope`, passing neither, or passing any `scope` value other than `"all"` (including `"branch"`) is rejected with `400 VALIDATION_ERROR`.
- **Date Range (`fromDate` and `toDate`, both required)**:
  - Canonical `YYYY-MM-DD` dates checked against the real calendar.
  - `fromDate` must not be after `toDate`.
  - Neither `fromDate` nor `toDate` may be after today in `Africa/Cairo`.
  - The inclusive calendar span (`countInclusiveCalendarDays(fromDate, toDate)`) must be at most **366 days** (allowing a full leap year).
- **Strictness & Privacy**:
  - Unknown query parameters and duplicate query parameters (arrays) are rejected with `400 VALIDATION_ERROR`.
  - Validation evaluates all rules in a single pass so simultaneous failures are reported together without echoing any submitted user input.

## Strict Request Processing & Error Order

`GET /api/reports/revenue` strictly executes checks in this order:

1. **Authentication**: Missing/invalid session -> `401 UNAUTHENTICATED`.
2. **Password-change gate**: `must_change_password = 1` -> `403 PASSWORD_CHANGE_REQUIRED`.
3. **Role**: Non-manager (`receptionist`) -> `403 MANAGER_ONLY` (runs before query parsing so receptionists learn nothing from validation errors, branch IDs, or dates).
4. **Full query validation**: All query rules checked together -> `400 VALIDATION_ERROR` with all failing field paths (e.g. a nonexistent `branchId` combined with a missing or future date returns `400 VALIDATION_ERROR`, not `404`).
5. **Branch existence (when `branchId` is provided)**: Nonexistent branch -> `404 NOT_FOUND` (`"Branch not found"`). Zero transaction or doctor queries execute before steps 4 and 5 succeed.
6. **Report queries**: Four read queries inside a single SQLite read transaction snapshot (`deps.db.transaction(...)`).

## Definition of Revenue & Voided Bills

- **Revenue** is strictly the sum of **non-voided** `transactions` (`voided_at IS NULL`) grouped by `transactions.business_date` (`Africa/Cairo` calendar date).
- **Never reads reservation status**: Reports never read `reservations` or infer revenue from reservation status (`completed`, `booked`, `no_show`, or `cancelled`). An unbilled completed reservation contributes `0`; a billed non-voided transaction always counts toward revenue.
- **Voided bills** (`voided_at IS NOT NULL`) are excluded from every revenue figure and grouping (`billCount`, `totalAmount`, `clinicAmount`, `platformAmount`, `doctorAmount`, `byBranch`, `byDay`, `byPaymentMethod`, `byPatientSource`, and `byDoctor`) and are counted only in `totals.voidedCount` and `totals.voidedAmount`. A doctor whose matching bills in the period are all voided is omitted from `byDoctor`.
- All monetary values are whole-EGP integers (`1` = `1 EGP`).

## Response Shape & Discriminated `period` Type

- **`period`**: Modeled as a discriminated union in both `RevenueReportPeriodDto` (`server/src/schemas/reports.ts`) and `RevenueReportPeriod` (`client/src/api/types.ts`), so inconsistent states (`{ scope: "branch", branchId: null }` or `{ scope: "all", branchId: number }`) cannot be constructed at compile time:
  - Single branch: `{ fromDate, toDate, scope: "branch", branchId: number }`
  - All branches: `{ fromDate, toDate, scope: "all", branchId: null }`
  - Note: `period.scope` is `"branch"` or `"all"` in the response even though `"branch"` is never accepted in the `scope` query parameter.
- **`totals`**: `{ billCount, totalAmount, clinicAmount, platformAmount, doctorAmount, voidedCount, voidedAmount }`
- **`byBranch`**: Array of `{ branchId, branchCode, branchName, billCount, totalAmount, clinicAmount, platformAmount, doctorAmount }`, containing one entry per branch in scope (1 entry for `scope: "branch"`, all branches for `scope: "all"`, including branches with zero bills), ordered by `branchCode` (`COLLATE NOCASE ASC, id ASC`).
- **`byDay`**: Array of `{ date, billCount, totalAmount, clinicAmount, platformAmount, doctorAmount }`, containing one entry for every calendar day from `fromDate` through `toDate` inclusive (zeros included) so charts have no gaps.
- **`byPaymentMethod`**: Object with all four keys (`cash`, `card`, `insurance`, `bank_transfer`), each `{ billCount, totalAmount, clinicAmount, platformAmount, doctorAmount }`.
- **`byPatientSource`**: Object with all three keys (`doctor_referral`, `clinic`, `vezeeta`), each `{ billCount, totalAmount, clinicAmount, platformAmount, doctorAmount }`.
- **`byDoctor`**: Array of `{ branchId, branchCode, doctorId, doctorName, doctorActive, billCount, totalAmount, clinicAmount, platformAmount, doctorAmount }` for doctors with at least one non-voided bill in the period, ordered by `totalAmount DESC`, then `doctorName COLLATE NOCASE ASC`, then `doctorId ASC`. A doctor name appearing in two branches represents two distinct doctor rows.
- **No PII or internal metadata**: No patient names/phones, creator IDs, voided-by IDs, idempotency keys, or void reasons are ever included.

### Mathematical Identities

For every valid response:

1. In `totals` and in every row of `byBranch`, `byDay`, `byPaymentMethod`, `byPatientSource`, and `byDoctor`:
   `clinicAmount + platformAmount + doctorAmount === totalAmount`.
2. Each grouping (`byBranch`, `byDay`, `byPaymentMethod` values, `byPatientSource` values, and `byDoctor`) sums to `totals` across `billCount`, `totalAmount`, `clinicAmount`, `platformAmount`, and `doctorAmount`.

### Example Response (Invented Test Data)

```json
{
  "period": {
    "fromDate": "2026-12-01",
    "toDate": "2026-12-02",
    "scope": "branch",
    "branchId": 1
  },
  "totals": {
    "billCount": 2,
    "totalAmount": 1500,
    "clinicAmount": 400,
    "platformAmount": 50,
    "doctorAmount": 1050,
    "voidedCount": 1,
    "voidedAmount": 200
  },
  "byBranch": [
    {
      "branchId": 1,
      "branchCode": "BR1",
      "branchName": "North Clinic",
      "billCount": 2,
      "totalAmount": 1500,
      "clinicAmount": 400,
      "platformAmount": 50,
      "doctorAmount": 1050
    }
  ],
  "byDay": [
    {
      "date": "2026-12-01",
      "billCount": 2,
      "totalAmount": 1500,
      "clinicAmount": 400,
      "platformAmount": 50,
      "doctorAmount": 1050
    },
    {
      "date": "2026-12-02",
      "billCount": 0,
      "totalAmount": 0,
      "clinicAmount": 0,
      "platformAmount": 0,
      "doctorAmount": 0
    }
  ],
  "byPaymentMethod": {
    "cash": { "billCount": 1, "totalAmount": 1000, "clinicAmount": 300, "platformAmount": 0, "doctorAmount": 700 },
    "card": { "billCount": 1, "totalAmount": 500, "clinicAmount": 100, "platformAmount": 50, "doctorAmount": 350 },
    "insurance": { "billCount": 0, "totalAmount": 0, "clinicAmount": 0, "platformAmount": 0, "doctorAmount": 0 },
    "bank_transfer": { "billCount": 0, "totalAmount": 0, "clinicAmount": 0, "platformAmount": 0, "doctorAmount": 0 }
  },
  "byPatientSource": {
    "doctor_referral": { "billCount": 0, "totalAmount": 0, "clinicAmount": 0, "platformAmount": 0, "doctorAmount": 0 },
    "clinic": { "billCount": 1, "totalAmount": 1000, "clinicAmount": 300, "platformAmount": 0, "doctorAmount": 700 },
    "vezeeta": { "billCount": 1, "totalAmount": 500, "clinicAmount": 100, "platformAmount": 50, "doctorAmount": 350 }
  },
  "byDoctor": [
    {
      "branchId": 1,
      "branchCode": "BR1",
      "doctorId": 10,
      "doctorName": "Dr. Nadia Karim",
      "doctorActive": true,
      "billCount": 1,
      "totalAmount": 1000,
      "clinicAmount": 300,
      "platformAmount": 0,
      "doctorAmount": 700
    },
    {
      "branchId": 1,
      "branchCode": "BR1",
      "doctorId": 11,
      "doctorName": "Dr. Omar Selim",
      "doctorActive": false,
      "billCount": 1,
      "totalAmount": 500,
      "clinicAmount": 100,
      "platformAmount": 50,
      "doctorAmount": 350
    }
  ]
}
```

## Database Index (`011_revenue_report_indexes.sql`)

- `server/src/db/migrations/011_revenue_report_indexes.sql` adds `idx_transactions_business_date_report` on `(business_date, branch_id, doctor_id, payment_method, patient_source, voided_at, amount, clinic_amount, platform_amount, doctor_amount)`.
- This gives `scope=all` date-range queries a covering index seek bounded by `business_date >= ? AND business_date <= ?`, while single-branch queries use the branch-leading indexes (`idx_transactions_branch_date_summary` / `idx_transactions_branch_business_date`).
- Verified via `EXPLAIN QUERY PLAN` in `server/src/routes/reports.test.ts` so no report query scans the full `transactions` table.

## Shared Contract Fixture & Type Sync

- `shared/revenue-report-fixture.json` holds hand-written test fixtures (`branchReport` and `allBranchesReport`) using invented names and amounts.
- `server/src/routes/reports.test.ts` verifies that live serialized API responses have the exact expected key sets and match the recursive key structure of `shared/revenue-report-fixture.json`.
- `client/src/api/revenueReportTypes.test.ts` verifies that `shared/revenue-report-fixture.json` satisfies the hand-written `RevenueReportResponse` type in `client/src/api/types.ts` (and asserts via `@ts-expect-error` that invalid `RevenueReportPeriod` combinations fail to compile).

# Billing Input Rules, Limits API, & Split Vectors

Reference specification for Step 4.4b billing limits, numeric input parsing, and split-calculation verification.

## 1. `GET /api/billing/limits` & Over-Cap Error Contract

- **Endpoint**: `GET /api/billing/limits` (mounted globally behind authentication and the `must_change_password` gate; listed in `NON_BRANCH_API_ROUTES` in `server/src/middleware/routeAudit.ts` because `MAX_TRANSACTION_AMOUNT_EGP` is a global configuration setting).
- **Roles**: `receptionist`, `manager`.
- **Caching**: `Cache-Control: no-store`.
- **Response** (`serializeBillingLimits()` in `server/src/routes/billing.ts`):
  ```json
  {
    "limits": {
      "maxTransactionAmountEgp": 1000000
    }
  }
  ```
- **Over-Cap Validation (`POST /api/transactions`)**:
  - When `amount` exceeds `MAX_TRANSACTION_AMOUNT_EGP`, the `400 VALIDATION_ERROR` keeps `details.fieldErrors.amount` and includes `details.maxAmountEgp` (integer). The submitted amount is never echoed.
  - On the client (`client/src/i18n/messages.ts` + `client/src/utils/billingValidation.ts`), the message is formatted from `details.maxAmountEgp` rather than parsing server message text. If `GET /api/billing/limits` fails or has not completed, the New bill form remains usable without client-side max-cap enforcement and retries fetching limits when the form is next focused.

## 2. Client Numeric Input & Basis-Points Parsing Rules

Implemented in `client/src/utils/billingValidation.ts`:

| Field | Accepted Digits & Separators | Trim / Preserved Text | Rejected Inputs (Inline Error, No Silent Clean-Up) | Conversion / Bounds |
| --- | --- | --- | --- | --- |
| **Amount (EGP)** (`inputMode="numeric"`, `dir="ltr"`) | ASCII `0`–`9`, Arabic-Indic `٠`–`٩` (`U+0660`–`U+0669`), Extended Arabic-Indic `۰`–`۹` (`U+06F0`–`U+06F9`) | Leading/trailing whitespace trimmed for parsing; typed text stays unchanged in the input | Commas (`1,250`), internal spaces (`1 000`), currency text (`EGP 500`), signs (`-5`, `+5`), decimals (`12.5`, `12٫5`), exponents (`1e3`), zero (`0`, `٠`), values `> maxTransactionAmountEgp` | Whole-pound integer (`1`..`maxTransactionAmountEgp`) |
| **Clinic %** (`inputMode="decimal"`, `dir="ltr"`) | Same digits plus `.` or Arabic decimal separator `٫` (`U+066B`), up to 2 decimal places | Leading/trailing whitespace trimmed for parsing; typed text stays unchanged in the input | Commas (`30,5`), signs (`-1`), exponents (`1e1`), >2 decimals (`33.333`), leading/trailing dot (`.5`, `30.`), values `> 100`, empty (required) | Integer text math only (no floating point): `int * 100 + paddedFrac` -> `0..10000` bp |
| **Vezeeta fee %** (`inputMode="decimal"`, `dir="ltr"`) | Same digits plus `.` or `٫`, up to 2 decimal places | Shown only when `patientSource === "vezeeta"`; starts at `"0"` and resets to `"0"` on every source switch | Same invalid formats as Clinic %, plus `clinicRateBp + platformRateBp > 10000` (error shown beside Vezeeta field) | Integer text math only -> `0..10000` bp (`0` for non-Vezeeta sources) |

## 3. Shared Split Test Vectors (`shared/split-test-vectors.json`)

- **Location**: `shared/split-test-vectors.json` at the repository root (test data only; never imported by production code).
- **Verified By**:
  - `server/src/domain/split.test.ts` (against `calculateSplit()`)
  - `client/src/utils/billingSplit.test.ts` (against `calculateClientSplitPreview()`)
- **Rule**: Any change to split arithmetic, half-up rounding, platform capping, or input validity bounds **must update `shared/split-test-vectors.json` first** and be reviewed like production code.

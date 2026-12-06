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

## 4. Void Reason Validation & Shared Test Vectors (`shared/void-reason-test-vectors.json`)

- **Rules (checked in server order)**:
  1. Reject unpaired surrogates, control characters (`\p{Cc}`, including tabs and line breaks), line/paragraph separators (`U+2028`, `U+2029`), bidirectional control characters, and zero-width characters on the raw input.
  2. Collapse Unicode space runs (`\p{Zs}+`) to a single ASCII space, trim leading/trailing spaces, and normalize to NFC.
  3. Enforce `5`–`200` Unicode code points (`Array.from(normalized).length`, so an astral emoji counts as 1 code point and combining marks normalized into precomposed NFC characters are counted after NFC).
  4. Require at least one Arabic or Latin letter (`(?=\p{L})(?:\p{Script=Latin}|\p{Script=Arabic})`).
  5. Reject any run of 8 or more consecutive digits across ASCII (`0`–`9`), Arabic-Indic (`٠`–`٩`), and Extended Arabic-Indic (`۰`–`۹`) digits.
- **Implementations**:
  - Server authority: `voidReasonSchema` in `server/src/schemas/transactions.ts`.
  - Client fast-feedback copy: `client/src/utils/voidReasonValidation.ts`.
- **Shared Test Vectors (`shared/void-reason-test-vectors.json`)**:
  - **Location**: `shared/void-reason-test-vectors.json` at the repository root (test data only; never imported by production code).
  - **Format**: `{ "version": 1, "valid": [{ "name", "note", "input", "normalized" }], "invalid": [{ "name", "note", "input", "category" }] }` where `category` is one of `"too_short" | "too_long" | "no_letter" | "digit_run" | "forbidden_character"`, and invisible/control/bidi/surrogate/non-ASCII-space characters in inputs are written with `\u` JSON escapes.
  - **Verified By**:
    - `server/src/schemas/transactions.test.ts` (against `voidReasonSchema`)
    - `client/src/utils/voidReasonValidation.test.ts` (against `checkVoidReason` / `normalizeVoidReason` / `countVoidReasonCodePoints`)
  - **Rule**: Any change to the void reason rules **must update `shared/void-reason-test-vectors.json` first** and be reviewed like production code.

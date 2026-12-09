import type { PayoutMethod } from "../schemas/payouts.js";
import type { PaymentMethod } from "../schemas/transactions.js";
import type { PatientSource } from "./split.js";

export const UTF8_BOM = "\uFEFF";
export const CSV_CRLF = "\r\n";

export const DEFAULT_CSV_EXPORT_MAX_ROWS = 100_000;
export const DEFAULT_CSV_EXPORT_CHUNK_SIZE = 500;
export const DEFAULT_CSV_EXPORT_MAX_CONCURRENT = 2;
export const EXPORT_BUSY_RETRY_AFTER_SECONDS = 5;

export const BILLS_CSV_HEADERS = [
  "Reference",
  "Branch",
  "Business date",
  "Recorded at",
  "Doctor",
  "Patient source",
  "Payment method",
  "Amount (EGP)",
  "Clinic share (EGP)",
  "Vezeeta fees (EGP)",
  "Doctor share (EGP)",
  "Clinic rate (%)",
  "Vezeeta rate (%)",
  "Doctor rate (%)",
  "Booking reference",
  "Status",
  "Voided at",
] as const;

export const PAYOUTS_CSV_HEADERS = [
  "Reference",
  "Branch",
  "For date",
  "Recorded at",
  "Doctor",
  "Amount (EGP)",
  "Method",
  "Status",
  "Reversed at",
] as const;

/**
 * Exhaustive CSV label maps from database enum codes.
 * Compile-time `Record<Union, string>` guarantees any newly added code must be
 * mapped here before TypeScript compiles.
 * Labels are stable format contract strings synced with `shared/csv-labels-fixture.json`.
 */
export const PATIENT_SOURCE_CSV_LABELS: Readonly<Record<PatientSource, string>> =
  {
    doctor_referral: "Doctor referral",
    clinic: "Clinic",
    vezeeta: "Vezeeta",
  };

export const PAYMENT_METHOD_CSV_LABELS: Readonly<Record<PaymentMethod, string>> =
  {
    cash: "Cash",
    card: "Card",
    insurance: "Insurance",
    bank_transfer: "Bank transfer",
  };

export const PAYOUT_METHOD_CSV_LABELS: Readonly<Record<PayoutMethod, string>> = {
  cash: "Cash",
  bank_transfer: "Bank transfer",
};

export const CSV_STATUS_LABELS = {
  active: "Active",
  voided: "Voided",
  reversed: "Reversed",
} as const;

export function resolveCsvEnumLabel<K extends string>(
  map: Readonly<Record<K, string>>,
  rawCode: string,
  columnName: string,
  onUnknownCode?: (columnName: string) => void,
): string {
  if (Object.prototype.hasOwnProperty.call(map, rawCode)) {
    return map[rawCode as K];
  }
  onUnknownCode?.(columnName);
  return rawCode;
}

/**
 * Converts integer basis points (`0..10000`) to a percentage string with up to
 * two decimal places using integer arithmetic only (no floating point).
 */
export function formatBasisPointsPercent(bp: number): string {
  if (!Number.isSafeInteger(bp) || bp < 0 || bp > 10_000) {
    throw new Error(
      `Basis points must be an integer between 0 and 10000 (got ${String(bp)})`,
    );
  }
  const whole = Math.floor(bp / 100);
  const frac = bp % 100;
  if (frac === 0) {
    return String(whole);
  }
  if (frac % 10 === 0) {
    return `${whole}.${Math.floor(frac / 10)}`;
  }
  return `${whole}.${String(frac).padStart(2, "0")}`;
}

const FORMULA_TRIGGER_TRIMMED_REGEX = /^[=+\-@＝＋－＠]/;
const CSV_QUOTE_REQUIRED_REGEX = /[",\r\n]/;

/**
 * Spreadsheet formula-injection protection for TEXT columns only.
 * Prepends `'` to the original value (preserving all whitespace and characters)
 * whenever the raw value starts with `\t` or `\r`, or when the leading-whitespace-
 * trimmed value starts with `=`, `+`, `-`, `@`, `＝`, `＋`, `－`, or `＠`.
 */
export function protectCsvFormula(value: string): string {
  if (
    value.startsWith("\t") ||
    value.startsWith("\r") ||
    FORMULA_TRIGGER_TRIMMED_REGEX.test(value.trimStart())
  ) {
    return `'${value}`;
  }
  return value;
}

export function escapeCsvField(value: string): string {
  if (CSV_QUOTE_REQUIRED_REGEX.test(value)) {
    return `"${value.replaceAll('"', '""')}"`;
  }
  return value;
}

export function formatCsvTextCell(value: string): string {
  return escapeCsvField(protectCsvFormula(value));
}

export function formatCsvNonNegativeIntegerCell(value: number): string {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(
      `CSV monetary integer must be a non-negative safe integer (got ${String(value)})`,
    );
  }
  return String(value);
}

export function formatCsvRateCell(bp: number): string {
  return formatBasisPointsPercent(bp);
}

export function formatCsvRow(cells: readonly string[]): string {
  return `${cells.join(",")}${CSV_CRLF}`;
}

export interface CsvBillDbRow {
  readonly reference: string;
  readonly branch_name: string;
  readonly business_date: string;
  readonly created_at: string;
  readonly doctor_name: string;
  readonly patient_source: string;
  readonly payment_method: string;
  readonly amount: number;
  readonly clinic_amount: number;
  readonly platform_amount: number;
  readonly doctor_amount: number;
  readonly clinic_rate_bp: number;
  readonly platform_rate_bp: number;
  readonly doctor_rate_bp: number;
  readonly booking_reference: string | null;
  readonly voided_at: string | null;
}

export interface CsvPayoutDbRow {
  readonly reference: string;
  readonly branch_name: string;
  readonly for_date: string;
  readonly created_at: string;
  readonly doctor_name: string;
  readonly amount: number;
  readonly method: string;
  readonly reversed_at: string | null;
}

export function formatBillsCsvRow(
  row: CsvBillDbRow,
  onUnknownCode?: (columnName: string) => void,
): string {
  const patientSourceLabel = resolveCsvEnumLabel(
    PATIENT_SOURCE_CSV_LABELS,
    row.patient_source,
    "patient_source",
    onUnknownCode,
  );
  const paymentMethodLabel = resolveCsvEnumLabel(
    PAYMENT_METHOD_CSV_LABELS,
    row.payment_method,
    "payment_method",
    onUnknownCode,
  );
  const statusLabel =
    row.voided_at !== null ? CSV_STATUS_LABELS.voided : CSV_STATUS_LABELS.active;

  return formatCsvRow([
    formatCsvTextCell(row.reference),
    formatCsvTextCell(row.branch_name),
    formatCsvTextCell(row.business_date),
    formatCsvTextCell(row.created_at),
    formatCsvTextCell(row.doctor_name),
    formatCsvTextCell(patientSourceLabel),
    formatCsvTextCell(paymentMethodLabel),
    formatCsvNonNegativeIntegerCell(row.amount),
    formatCsvNonNegativeIntegerCell(row.clinic_amount),
    formatCsvNonNegativeIntegerCell(row.platform_amount),
    formatCsvNonNegativeIntegerCell(row.doctor_amount),
    formatCsvRateCell(row.clinic_rate_bp),
    formatCsvRateCell(row.platform_rate_bp),
    formatCsvRateCell(row.doctor_rate_bp),
    formatCsvTextCell(row.booking_reference ?? ""),
    formatCsvTextCell(statusLabel),
    formatCsvTextCell(row.voided_at ?? ""),
  ]);
}

export function formatPayoutsCsvRow(
  row: CsvPayoutDbRow,
  onUnknownCode?: (columnName: string) => void,
): string {
  const methodLabel = resolveCsvEnumLabel(
    PAYOUT_METHOD_CSV_LABELS,
    row.method,
    "method",
    onUnknownCode,
  );
  const statusLabel =
    row.reversed_at !== null
      ? CSV_STATUS_LABELS.reversed
      : CSV_STATUS_LABELS.active;

  return formatCsvRow([
    formatCsvTextCell(row.reference),
    formatCsvTextCell(row.branch_name),
    formatCsvTextCell(row.for_date),
    formatCsvTextCell(row.created_at),
    formatCsvTextCell(row.doctor_name),
    formatCsvNonNegativeIntegerCell(row.amount),
    formatCsvTextCell(methodLabel),
    formatCsvTextCell(statusLabel),
    formatCsvTextCell(row.reversed_at ?? ""),
  ]);
}

const ASCII_BRANCH_CODE_REGEX = /^[A-Z0-9]{2,10}$/;
export const SAFE_CSV_FILENAME_REGEX = /^[A-Za-z0-9._-]+$/;
const DATE_SEGMENT_REGEX = /^\d{4}-\d{2}-\d{2}$/;

function asciiUppercase(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0x61 && code <= 0x7a) {
      out += String.fromCharCode(code - 32);
    } else {
      out += value[i] ?? "";
    }
  }
  return out;
}

export type CsvFilenameScope =
  | {
      readonly report: "bills" | "payouts";
      readonly scope: "all";
    }
  | {
      readonly report: "bills" | "payouts";
      readonly scope: "branch";
      readonly branchId: number;
      readonly branchCode: string;
    };

/**
 * Builds and strictly validates an ASCII-only CSV filename
 * (`^[A-Za-z0-9._-]+$`). Falls back to `branch<id>` if a branch code does not
 * match `^[A-Z0-9]{2,10}$` after ASCII uppercasing.
 */
export function buildCsvExportFilename(
  scopeInput: CsvFilenameScope,
  fromDate: string,
  toDate: string,
): string {
  if (!DATE_SEGMENT_REGEX.test(fromDate) || !DATE_SEGMENT_REGEX.test(toDate)) {
    throw new Error("CSV export filename dates must be in YYYY-MM-DD format");
  }

  let scopeSegment: string;
  if (scopeInput.scope === "all") {
    scopeSegment = "all";
  } else {
    if (!Number.isSafeInteger(scopeInput.branchId) || scopeInput.branchId <= 0) {
      throw new Error("branchId must be a positive safe integer");
    }
    const upperCode = asciiUppercase(scopeInput.branchCode);
    scopeSegment = ASCII_BRANCH_CODE_REGEX.test(upperCode)
      ? upperCode
      : `branch${scopeInput.branchId}`;
  }

  const filename = `${scopeInput.report}_${scopeSegment}_${fromDate}_${toDate}.csv`;
  if (!SAFE_CSV_FILENAME_REGEX.test(filename)) {
    throw new Error(`Unsafe CSV export filename generated: ${filename}`);
  }
  return filename;
}

export function formatContentDispositionAttachment(filename: string): string {
  if (!SAFE_CSV_FILENAME_REGEX.test(filename)) {
    throw new Error(`Unsafe CSV export filename: ${filename}`);
  }
  return `attachment; filename="${filename}"`;
}

/**
 * Tracks active in-flight CSV exports across the server and enforces the
 * concurrency limit synchronously with idempotent release guards.
 */
export class CsvExportConcurrencyLimiter {
  private activeCount = 0;
  private readonly maxConcurrent: number;

  constructor(maxConcurrent: number = DEFAULT_CSV_EXPORT_MAX_CONCURRENT) {
    if (!Number.isSafeInteger(maxConcurrent) || maxConcurrent < 1) {
      throw new Error(
        `maxConcurrent must be a positive safe integer (got ${String(maxConcurrent)})`,
      );
    }
    this.maxConcurrent = maxConcurrent;
  }

  tryAcquire(): (() => void) | null {
    if (this.activeCount >= this.maxConcurrent) {
      return null;
    }
    this.activeCount += 1;
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      if (this.activeCount > 0) {
        this.activeCount -= 1;
      }
    };
  }

  getActiveCount(): number {
    return this.activeCount;
  }
}

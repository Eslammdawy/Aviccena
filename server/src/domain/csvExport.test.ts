import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  IN_MEMORY_SNAPSHOT_ERROR_MESSAGE,
  openReadOnlyDatabase,
} from "../db/connection.js";
import type { PayoutMethod } from "../schemas/payouts.js";
import type { PaymentMethod } from "../schemas/transactions.js";
import {
  BILLS_CSV_HEADERS,
  buildCsvExportFilename,
  CSV_STATUS_LABELS,
  CsvExportConcurrencyLimiter,
  escapeCsvField,
  formatBasisPointsPercent,
  formatBillsCsvRow,
  formatContentDispositionAttachment,
  formatCsvNonNegativeIntegerCell,
  formatCsvRateCell,
  formatCsvTextCell,
  formatPayoutsCsvRow,
  PATIENT_SOURCE_CSV_LABELS,
  PAYMENT_METHOD_CSV_LABELS,
  PAYOUT_METHOD_CSV_LABELS,
  PAYOUTS_CSV_HEADERS,
  protectCsvFormula,
  resolveCsvEnumLabel,
  SAFE_CSV_FILENAME_REGEX,
} from "./csvExport.js";
import type { PatientSource } from "./split.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Compile-time exhaustiveness checks: adding any new code to these unions
// without adding it to the CSV label map fails TypeScript compilation.
const _exhaustiveSources: Record<PatientSource, string> = PATIENT_SOURCE_CSV_LABELS;
const _exhaustivePaymentMethods: Record<PaymentMethod, string> = PAYMENT_METHOD_CSV_LABELS;
const _exhaustivePayoutMethods: Record<PayoutMethod, string> = PAYOUT_METHOD_CSV_LABELS;
void _exhaustiveSources;
void _exhaustivePaymentMethods;
void _exhaustivePayoutMethods;

describe("CSV export formatting, formula protection, labels, filenames, and snapshot safety", () => {
  it("protects spreadsheet formula triggers across raw tab/CR and leading-whitespace-trimmed triggers while preserving original characters", () => {
    const cases: Array<{ input: string; expected: string }> = [
      // Direct ASCII triggers
      { input: "=1+1", expected: "'=1+1" },
      { input: "+SUM(A1:A2)", expected: "'+SUM(A1:A2)" },
      { input: "-100", expected: "'-100" },
      { input: "@HYPERLINK(\"http://x\")", expected: "'@HYPERLINK(\"http://x\")" },
      { input: "\t=1", expected: "'\t=1" },
      { input: "\tDr. Nadia", expected: "'\tDr. Nadia" },
      { input: "\r=1", expected: "'\r=1" },
      { input: "\rDr. Nadia", expected: "'\rDr. Nadia" },
      // Full-width triggers
      { input: "＝1+1", expected: "'＝1+1" },
      { input: "＋1+1", expected: "'＋1+1" },
      { input: "－1+1", expected: "'－1+1" },
      { input: "＠SUM(1)", expected: "'＠SUM(1)" },
      // Leading spaces before triggers preserve original leading whitespace
      { input: " =1", expected: "' =1" },
      { input: "  +SUM(A1)", expected: "'  +SUM(A1)" },
      { input: "   -2", expected: "'   -2" },
      { input: " @cmd", expected: "' @cmd" },
      { input: "  ＝1", expected: "'  ＝1" },
      { input: " ＋1", expected: "' ＋1" },
      { input: " －1", expected: "' －1" },
      { input: " ＠1", expected: "' ＠1" },
      { input: "\n=1", expected: "'\n=1" },
      // Arabic names starting with a trigger character
      { input: "=د. نادية", expected: "'=د. نادية" },
      { input: "-د. عمر", expected: "'-د. عمر" },
      { input: " ＋د. سلمى", expected: "' ＋د. سلمى" },
      // Already starting with single quote is not double-protected
      { input: "'=1+1", expected: "'=1+1" },
      { input: "'Dr. O'Neil", expected: "'Dr. O'Neil" },
      // Ordinary English and Arabic names remain completely unchanged
      { input: "Dr. Nadia Karim", expected: "Dr. Nadia Karim" },
      { input: "د. نادية كريم", expected: "د. نادية كريم" },
      { input: "  Dr. Omar Selim", expected: "  Dr. Omar Selim" },
      { input: "", expected: "" },
    ];

    for (const testCase of cases) {
      expect(
        protectCsvFormula(testCase.input),
        `input=${JSON.stringify(testCase.input)}`,
      ).toBe(testCase.expected);
    }
  });

  it("applies formula protection before RFC 4180 CSV quoting", () => {
    expect(formatCsvTextCell("=SUM(1,2)")).toBe("\"'=SUM(1,2)\"");
    expect(formatCsvTextCell('=A1&"x"')).toBe('"\'=A1&""x"""');
    expect(formatCsvTextCell("=1\n2")).toBe("\"'=1\n2\"");
    expect(formatCsvTextCell("\t=1,2")).toBe("\"'\t=1,2\"");
    expect(formatCsvTextCell("\r=1")).toBe("\"'\r=1\"");
    expect(formatCsvTextCell('Dr. "Omar", Jr.')).toBe('"Dr. ""Omar"", Jr."');
    expect(escapeCsvField("plain")).toBe("plain");
  });

  it("never applies formula protection to numeric cells and rejects negative numbers", () => {
    expect(formatCsvNonNegativeIntegerCell(0)).toBe("0");
    expect(formatCsvNonNegativeIntegerCell(250)).toBe("250");
    expect(() => formatCsvNonNegativeIntegerCell(-1)).toThrow(/non-negative/i);
    expect(() => formatCsvNonNegativeIntegerCell(12.5)).toThrow(/non-negative/i);

    expect(formatCsvRateCell(0)).toBe("0");
    expect(formatCsvRateCell(3000)).toBe("30");
    expect(formatCsvRateCell(3333)).toBe("33.33");
    expect(formatCsvRateCell(5)).toBe("0.05");
    expect(formatCsvRateCell(10000)).toBe("100");
    expect(formatCsvRateCell(1250)).toBe("12.5");
    expect(formatCsvRateCell(10)).toBe("0.1");
    expect(() => formatBasisPointsPercent(-1)).toThrow(/0 and 10000/);
    expect(() => formatBasisPointsPercent(10001)).toThrow(/0 and 10000/);
    expect(() => formatBasisPointsPercent(33.3)).toThrow(/0 and 10000/);
  });

  it("matches shared/csv-labels-fixture.json and handles unknown runtime enum codes safely", () => {
    const fixturePath = path.resolve(
      __dirname,
      "../../../shared/csv-labels-fixture.json",
    );
    const fixture = JSON.parse(fs.readFileSync(fixturePath, "utf8")) as {
      patientSources: Record<string, string>;
      paymentMethods: Record<string, string>;
      payoutMethods: Record<string, string>;
      statuses: Record<string, string>;
    };

    expect(PATIENT_SOURCE_CSV_LABELS).toEqual(fixture.patientSources);
    expect(PAYMENT_METHOD_CSV_LABELS).toEqual(fixture.paymentMethods);
    expect(PAYOUT_METHOD_CSV_LABELS).toEqual(fixture.payoutMethods);
    expect(CSV_STATUS_LABELS).toEqual(fixture.statuses);

    const warnings: string[] = [];
    const unknownValue = resolveCsvEnumLabel(
      PATIENT_SOURCE_CSV_LABELS,
      "unexpected_source",
      "patient_source",
      (col) => warnings.push(col),
    );
    expect(unknownValue).toBe("unexpected_source");
    expect(warnings).toEqual(["patient_source"]);

    // Formatters also forward unknown code warnings once per call and write raw value safely
    const billWarnings: string[] = [];
    const billRow = formatBillsCsvRow(
      {
        reference: "BR1-INV-2026-0001",
        branch_name: "North Clinic",
        business_date: "2026-12-01",
        created_at: "2026-12-01T10:00:00+02:00",
        doctor_name: "Dr. Nadia Karim",
        patient_source: "=unknown_src",
        payment_method: "mystery_method",
        amount: 100,
        clinic_amount: 30,
        platform_amount: 0,
        doctor_amount: 70,
        clinic_rate_bp: 3000,
        platform_rate_bp: 0,
        doctor_rate_bp: 7000,
        booking_reference: null,
        voided_at: null,
      },
      (col) => billWarnings.push(col),
    );
    expect(billWarnings).toEqual(["patient_source", "payment_method"]);
    expect(billRow).toContain("'=unknown_src");
    expect(billRow).toContain(",mystery_method,");

    const payoutWarnings: string[] = [];
    const payoutRow = formatPayoutsCsvRow(
      {
        reference: "BR1-PAY-2026-0001",
        branch_name: "North Clinic",
        for_date: "2026-12-01",
        created_at: "2026-12-01T12:00:00+02:00",
        doctor_name: "Dr. Nadia Karim",
        amount: 70,
        method: "crypto_test",
        reversed_at: null,
      },
      (col) => payoutWarnings.push(col),
    );
    expect(payoutWarnings).toEqual(["method"]);
    expect(payoutRow).toContain(",crypto_test,");
  });

  it("exposes exact English header arrays", () => {
    expect(BILLS_CSV_HEADERS).toEqual([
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
    ]);
    expect(PAYOUTS_CSV_HEADERS).toEqual([
      "Reference",
      "Branch",
      "For date",
      "Recorded at",
      "Doctor",
      "Amount (EGP)",
      "Method",
      "Status",
      "Reversed at",
    ]);
  });

  it("builds safe ASCII filenames for all 4 patterns and falls back on unsafe branch codes", () => {
    const f1 = buildCsvExportFilename(
      { report: "bills", scope: "all" },
      "2026-12-01",
      "2026-12-09",
    );
    const f2 = buildCsvExportFilename(
      { report: "bills", scope: "branch", branchId: 1, branchCode: "br1" },
      "2026-12-01",
      "2026-12-09",
    );
    const f3 = buildCsvExportFilename(
      { report: "payouts", scope: "all" },
      "2026-12-01",
      "2026-12-09",
    );
    const f4 = buildCsvExportFilename(
      { report: "payouts", scope: "branch", branchId: 2, branchCode: "BR2" },
      "2026-12-01",
      "2026-12-09",
    );

    expect(f1).toBe("bills_all_2026-12-01_2026-12-09.csv");
    expect(f2).toBe("bills_BR1_2026-12-01_2026-12-09.csv");
    expect(f3).toBe("payouts_all_2026-12-01_2026-12-09.csv");
    expect(f4).toBe("payouts_BR2_2026-12-01_2026-12-09.csv");

    for (const unsafeCode of [
      "BR;1",
      'BR"1',
      "BR\r\n1",
      "X",
      "TOOLONGBRANCHCODE",
      "فرع1",
    ]) {
      const fallback = buildCsvExportFilename(
        { report: "bills", scope: "branch", branchId: 12, branchCode: unsafeCode },
        "2026-12-01",
        "2026-12-09",
      );
      expect(fallback).toBe("bills_branch12_2026-12-01_2026-12-09.csv");
      expect(SAFE_CSV_FILENAME_REGEX.test(fallback)).toBe(true);
      expect(fallback).not.toMatch(/[\r\n";]/);
      expect(formatContentDispositionAttachment(fallback)).toBe(
        `attachment; filename="${fallback}"`,
      );
    }

    expect(() =>
      formatContentDispositionAttachment('bad";\r\nname.csv'),
    ).toThrow(/Unsafe CSV export filename/);
  });

  it("enforces concurrency limiter cap and prevents negative counts on double release", () => {
    const limiter = new CsvExportConcurrencyLimiter(2);
    expect(limiter.getActiveCount()).toBe(0);

    const rel1 = limiter.tryAcquire();
    const rel2 = limiter.tryAcquire();
    expect(rel1).not.toBeNull();
    expect(rel2).not.toBeNull();
    expect(limiter.getActiveCount()).toBe(2);
    expect(limiter.tryAcquire()).toBeNull();

    rel1?.();
    rel1?.();
    rel1?.();
    expect(limiter.getActiveCount()).toBe(1);

    rel2?.();
    rel2?.();
    expect(limiter.getActiveCount()).toBe(0);
  });

  it("rejects :memory: databases clearly in openReadOnlyDatabase", () => {
    for (const memPath of [":memory:", " :MEMORY: ", "", "file::memory:?cache=shared"]) {
      expect(() => openReadOnlyDatabase(memPath)).toThrow(
        IN_MEMORY_SNAPSHOT_ERROR_MESSAGE,
      );
    }
  });
});

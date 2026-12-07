import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type {
  PatientSource,
  PaymentMethod,
  RevenueAmountBreakdown,
  RevenueReportBranchRow,
  RevenueReportDayRow,
  RevenueReportDoctorRow,
  RevenueReportPeriod,
  RevenueReportResponse,
} from "./types";

// Compile-time checks: inconsistent RevenueReportPeriod combinations must not compile.
const validBranchPeriod: RevenueReportPeriod = {
  fromDate: "2026-12-01",
  toDate: "2026-12-02",
  scope: "branch",
  branchId: 1,
};
const validAllPeriod: RevenueReportPeriod = {
  fromDate: "2026-12-01",
  toDate: "2026-12-02",
  scope: "all",
  branchId: null,
};

// @ts-expect-error scope "branch" cannot have branchId: null
const invalidBranchPeriod: RevenueReportPeriod = {
  fromDate: "2026-12-01",
  toDate: "2026-12-02",
  scope: "branch",
  branchId: null,
};

// @ts-expect-error scope "all" cannot have a numeric branchId
const invalidAllPeriod: RevenueReportPeriod = {
  fromDate: "2026-12-01",
  toDate: "2026-12-02",
  scope: "all",
  branchId: 1,
};

void validBranchPeriod;
void validAllPeriod;
void invalidBranchPeriod;
void invalidAllPeriod;

interface RevenueReportFixtureFile {
  version: number;
  branchReport: unknown;
  allBranchesReport: unknown;
}

const BREAKDOWN_KEYS = [
  "billCount",
  "clinicAmount",
  "doctorAmount",
  "platformAmount",
  "totalAmount",
];

const PAYMENT_METHOD_KEYS: readonly PaymentMethod[] = [
  "cash",
  "card",
  "insurance",
  "bank_transfer",
];

const PATIENT_SOURCE_KEYS: readonly PatientSource[] = [
  "doctor_referral",
  "clinic",
  "vezeeta",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isWholeNonNegInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function assertExactKeys(obj: Record<string, unknown>, expectedKeys: readonly string[]): void {
  expect(Object.keys(obj).sort()).toEqual([...expectedKeys].sort());
}

function assertBreakdown(value: unknown): asserts value is RevenueAmountBreakdown {
  expect(isRecord(value)).toBe(true);
  if (!isRecord(value)) {
    throw new Error("Expected breakdown object");
  }
  assertExactKeys(value, BREAKDOWN_KEYS);
  expect(isWholeNonNegInt(value.billCount)).toBe(true);
  expect(isWholeNonNegInt(value.totalAmount)).toBe(true);
  expect(isWholeNonNegInt(value.clinicAmount)).toBe(true);
  expect(isWholeNonNegInt(value.platformAmount)).toBe(true);
  expect(isWholeNonNegInt(value.doctorAmount)).toBe(true);
  expect(
    (value.clinicAmount as number) +
      (value.platformAmount as number) +
      (value.doctorAmount as number),
  ).toBe(value.totalAmount);
}

function assertRevenueReportResponse(value: unknown): asserts value is RevenueReportResponse {
  expect(isRecord(value)).toBe(true);
  if (!isRecord(value)) {
    throw new Error("Expected RevenueReportResponse object");
  }

  assertExactKeys(value, [
    "period",
    "totals",
    "byBranch",
    "byDay",
    "byPaymentMethod",
    "byPatientSource",
    "byDoctor",
  ]);

  expect(isRecord(value.period)).toBe(true);
  if (!isRecord(value.period)) {
    throw new Error("Expected period object");
  }
  assertExactKeys(value.period, ["fromDate", "toDate", "scope", "branchId"]);
  expect(typeof value.period.fromDate).toBe("string");
  expect(typeof value.period.toDate).toBe("string");
  if (value.period.scope === "branch") {
    expect(isWholeNonNegInt(value.period.branchId) && value.period.branchId > 0).toBe(true);
  } else {
    expect(value.period.scope).toBe("all");
    expect(value.period.branchId).toBeNull();
  }

  expect(isRecord(value.totals)).toBe(true);
  if (!isRecord(value.totals)) {
    throw new Error("Expected totals object");
  }
  assertExactKeys(value.totals, [...BREAKDOWN_KEYS, "voidedCount", "voidedAmount"]);
  expect(isWholeNonNegInt(value.totals.billCount)).toBe(true);
  expect(isWholeNonNegInt(value.totals.totalAmount)).toBe(true);
  expect(isWholeNonNegInt(value.totals.clinicAmount)).toBe(true);
  expect(isWholeNonNegInt(value.totals.platformAmount)).toBe(true);
  expect(isWholeNonNegInt(value.totals.doctorAmount)).toBe(true);
  expect(isWholeNonNegInt(value.totals.voidedCount)).toBe(true);
  expect(isWholeNonNegInt(value.totals.voidedAmount)).toBe(true);
  expect(
    (value.totals.clinicAmount as number) +
      (value.totals.platformAmount as number) +
      (value.totals.doctorAmount as number),
  ).toBe(value.totals.totalAmount);

  expect(Array.isArray(value.byBranch)).toBe(true);
  for (const row of value.byBranch as unknown[]) {
    expect(isRecord(row)).toBe(true);
    if (!isRecord(row)) {
      throw new Error("Expected branch row object");
    }
    assertExactKeys(row, [...BREAKDOWN_KEYS, "branchId", "branchCode", "branchName"]);
    expect(isWholeNonNegInt(row.branchId)).toBe(true);
    expect(typeof row.branchCode).toBe("string");
    expect(typeof row.branchName).toBe("string");
    assertBreakdown({
      billCount: row.billCount,
      totalAmount: row.totalAmount,
      clinicAmount: row.clinicAmount,
      platformAmount: row.platformAmount,
      doctorAmount: row.doctorAmount,
    });
  }

  expect(Array.isArray(value.byDay)).toBe(true);
  for (const row of value.byDay as unknown[]) {
    expect(isRecord(row)).toBe(true);
    if (!isRecord(row)) {
      throw new Error("Expected day row object");
    }
    assertExactKeys(row, [...BREAKDOWN_KEYS, "date"]);
    expect(typeof row.date).toBe("string");
    assertBreakdown({
      billCount: row.billCount,
      totalAmount: row.totalAmount,
      clinicAmount: row.clinicAmount,
      platformAmount: row.platformAmount,
      doctorAmount: row.doctorAmount,
    });
  }

  expect(isRecord(value.byPaymentMethod)).toBe(true);
  if (!isRecord(value.byPaymentMethod)) {
    throw new Error("Expected byPaymentMethod object");
  }
  assertExactKeys(value.byPaymentMethod, PAYMENT_METHOD_KEYS);
  for (const key of PAYMENT_METHOD_KEYS) {
    assertBreakdown(value.byPaymentMethod[key]);
  }

  expect(isRecord(value.byPatientSource)).toBe(true);
  if (!isRecord(value.byPatientSource)) {
    throw new Error("Expected byPatientSource object");
  }
  assertExactKeys(value.byPatientSource, PATIENT_SOURCE_KEYS);
  for (const key of PATIENT_SOURCE_KEYS) {
    assertBreakdown(value.byPatientSource[key]);
  }

  expect(Array.isArray(value.byDoctor)).toBe(true);
  for (const row of value.byDoctor as unknown[]) {
    expect(isRecord(row)).toBe(true);
    if (!isRecord(row)) {
      throw new Error("Expected doctor row object");
    }
    assertExactKeys(row, [
      ...BREAKDOWN_KEYS,
      "branchId",
      "branchCode",
      "doctorId",
      "doctorName",
      "doctorActive",
    ]);
    expect(isWholeNonNegInt(row.branchId)).toBe(true);
    expect(typeof row.branchCode).toBe("string");
    expect(isWholeNonNegInt(row.doctorId)).toBe(true);
    expect(typeof row.doctorName).toBe("string");
    expect(typeof row.doctorActive).toBe("boolean");
    assertBreakdown({
      billCount: row.billCount,
      totalAmount: row.totalAmount,
      clinicAmount: row.clinicAmount,
      platformAmount: row.platformAmount,
      doctorAmount: row.doctorAmount,
    });
  }
}

function sumRows(rows: readonly RevenueAmountBreakdown[]): RevenueAmountBreakdown {
  return rows.reduce<RevenueAmountBreakdown>(
    (acc, row) => ({
      billCount: acc.billCount + row.billCount,
      totalAmount: acc.totalAmount + row.totalAmount,
      clinicAmount: acc.clinicAmount + row.clinicAmount,
      platformAmount: acc.platformAmount + row.platformAmount,
      doctorAmount: acc.doctorAmount + row.doctorAmount,
    }),
    {
      billCount: 0,
      totalAmount: 0,
      clinicAmount: 0,
      platformAmount: 0,
      doctorAmount: 0,
    },
  );
}

describe("client RevenueReportResponse contract against shared fixture", () => {
  it("validates shared/revenue-report-fixture.json against client types and mathematical identities", () => {
    const fixturePath = path.resolve(
      import.meta.dirname,
      "../../../shared/revenue-report-fixture.json",
    );
    const parsed = JSON.parse(
      fs.readFileSync(fixturePath, "utf8"),
    ) as RevenueReportFixtureFile;

    expect(parsed.version).toBe(1);
    assertRevenueReportResponse(parsed.branchReport);
    assertRevenueReportResponse(parsed.allBranchesReport);

    const typedBranch: RevenueReportResponse = parsed.branchReport;
    const typedAll: RevenueReportResponse = parsed.allBranchesReport;

    expect(typedBranch.period.scope).toBe("branch");
    expect(typedBranch.byBranch).toHaveLength(1);
    expect(typedAll.period.scope).toBe("all");
    expect(typedAll.byBranch.length).toBeGreaterThan(1);

    for (const report of [typedBranch, typedAll]) {
      const expectedTotals: RevenueAmountBreakdown = {
        billCount: report.totals.billCount,
        totalAmount: report.totals.totalAmount,
        clinicAmount: report.totals.clinicAmount,
        platformAmount: report.totals.platformAmount,
        doctorAmount: report.totals.doctorAmount,
      };
      expect(sumRows(report.byBranch as RevenueReportBranchRow[])).toEqual(expectedTotals);
      expect(sumRows(report.byDay as RevenueReportDayRow[])).toEqual(expectedTotals);
      expect(sumRows(Object.values(report.byPaymentMethod))).toEqual(expectedTotals);
      expect(sumRows(Object.values(report.byPatientSource))).toEqual(expectedTotals);
      expect(sumRows(report.byDoctor as RevenueReportDoctorRow[])).toEqual(expectedTotals);
    }
  });
});

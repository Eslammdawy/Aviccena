import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type {
  PayoutBalanceAmountTotals,
  PayoutBalancesReportBranchRow,
  PayoutBalancesReportDateRow,
  PayoutBalancesReportDoctorRow,
  PayoutBalancesReportPeriod,
  PayoutBalancesReportResponse,
} from "./types";

// Compile-time checks: inconsistent PayoutBalancesReportPeriod combinations must not compile.
const validBranchPeriod: PayoutBalancesReportPeriod = {
  fromDate: "2026-12-01",
  toDate: "2026-12-03",
  scope: "branch",
  branchId: 1,
};
const validAllPeriod: PayoutBalancesReportPeriod = {
  fromDate: "2026-12-01",
  toDate: "2026-12-03",
  scope: "all",
  branchId: null,
};

// @ts-expect-error scope "branch" cannot have branchId: null
const invalidBranchPeriod: PayoutBalancesReportPeriod = {
  fromDate: "2026-12-01",
  toDate: "2026-12-03",
  scope: "branch",
  branchId: null,
};

// @ts-expect-error scope "all" cannot have a numeric branchId
const invalidAllPeriod: PayoutBalancesReportPeriod = {
  fromDate: "2026-12-01",
  toDate: "2026-12-03",
  scope: "all",
  branchId: 1,
};

void validBranchPeriod;
void validAllPeriod;
void invalidBranchPeriod;
void invalidAllPeriod;

interface PayoutBalancesReportFixtureFile {
  version: number;
  branchReport: unknown;
  allBranchesReport: unknown;
}

const TOTALS_KEYS = [
  "owedAmount",
  "outstandingAmount",
  "overpaidAmount",
  "paidAmount",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isWholeNonNegInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isWholeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

function assertExactKeys(
  obj: Record<string, unknown>,
  expectedKeys: readonly string[],
): void {
  expect(Object.keys(obj).sort()).toEqual([...expectedKeys].sort());
}

function assertBalanceTotals(
  value: unknown,
): asserts value is PayoutBalanceAmountTotals {
  expect(isRecord(value)).toBe(true);
  if (!isRecord(value)) {
    throw new Error("Expected balance totals object");
  }
  assertExactKeys(value, TOTALS_KEYS);
  expect(isWholeNonNegInt(value.owedAmount)).toBe(true);
  expect(isWholeNonNegInt(value.paidAmount)).toBe(true);
  expect(isWholeNonNegInt(value.outstandingAmount)).toBe(true);
  expect(isWholeNonNegInt(value.overpaidAmount)).toBe(true);
  expect((value.owedAmount as number) - (value.paidAmount as number)).toBe(
    (value.outstandingAmount as number) - (value.overpaidAmount as number),
  );
}

function assertPayoutBalancesReportResponse(
  value: unknown,
): asserts value is PayoutBalancesReportResponse {
  expect(isRecord(value)).toBe(true);
  if (!isRecord(value)) {
    throw new Error("Expected PayoutBalancesReportResponse object");
  }

  assertExactKeys(value, ["period", "totals", "byBranch", "byDoctor"]);

  expect(isRecord(value.period)).toBe(true);
  if (!isRecord(value.period)) {
    throw new Error("Expected period object");
  }
  assertExactKeys(value.period, ["fromDate", "toDate", "scope", "branchId"]);
  expect(typeof value.period.fromDate).toBe("string");
  expect(typeof value.period.toDate).toBe("string");
  if (value.period.scope === "branch") {
    expect(
      isWholeNonNegInt(value.period.branchId) && value.period.branchId > 0,
    ).toBe(true);
  } else {
    expect(value.period.scope).toBe("all");
    expect(value.period.branchId).toBeNull();
  }

  assertBalanceTotals(value.totals);

  expect(Array.isArray(value.byBranch)).toBe(true);
  for (const row of value.byBranch as unknown[]) {
    expect(isRecord(row)).toBe(true);
    if (!isRecord(row)) {
      throw new Error("Expected branch row object");
    }
    assertExactKeys(row, [...TOTALS_KEYS, "branchId", "branchCode", "branchName"]);
    expect(isWholeNonNegInt(row.branchId) && row.branchId > 0).toBe(true);
    expect(typeof row.branchCode).toBe("string");
    expect(typeof row.branchName).toBe("string");
    assertBalanceTotals({
      owedAmount: row.owedAmount,
      paidAmount: row.paidAmount,
      outstandingAmount: row.outstandingAmount,
      overpaidAmount: row.overpaidAmount,
    });
  }

  expect(Array.isArray(value.byDoctor)).toBe(true);
  for (const row of value.byDoctor as unknown[]) {
    expect(isRecord(row)).toBe(true);
    if (!isRecord(row)) {
      throw new Error("Expected doctor row object");
    }
    assertExactKeys(row, [
      ...TOTALS_KEYS,
      "branchId",
      "branchCode",
      "doctorId",
      "doctorName",
      "doctorActive",
      "openDateCount",
      "oldestOpenDate",
      "dates",
    ]);
    expect(isWholeNonNegInt(row.branchId) && row.branchId > 0).toBe(true);
    expect(typeof row.branchCode).toBe("string");
    expect(isWholeNonNegInt(row.doctorId) && row.doctorId > 0).toBe(true);
    expect(typeof row.doctorName).toBe("string");
    expect(typeof row.doctorActive).toBe("boolean");
    expect(isWholeNonNegInt(row.openDateCount)).toBe(true);
    expect(
      row.oldestOpenDate === null || typeof row.oldestOpenDate === "string",
    ).toBe(true);
    assertBalanceTotals({
      owedAmount: row.owedAmount,
      paidAmount: row.paidAmount,
      outstandingAmount: row.outstandingAmount,
      overpaidAmount: row.overpaidAmount,
    });

    expect(Array.isArray(row.dates)).toBe(true);
    const dates = row.dates as unknown[];
    const positiveDates: string[] = [];
    for (let i = 0; i < dates.length; i += 1) {
      const dateRow = dates[i];
      expect(isRecord(dateRow)).toBe(true);
      if (!isRecord(dateRow)) {
        throw new Error("Expected date row object");
      }
      assertExactKeys(dateRow, [
        "date",
        "owedAmount",
        "paidAmount",
        "balanceAmount",
      ]);
      expect(typeof dateRow.date).toBe("string");
      expect(isWholeNonNegInt(dateRow.owedAmount)).toBe(true);
      expect(isWholeNonNegInt(dateRow.paidAmount)).toBe(true);
      expect(isWholeInt(dateRow.balanceAmount)).toBe(true);
      expect(dateRow.balanceAmount).not.toBe(0);
      expect(
        (dateRow.owedAmount as number) - (dateRow.paidAmount as number),
      ).toBe(dateRow.balanceAmount);
      if (i > 0) {
        const prev = dates[i - 1] as PayoutBalancesReportDateRow;
        expect((dateRow.date as string) > prev.date).toBe(true);
      }
      if ((dateRow.balanceAmount as number) > 0) {
        positiveDates.push(dateRow.date as string);
      }
    }

    expect(row.openDateCount).toBe(positiveDates.length);
    expect(row.oldestOpenDate).toBe(positiveDates[0] ?? null);
  }
}

function sumTotals(
  rows: readonly PayoutBalanceAmountTotals[],
): PayoutBalanceAmountTotals {
  return rows.reduce<PayoutBalanceAmountTotals>(
    (acc, row) => ({
      owedAmount: acc.owedAmount + row.owedAmount,
      paidAmount: acc.paidAmount + row.paidAmount,
      outstandingAmount: acc.outstandingAmount + row.outstandingAmount,
      overpaidAmount: acc.overpaidAmount + row.overpaidAmount,
    }),
    {
      owedAmount: 0,
      paidAmount: 0,
      outstandingAmount: 0,
      overpaidAmount: 0,
    },
  );
}

describe("client PayoutBalancesReportResponse contract against shared fixture", () => {
  it("validates shared/payout-balances-fixture.json against client types and mathematical identities", () => {
    const fixturePath = path.resolve(
      import.meta.dirname,
      "../../../shared/payout-balances-fixture.json",
    );
    const parsed = JSON.parse(
      fs.readFileSync(fixturePath, "utf8"),
    ) as PayoutBalancesReportFixtureFile;

    expect(parsed.version).toBe(1);
    assertPayoutBalancesReportResponse(parsed.branchReport);
    assertPayoutBalancesReportResponse(parsed.allBranchesReport);

    const typedBranch: PayoutBalancesReportResponse = parsed.branchReport;
    const typedAll: PayoutBalancesReportResponse = parsed.allBranchesReport;

    expect(typedBranch.period.scope).toBe("branch");
    expect(typedBranch.byBranch).toHaveLength(1);
    expect(typedAll.period.scope).toBe("all");
    expect(typedAll.byBranch.length).toBeGreaterThan(1);

    for (const report of [typedBranch, typedAll]) {
      const expectedTotals: PayoutBalanceAmountTotals = {
        owedAmount: report.totals.owedAmount,
        paidAmount: report.totals.paidAmount,
        outstandingAmount: report.totals.outstandingAmount,
        overpaidAmount: report.totals.overpaidAmount,
      };
      expect(
        sumTotals(report.byBranch as PayoutBalancesReportBranchRow[]),
      ).toEqual(expectedTotals);
      expect(
        sumTotals(report.byDoctor as PayoutBalancesReportDoctorRow[]),
      ).toEqual(expectedTotals);
    }
  });
});

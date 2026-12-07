import { describe, expect, it } from "vitest";
import type { ZodError } from "zod";
import {
  createPayoutBalancesReportQuerySchema,
  createRevenueReportQuerySchema,
  MAX_REVENUE_REPORT_DAYS,
  type PayoutBalancesReportPeriodDto,
  type RevenueReportPeriodDto,
} from "./reports.js";

function flattenErrors(error: ZodError<unknown>): {
  formErrors: string[];
  fieldErrors: Record<string, string[] | undefined>;
} {
  return error.flatten() as {
    formErrors: string[];
    fieldErrors: Record<string, string[] | undefined>;
  };
}

// Compile-time assertions: inconsistent RevenueReportPeriodDto combinations must not compile.
const validBranchPeriod: RevenueReportPeriodDto = {
  fromDate: "2026-12-01",
  toDate: "2026-12-01",
  scope: "branch",
  branchId: 1,
};
const validAllPeriod: RevenueReportPeriodDto = {
  fromDate: "2026-12-01",
  toDate: "2026-12-01",
  scope: "all",
  branchId: null,
};

// @ts-expect-error scope "branch" cannot have branchId: null
const invalidBranchPeriod: RevenueReportPeriodDto = {
  fromDate: "2026-12-01",
  toDate: "2026-12-01",
  scope: "branch",
  branchId: null,
};

// @ts-expect-error scope "all" cannot have a numeric branchId
const invalidAllPeriod: RevenueReportPeriodDto = {
  fromDate: "2026-12-01",
  toDate: "2026-12-01",
  scope: "all",
  branchId: 1,
};

void validBranchPeriod;
void validAllPeriod;
void invalidBranchPeriod;
void invalidAllPeriod;

// Compile-time assertions: inconsistent PayoutBalancesReportPeriodDto combinations must not compile.
const validPayoutBranchPeriod: PayoutBalancesReportPeriodDto = {
  fromDate: "2026-12-01",
  toDate: "2026-12-01",
  scope: "branch",
  branchId: 1,
};
const validPayoutAllPeriod: PayoutBalancesReportPeriodDto = {
  fromDate: "2026-12-01",
  toDate: "2026-12-01",
  scope: "all",
  branchId: null,
};

// @ts-expect-error scope "branch" cannot have branchId: null
const invalidPayoutBranchPeriod: PayoutBalancesReportPeriodDto = {
  fromDate: "2026-12-01",
  toDate: "2026-12-01",
  scope: "branch",
  branchId: null,
};

// @ts-expect-error scope "all" cannot have a numeric branchId
const invalidPayoutAllPeriod: PayoutBalancesReportPeriodDto = {
  fromDate: "2026-12-01",
  toDate: "2026-12-01",
  scope: "all",
  branchId: 1,
};

void validPayoutBranchPeriod;
void validPayoutAllPeriod;
void invalidPayoutBranchPeriod;
void invalidPayoutAllPeriod;

describe("createRevenueReportQuerySchema", () => {
  const todayCairo = "2026-12-07";
  const schema = createRevenueReportQuerySchema(todayCairo);

  it("parses valid branchId and scope=all queries", () => {
    expect(
      schema.parse({
        branchId: "2",
        fromDate: "2026-12-01",
        toDate: "2026-12-07",
      }),
    ).toEqual({
      scope: "branch",
      branchId: 2,
      fromDate: "2026-12-01",
      toDate: "2026-12-07",
    });

    expect(
      schema.parse({
        scope: "all",
        fromDate: "2026-12-01",
        toDate: "2026-12-07",
      }),
    ).toEqual({
      scope: "all",
      branchId: null,
      fromDate: "2026-12-01",
      toDate: "2026-12-07",
    });
  });

  it("accepts exactly 366 inclusive days (including leap year) and rejects 367 days", () => {
    const exact366 = schema.safeParse({
      scope: "all",
      fromDate: "2024-01-01",
      toDate: "2024-12-31",
    });
    expect(exact366.success).toBe(true);

    const over366 = schema.safeParse({
      scope: "all",
      fromDate: "2025-12-06",
      toDate: "2026-12-07",
    });
    expect(over366.success).toBe(false);
    if (!over366.success) {
      expect(flattenErrors(over366.error).fieldErrors.toDate).toEqual([
        `Date range cannot exceed ${MAX_REVENUE_REPORT_DAYS} days`,
      ]);
    }
  });

  it('rejects scope="branch" and any other scope value on path "scope" without echoing input', () => {
    for (const badScope of ["branch", "ALL", "some_bad_scope_token"]) {
      const parsed = schema.safeParse({
        scope: badScope,
        fromDate: "2026-12-01",
        toDate: "2026-12-07",
      });
      expect(parsed.success).toBe(false);
      if (!parsed.success) {
        const flat = flattenErrors(parsed.error);
        const serialized = JSON.stringify(flat);
        expect(flat.fieldErrors.scope).toEqual([
          'scope must be "all"',
        ]);
        expect(serialized).not.toContain(badScope);
      }
    }
  });

  it("rejects both branchId and scope, neither, duplicates, unknown keys, invalid dates, and future dates", () => {
    const both = schema.safeParse({
      branchId: "1",
      scope: "all",
      fromDate: "2026-12-01",
      toDate: "2026-12-07",
    });
    expect(both.success).toBe(false);
    if (!both.success) {
      const flat = flattenErrors(both.error);
      expect(flat.fieldErrors.branchId).toBeDefined();
      expect(flat.fieldErrors.scope).toBeDefined();
    }

    const neither = schema.safeParse({
      fromDate: "2026-12-01",
      toDate: "2026-12-07",
    });
    expect(neither.success).toBe(false);
    if (!neither.success) {
      const flat = flattenErrors(neither.error);
      expect(flat.fieldErrors.branchId).toBeDefined();
      expect(flat.fieldErrors.scope).toBeDefined();
    }

    const duplicates = schema.safeParse({
      branchId: ["1", "2"],
      fromDate: ["2026-12-01", "2026-12-02"],
      toDate: "2026-12-07",
    });
    expect(duplicates.success).toBe(false);
    if (!duplicates.success) {
      const flat = flattenErrors(duplicates.error);
      expect(flat.fieldErrors.branchId).toEqual([
        "Duplicate query parameter is not allowed",
      ]);
      expect(flat.fieldErrors.fromDate).toEqual([
        "Duplicate query parameter is not allowed",
      ]);
    }

    const unknownKey = schema.safeParse({
      scope: "all",
      fromDate: "2026-12-01",
      toDate: "2026-12-07",
      secretExtraParam: "leakCheck",
    });
    expect(unknownKey.success).toBe(false);
    if (!unknownKey.success) {
      const flat = flattenErrors(unknownKey.error);
      expect(flat.formErrors).toEqual(["Unknown query parameters are not allowed"]);
      expect(JSON.stringify(flat)).not.toContain("secretExtraParam");
      expect(JSON.stringify(flat)).not.toContain("leakCheck");
    }

    const impossibleDate = schema.safeParse({
      scope: "all",
      fromDate: "2026-02-29",
      toDate: "2026-12-07",
    });
    expect(impossibleDate.success).toBe(false);
    if (!impossibleDate.success) {
      expect(flattenErrors(impossibleDate.error).fieldErrors.fromDate).toEqual([
        "Date must be a valid calendar date",
      ]);
    }

    const inverted = schema.safeParse({
      scope: "all",
      fromDate: "2026-12-06",
      toDate: "2026-12-05",
    });
    expect(inverted.success).toBe(false);
    if (!inverted.success) {
      expect(flattenErrors(inverted.error).fieldErrors.fromDate).toEqual([
        "fromDate cannot be after toDate",
      ]);
    }
  });

  it("collects all simultaneous failures in one response without echoing values", () => {
    const multiFail = schema.safeParse({
      branchId: "badBranchToken",
      scope: "branch",
      fromDate: "2099-01-05",
      toDate: "2099-01-01",
      unknownSecretKey: "hiddenValue",
    });
    expect(multiFail.success).toBe(false);
    if (!multiFail.success) {
      const flat = flattenErrors(multiFail.error);
      expect(flat.formErrors).toEqual(["Unknown query parameters are not allowed"]);
      expect(flat.fieldErrors.branchId?.length).toBeGreaterThanOrEqual(2);
      expect(flat.fieldErrors.scope?.length).toBeGreaterThanOrEqual(2);
      expect(flat.fieldErrors.fromDate).toEqual([
        "Date cannot be in the future",
        "fromDate cannot be after toDate",
      ]);
      expect(flat.fieldErrors.toDate).toEqual(["Date cannot be in the future"]);

      const rawJson = JSON.stringify(flat);
      expect(rawJson).not.toContain("badBranchToken");
      expect(rawJson).not.toContain("2099-01-05");
      expect(rawJson).not.toContain("unknownSecretKey");
      expect(rawJson).not.toContain("hiddenValue");
    }
  });

  it("shares the exact query schema rules for createPayoutBalancesReportQuerySchema", () => {
    const payoutSchema = createPayoutBalancesReportQuerySchema(todayCairo);
    expect(
      payoutSchema.parse({
        branchId: "3",
        fromDate: "2026-12-01",
        toDate: "2026-12-07",
      }),
    ).toEqual({
      scope: "branch",
      branchId: 3,
      fromDate: "2026-12-01",
      toDate: "2026-12-07",
    });

    const bad = payoutSchema.safeParse({
      scope: "branch",
      fromDate: "2026-12-01",
      toDate: "2026-12-07",
    });
    expect(bad.success).toBe(false);
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import type { RevenueReportDayRow } from "../api/types";
import { getCairoTodayDate } from "./cairoDate";
import {
  DEFAULT_PAYOUT_BALANCES_REPORT_PRESET,
  DEFAULT_REVENUE_REPORT_PRESET,
  EGYPT_WEEK_START_DAY,
  PAYOUT_BALANCES_REPORT_PRESETS,
  REVENUE_REPORT_PRESETS,
  addCalendarDays,
  buildRevenueChartModel,
  computeAverageBillEgp,
  computeIntegerYAxisTicks,
  computePresetDateRange,
  countInclusiveReportDays,
  dayOfWeekFromIsoDate,
  formatReportDate,
  formatReportHeadingText,
  formatReportMonth,
  formatRevenueShare,
  isFirstThreeDaysOfMonth,
  validateCustomReportRange,
} from "./revenueReport";

function makeDayRows(
  startDate: string,
  count: number,
  amountFn: (index: number, date: string) => number = () => 0,
): RevenueReportDayRow[] {
  const rows: RevenueReportDayRow[] = [];
  for (let i = 0; i < count; i += 1) {
    const date = addCalendarDays(startDate, i);
    const total = amountFn(i, date);
    const clinic = Math.trunc(total / 2);
    const doctor = total - clinic;
    rows.push({
      date,
      billCount: total > 0 ? 1 : 0,
      totalAmount: total,
      clinicAmount: clinic,
      platformAmount: 0,
      doctorAmount: doctor,
    });
  }
  return rows;
}

describe("revenueReport helpers", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("formats dates as 'D Mon YYYY' across all 12 months and leap days without using Intl or Date locale APIs", () => {
    const intlSpy = vi.spyOn(Intl, "DateTimeFormat");
    const toLocaleDateSpy = vi.spyOn(Date.prototype, "toLocaleDateString");
    const toLocaleStringSpy = vi.spyOn(Date.prototype, "toLocaleString");

    const expectedMonths = [
      ["2026-01-01", "1 Jan 2026"],
      ["2026-02-09", "9 Feb 2026"],
      ["2026-03-15", "15 Mar 2026"],
      ["2026-04-30", "30 Apr 2026"],
      ["2026-05-05", "5 May 2026"],
      ["2026-06-18", "18 Jun 2026"],
      ["2026-07-04", "4 Jul 2026"],
      ["2026-08-22", "22 Aug 2026"],
      ["2026-09-11", "11 Sep 2026"],
      ["2026-10-31", "31 Oct 2026"],
      ["2026-11-02", "2 Nov 2026"],
      ["2026-12-07", "7 Dec 2026"],
    ] as const;

    for (const [iso, expected] of expectedMonths) {
      expect(formatReportDate(iso)).toBe(expected);
    }

    expect(formatReportDate("2024-02-29")).toBe("29 Feb 2024");
    expect(formatReportMonth("2026-12")).toBe("Dec 2026");
    expect(formatReportMonth("2024-02")).toBe("Feb 2024");

    expect(intlSpy).not.toHaveBeenCalled();
    expect(toLocaleDateSpy).not.toHaveBeenCalled();
    expect(toLocaleStringSpy).not.toHaveBeenCalled();
  });

  it("computes all presets in Africa/Cairo including Saturday week start, month/year boundaries, leap day, and Cairo midnight", () => {
    expect(EGYPT_WEEK_START_DAY).toBe(6);

    // 2026-12-07 is a Monday (day 1) -> week started Saturday 2026-12-05
    expect(dayOfWeekFromIsoDate("2026-12-05")).toBe(6);
    expect(dayOfWeekFromIsoDate("2026-12-06")).toBe(0);
    expect(dayOfWeekFromIsoDate("2026-12-07")).toBe(1);

    expect(computePresetDateRange("today", "2026-12-07")).toEqual({
      fromDate: "2026-12-07",
      toDate: "2026-12-07",
    });
    expect(computePresetDateRange("yesterday", "2026-12-07")).toEqual({
      fromDate: "2026-12-06",
      toDate: "2026-12-06",
    });
    expect(computePresetDateRange("this_week", "2026-12-07")).toEqual({
      fromDate: "2026-12-05",
      toDate: "2026-12-07",
    });
    expect(computePresetDateRange("this_week", "2026-12-05")).toEqual({
      fromDate: "2026-12-05",
      toDate: "2026-12-05",
    });
    expect(computePresetDateRange("this_week", "2026-12-11")).toEqual({
      fromDate: "2026-12-05",
      toDate: "2026-12-11",
    });
    expect(computePresetDateRange("last_7_days", "2026-12-07")).toEqual({
      fromDate: "2026-12-01",
      toDate: "2026-12-07",
    });
    expect(computePresetDateRange("this_month", "2026-12-07")).toEqual({
      fromDate: "2026-12-01",
      toDate: "2026-12-07",
    });
    // Single day on the 1st
    expect(computePresetDateRange("this_month", "2026-12-01")).toEqual({
      fromDate: "2026-12-01",
      toDate: "2026-12-01",
    });
    expect(computePresetDateRange("last_month", "2026-12-07")).toEqual({
      fromDate: "2026-11-01",
      toDate: "2026-11-30",
    });

    // Year boundary: Jan 1, 2026
    expect(computePresetDateRange("yesterday", "2026-01-01")).toEqual({
      fromDate: "2025-12-31",
      toDate: "2025-12-31",
    });
    expect(computePresetDateRange("this_week", "2026-01-01")).toEqual({
      fromDate: "2025-12-27",
      toDate: "2026-01-01",
    });
    expect(computePresetDateRange("last_7_days", "2026-01-03")).toEqual({
      fromDate: "2025-12-28",
      toDate: "2026-01-03",
    });
    expect(computePresetDateRange("last_month", "2026-01-15")).toEqual({
      fromDate: "2025-12-01",
      toDate: "2025-12-31",
    });

    // Leap year February
    expect(computePresetDateRange("last_month", "2024-03-05")).toEqual({
      fromDate: "2024-02-01",
      toDate: "2024-02-29",
    });
    expect(computePresetDateRange("last_month", "2025-03-05")).toEqual({
      fromDate: "2025-02-01",
      toDate: "2025-02-28",
    });
    expect(computePresetDateRange("this_month", "2024-02-29")).toEqual({
      fromDate: "2024-02-01",
      toDate: "2024-02-29",
    });

    // Cairo midnight boundary (winter UTC+2: 21:59:59Z -> Dec 6, 22:00:00Z -> Dec 7)
    const beforeCairoMidnight = getCairoTodayDate(
      new Date("2026-12-06T21:59:59Z"),
    );
    const atCairoMidnight = getCairoTodayDate(
      new Date("2026-12-06T22:00:00Z"),
    );
    expect(beforeCairoMidnight).toBe("2026-12-06");
    expect(atCairoMidnight).toBe("2026-12-07");
    expect(computePresetDateRange("this_month", beforeCairoMidnight)).toEqual({
      fromDate: "2026-12-01",
      toDate: "2026-12-06",
    });
    expect(computePresetDateRange("this_month", atCairoMidnight)).toEqual({
      fromDate: "2026-12-01",
      toDate: "2026-12-07",
    });

    // First-3-days helper
    expect(isFirstThreeDaysOfMonth("2026-12-01")).toBe(true);
    expect(isFirstThreeDaysOfMonth("2026-12-03")).toBe(true);
    expect(isFirstThreeDaysOfMonth("2026-12-04")).toBe(false);
  });

  it("computes 'last_31_days' across month, year, and leap-day boundaries and defines per-screen preset lists and defaults", () => {
    expect(REVENUE_REPORT_PRESETS).toEqual([
      "today",
      "yesterday",
      "this_week",
      "last_7_days",
      "this_month",
      "last_month",
      "custom",
    ]);
    expect(REVENUE_REPORT_PRESETS).not.toContain("last_31_days");
    expect(DEFAULT_REVENUE_REPORT_PRESET).toBe("this_month");

    expect(PAYOUT_BALANCES_REPORT_PRESETS).toEqual([
      "today",
      "yesterday",
      "this_week",
      "last_7_days",
      "last_31_days",
      "this_month",
      "last_month",
      "custom",
    ]);
    expect(DEFAULT_PAYOUT_BALANCES_REPORT_PRESET).toBe("last_31_days");

    // Month boundary (Dec 7 -> Nov 7..Dec 7, 31 days)
    const decRange = computePresetDateRange("last_31_days", "2026-12-07");
    expect(decRange).toEqual({
      fromDate: "2026-11-07",
      toDate: "2026-12-07",
    });
    expect(countInclusiveReportDays(decRange.fromDate, decRange.toDate)).toBe(31);

    // Year boundary (Jan 15 -> Dec 16 prev year..Jan 15)
    const janRange = computePresetDateRange("last_31_days", "2026-01-15");
    expect(janRange).toEqual({
      fromDate: "2025-12-16",
      toDate: "2026-01-15",
    });
    expect(countInclusiveReportDays(janRange.fromDate, janRange.toDate)).toBe(31);

    // Leap day (2024-02-29 and 2024-03-10 vs non-leap 2025-03-10)
    const leapDayRange = computePresetDateRange("last_31_days", "2024-02-29");
    expect(leapDayRange).toEqual({
      fromDate: "2024-01-30",
      toDate: "2024-02-29",
    });
    expect(
      countInclusiveReportDays(leapDayRange.fromDate, leapDayRange.toDate),
    ).toBe(31);

    const leapMarRange = computePresetDateRange("last_31_days", "2024-03-10");
    expect(leapMarRange).toEqual({
      fromDate: "2024-02-09",
      toDate: "2024-03-10",
    });
    expect(
      countInclusiveReportDays(leapMarRange.fromDate, leapMarRange.toDate),
    ).toBe(31);

    const nonLeapMarRange = computePresetDateRange("last_31_days", "2025-03-10");
    expect(nonLeapMarRange).toEqual({
      fromDate: "2025-02-08",
      toDate: "2025-03-10",
    });
    expect(
      countInclusiveReportDays(
        nonLeapMarRange.fromDate,
        nonLeapMarRange.toDate,
      ),
    ).toBe(31);
  });

  it("validates custom ranges up to 366 inclusive days without future dates", () => {
    expect(
      validateCustomReportRange("2024-01-01", "2024-12-31", "2026-12-07"),
    ).toBeNull(); // 366 days in leap year
    expect(
      validateCustomReportRange("2024-01-01", "2025-01-01", "2026-12-07"),
    ).toBe("rangeTooLong"); // 367 days
    expect(
      validateCustomReportRange("2026-12-08", "2026-12-09", "2026-12-07"),
    ).toBe("dateInFuture");
    expect(
      validateCustomReportRange("2026-12-07", "2026-12-01", "2026-12-07"),
    ).toBe("rangeOrderInvalid");
    expect(
      validateCustomReportRange("2025-02-29", "2025-03-01", "2026-12-07"),
    ).toBe("invalidDate");
  });

  it("computes half-up whole-pound average bill and 1-decimal share percentages with integer maths", () => {
    expect(computeAverageBillEgp(0, 0)).toBeNull();
    expect(computeAverageBillEgp(5, 2)).toBe(3); // 2.5 -> 3
    expect(computeAverageBillEgp(4, 2)).toBe(2);
    expect(computeAverageBillEgp(100, 3)).toBe(33);
    expect(computeAverageBillEgp(200, 3)).toBe(67);

    expect(formatRevenueShare(0, 0)).toBe("—");
    expect(formatRevenueShare(100, 300)).toBe("33.3%");
    expect(formatRevenueShare(200, 300)).toBe("66.7%");
    expect(formatRevenueShare(5, 10000)).toBe("0.1%"); // 0.05% rounds half-up
    expect(formatRevenueShare(4, 10000)).toBe("0.0%"); // 0.04% rounds down
    expect(formatRevenueShare(1500, 1500)).toBe("100.0%");
  });

  it("formats report headings with single-day, range, and strict '(month to date)' rules", () => {
    expect(
      formatReportHeadingText({
        period: {
          fromDate: "2026-12-01",
          toDate: "2026-12-07",
          scope: "all",
          branchId: null,
        },
        scopeName: "All branches",
        loadedPreset: "this_month",
        todayCairo: "2026-12-07",
      }),
    ).toBe("Revenue, All branches, 1 Dec 2026 to 7 Dec 2026 (month to date)");

    // Single day on the 1st under this_month
    expect(
      formatReportHeadingText({
        period: {
          fromDate: "2026-12-01",
          toDate: "2026-12-01",
          scope: "branch",
          branchId: 1,
        },
        scopeName: "الفرع الرئيسي",
        loadedPreset: "this_month",
        todayCairo: "2026-12-01",
      }),
    ).toBe("Revenue, الفرع الرئيسي, 1 Dec 2026 (month to date)");

    // Custom matching the exact same dates does NOT get "(month to date)"
    expect(
      formatReportHeadingText({
        period: {
          fromDate: "2026-12-01",
          toDate: "2026-12-07",
          scope: "all",
          branchId: null,
        },
        scopeName: "All branches",
        loadedPreset: "custom",
        todayCairo: "2026-12-07",
      }),
    ).toBe("Revenue, All branches, 1 Dec 2026 to 7 Dec 2026");

    // Last month never gets "(month to date)"
    expect(
      formatReportHeadingText({
        period: {
          fromDate: "2026-11-01",
          toDate: "2026-11-30",
          scope: "all",
          branchId: null,
        },
        scopeName: "All branches",
        loadedPreset: "last_month",
        todayCairo: "2026-12-07",
      }),
    ).toBe("Revenue, All branches, 1 Nov 2026 to 30 Nov 2026");

    // Payout balances heading prefix
    expect(
      formatReportHeadingText({
        titlePrefix: "Payout balances",
        period: {
          fromDate: "2026-11-07",
          toDate: "2026-12-07",
          scope: "all",
          branchId: null,
        },
        scopeName: "All branches",
        loadedPreset: "last_31_days",
        todayCairo: "2026-12-07",
      }),
    ).toBe("Payout balances, All branches, 7 Nov 2026 to 7 Dec 2026");

    expect(
      formatReportHeadingText({
        titlePrefix: "Payout balances",
        period: {
          fromDate: "2026-12-01",
          toDate: "2026-12-07",
          scope: "branch",
          branchId: 1,
        },
        scopeName: "Downtown",
        loadedPreset: "this_month",
        todayCairo: "2026-12-07",
      }),
    ).toBe("Payout balances, Downtown, 1 Dec 2026 to 7 Dec 2026 (month to date)");
  });

  it("builds daily vs monthly chart models, rounded integer ticks, thinned X labels, and earliest ties", () => {
    // 1 day
    const single = buildRevenueChartModel(
      makeDayRows("2026-12-01", 1, () => 0),
      0,
    );
    expect(single.grouping).toBe("day");
    expect(single.yTicks).toEqual([0, 1, 2]);
    expect(single.highestDay).toBeNull();
    expect(single.highestBucketIndex).toBe(-1);
    expect(Array.from(single.xAxisLabels.entries())).toEqual([[0, "1 Dec"]]);

    // 31 days -> still daily, with tie picking earliest day
    const thirtyOne = buildRevenueChartModel(
      makeDayRows("2026-12-01", 31, (idx) => (idx === 4 || idx === 19 ? 1500 : 200)),
      1500 * 2 + 29 * 200,
    );
    expect(thirtyOne.grouping).toBe("day");
    expect(thirtyOne.buckets).toHaveLength(31);
    expect(thirtyOne.highestDay).toEqual({
      label: "5 Dec 2026",
      amount: 1500,
    });
    expect(thirtyOne.highestBucketIndex).toBe(4);
    expect(thirtyOne.yTicks).toEqual([0, 500, 1000, 1500]);
    expect(Array.from(thirtyOne.xAxisLabels.entries())).toEqual([
      [0, "1 Dec"],
      [4, "5"],
      [9, "10"],
      [14, "15"],
      [19, "20"],
      [24, "25"],
      [30, "31"],
    ]);

    // 32 days crossing month boundary -> monthly grouping, still reports highestDay from daily data
    const thirtyTwoRows = makeDayRows("2026-11-15", 32, (idx) =>
      idx === 10 ? 900 : idx === 20 ? 700 : 100,
    );
    const thirtyTwoTotal = thirtyTwoRows.reduce((s, r) => s + r.totalAmount, 0);
    const thirtyTwo = buildRevenueChartModel(thirtyTwoRows, thirtyTwoTotal);
    expect(thirtyTwo.grouping).toBe("month");
    expect(thirtyTwo.buckets.map((b) => b.label)).toEqual([
      "Nov 2026",
      "Dec 2026",
    ]);
    expect(thirtyTwo.highestDay).toEqual({
      label: "25 Nov 2026",
      amount: 900,
    });
    expect(thirtyTwo.highestMonth).toEqual({
      label: "Nov 2026",
      amount: 900 + 15 * 100,
    });

    // 366 days -> monthly across 12 months in leap year
    const leapYearRows = makeDayRows("2024-01-01", 366, (idx) =>
      idx === 59 ? 5000 : 100,
    );
    const leapTotal = leapYearRows.reduce((s, r) => s + r.totalAmount, 0);
    const leapModel = buildRevenueChartModel(leapYearRows, leapTotal);
    expect(leapModel.grouping).toBe("month");
    expect(leapModel.buckets).toHaveLength(12);
    expect(leapModel.highestDay).toEqual({
      label: "29 Feb 2024",
      amount: 5000,
    });
    expect(leapModel.highestMonth?.label).toBe("Feb 2024");
    expect(computeIntegerYAxisTicks(1)).toEqual([0, 1, 2]);
    expect(computeIntegerYAxisTicks(2300)).toEqual([
      0, 500, 1000, 1500, 2000, 2500,
    ]);
  });
});

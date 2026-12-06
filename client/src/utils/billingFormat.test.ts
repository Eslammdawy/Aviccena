import { describe, expect, it, vi } from "vitest";
import {
  countInclusiveCalendarDays,
  formatBasisPointsPercent,
  formatCairoTimestamp,
  formatCairoTimestampForDate,
  formatEgp,
} from "./billingFormat";

describe("billingFormat helpers", () => {
  it("formats whole EGP integers with Western digits, comma grouping, and no decimals", () => {
    expect(formatEgp(0)).toBe("0 EGP");
    expect(formatEgp(999)).toBe("999 EGP");
    expect(formatEgp(1000)).toBe("1,000 EGP");
    expect(formatEgp(1250)).toBe("1,250 EGP");
    expect(formatEgp(1250000)).toBe("1,250,000 EGP");
  });

  it("formats basis points into clean percentages without trailing zeros", () => {
    expect(formatBasisPointsPercent(0)).toBe("0%");
    expect(formatBasisPointsPercent(5)).toBe("0.05%");
    expect(formatBasisPointsPercent(3000)).toBe("30%");
    expect(formatBasisPointsPercent(3333)).toBe("33.33%");
    expect(formatBasisPointsPercent(3350)).toBe("33.5%");
    expect(formatBasisPointsPercent(5000)).toBe("50%");
    expect(formatBasisPointsPercent(10000)).toBe("100%");
  });

  it("reads Cairo time and date directly from +02:00 and +03:00 ISO strings without browser timezone conversion", () => {
    const getHoursSpy = vi
      .spyOn(Date.prototype, "getHours")
      .mockReturnValue(2);
    const getTimezoneOffsetSpy = vi
      .spyOn(Date.prototype, "getTimezoneOffset")
      .mockReturnValue(480); // UTC-8 (America/Los_Angeles)

    try {
      // Winter offset (+02:00)
      expect(formatCairoTimestamp("2026-12-06T23:45:12+02:00")).toBe("23:45");
      expect(
        formatCairoTimestamp("2026-12-06T23:45:12+02:00", { includeDate: true }),
      ).toBe("2026-12-06 23:45");

      // Summer DST offset (+03:00)
      expect(formatCairoTimestamp("2026-07-15T00:09:59+03:00")).toBe("00:09");
      expect(
        formatCairoTimestamp("2026-07-15T00:09:59+03:00", { includeDate: true }),
      ).toBe("2026-07-15 00:09");

      expect(getHoursSpy).not.toHaveBeenCalled();
      expect(getTimezoneOffsetSpy).not.toHaveBeenCalled();
    } finally {
      getHoursSpy.mockRestore();
      getTimezoneOffsetSpy.mockRestore();
    }
  });

  it("formats Cairo timestamps relative to referenceDate without browser timezone conversion", () => {
    const getHoursSpy = vi
      .spyOn(Date.prototype, "getHours")
      .mockReturnValue(2);
    const getTimezoneOffsetSpy = vi
      .spyOn(Date.prototype, "getTimezoneOffset")
      .mockReturnValue(480); // UTC-8 (America/Los_Angeles)

    try {
      // Same Cairo date -> HH:MM only (+02:00 and +03:00)
      expect(
        formatCairoTimestampForDate("2026-12-06T23:45:12+02:00", "2026-12-06"),
      ).toBe("23:45");
      expect(
        formatCairoTimestampForDate("2026-07-15T00:09:59+03:00", "2026-07-15"),
      ).toBe("00:09");

      // Different/later Cairo date -> YYYY-MM-DD HH:MM (+02:00 and +03:00)
      expect(
        formatCairoTimestampForDate("2026-12-07T01:15:00+02:00", "2026-12-06"),
      ).toBe("2026-12-07 01:15");
      expect(
        formatCairoTimestampForDate("2026-07-16T09:30:00+03:00", "2026-07-15"),
      ).toBe("2026-07-16 09:30");

      expect(getHoursSpy).not.toHaveBeenCalled();
      expect(getTimezoneOffsetSpy).not.toHaveBeenCalled();
    } finally {
      getHoursSpy.mockRestore();
      getTimezoneOffsetSpy.mockRestore();
    }
  });

  it("computes inclusive calendar days accurately across months and DST boundaries", () => {
    expect(countInclusiveCalendarDays("2026-12-06", "2026-12-06")).toBe(1);
    expect(countInclusiveCalendarDays("2026-04-20", "2026-05-20")).toBe(31);
    expect(countInclusiveCalendarDays("2026-04-20", "2026-05-21")).toBe(32);
    expect(countInclusiveCalendarDays("2026-10-01", "2026-10-31")).toBe(31);
  });
});

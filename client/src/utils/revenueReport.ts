import type {
  RevenueAmountBreakdown,
  RevenueReportDayRow,
  RevenueReportPeriod,
} from "../api/types";

/**
 * Egypt's working week starts on Saturday (0 = Sunday .. 6 = Saturday).
 */
export const EGYPT_WEEK_START_DAY = 6;

export const MAX_REVENUE_REPORT_DAYS = 366;
export const DAILY_CHART_MAX_DAYS = 31;
export const DOCTOR_TABLE_INITIAL_LIMIT = 10;

export const ENGLISH_SHORT_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

export type ReportPreset =
  | "today"
  | "yesterday"
  | "this_week"
  | "last_7_days"
  | "last_31_days"
  | "this_month"
  | "last_month"
  | "custom";

export type RevenueReportPreset = Exclude<ReportPreset, "last_31_days">;
export type PayoutBalancesReportPreset = ReportPreset;

export const REVENUE_REPORT_PRESETS: readonly RevenueReportPreset[] = [
  "today",
  "yesterday",
  "this_week",
  "last_7_days",
  "this_month",
  "last_month",
  "custom",
];

export const PAYOUT_BALANCES_REPORT_PRESETS: readonly PayoutBalancesReportPreset[] = [
  "today",
  "yesterday",
  "this_week",
  "last_7_days",
  "last_31_days",
  "this_month",
  "last_month",
  "custom",
];

export const DEFAULT_REVENUE_REPORT_PRESET: Exclude<
  RevenueReportPreset,
  "custom"
> = "this_month";
export const DEFAULT_PAYOUT_BALANCES_REPORT_PRESET: Exclude<
  PayoutBalancesReportPreset,
  "custom"
> = "last_31_days";

export type CustomRangeValidationCode =
  | "invalidDate"
  | "rangeOrderInvalid"
  | "dateInFuture"
  | "rangeTooLong";

export interface IsoDateParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

const ISO_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const YEAR_MONTH_REGEX = /^(\d{4})-(\d{2})$/;

const DAYS_IN_COMMON_MONTH = [
  31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31,
] as const;

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function daysInCalendarMonth(year: number, month: number): number {
  if (!Number.isSafeInteger(year) || !Number.isSafeInteger(month)) {
    return 0;
  }
  if (month < 1 || month > 12) {
    return 0;
  }
  if (month === 2 && isLeapYear(year)) {
    return 29;
  }
  return DAYS_IN_COMMON_MONTH[month - 1] ?? 0;
}

export function parseIsoDateParts(isoDate: string): IsoDateParts | null {
  const match = ISO_DATE_REGEX.exec(isoDate);
  if (!match) {
    return null;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const maxDay = daysInCalendarMonth(year, month);
  if (maxDay === 0 || day < 1 || day > maxDay) {
    return null;
  }
  return { year, month, day };
}

export function isValidCalendarIsoDate(isoDate: string): boolean {
  return parseIsoDateParts(isoDate) !== null;
}

export function formatIsoDateParts(
  year: number,
  month: number,
  day: number,
): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * Pure integer civil-to-epoch-day conversion (1970-01-01 = 0).
 * Uses no `Date` objects or locale/time-zone APIs.
 */
function daysFromCivil(year: number, month: number, day: number): number {
  const yr = year - (month <= 2 ? 1 : 0);
  const era = Math.floor(yr / 400);
  const yoe = yr - era * 400;
  const doy = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const doe =
    yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

/**
 * Pure integer epoch-day-to-civil conversion (0 = 1970-01-01).
 */
function civilFromDays(epochDay: number): IsoDateParts {
  const z = epochDay + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor(
    (doe -
      Math.floor(doe / 1460) +
      Math.floor(doe / 36524) -
      Math.floor(doe / 146096)) /
      365,
  );
  const y = yoe + era * 400;
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp + (mp < 10 ? 3 : -9);
  const year = y + (month <= 2 ? 1 : 0);
  return { year, month, day };
}

/**
 * Returns day of week (0 = Sunday .. 6 = Saturday) using pure integer maths.
 */
export function dayOfWeekFromIsoDate(isoDate: string): number {
  const parts = parseIsoDateParts(isoDate);
  if (!parts) {
    throw new Error(`Invalid ISO date: "${isoDate}"`);
  }
  const epochDays = daysFromCivil(parts.year, parts.month, parts.day);
  // 1970-01-01 was Thursday (4)
  return (((epochDays + 4) % 7) + 7) % 7;
}

/**
 * Adds `deltaDays` calendar days to a canonical `YYYY-MM-DD` date using
 * pure integer calendar maths.
 */
export function addCalendarDays(isoDate: string, deltaDays: number): string {
  const parts = parseIsoDateParts(isoDate);
  if (!parts) {
    throw new Error(`Invalid ISO date: "${isoDate}"`);
  }
  const shifted = civilFromDays(
    daysFromCivil(parts.year, parts.month, parts.day) + Math.trunc(deltaDays),
  );
  return formatIsoDateParts(shifted.year, shifted.month, shifted.day);
}

/**
 * Inclusive calendar day count between two valid `YYYY-MM-DD` dates using pure
 * integer arithmetic.
 */
export function countInclusiveReportDays(
  fromDate: string,
  toDate: string,
): number {
  const fromParts = parseIsoDateParts(fromDate);
  const toParts = parseIsoDateParts(toDate);
  if (!fromParts || !toParts) {
    return Number.NaN;
  }
  return (
    daysFromCivil(toParts.year, toParts.month, toParts.day) -
    daysFromCivil(fromParts.year, fromParts.month, fromParts.day) +
    1
  );
}

/**
 * Formats a canonical `YYYY-MM-DD` date as `"D Mon YYYY"` (e.g. `"1 Dec 2026"`),
 * using the fixed English short month list and zero `Date`/`Intl`/`toLocale*` APIs.
 */
export function formatReportDate(isoDate: string): string {
  const parts = parseIsoDateParts(isoDate);
  if (!parts) {
    return isoDate;
  }
  const monthName = ENGLISH_SHORT_MONTHS[parts.month - 1] ?? "";
  return `${parts.day} ${monthName} ${parts.year}`;
}

/**
 * Formats a `YYYY-MM` month string as `"Mon YYYY"` (e.g. `"Dec 2026"`),
 * using the fixed English short month list and zero `Date`/`Intl`/`toLocale*` APIs.
 */
export function formatReportMonth(yearMonth: string): string {
  const match = YEAR_MONTH_REGEX.exec(yearMonth);
  if (!match) {
    return yearMonth;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) {
    return yearMonth;
  }
  const monthName = ENGLISH_SHORT_MONTHS[month - 1] ?? "";
  return `${monthName} ${year}`;
}

/**
 * Computes `{ fromDate, toDate }` for any built-in period preset relative to
 * `todayCairo` (`YYYY-MM-DD` in `Africa/Cairo`).
 */
export function computePresetDateRange(
  preset: Exclude<ReportPreset, "custom">,
  todayCairo: string,
): { readonly fromDate: string; readonly toDate: string } {
  const parts = parseIsoDateParts(todayCairo);
  if (!parts) {
    throw new Error(`Invalid Cairo date: "${todayCairo}"`);
  }

  switch (preset) {
    case "today":
      return { fromDate: todayCairo, toDate: todayCairo };

    case "yesterday": {
      const yesterday = addCalendarDays(todayCairo, -1);
      return { fromDate: yesterday, toDate: yesterday };
    }

    case "this_week": {
      const dow = dayOfWeekFromIsoDate(todayCairo);
      const daysSinceWeekStart = (dow - EGYPT_WEEK_START_DAY + 7) % 7;
      return {
        fromDate: addCalendarDays(todayCairo, -daysSinceWeekStart),
        toDate: todayCairo,
      };
    }

    case "last_7_days":
      return {
        fromDate: addCalendarDays(todayCairo, -6),
        toDate: todayCairo,
      };

    case "last_31_days":
      return {
        fromDate: addCalendarDays(todayCairo, -30),
        toDate: todayCairo,
      };

    case "this_month":
      return {
        fromDate: formatIsoDateParts(parts.year, parts.month, 1),
        toDate: todayCairo,
      };

    case "last_month": {
      const prevYear = parts.month === 1 ? parts.year - 1 : parts.year;
      const prevMonth = parts.month === 1 ? 12 : parts.month - 1;
      const lastDay = daysInCalendarMonth(prevYear, prevMonth);
      return {
        fromDate: formatIsoDateParts(prevYear, prevMonth, 1),
        toDate: formatIsoDateParts(prevYear, prevMonth, lastDay),
      };
    }
  }
}

export function isCurrentMonthToDate(
  fromDate: string,
  toDate: string,
  todayCairo: string,
): boolean {
  const parts = parseIsoDateParts(todayCairo);
  if (!parts) {
    return false;
  }
  const monthStart = formatIsoDateParts(parts.year, parts.month, 1);
  return fromDate === monthStart && toDate === todayCairo;
}

export function isFirstThreeDaysOfMonth(todayCairo: string): boolean {
  const parts = parseIsoDateParts(todayCairo);
  if (!parts) {
    return false;
  }
  return parts.day >= 1 && parts.day <= 3;
}

export function rangeIncludesToday(
  fromDate: string,
  toDate: string,
  todayCairo: string,
): boolean {
  return fromDate <= todayCairo && toDate >= todayCairo;
}

export function validateCustomReportRange(
  fromDate: string,
  toDate: string,
  todayCairo: string,
): CustomRangeValidationCode | null {
  if (!isValidCalendarIsoDate(fromDate) || !isValidCalendarIsoDate(toDate)) {
    return "invalidDate";
  }
  if (fromDate > toDate) {
    return "rangeOrderInvalid";
  }
  if (fromDate > todayCairo || toDate > todayCairo) {
    return "dateInFuture";
  }
  if (countInclusiveReportDays(fromDate, toDate) > MAX_REVENUE_REPORT_DAYS) {
    return "rangeTooLong";
  }
  return null;
}

export interface FormatReportHeadingInput {
  readonly period: RevenueReportPeriod;
  readonly scopeName: string;
  readonly loadedPreset: ReportPreset;
  readonly todayCairo: string;
  readonly titlePrefix?: string;
}

export function formatReportHeadingText({
  period,
  scopeName,
  loadedPreset,
  todayCairo,
  titlePrefix = "Revenue",
}: FormatReportHeadingInput): string {
  const datePart =
    period.fromDate === period.toDate
      ? formatReportDate(period.fromDate)
      : `${formatReportDate(period.fromDate)} to ${formatReportDate(period.toDate)}`;

  const showMonthToDateSuffix =
    loadedPreset === "this_month" &&
    isCurrentMonthToDate(period.fromDate, period.toDate, todayCairo);

  return showMonthToDateSuffix
    ? `${titlePrefix}, ${scopeName}, ${datePart} (month to date)`
    : `${titlePrefix}, ${scopeName}, ${datePart}`;
}

/**
 * Whole-pound average bill using integer division rounded half-up.
 * Returns `null` when `billCount <= 0`.
 */
export function computeAverageBillEgp(
  totalAmount: number,
  billCount: number,
): number | null {
  if (!Number.isSafeInteger(billCount) || billCount <= 0) {
    return null;
  }
  const safeTotal = Number.isSafeInteger(totalAmount) ? totalAmount : 0;
  if (safeTotal <= 0) {
    return 0;
  }
  const totalBig = BigInt(safeTotal);
  const countBig = BigInt(billCount);
  return Number((totalBig * 2n + countBig) / (countBig * 2n));
}

/**
 * Formats `rowTotal / periodTotal` as a percentage with one decimal place using
 * pure integer arithmetic rounded half-up. Returns `"—"` when `periodTotal <= 0`.
 */
export function formatRevenueShare(
  rowTotal: number,
  periodTotal: number,
): string {
  if (!Number.isSafeInteger(periodTotal) || periodTotal <= 0) {
    return "—";
  }
  const safeRow =
    Number.isSafeInteger(rowTotal) && rowTotal > 0 ? rowTotal : 0;
  const tenths = Number(
    (BigInt(safeRow) * 2000n + BigInt(periodTotal)) /
      (BigInt(periodTotal) * 2n),
  );
  const whole = Math.trunc(tenths / 10);
  const decimal = tenths % 10;
  return `${whole}.${decimal}%`;
}

export type RevenueChartGrouping = "day" | "month";

export interface RevenueChartBucket extends RevenueAmountBreakdown {
  readonly key: string;
  readonly label: string;
}

export interface RevenueChartHighestPoint {
  readonly label: string;
  readonly amount: number;
}

export interface RevenueChartModel {
  readonly grouping: RevenueChartGrouping;
  readonly buckets: readonly RevenueChartBucket[];
  readonly highestDay: RevenueChartHighestPoint | null;
  readonly highestMonth: RevenueChartHighestPoint | null;
  readonly highestBucketIndex: number;
  readonly maxBucketAmount: number;
  readonly yTicks: readonly number[];
  readonly xAxisLabels: ReadonlyMap<number, string>;
}

/**
 * Computes rounded integer Y-axis scale ticks starting at `0`, always
 * containing at least 3 ticks and ending at or above `maxAmount`.
 */
export function computeIntegerYAxisTicks(maxAmount: number): readonly number[] {
  const safeMax =
    Number.isSafeInteger(maxAmount) && maxAmount > 0 ? maxAmount : 0;
  if (safeMax === 0) {
    return [0, 1, 2];
  }

  let power = 1;
  let chosenStep = 1;
  let chosenIntervals = 2;

  outer: while (true) {
    for (const mult of [1, 2, 5]) {
      const step = mult * power;
      const intervals = Math.trunc((safeMax + step - 1) / step);
      if (intervals <= 5) {
        chosenStep = step;
        chosenIntervals = Math.max(2, intervals);
        break outer;
      }
    }
    power *= 10;
  }

  const ticks: number[] = [];
  for (let i = 0; i <= chosenIntervals; i += 1) {
    ticks.push(i * chosenStep);
  }
  return ticks;
}

function buildXAxisLabels(
  grouping: RevenueChartGrouping,
  buckets: readonly RevenueChartBucket[],
): ReadonlyMap<number, string> {
  const labels = new Map<number, string>();
  const len = buckets.length;
  if (len === 0) {
    return labels;
  }

  if (grouping === "day") {
    const indices: number[] = [0];
    for (let i = 4; i < len - 1; i += 5) {
      if (len - 1 - i >= 2) {
        indices.push(i);
      }
    }
    if (len > 1) {
      indices.push(len - 1);
    }

    let prevMonth: number | null = null;
    for (const idx of indices) {
      const bucket = buckets[idx];
      if (!bucket) {
        continue;
      }
      const parts = parseIsoDateParts(bucket.key);
      if (!parts) {
        labels.set(idx, bucket.label);
        continue;
      }
      const shortMonth = ENGLISH_SHORT_MONTHS[parts.month - 1] ?? "";
      if (prevMonth === null || parts.month !== prevMonth) {
        labels.set(idx, `${parts.day} ${shortMonth}`);
      } else {
        labels.set(idx, String(parts.day));
      }
      prevMonth = parts.month;
    }

    return labels;
  }

  let prevYear: number | null = null;
  for (let idx = 0; idx < len; idx += 1) {
    const bucket = buckets[idx];
    if (!bucket) {
      continue;
    }
    const match = YEAR_MONTH_REGEX.exec(bucket.key);
    if (!match) {
      labels.set(idx, bucket.label);
      continue;
    }
    const year = Number(match[1]);
    const month = Number(match[2]);
    const shortMonth = ENGLISH_SHORT_MONTHS[month - 1] ?? "";
    if (len <= 6 || prevYear === null || year !== prevYear) {
      labels.set(idx, `${shortMonth} ${year}`);
    } else {
      labels.set(idx, shortMonth);
    }
    prevYear = year;
  }

  return labels;
}

export function buildRevenueChartModel(
  byDay: readonly RevenueReportDayRow[],
  periodTotal: number,
): RevenueChartModel {
  const grouping: RevenueChartGrouping =
    byDay.length <= DAILY_CHART_MAX_DAYS ? "day" : "month";

  let highestDayRow: RevenueReportDayRow | null = null;
  for (const row of byDay) {
    if (
      row.totalAmount > 0 &&
      (highestDayRow === null || row.totalAmount > highestDayRow.totalAmount)
    ) {
      highestDayRow = row;
    }
  }

  const highestDay: RevenueChartHighestPoint | null =
    periodTotal > 0 && highestDayRow !== null
      ? {
          label: formatReportDate(highestDayRow.date),
          amount: highestDayRow.totalAmount,
        }
      : null;

  let buckets: RevenueChartBucket[];
  if (grouping === "day") {
    buckets = byDay.map((row) => ({
      key: row.date,
      label: formatReportDate(row.date),
      billCount: row.billCount,
      totalAmount: row.totalAmount,
      clinicAmount: row.clinicAmount,
      platformAmount: row.platformAmount,
      doctorAmount: row.doctorAmount,
    }));
  } else {
    const monthBuckets: Array<{
      key: string;
      billCount: number;
      totalAmount: number;
      clinicAmount: number;
      platformAmount: number;
      doctorAmount: number;
    }> = [];
    const byMonthIndex = new Map<string, number>();

    for (const row of byDay) {
      const monthKey = row.date.slice(0, 7);
      const existingIdx = byMonthIndex.get(monthKey);
      if (existingIdx === undefined) {
        byMonthIndex.set(monthKey, monthBuckets.length);
        monthBuckets.push({
          key: monthKey,
          billCount: row.billCount,
          totalAmount: row.totalAmount,
          clinicAmount: row.clinicAmount,
          platformAmount: row.platformAmount,
          doctorAmount: row.doctorAmount,
        });
      } else {
        const target = monthBuckets[existingIdx]!;
        target.billCount += row.billCount;
        target.totalAmount += row.totalAmount;
        target.clinicAmount += row.clinicAmount;
        target.platformAmount += row.platformAmount;
        target.doctorAmount += row.doctorAmount;
      }
    }

    buckets = monthBuckets.map((bucket) => ({
      ...bucket,
      label: formatReportMonth(bucket.key),
    }));
  }

  let highestBucketIndex = -1;
  let maxBucketAmount = 0;
  for (let i = 0; i < buckets.length; i += 1) {
    const bucket = buckets[i]!;
    if (bucket.totalAmount > maxBucketAmount) {
      maxBucketAmount = bucket.totalAmount;
      highestBucketIndex = i;
    }
  }
  if (periodTotal <= 0 || maxBucketAmount <= 0) {
    highestBucketIndex = -1;
  }

  const highestMonth: RevenueChartHighestPoint | null =
    grouping === "month" &&
    periodTotal > 0 &&
    highestBucketIndex >= 0 &&
    buckets[highestBucketIndex]
      ? {
          label: buckets[highestBucketIndex]!.label,
          amount: buckets[highestBucketIndex]!.totalAmount,
        }
      : null;

  const yTicks = computeIntegerYAxisTicks(maxBucketAmount);
  const xAxisLabels = buildXAxisLabels(grouping, buckets);

  return {
    grouping,
    buckets,
    highestDay,
    highestMonth,
    highestBucketIndex,
    maxBucketAmount,
    yTicks,
    xAxisLabels,
  };
}

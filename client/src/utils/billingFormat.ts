export const MAX_BILLING_RANGE_DAYS = 31;

const MS_PER_CALENDAR_DAY = 86_400_000;
const ISO_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const CAIRO_ISO_TIMESTAMP_REGEX =
  /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}):\d{2}[+-]\d{2}:\d{2}$/;

const egpNumberFormatter = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 0,
});

/**
 * Formats a whole-pound EGP integer with Western digits and comma grouping
 * (e.g. `0` -> `"0 EGP"`, `1250` -> `"1,250 EGP"`).
 */
export function formatEgp(amount: number): string {
  const wholeAmount = Number.isFinite(amount) ? Math.trunc(amount) : 0;
  return `${egpNumberFormatter.format(wholeAmount)} EGP`;
}

/**
 * Formats integer basis points (`0..10000`) as a percentage string using integer
 * division and remainder only (no floating-point arithmetic), stripping trailing
 * decimal zeros (e.g. `3000` -> `"30%"`, `3333` -> `"33.33%"`, `5` -> `"0.05%"`).
 */
export function formatBasisPointsPercent(bp: number): string {
  const safeBp = Number.isFinite(bp) ? Math.trunc(bp) : 0;
  const sign = safeBp < 0 ? "-" : "";
  const absBp = Math.abs(safeBp);
  const whole = Math.trunc(absBp / 100);
  const frac = absBp % 100;

  if (frac === 0) {
    return `${sign}${whole}%`;
  }

  const fracStr = String(frac).padStart(2, "0").replace(/0+$/, "");
  return `${sign}${whole}.${fracStr}%`;
}

/**
 * Reads `YYYY-MM-DD` and 24-hour `HH:MM` directly from an `Africa/Cairo` ISO 8601
 * timestamp string without converting through the browser's local time zone.
 */
export function formatCairoTimestamp(
  isoTimestamp: string,
  options: { includeDate?: boolean } = {},
): string {
  const match = CAIRO_ISO_TIMESTAMP_REGEX.exec(isoTimestamp);
  if (!match) {
    return isoTimestamp;
  }

  const date = match[1] ?? "";
  const time = match[2] ?? "";
  return options.includeDate ? `${date} ${time}` : time;
}

/**
 * Formats a Cairo ISO 8601 timestamp relative to `referenceDate` (`YYYY-MM-DD`):
 * returns `HH:MM` when its Cairo calendar date matches `referenceDate`, or
 * `YYYY-MM-DD HH:MM` when recorded/reversed on a different Cairo date.
 * Never converts through the browser's local time zone.
 */
export function formatCairoTimestampForDate(
  isoTimestamp: string,
  referenceDate: string,
): string {
  const match = CAIRO_ISO_TIMESTAMP_REGEX.exec(isoTimestamp);
  if (!match) {
    return isoTimestamp;
  }

  const date = match[1] ?? "";
  const time = match[2] ?? "";
  return date === referenceDate ? time : `${date} ${time}`;
}

function parseCalendarDateUtcMs(dateStr: string): number {
  const match = ISO_DATE_REGEX.exec(dateStr);
  if (!match) {
    return Number.NaN;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  return Date.UTC(year, month - 1, day);
}

/**
 * Computes the inclusive number of calendar days between two canonical `YYYY-MM-DD`
 * strings using UTC midnight arithmetic so DST transitions never skew day counts.
 */
export function countInclusiveCalendarDays(
  fromDate: string,
  toDate: string,
): number {
  const fromMs = parseCalendarDateUtcMs(fromDate);
  const toMs = parseCalendarDateUtcMs(toDate);
  return Math.round((toMs - fromMs) / MS_PER_CALENDAR_DAY) + 1;
}

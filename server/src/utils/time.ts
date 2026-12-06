const CAIRO_TIME_ZONE = "Africa/Cairo";

const cairoDateTimeFormatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: CAIRO_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

const ISO_WITH_OFFSET_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d):([0-5]\d)([+-])([01]\d|2[0-3]):([0-5]\d)$/;

interface CairoParts {
  year: string;
  month: string;
  day: string;
  hour: string;
  minute: string;
  second: string;
}

function getCairoParts(date: Date): CairoParts {
  const parts = cairoDateTimeFormatter.formatToParts(date);
  const lookup = new Map<string, string>();
  for (const part of parts) {
    if (part.type !== "literal") {
      lookup.set(part.type, part.value);
    }
  }

  const year = lookup.get("year");
  const month = lookup.get("month");
  const day = lookup.get("day");
  const hour = lookup.get("hour");
  const minute = lookup.get("minute");
  const second = lookup.get("second");

  if (!year || !month || !day || !hour || !minute || !second) {
    throw new Error("Failed to format Africa/Cairo timestamp parts");
  }

  return { year, month, day, hour, minute, second };
}

export interface CairoInstant {
  readonly isoTimestamp: string;
  readonly date: string;
  readonly year: number;
}

/**
 * Formats a Date as `YYYY-MM-DD` in `Africa/Cairo`.
 */
export function formatCairoDate(date: Date = new Date()): string {
  const { year, month, day } = getCairoParts(date);
  return `${year}-${month}-${day}`;
}

/**
 * Shifts a canonical `YYYY-MM-DD` calendar date by `deltaDays` using pure UTC
 * calendar arithmetic so DST transitions never skew day counts.
 */
export function shiftCairoDateByDays(
  cairoDate: string,
  deltaDays: number,
): string {
  if (!Number.isSafeInteger(deltaDays)) {
    throw new Error("deltaDays must be a safe integer");
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(cairoDate);
  if (!match) {
    throw new Error(`Invalid Cairo date: "${cairoDate}"`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const inputCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    inputCheck.getUTCFullYear() !== year ||
    inputCheck.getUTCMonth() !== month - 1 ||
    inputCheck.getUTCDate() !== day
  ) {
    throw new Error(`Invalid calendar date: "${cairoDate}"`);
  }

  const shifted = new Date(Date.UTC(year, month - 1, day + deltaDays));
  const outYear = String(shifted.getUTCFullYear()).padStart(4, "0");
  const outMonth = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const outDay = String(shifted.getUTCDate()).padStart(2, "0");
  return `${outYear}-${outMonth}-${outDay}`;
}

/**
 * Formats a Date as ISO 8601 (`YYYY-MM-DDTHH:mm:ss±HH:MM`) in `Africa/Cairo`
 * using the IANA time zone offset dynamically (handles winter/summer DST).
 */
export function formatCairoIsoTimestamp(date: Date = new Date()): string {
  const { year, month, day, hour, minute, second } = getCairoParts(date);

  const cairoAsUtcMs = Date.UTC(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour),
    Number(minute),
    Number(second),
  );
  const utcSecondsMs = Math.floor(date.getTime() / 1000) * 1000;
  const offsetMinutes = Math.round((cairoAsUtcMs - utcSecondsMs) / 60_000);

  const sign = offsetMinutes >= 0 ? "+" : "-";
  const absMinutes = Math.abs(offsetMinutes);
  const offsetH = String(Math.floor(absMinutes / 60)).padStart(2, "0");
  const offsetM = String(absMinutes % 60).padStart(2, "0");

  return `${year}-${month}-${day}T${hour}:${minute}:${second}${sign}${offsetH}:${offsetM}`;
}

/**
 * Computes the Africa/Cairo ISO 8601 timestamp, calendar date, and year
 * from a single Date instant.
 */
export function getCairoInstant(date: Date = new Date()): CairoInstant {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    throw new Error("Invalid Date provided to getCairoInstant");
  }

  const isoTimestamp = formatCairoIsoTimestamp(date);
  const dateStr = isoTimestamp.slice(0, 10);
  const year = Number(isoTimestamp.slice(0, 4));

  return {
    isoTimestamp,
    date: dateStr,
    year,
  };
}

/**
 * Parses a strict ISO 8601 timestamp with explicit numeric offset (`YYYY-MM-DDTHH:mm:ss±HH:MM`)
 * into UTC epoch milliseconds, rejecting invalid calendar dates such as `2026-02-30`.
 */
export function parseIsoTimestampInstantMs(timestamp: string): number {
  const match = ISO_WITH_OFFSET_REGEX.exec(timestamp);
  if (!match) {
    throw new Error(`Invalid ISO 8601 timestamp with offset: "${timestamp}"`);
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const offsetSign = match[7] === "-" ? -1 : 1;
  const offsetHours = Number(match[8]);
  const offsetMinutes = Number(match[9]);

  const localAsUtcMs = Date.UTC(year, month - 1, day, hour, minute, second);
  const checkDate = new Date(localAsUtcMs);
  if (
    checkDate.getUTCFullYear() !== year ||
    checkDate.getUTCMonth() !== month - 1 ||
    checkDate.getUTCDate() !== day
  ) {
    throw new Error(`Invalid calendar date in timestamp: "${timestamp}"`);
  }

  const totalOffsetMs = offsetSign * (offsetHours * 60 + offsetMinutes) * 60_000;
  return localAsUtcMs - totalOffsetMs;
}

/**
 * Compares two ISO 8601 timestamps with offsets by exact instant (`-1`, `0`, or `1`).
 */
export function compareIsoTimestampsByInstant(a: string, b: string): number {
  const msA = parseIsoTimestampInstantMs(a);
  const msB = parseIsoTimestampInstantMs(b);
  if (msA < msB) {
    return -1;
  }
  if (msA > msB) {
    return 1;
  }
  return 0;
}

/**
 * Computes the maximum allowed reservation date (one calendar year ahead of `todayCairoDate`),
 * clamping the day to the last day of the target month (e.g. `2028-02-29` -> `2029-02-28`).
 */
export function computeMaxReservationDate(todayCairoDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(todayCairoDate);
  if (!match) {
    throw new Error(`Invalid Cairo date: "${todayCairoDate}"`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const nextYear = year + 1;
  const daysInMonthNextYear = new Date(Date.UTC(nextYear, month, 0)).getUTCDate();
  const clampedDay = Math.min(day, daysInMonthNextYear);
  return `${String(nextYear).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(clampedDay).padStart(2, "0")}`;
}

export type ReservationDateTimeLimitResult = "ok" | "past" | "too_far_ahead";

/**
 * Validates reservation `bookingDate` (`YYYY-MM-DD`) and `bookingTime` (`HH:MM`)
 * against `nowDate` in `Africa/Cairo` wall-clock time using `pastGraceMinutes` (0..240)
 * and a 1-calendar-year forward limit.
 */
export function checkReservationDateTimeLimits(
  bookingDate: string,
  bookingTime: string,
  nowDate: Date,
  pastGraceMinutes: number,
): ReservationDateTimeLimitResult {
  if (
    !Number.isSafeInteger(pastGraceMinutes) ||
    pastGraceMinutes < 0 ||
    pastGraceMinutes > 240
  ) {
    throw new Error("pastGraceMinutes must be an integer between 0 and 240");
  }

  const instant = getCairoInstant(nowDate);
  const today = instant.date;

  if (bookingDate < today) {
    return "past";
  }

  if (bookingDate === today) {
    const currentHour = Number(instant.isoTimestamp.slice(11, 13));
    const currentMinute = Number(instant.isoTimestamp.slice(14, 16));
    const cutoffMinutes = Math.max(
      0,
      currentHour * 60 + currentMinute - pastGraceMinutes,
    );
    const bookingHour = Number(bookingTime.slice(0, 2));
    const bookingMinute = Number(bookingTime.slice(3, 5));
    const bookingMinutes = bookingHour * 60 + bookingMinute;

    if (bookingMinutes < cutoffMinutes) {
      return "past";
    }
  }

  const maxDate = computeMaxReservationDate(today);
  if (bookingDate > maxDate) {
    return "too_far_ahead";
  }

  return "ok";
}

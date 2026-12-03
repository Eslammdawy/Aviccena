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

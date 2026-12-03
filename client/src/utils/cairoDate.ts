const CAIRO_TIME_ZONE = "Africa/Cairo";
const ISO_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;

const cairoDateFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: CAIRO_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/**
 * Formats a `Date` as canonical `YYYY-MM-DD` in `Africa/Cairo`.
 */
export function getCairoTodayDate(now: Date = new Date()): string {
  const parts = cairoDateFormatter.formatToParts(now);
  let year = "";
  let month = "";
  let day = "";

  for (const part of parts) {
    if (part.type === "year") {
      year = part.value;
    } else if (part.type === "month") {
      month = part.value;
    } else if (part.type === "day") {
      day = part.value;
    }
  }

  if (!year || !month || !day) {
    throw new Error("Failed to format Africa/Cairo calendar date");
  }

  return `${year}-${month}-${day}`;
}

/**
 * Validates that a string is a canonical `YYYY-MM-DD` real calendar date.
 */
export function isValidIsoDate(value: string): boolean {
  const match = ISO_DATE_REGEX.exec(value);
  if (!match) {
    return false;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }

  const utcDate = new Date(Date.UTC(year, month - 1, day));
  return (
    utcDate.getUTCFullYear() === year &&
    utcDate.getUTCMonth() === month - 1 &&
    utcDate.getUTCDate() === day
  );
}

/**
 * Adds `deltaDays` calendar days to a canonical `YYYY-MM-DD` date.
 */
export function addDaysToIsoDate(isoDate: string, deltaDays: number): string {
  const match = ISO_DATE_REGEX.exec(isoDate);
  if (!match) {
    return getCairoTodayDate();
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const shifted = new Date(Date.UTC(year, month - 1, day + deltaDays));

  const outYear = String(shifted.getUTCFullYear()).padStart(4, "0");
  const outMonth = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const outDay = String(shifted.getUTCDate()).padStart(2, "0");
  return `${outYear}-${outMonth}-${outDay}`;
}

/**
 * Computes the maximum allowed reservation date (one calendar year ahead of `todayCairoDate`),
 * clamping the day to the last day of the target month (e.g. `2028-02-29` -> `2029-02-28`).
 */
export function computeMaxReservationDate(todayCairoDate: string): string {
  const match = ISO_DATE_REGEX.exec(todayCairoDate);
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

/**
 * Returns `true` when `date` is more than one calendar year ahead of `todayCairo`.
 */
export function isIsoDateMoreThanOneYearAhead(
  date: string,
  todayCairo: string,
): boolean {
  if (!isValidIsoDate(date) || !isValidIsoDate(todayCairo)) {
    return false;
  }
  return date > computeMaxReservationDate(todayCairo);
}

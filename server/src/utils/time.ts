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

/**
 * Formats a Date as `YYYY-MM-DD HH:mm:ss` in `Africa/Cairo` local time.
 */
export function formatCairoLocalDateTime(date: Date = new Date()): string {
  const { year, month, day, hour, minute, second } = getCairoParts(date);
  return `${year}-${month}-${day} ${hour}:${minute}:${second}`;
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

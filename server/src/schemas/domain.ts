import { z } from "zod";
import { parseIsoTimestampInstantMs } from "../utils/time.js";

const CAIRO_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_24H_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/;
const CAIRO_ISO_TIMESTAMP_REGEX =
  /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d:[0-5]\d\+0[23]:00$/;

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

/**
 * Canonical `YYYY-MM-DD` date validated against the real calendar (rejects e.g. `2026-02-30` and non-leap `2026-02-29`).
 */
export const cairoDateSchema = z
  .string()
  .regex(CAIRO_DATE_REGEX, "Date must be in YYYY-MM-DD format")
  .refine((value) => {
    const match = CAIRO_DATE_REGEX.exec(value);
    if (!match) {
      return false;
    }
    return isValidCalendarDate(Number(match[1]), Number(match[2]), Number(match[3]));
  }, "Date must be a valid calendar date");

/**
 * Canonical 24-hour `HH:MM` time (`00:00`–`23:59`, rejects e.g. `9:00`, `24:00`, `12:60`).
 */
export const time24hSchema = z
  .string()
  .regex(TIME_24H_REGEX, "Time must be in 24-hour HH:MM format (00:00-23:59)");

/**
 * Canonical `Africa/Cairo` ISO 8601 timestamp (`YYYY-MM-DDTHH:mm:ss+02:00` or `+03:00`).
 */
export const cairoIsoTimestampSchema = z
  .string()
  .regex(
    CAIRO_ISO_TIMESTAMP_REGEX,
    "Timestamp must be Africa/Cairo ISO 8601 with +02:00 or +03:00 offset",
  )
  .refine((value) => {
    try {
      parseIsoTimestampInstantMs(value);
      return true;
    } catch {
      return false;
    }
  }, "Timestamp must contain a valid calendar date and time");

/**
 * Nullable `reservations.room`: either `null` or a non-blank string.
 */
export const nullableRoomSchema = z
  .string()
  .refine((value) => value.trim().length > 0, "Room cannot be blank")
  .nullable();

export const userRoleSchema = z.enum(["receptionist", "manager"]);
export const reservationStatusSchema = z.enum([
  "booked",
  "completed",
  "cancelled",
  "no_show",
]);
export const patientSourceSchema = z.enum(["doctor_referral", "clinic", "vezeeta"]);
export const paymentMethodSchema = z.enum([
  "cash",
  "card",
  "insurance",
  "bank_transfer",
]);
export const counterEntitySchema = z.enum(["reservation", "transaction"]);

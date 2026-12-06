import type { UserRole } from "../auth/sessions.js";
import {
  MAX_RECEPTIONIST_HISTORY_DAYS,
  MIN_RECEPTIONIST_HISTORY_DAYS,
} from "../config/env.js";
import { AppError } from "../middleware/errorHandler.js";
import { shiftCairoDateByDays } from "./time.js";

export interface DateWindowDto {
  readonly earliestDate: string | null;
  readonly latestDate: string;
}

export function assertValidReceptionistHistoryDays(days: number): number {
  if (
    !Number.isSafeInteger(days) ||
    days < MIN_RECEPTIONIST_HISTORY_DAYS ||
    days > MAX_RECEPTIONIST_HISTORY_DAYS
  ) {
    throw new Error(
      `receptionistHistoryDays must be an integer between ${MIN_RECEPTIONIST_HISTORY_DAYS} and ${MAX_RECEPTIONIST_HISTORY_DAYS}`,
    );
  }
  return days;
}

export function computeDateWindow(
  role: UserRole,
  todayCairo: string,
  receptionistHistoryDays: number,
): DateWindowDto {
  assertValidReceptionistHistoryDays(receptionistHistoryDays);
  return {
    earliestDate:
      role === "receptionist"
        ? shiftCairoDateByDays(todayCairo, -receptionistHistoryDays)
        : null,
    latestDate: todayCairo,
  };
}

export function isFutureCairoDate(date: string, todayCairo: string): boolean {
  return date > todayCairo;
}

export function isDateOutsideWindow(
  date: string,
  dateWindow: DateWindowDto,
): boolean {
  return dateWindow.earliestDate !== null && date < dateWindow.earliestDate;
}

export function createFutureDateValidationError(
  fields: readonly string[],
): AppError {
  const fieldErrors: Record<string, string[]> = {};
  for (const field of fields) {
    fieldErrors[field] = ["Date cannot be in the future"];
  }
  return new AppError(400, "VALIDATION_ERROR", "Request validation failed", {
    formErrors: [],
    fieldErrors,
  });
}

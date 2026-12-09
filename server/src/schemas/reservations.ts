import { z } from "zod";
import { countCodePoints } from "./auth.js";
import {
  branchIdNumberSchema,
  branchIdParamSchema,
  cairoDateSchema,
  positiveIntParamSchema,
  reservationStatusSchema,
  time24hSchema,
} from "./domain.js";
import {
  CONTROL_CHAR_REGEX,
  hasUnpairedSurrogate,
  LINE_SEPARATOR_REGEX,
  normalizeText,
  validateTextHygiene,
} from "./textHygiene.js";

export const MIN_PATIENT_NAME_CODE_POINTS = 2;
export const MAX_PATIENT_NAME_CODE_POINTS = 100;
export const MIN_ROOM_CODE_POINTS = 1;
export const MAX_ROOM_CODE_POINTS = 50;
export const MAX_PHONE_RAW_LENGTH = 40;

const PHONE_STRIP_INVISIBLE_REGEX =
  /[\u061C\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/g;

const HAS_ARABIC_OR_LATIN_LETTER_REGEX =
  /(?=\p{L})(?:\p{Script=Latin}|\p{Script=Arabic})/u;
const ALLOWED_PATIENT_NAME_REGEX =
  /^(?:(?=\p{L})(?:\p{Script=Latin}|\p{Script=Arabic})\p{M}*|\u0640|[ .'\u2019-])+$/u;
const ALLOWED_ROOM_REGEX =
  /^(?:(?=\p{L})(?:\p{Script=Latin}|\p{Script=Arabic})\p{M}*|\u0640|[0-9 \-\/.#()])+$/u;
const INVALID_TATWEEL_REGEX =
  /\u0640\u0640|(?:^|[^\p{L}\p{M}])\u0640|\u0640(?:$|[^\p{L}])/u;

const ALLOWED_PHONE_RAW_CHAR_REGEX = /^[0-9+\-.()\p{Zs}]+$/u;
const PHONE_SEPARATORS_REGEX = /[\p{Zs}\-.()]+/gu;
const EGYPTIAN_MOBILE_REGEX = /^01[0125][0-9]{8}$/;
const EGYPTIAN_LANDLINE_REGEX = /^0[2-9][0-9]{7,8}$/;
const INTERNATIONAL_E164_REGEX = /^\+[1-9][0-9]{7,14}$/;
const ALL_SAME_DIGIT_REGEX = /^([0-9])\1+$/;

/**
 * Converts Arabic-Indic (`\u0660-\u0669`) and Extended Arabic-Indic (`\u06F0-\u06F9`)
 * digits to ASCII `0-9`, leaving all other characters unchanged.
 */
function normalizeArabicDigits(value: string): string {
  let result = "";
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0x0660 && code <= 0x0669) {
      result += String.fromCharCode(0x30 + (code - 0x0660));
    } else if (code >= 0x06f0 && code <= 0x06f9) {
      result += String.fromCharCode(0x30 + (code - 0x06f0));
    } else {
      result += value[i];
    }
  }
  return result;
}

function isValidEgyptianLocalNumber(digits: string): boolean {
  return (
    (EGYPTIAN_MOBILE_REGEX.test(digits) || EGYPTIAN_LANDLINE_REGEX.test(digits)) &&
    !ALL_SAME_DIGIT_REGEX.test(digits)
  );
}

/**
 * Normalizes and validates an Egyptian or international E.164 phone number.
 * Returns the canonical stored string, or `null` if invalid.
 *
 * Exported so the client can show a live formatting hint while the server remains
 * the sole validation authority.
 */
export function normalizePhone(raw: string): string | null {
  if (typeof raw !== "string" || raw.length > MAX_PHONE_RAW_LENGTH) {
    return null;
  }

  if (
    hasUnpairedSurrogate(raw) ||
    CONTROL_CHAR_REGEX.test(raw) ||
    LINE_SEPARATOR_REGEX.test(raw)
  ) {
    return null;
  }

  const strippedInvisible = raw.trim().replace(PHONE_STRIP_INVISIBLE_REGEX, "");
  if (strippedInvisible.length === 0) {
    return null;
  }

  const asciiDigits = normalizeArabicDigits(strippedInvisible);
  if (!ALLOWED_PHONE_RAW_CHAR_REGEX.test(asciiDigits)) {
    return null;
  }

  let cleaned = asciiDigits.replace(PHONE_SEPARATORS_REGEX, "");
  if (cleaned.length === 0) {
    return null;
  }

  const plusIndex = cleaned.indexOf("+");
  if (plusIndex > 0) {
    return null;
  }
  if (plusIndex === 0 && cleaned.indexOf("+", 1) !== -1) {
    return null;
  }
  if (cleaned === "+") {
    return null;
  }

  if (cleaned.startsWith("00")) {
    cleaned = `+${cleaned.slice(2)}`;
  }

  if (cleaned.startsWith("+20")) {
    let rest = cleaned.slice(3);
    if (rest.startsWith("0")) {
      rest = rest.slice(1);
    }
    const local = `0${rest}`;
    return isValidEgyptianLocalNumber(local) ? local : null;
  }

  if (cleaned.startsWith("+")) {
    if (!INTERNATIONAL_E164_REGEX.test(cleaned)) {
      return null;
    }
    const digitsAfterPlus = cleaned.slice(1);
    if (ALL_SAME_DIGIT_REGEX.test(digitsAfterPlus)) {
      return null;
    }
    return cleaned;
  }

  return isValidEgyptianLocalNumber(cleaned) ? cleaned : null;
}

/**
 * Shared patient name schema: rejects controls/tabs/line breaks/bidi/zero-width/surrogates,
 * collapses Unicode whitespace to single ASCII spaces, trims, normalizes to NFC,
 * enforces 2-100 code points, requires >=1 Arabic or Latin letter (with combining marks
 * and non-repeated internal tatweel), and allows spaces plus `. ' ’ -`.
 */
export const patientNameSchema = z
  .string()
  .superRefine((raw, ctx) => {
    validateTextHygiene(raw, "Patient name", ctx);
  })
  .transform((raw) => normalizeText(raw))
  .superRefine((normalized, ctx) => {
    const codePointLength = countCodePoints(normalized);
    if (
      codePointLength < MIN_PATIENT_NAME_CODE_POINTS ||
      codePointLength > MAX_PATIENT_NAME_CODE_POINTS
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Patient name must be between ${MIN_PATIENT_NAME_CODE_POINTS} and ${MAX_PATIENT_NAME_CODE_POINTS} characters`,
      });
      return;
    }

    if (
      !ALLOWED_PATIENT_NAME_REGEX.test(normalized) ||
      (normalized.includes("\u0640") && INVALID_TATWEEL_REGEX.test(normalized))
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          "Patient name may contain only Arabic or Latin letters, spaces, and '.', \"'\", '’', '-'",
      });
      return;
    }

    if (!HAS_ARABIC_OR_LATIN_LETTER_REGEX.test(normalized)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Patient name must include at least one Arabic or Latin letter",
      });
    }
  });

/**
 * Shared phone schema: validates and normalizes Egyptian mobile/landline and
 * international E.164 phone numbers (normalizing Arabic-Indic digits).
 * Generic error messages never echo the submitted phone number.
 */
export const phoneSchema = z
  .string()
  .transform((raw, ctx) => {
    const normalized = normalizePhone(raw);
    if (normalized === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Phone number must be a valid Egyptian or international phone number",
      });
      return z.NEVER;
    }
    return normalized;
  });

/**
 * Shared optional/nullable room schema: trims, collapses Unicode whitespace,
 * normalizes Arabic-Indic digits to ASCII 0-9, normalizes to NFC, rejects blank strings
 * and control/bidi/zero-width/surrogate characters, and enforces 1-50 code points.
 */
export const reservationRoomSchema = z
  .string()
  .nullable()
  .superRefine((raw, ctx) => {
    if (raw === null) {
      return;
    }
    validateTextHygiene(raw, "Room", ctx);
  })
  .transform((raw) => {
    if (raw === null) {
      return null;
    }
    return normalizeText(normalizeArabicDigits(raw));
  })
  .superRefine((normalized, ctx) => {
    if (normalized === null) {
      return;
    }

    const codePointLength = countCodePoints(normalized);
    if (
      codePointLength < MIN_ROOM_CODE_POINTS ||
      codePointLength > MAX_ROOM_CODE_POINTS
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Room must be between ${MIN_ROOM_CODE_POINTS} and ${MAX_ROOM_CODE_POINTS} characters`,
      });
      return;
    }

    if (
      !ALLOWED_ROOM_REGEX.test(normalized) ||
      (normalized.includes("\u0640") && INVALID_TATWEEL_REGEX.test(normalized))
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          "Room may contain only Arabic or Latin letters, digits, spaces, and '-', '/', '.', '#', '(', ')'",
      });
    }
  });

export const doctorIdNumberSchema = z
  .number()
  .int("doctorId must be an integer")
  .positive("doctorId must be a positive integer")
  .safe("doctorId must be a safe integer");

export const listReservationsQuerySchema = z
  .object({
    branchId: branchIdParamSchema,
    date: cairoDateSchema.optional(),
    doctorId: positiveIntParamSchema.optional(),
    status: reservationStatusSchema.optional(),
  })
  .strict();

export const createReservationRequestSchema = z
  .object({
    branchId: branchIdNumberSchema,
    doctorId: doctorIdNumberSchema,
    patientName: patientNameSchema,
    phone: phoneSchema,
    date: cairoDateSchema,
    time: time24hSchema,
    room: reservationRoomSchema.optional().default(null),
  })
  .strict();

export const updateReservationStatusRequestSchema = z
  .object({
    branchId: branchIdNumberSchema,
    status: reservationStatusSchema,
  })
  .strict();

export const EDITABLE_RESERVATION_DETAIL_KEYS = [
  "patientName",
  "phone",
  "date",
  "time",
  "room",
] as const;

const ALLOWED_PATCH_KEYS = new Set<string>([
  "branchId",
  "status",
  ...EDITABLE_RESERVATION_DETAIL_KEYS,
]);

export type PatchReservationRequest =
  | {
      kind: "status";
      branchId: number;
      status: z.infer<typeof reservationStatusSchema>;
    }
  | {
      kind: "details";
      branchId: number;
      patientName?: string;
      phone?: string;
      date?: string;
      time?: string;
      room?: string | null;
    };

function forwardZodIssues(
  field: string,
  issues: readonly z.ZodIssue[],
  ctx: z.RefinementCtx,
): void {
  for (const issue of issues) {
    ctx.addIssue({
      ...issue,
      path: [field, ...issue.path],
    });
  }
}

export const patchReservationRequestSchema: z.ZodType<
  PatchReservationRequest,
  z.ZodTypeDef,
  unknown
> = z.unknown().transform((raw, ctx): PatchReservationRequest => {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Request body must be a JSON object",
      });
      return z.NEVER;
    }

    const record = raw as Record<string, unknown>;
    const unknownKeys = Object.keys(record).filter(
      (key) => !ALLOWED_PATCH_KEYS.has(key),
    );
    if (unknownKeys.length > 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.unrecognized_keys,
        keys: unknownKeys,
        message: `Unrecognized key(s) in object: ${unknownKeys.map((k) => `'${k}'`).join(", ")}`,
      });
    }

    let parsedBranchId: number | undefined;
    const branchResult = branchIdNumberSchema.safeParse(record.branchId);
    if (!branchResult.success) {
      forwardZodIssues("branchId", branchResult.error.issues, ctx);
    } else {
      parsedBranchId = branchResult.data;
    }

    const hasStatus =
      Object.prototype.hasOwnProperty.call(record, "status") &&
      record.status !== undefined;
    const hasAnyDetailField = EDITABLE_RESERVATION_DETAIL_KEYS.some(
      (key) =>
        Object.prototype.hasOwnProperty.call(record, key) &&
        record[key] !== undefined,
    );

    if (hasStatus && hasAnyDetailField) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          "Cannot update reservation status and booking details in the same request",
      });
    } else if (!hasStatus && !hasAnyDetailField) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "At least one field to update is required",
      });
    }

    if (hasStatus) {
      const statusResult = reservationStatusSchema.safeParse(record.status);
      if (!statusResult.success) {
        forwardZodIssues("status", statusResult.error.issues, ctx);
      }

      if (
        unknownKeys.length > 0 ||
        hasAnyDetailField ||
        parsedBranchId === undefined ||
        !statusResult.success
      ) {
        return z.NEVER;
      }

      return {
        kind: "status",
        branchId: parsedBranchId,
        status: statusResult.data,
      };
    }

    let hasDetailErrors = false;
    let patientName: string | undefined;
    if (
      Object.prototype.hasOwnProperty.call(record, "patientName") &&
      record.patientName !== undefined
    ) {
      const r = patientNameSchema.safeParse(record.patientName);
      if (!r.success) {
        hasDetailErrors = true;
        forwardZodIssues("patientName", r.error.issues, ctx);
      } else {
        patientName = r.data;
      }
    }

    let phone: string | undefined;
    if (
      Object.prototype.hasOwnProperty.call(record, "phone") &&
      record.phone !== undefined
    ) {
      const r = phoneSchema.safeParse(record.phone);
      if (!r.success) {
        hasDetailErrors = true;
        forwardZodIssues("phone", r.error.issues, ctx);
      } else {
        phone = r.data;
      }
    }

    let date: string | undefined;
    if (
      Object.prototype.hasOwnProperty.call(record, "date") &&
      record.date !== undefined
    ) {
      const r = cairoDateSchema.safeParse(record.date);
      if (!r.success) {
        hasDetailErrors = true;
        forwardZodIssues("date", r.error.issues, ctx);
      } else {
        date = r.data;
      }
    }

    let time: string | undefined;
    if (
      Object.prototype.hasOwnProperty.call(record, "time") &&
      record.time !== undefined
    ) {
      const r = time24hSchema.safeParse(record.time);
      if (!r.success) {
        hasDetailErrors = true;
        forwardZodIssues("time", r.error.issues, ctx);
      } else {
        time = r.data;
      }
    }

    let room: string | null | undefined;
    if (
      Object.prototype.hasOwnProperty.call(record, "room") &&
      record.room !== undefined
    ) {
      const r = reservationRoomSchema.safeParse(record.room);
      if (!r.success) {
        hasDetailErrors = true;
        forwardZodIssues("room", r.error.issues, ctx);
      } else {
        room = r.data;
      }
    }

    if (
      unknownKeys.length > 0 ||
      !hasAnyDetailField ||
      parsedBranchId === undefined ||
      hasDetailErrors
    ) {
      return z.NEVER;
    }

    return {
      kind: "details",
      branchId: parsedBranchId,
      ...(patientName !== undefined ? { patientName } : {}),
      ...(phone !== undefined ? { phone } : {}),
      ...(date !== undefined ? { date } : {}),
      ...(time !== undefined ? { time } : {}),
      ...(room !== undefined ? { room } : {}),
    };
  });

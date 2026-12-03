import { z } from "zod";
import { countCodePoints, hasUnpairedSurrogate } from "./auth.js";
import {
  branchIdNumberSchema,
  branchIdParamSchema,
  cairoDateSchema,
  positiveIntParamSchema,
  reservationStatusSchema,
  time24hSchema,
} from "./domain.js";

export const MIN_PATIENT_NAME_CODE_POINTS = 2;
export const MAX_PATIENT_NAME_CODE_POINTS = 100;
export const MIN_ROOM_CODE_POINTS = 1;
export const MAX_ROOM_CODE_POINTS = 50;
export const MAX_PHONE_RAW_LENGTH = 40;

const CONTROL_CHAR_REGEX = /\p{Cc}/u;
const LINE_SEPARATOR_REGEX = /[\u2028\u2029]/;
const BIDI_CONTROL_REGEX = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/;
const ZERO_WIDTH_REGEX = /[\u200B-\u200D\u2060\uFEFF]/;
const PHONE_STRIP_INVISIBLE_REGEX =
  /[\u061C\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/g;
const UNICODE_SPACE_RUN_REGEX = /\p{Zs}+/gu;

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

function normalizeText(raw: string): string {
  return raw.replace(UNICODE_SPACE_RUN_REGEX, " ").trim().normalize("NFC");
}

function validateStrictTextHygiene(
  raw: string,
  label: string,
  ctx: z.RefinementCtx,
): boolean {
  if (hasUnpairedSurrogate(raw)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `${label} contains invalid Unicode characters`,
    });
    return false;
  }

  if (CONTROL_CHAR_REGEX.test(raw) || LINE_SEPARATOR_REGEX.test(raw)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `${label} cannot contain control characters, tabs, or line breaks`,
    });
    return false;
  }

  if (BIDI_CONTROL_REGEX.test(raw)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `${label} cannot contain bidirectional control characters`,
    });
    return false;
  }

  if (ZERO_WIDTH_REGEX.test(raw)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `${label} cannot contain zero-width characters`,
    });
    return false;
  }

  return true;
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
    validateStrictTextHygiene(raw, "Patient name", ctx);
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
    validateStrictTextHygiene(raw, "Room", ctx);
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

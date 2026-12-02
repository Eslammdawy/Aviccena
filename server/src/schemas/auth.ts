import { z } from "zod";

const ASCII_USERNAME_RAW_REGEX = /^[A-Za-z0-9][A-Za-z0-9._-]{2,49}$/;
const CONTROL_CHAR_REGEX = /\p{Cc}/u;
const LINE_BREAK_REGEX = /[\r\n\u2028\u2029]/;
const BIDI_CONTROL_REGEX = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/;
const ALLOWED_FULL_NAME_REGEX =
  /^(?:(?=\p{L})(?:\p{Script=Latin}|\p{Script=Arabic})|[ .'\u2019-])+$/u;
const HAS_LETTER_REGEX = /(?=\p{L})(?:\p{Script=Latin}|\p{Script=Arabic})/u;

export const MIN_USERNAME_LENGTH = 3;
export const MAX_USERNAME_LENGTH = 50;
export const MIN_FULL_NAME_CODE_POINTS = 2;
export const MAX_FULL_NAME_CODE_POINTS = 100;

/**
 * Checks whether a UTF-16 string contains any unpaired high or low surrogate.
 * ES2022-compatible alternative to `String.prototype.isWellFormed`.
 */
export function hasUnpairedSurrogate(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;
      if (next < 0xdc00 || next > 0xdfff) {
        return true;
      }
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

/**
 * Counts Unicode code points (treating surrogate pairs as a single character).
 */
export function countCodePoints(value: string): number {
  return Array.from(value).length;
}

/**
 * Shared username schema: trims whitespace, validates raw ASCII characters before lowercasing
 * (rejecting Unicode look-alikes), and normalizes to lowercase `^[a-z0-9][a-z0-9._-]{2,49}$`.
 */
export const usernameSchema = z
  .string()
  .transform((value) => value.trim())
  .refine(
    (value) => ASCII_USERNAME_RAW_REGEX.test(value),
    `Username must be ${MIN_USERNAME_LENGTH}-${MAX_USERNAME_LENGTH} ASCII characters, start with a letter or digit, and contain only letters, digits, ".", "_", or "-"`,
  )
  .transform((value) => value.toLowerCase());

/**
 * Shared full name schema: trims surrounding whitespace without changing case,
 * allows Arabic and Latin letters plus spaces, apostrophes, hyphens, and dots,
 * and rejects control chars, line breaks, bidi controls, and unpaired surrogates.
 */
export const fullNameSchema = z
  .string()
  .transform((value) => value.trim())
  .superRefine((value, ctx) => {
    if (hasUnpairedSurrogate(value)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Full name contains invalid Unicode characters",
      });
      return;
    }

    if (CONTROL_CHAR_REGEX.test(value) || LINE_BREAK_REGEX.test(value)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Full name cannot contain control characters or line breaks",
      });
      return;
    }

    if (BIDI_CONTROL_REGEX.test(value)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Full name cannot contain bidirectional control characters",
      });
      return;
    }

    const codePointLength = countCodePoints(value);
    if (
      codePointLength < MIN_FULL_NAME_CODE_POINTS ||
      codePointLength > MAX_FULL_NAME_CODE_POINTS
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Full name must be between ${MIN_FULL_NAME_CODE_POINTS} and ${MAX_FULL_NAME_CODE_POINTS} characters`,
      });
      return;
    }

    if (!ALLOWED_FULL_NAME_REGEX.test(value)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          "Full name may contain only Arabic or English letters, spaces, apostrophes, hyphens, and dots",
      });
      return;
    }

    if (!HAS_LETTER_REGEX.test(value)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Full name must include at least one letter",
      });
    }
  });

export const loginRequestSchema = z
  .object({
    username: z.string().trim().min(1, "Username is required").max(100),
    password: z.string().min(1, "Password is required").max(256),
  })
  .strict();

export const changePasswordRequestSchema = z
  .object({
    currentPassword: z
      .string()
      .min(1, "Current password is required")
      .max(256),
    newPassword: z.string().min(1, "New password is required"),
  })
  .strict();

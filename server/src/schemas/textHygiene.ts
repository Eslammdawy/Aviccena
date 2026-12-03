import { z } from "zod";
import { hasUnpairedSurrogate } from "./auth.js";

export const CONTROL_CHAR_REGEX = /\p{Cc}/u;
export const LINE_SEPARATOR_REGEX = /[\u2028\u2029]/;
export const BIDI_CONTROL_REGEX =
  /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/;
export const ZERO_WIDTH_REGEX = /[\u200B-\u200D\u2060\uFEFF]/;
export const UNICODE_SPACE_RUN_REGEX = /\p{Zs}+/gu;

export { hasUnpairedSurrogate };

/**
 * Collapses runs of Unicode space separators to a single ASCII space,
 * trims leading/trailing whitespace, and normalizes to NFC.
 */
export function normalizeText(raw: string): string {
  return raw.replace(UNICODE_SPACE_RUN_REGEX, " ").trim().normalize("NFC");
}

/**
 * Validates raw free-text input against unpaired surrogates, control characters,
 * line separators (U+2028/U+2029), bidirectional control characters, and zero-width
 * characters. Returns the normalized string on success, or `null` after adding a
 * Zod issue to `ctx`.
 */
export function validateTextHygiene(
  raw: string,
  label: string,
  ctx: z.RefinementCtx,
): string | null {
  if (hasUnpairedSurrogate(raw)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `${label} contains invalid Unicode characters`,
    });
    return null;
  }

  if (CONTROL_CHAR_REGEX.test(raw) || LINE_SEPARATOR_REGEX.test(raw)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `${label} cannot contain control characters, tabs, or line breaks`,
    });
    return null;
  }

  if (BIDI_CONTROL_REGEX.test(raw)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `${label} cannot contain bidirectional control characters`,
    });
    return null;
  }

  if (ZERO_WIDTH_REGEX.test(raw)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `${label} cannot contain zero-width characters`,
    });
    return null;
  }

  return normalizeText(raw);
}

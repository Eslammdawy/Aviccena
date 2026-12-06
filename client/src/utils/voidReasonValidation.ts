import type { ReasonMessages } from "../i18n/messages";

/**
 * Client copy of the server's void/reversal-reason rules (`voidReasonSchema` in
 * `server/src/schemas/transactions.ts`). The client check is for fast feedback
 * only; the server stays the authority. Both implementations are verified
 * against `shared/void-reason-test-vectors.json`. Change that file first when
 * changing any rule.
 *
 * Rule order matches the server: forbidden characters (on the raw text) ->
 * collapse Unicode space runs, trim, NFC -> 5..200 code points -> at least one
 * Arabic or Latin letter -> no run of 8+ digits.
 */

export const MIN_VOID_REASON_CODE_POINTS = 5;
export const MAX_VOID_REASON_CODE_POINTS = 200;

export type VoidReasonRuleCategory =
  | "too_short"
  | "too_long"
  | "no_letter"
  | "digit_run"
  | "forbidden_character";

export type VoidReasonCheckResult =
  | {
      readonly ok: true;
      readonly normalized: string;
      readonly codePoints: number;
    }
  | {
      readonly ok: false;
      readonly category: VoidReasonRuleCategory;
      readonly message: string;
      readonly codePoints: number;
    };

const CONTROL_CHAR_REGEX = /\p{Cc}/u;
const LINE_SEPARATOR_REGEX = /[\u2028\u2029]/;
const BIDI_CONTROL_REGEX = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/;
const ZERO_WIDTH_REGEX = /[\u200B-\u200D\u2060\uFEFF]/;
const UNICODE_SPACE_RUN_REGEX = /\p{Zs}+/gu;
const HAS_ARABIC_OR_LATIN_LETTER_REGEX =
  /(?=\p{L})(?:\p{Script=Latin}|\p{Script=Arabic})/u;
const CONSECUTIVE_DIGITS_8_PLUS_REGEX = /[0-9\u0660-\u0669\u06F0-\u06F9]{8,}/;

function hasUnpairedSurrogate(value: string): boolean {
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

function countCodePoints(value: string): number {
  return Array.from(value).length;
}

/** Collapses Unicode space runs to one ASCII space, trims, and normalises to NFC. */
export function normalizeVoidReason(raw: string): string {
  return raw.replace(UNICODE_SPACE_RUN_REGEX, " ").trim().normalize("NFC");
}

/** Code-point count after normalisation (the number the server checks). */
export function countVoidReasonCodePoints(raw: string): number {
  return countCodePoints(normalizeVoidReason(raw));
}

function findForbiddenCharacterMessage(
  raw: string,
  reasonMessages: ReasonMessages,
): string | null {
  if (hasUnpairedSurrogate(raw)) {
    return reasonMessages.invalidUnicode;
  }
  if (CONTROL_CHAR_REGEX.test(raw) || LINE_SEPARATOR_REGEX.test(raw)) {
    return reasonMessages.controlChars;
  }
  if (BIDI_CONTROL_REGEX.test(raw)) {
    return reasonMessages.bidiChars;
  }
  if (ZERO_WIDTH_REGEX.test(raw)) {
    return reasonMessages.zeroWidth;
  }
  return null;
}

/** Checks a raw reason against every client rule, in the server's order. */
export function checkVoidReason(
  raw: string,
  reasonMessages: ReasonMessages,
): VoidReasonCheckResult {
  const normalized = normalizeVoidReason(raw);
  const codePoints = countCodePoints(normalized);

  const forbiddenMessage = findForbiddenCharacterMessage(raw, reasonMessages);
  if (forbiddenMessage !== null) {
    return {
      ok: false,
      category: "forbidden_character",
      message: forbiddenMessage,
      codePoints,
    };
  }

  if (codePoints < MIN_VOID_REASON_CODE_POINTS) {
    return {
      ok: false,
      category: "too_short",
      message:
        codePoints === 0 ? reasonMessages.required : reasonMessages.length,
      codePoints,
    };
  }

  if (codePoints > MAX_VOID_REASON_CODE_POINTS) {
    return {
      ok: false,
      category: "too_long",
      message: reasonMessages.length,
      codePoints,
    };
  }

  if (!HAS_ARABIC_OR_LATIN_LETTER_REGEX.test(normalized)) {
    return {
      ok: false,
      category: "no_letter",
      message: reasonMessages.noLetter,
      codePoints,
    };
  }

  if (CONSECUTIVE_DIGITS_8_PLUS_REGEX.test(normalized)) {
    return {
      ok: false,
      category: "digit_run",
      message: reasonMessages.digitRun,
      codePoints,
    };
  }

  return { ok: true, normalized, codePoints };
}

/**
 * Whether a failed check should be shown right now. Forbidden characters,
 * digit runs and over-length show immediately; "too short" and "no letter"
 * wait until the field was blurred or the text reaches the minimum length.
 */
export function shouldShowVoidReasonError(
  result: VoidReasonCheckResult,
  touched: boolean,
): boolean {
  if (result.ok) {
    return false;
  }
  switch (result.category) {
    case "forbidden_character":
    case "digit_run":
    case "too_long":
      return true;
    case "too_short":
    case "no_letter":
      return touched || result.codePoints >= MIN_VOID_REASON_CODE_POINTS;
    default:
      return true;
  }
}

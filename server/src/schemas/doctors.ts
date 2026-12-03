import { z } from "zod";
import { countCodePoints, hasUnpairedSurrogate } from "./auth.js";
import { branchIdNumberSchema, branchIdParamSchema } from "./domain.js";

export const MIN_DOCTOR_TEXT_CODE_POINTS = 2;
export const MAX_DOCTOR_TEXT_CODE_POINTS = 100;

const CONTROL_CHAR_REGEX = /\p{Cc}/u;
const LINE_SEPARATOR_REGEX = /[\u2028\u2029]/;
const BIDI_CONTROL_REGEX = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/;
const ZERO_WIDTH_REGEX = /[\u200B-\u200D\u2060\uFEFF]/;
const UNICODE_SPACE_RUN_REGEX = /\p{Zs}+/gu;

const HAS_ARABIC_OR_LATIN_LETTER_REGEX =
  /(?=\p{L})(?:\p{Script=Latin}|\p{Script=Arabic})/u;
const ALLOWED_DOCTOR_NAME_REGEX =
  /^(?:(?=\p{L})(?:\p{Script=Latin}|\p{Script=Arabic})\p{M}*|\u0640|[ .'\u2019()-])+$/u;
const ALLOWED_DOCTOR_SPECIALTY_REGEX =
  /^(?:(?=\p{L})(?:\p{Script=Latin}|\p{Script=Arabic})\p{M}*|\u0640|[ .'\u2019()\/&,-])+$/u;
const INVALID_TATWEEL_REGEX =
  /\u0640\u0640|(?:^|[^\p{L}\p{M}])\u0640|\u0640(?:$|[^\p{L}])/u;

interface DoctorTextSchemaOptions {
  label: string;
  allowedPattern: RegExp;
  allowedPunctuationDescription: string;
}

function normalizeDoctorText(raw: string): string {
  return raw.replace(UNICODE_SPACE_RUN_REGEX, " ").trim().normalize("NFC");
}

function createDoctorTextSchema(
  options: DoctorTextSchemaOptions,
): z.ZodType<string, z.ZodTypeDef, string> {
  return z
    .string()
    .superRefine((raw, ctx) => {
      if (hasUnpairedSurrogate(raw)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${options.label} contains invalid Unicode characters`,
        });
        return;
      }

      if (CONTROL_CHAR_REGEX.test(raw) || LINE_SEPARATOR_REGEX.test(raw)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${options.label} cannot contain control characters, tabs, or line breaks`,
        });
        return;
      }

      if (BIDI_CONTROL_REGEX.test(raw)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${options.label} cannot contain bidirectional control characters`,
        });
        return;
      }

      if (ZERO_WIDTH_REGEX.test(raw)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${options.label} cannot contain zero-width characters`,
        });
      }
    })
    .transform((raw) => normalizeDoctorText(raw))
    .superRefine((normalized, ctx) => {
      const codePointLength = countCodePoints(normalized);
      if (
        codePointLength < MIN_DOCTOR_TEXT_CODE_POINTS ||
        codePointLength > MAX_DOCTOR_TEXT_CODE_POINTS
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${options.label} must be between ${MIN_DOCTOR_TEXT_CODE_POINTS} and ${MAX_DOCTOR_TEXT_CODE_POINTS} characters`,
        });
        return;
      }

      if (
        !options.allowedPattern.test(normalized) ||
        (normalized.includes("\u0640") && INVALID_TATWEEL_REGEX.test(normalized))
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${options.label} may contain only Arabic or Latin letters, spaces, and ${options.allowedPunctuationDescription}`,
        });
        return;
      }

      if (!HAS_ARABIC_OR_LATIN_LETTER_REGEX.test(normalized)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${options.label} must include at least one Arabic or Latin letter`,
        });
      }
    });
}

/**
 * Shared doctor name schema: rejects controls/tabs/line breaks/bidi/zero-width/surrogates,
 * collapses Unicode whitespace to single ASCII spaces, trims, normalizes to NFC,
 * enforces 2-100 code points, requires >=1 Arabic or Latin letter (with combining marks
 * and non-repeated internal tatweel), and allows spaces plus `. ' ’ - ( )`.
 */
export const doctorNameSchema = createDoctorTextSchema({
  label: "Doctor name",
  allowedPattern: ALLOWED_DOCTOR_NAME_REGEX,
  allowedPunctuationDescription: "'.', \"'\", '’', '-', '(', ')'",
});

/**
 * Shared doctor specialty schema: same rules as `doctorNameSchema`, plus `/`, `&`, and `,`.
 */
export const doctorSpecialtySchema = createDoctorTextSchema({
  label: "Doctor specialty",
  allowedPattern: ALLOWED_DOCTOR_SPECIALTY_REGEX,
  allowedPunctuationDescription: "'.', \"'\", '’', '-', '(', ')', '/', '&', ','",
});

export const listDoctorsQuerySchema = z
  .object({
    branchId: branchIdParamSchema,
    includeInactive: z.enum(["true", "false"]).optional(),
  })
  .strict();

export const createDoctorRequestSchema = z
  .object({
    branchId: branchIdNumberSchema,
    name: doctorNameSchema,
    specialty: doctorSpecialtySchema,
  })
  .strict();

export const updateDoctorRequestSchema = z
  .object({
    branchId: branchIdNumberSchema,
    name: doctorNameSchema.optional(),
    specialty: doctorSpecialtySchema.optional(),
    active: z.boolean().optional(),
  })
  .strict();

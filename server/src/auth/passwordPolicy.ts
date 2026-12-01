import crypto from "node:crypto";
import { z } from "zod";
import { countCodePoints, hasUnpairedSurrogate, usernameSchema } from "../schemas/auth.js";

export const MIN_PASSWORD_CODE_POINTS = 10;
export const MAX_PASSWORD_CODE_POINTS = 128;
export const MAX_PASSWORD_BYTES = 256;

export const TEMP_PASSWORD_ALPHABET =
  "23456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
export const TEMP_PASSWORD_GROUPS = 4;
export const TEMP_PASSWORD_GROUP_LENGTH = 4;

const CONTROL_CHAR_REGEX = /\p{Cc}/u;
const MAX_TEMP_PASSWORD_ATTEMPTS = 16;

export const COMMON_PASSWORD_BLOCKLIST: ReadonlySet<string> = new Set([
  "1234567890",
  "0123456789",
  "12345678901",
  "123456789012",
  "1111111111",
  "0000000000",
  "password123",
  "password1234",
  "password12345",
  "passw0rd123",
  "p@ssw0rd123",
  "qwerty1234",
  "qwerty12345",
  "qwertyuiop",
  "qwertyuiop1",
  "abcdefghij",
  "admin12345",
  "admin123456",
  "administrator",
  "superadmin",
  "superadmin1",
  "welcome123",
  "welcome1234",
  "letmein123",
  "changeme123",
  "changeme1234",
  "iloveyou123",
  "default123",
  "manager123",
  "manager1234",
  "reception1",
  "reception123",
  "receptionist",
  "avicenna123",
  "avicenna1234",
  "avicenna2025",
  "avicenna2026",
  "avicennapos",
  "avicennaadmin",
  "avicennaclinic",
  "avicennapolyclinic",
  "avicennapolyclinics",
  "polyclinic",
  "polyclinic1",
  "polyclinic123",
  "polyclinics",
  "polyclinics123",
  "clinic1234",
  "clinic12345",
  "clinicadmin",
  "clinicmanager",
  "doctor1234",
  "doctor12345",
]);

export interface PasswordPolicyOptions {
  username?: string;
}

export type PasswordPolicyResult =
  | { valid: true }
  | { valid: false; error: string };

function normalizeUsernameForComparison(username: string): string {
  const parsed = usernameSchema.safeParse(username);
  if (parsed.success) {
    return parsed.data;
  }
  return username.trim().toLowerCase();
}

/**
 * Validates a password being set or changed against the NIST-aligned password policy.
 * Never trims, rewrites Unicode, or echoes the password in error messages.
 */
export function validatePasswordPolicy(
  password: string,
  options: PasswordPolicyOptions = {},
): PasswordPolicyResult {
  if (hasUnpairedSurrogate(password)) {
    return { valid: false, error: "Password contains invalid Unicode characters" };
  }

  if (CONTROL_CHAR_REGEX.test(password)) {
    return { valid: false, error: "Password cannot contain control characters" };
  }

  if (password.trim().length === 0) {
    return { valid: false, error: "Password cannot be blank or whitespace only" };
  }

  const codePointLength = countCodePoints(password);
  if (codePointLength < MIN_PASSWORD_CODE_POINTS) {
    return {
      valid: false,
      error: `Password must be at least ${MIN_PASSWORD_CODE_POINTS} characters`,
    };
  }

  if (codePointLength > MAX_PASSWORD_CODE_POINTS) {
    return {
      valid: false,
      error: `Password must be at most ${MAX_PASSWORD_CODE_POINTS} characters`,
    };
  }

  if (Buffer.byteLength(password, "utf8") > MAX_PASSWORD_BYTES) {
    return {
      valid: false,
      error: `Password must be at most ${MAX_PASSWORD_BYTES} UTF-8 bytes`,
    };
  }

  if (options.username !== undefined) {
    const normalizedUsername = normalizeUsernameForComparison(options.username);
    if (
      normalizedUsername.length > 0 &&
      password.toLowerCase() === normalizedUsername
    ) {
      return { valid: false, error: "Password cannot match the username" };
    }
  }

  if (COMMON_PASSWORD_BLOCKLIST.has(password.toLowerCase())) {
    return {
      valid: false,
      error: "Password is too common; please choose a less predictable password",
    };
  }

  return { valid: true };
}

/**
 * Creates a Zod schema enforcing the password policy (for setting/changing passwords).
 */
export function createPasswordPolicySchema(
  options: PasswordPolicyOptions = {},
): z.ZodEffects<z.ZodString, string, string> {
  return z.string().superRefine((value, ctx) => {
    const result = validatePasswordPolicy(value, options);
    if (!result.valid) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: result.error,
      });
    }
  });
}

/**
 * Generates a cryptographically random temporary password formatted as 4 hyphenated
 * groups of 4 unambiguous ASCII alphanumeric characters (19 characters total) and
 * verifies it against the password policy.
 */
export function generateTemporaryPassword(
  options: PasswordPolicyOptions = {},
): string {
  for (let attempt = 0; attempt < MAX_TEMP_PASSWORD_ATTEMPTS; attempt += 1) {
    const groups: string[] = [];
    for (let groupIndex = 0; groupIndex < TEMP_PASSWORD_GROUPS; groupIndex += 1) {
      let group = "";
      for (let charIndex = 0; charIndex < TEMP_PASSWORD_GROUP_LENGTH; charIndex += 1) {
        const index = crypto.randomInt(0, TEMP_PASSWORD_ALPHABET.length);
        const char = TEMP_PASSWORD_ALPHABET[index];
        if (char === undefined) {
          throw new Error("Failed to sample character from temporary password alphabet");
        }
        group += char;
      }
      groups.push(group);
    }

    const candidate = groups.join("-");
    const validation = validatePasswordPolicy(candidate, options);
    if (validation.valid) {
      return candidate;
    }
  }

  throw new Error("Failed to generate a temporary password satisfying policy");
}

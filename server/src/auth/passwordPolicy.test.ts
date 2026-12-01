import { describe, expect, it } from "vitest";
import {
  createPasswordPolicySchema,
  generateTemporaryPassword,
  MAX_PASSWORD_BYTES,
  MAX_PASSWORD_CODE_POINTS,
  MIN_PASSWORD_CODE_POINTS,
  TEMP_PASSWORD_ALPHABET,
  validatePasswordPolicy,
} from "./passwordPolicy.js";

describe("password policy and temporary password generator", () => {
  it("enforces 10-128 Unicode code points and at most 256 UTF-8 bytes", () => {
    expect(validatePasswordPolicy("a".repeat(MIN_PASSWORD_CODE_POINTS - 1)).valid).toBe(false);
    expect(validatePasswordPolicy("x9k2m7q4p1").valid).toBe(true);
    expect(validatePasswordPolicy("x".repeat(MAX_PASSWORD_CODE_POINTS)).valid).toBe(true);
    expect(validatePasswordPolicy("x".repeat(MAX_PASSWORD_CODE_POINTS + 1)).valid).toBe(false);

    // Arabic characters: 10 chars = 20 UTF-8 bytes (passes), 128 chars = 256 bytes (passes)
    const arabic10 = "كلمةمرور12";
    expect(arabic10.length).toBe(10);
    expect(validatePasswordPolicy(arabic10).valid).toBe(true);

    const arabic128 = "ك".repeat(128);
    expect(Buffer.byteLength(arabic128, "utf8")).toBe(MAX_PASSWORD_BYTES);
    expect(validatePasswordPolicy(arabic128).valid).toBe(true);

    // 4-byte emoji: 10 code points (40 bytes) passes, 64 emoji (256 bytes) passes, 65 emoji (260 bytes) fails
    expect(validatePasswordPolicy("🔑".repeat(10)).valid).toBe(true);
    expect(validatePasswordPolicy("🔑".repeat(64)).valid).toBe(true);
    const emoji65 = "🔑".repeat(65);
    expect(Buffer.byteLength(emoji65, "utf8")).toBe(260);
    expect(validatePasswordPolicy(emoji65).valid).toBe(false);
  });

  it("allows spaces without trimming and rejects all-whitespace, control chars, NUL, and unpaired surrogates", () => {
    // 10 chars including leading/trailing spaces must pass without trimming
    expect(validatePasswordPolicy("  ab cd   ").valid).toBe(true);
    expect(validatePasswordPolicy("         a").valid).toBe(true);

    // All-whitespace fails
    expect(validatePasswordPolicy("          ").valid).toBe(false);
    expect(validatePasswordPolicy("\u00A0".repeat(10)).valid).toBe(false);

    // Control / NUL characters fail
    expect(validatePasswordPolicy("validpass\0word").valid).toBe(false);
    expect(validatePasswordPolicy("validpass\nword").valid).toBe(false);
    expect(validatePasswordPolicy("validpass\tword").valid).toBe(false);
    expect(validatePasswordPolicy("validpass\x7fword").valid).toBe(false);

    // Unpaired surrogates fail
    expect(validatePasswordPolicy("\uD800abcdefghi").valid).toBe(false);
    expect(validatePasswordPolicy("abcdefghi\uDC00").valid).toBe(false);
  });

  it("rejects passwords matching the normalized username (case-insensitive) and common/app blocklist entries", () => {
    expect(
      validatePasswordPolicy("Dr.Ahmed_01", { username: "  DR.AHMED_01  " }).valid,
    ).toBe(false);
    expect(
      validatePasswordPolicy("dr.ahmed_01", { username: "Dr.Ahmed_01" }).valid,
    ).toBe(false);

    expect(validatePasswordPolicy("avicenna123").valid).toBe(false);
    expect(validatePasswordPolicy("AVICENNA123").valid).toBe(false);
    expect(validatePasswordPolicy("password123").valid).toBe(false);
    expect(validatePasswordPolicy("1234567890").valid).toBe(false);
    expect(validatePasswordPolicy("clinicmanager").valid).toBe(false);

    const schema = createPasswordPolicySchema({ username: "Admin.User" });
    expect(schema.safeParse("admin.user").success).toBe(false);
    expect(schema.safeParse("correct horse battery staple").success).toBe(true);
  });

  it("never echoes the rejected password in validation error messages", () => {
    const secret = "bad\0passSecret";
    const result = validatePasswordPolicy(secret);
    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.error).not.toContain(secret);
      expect(result.error).not.toContain("passSecret");
    }
  });

  it("generates cryptographically random temporary passwords in 4x4 unambiguous format", () => {
    const formatRegex = /^[2-9A-HJ-NP-Za-km-z]{4}(?:-[2-9A-HJ-NP-Za-km-z]{4}){3}$/;
    const forbiddenChars = ["0", "O", "1", "l", "I"];
    const generated = new Set<string>();

    for (let i = 0; i < 100; i += 1) {
      const temp = generateTemporaryPassword({ username: "manager.one" });
      expect(temp).toHaveLength(19);
      expect(temp).toMatch(formatRegex);
      for (const ch of forbiddenChars) {
        expect(TEMP_PASSWORD_ALPHABET).not.toContain(ch);
        expect(temp).not.toContain(ch);
      }
      expect(validatePasswordPolicy(temp, { username: "manager.one" }).valid).toBe(true);
      generated.add(temp);
    }

    expect(generated.size).toBe(100);
  });
});

import { describe, expect, it } from "vitest";
import {
  countCodePoints,
  fullNameSchema,
  hasUnpairedSurrogate,
  usernameSchema,
} from "./auth.js";

describe("auth schemas", () => {
  describe("usernameSchema", () => {
    it("trims, validates raw ASCII, and lowercases valid usernames", () => {
      expect(usernameSchema.parse("  Dr.Ahmed_01-BR  ")).toBe("dr.ahmed_01-br");
      expect(usernameSchema.parse("a1b")).toBe("a1b");
      expect(usernameSchema.parse("9".repeat(50))).toBe("9".repeat(50));
    });

    it("rejects usernames below 3 or above 50 characters", () => {
      expect(usernameSchema.safeParse("ab").success).toBe(false);
      expect(usernameSchema.safeParse("  ab  ").success).toBe(false);
      expect(usernameSchema.safeParse("a".repeat(51)).success).toBe(false);
    });

    it("rejects usernames starting with punctuation or containing spaces/symbols", () => {
      expect(usernameSchema.safeParse(".admin").success).toBe(false);
      expect(usernameSchema.safeParse("_admin").success).toBe(false);
      expect(usernameSchema.safeParse("-admin").success).toBe(false);
      expect(usernameSchema.safeParse("dr ahmed").success).toBe(false);
      expect(usernameSchema.safeParse("dr@ahmed").success).toBe(false);
    });

    it("rejects Unicode look-alikes before lowercasing", () => {
      // Kelvin sign U+212A lowercases to 'k', Turkish İ U+0130 lowercases to 'i\u0307', Cyrillic 'а' U+0430
      expect(usernameSchema.safeParse("\u212Aevin").success).toBe(false);
      expect(usernameSchema.safeParse("\u0130slam").success).toBe(false);
      expect(usernameSchema.safeParse("\u0430dmin").success).toBe(false);
      expect(usernameSchema.safeParse("أحمد").success).toBe(false);
    });
  });

  describe("fullNameSchema", () => {
    it("trims surrounding whitespace, preserves case, and accepts English and Arabic names", () => {
      expect(fullNameSchema.parse("  Dr. Sarah O'Connor-Smith  ")).toBe(
        "Dr. Sarah O'Connor-Smith",
      );
      expect(fullNameSchema.parse("Dr. Sarah O\u2019Connor")).toBe(
        "Dr. Sarah O\u2019Connor",
      );
      expect(fullNameSchema.parse("  د. أحمد محمد  ")).toBe("د. أحمد محمد");
      expect(fullNameSchema.parse("Al")).toBe("Al");
      expect(fullNameSchema.parse("أ".repeat(100))).toBe("أ".repeat(100));
    });

    it("rejects lengths outside 2..100 Unicode code points", () => {
      expect(fullNameSchema.safeParse("").success).toBe(false);
      expect(fullNameSchema.safeParse("A").success).toBe(false);
      expect(fullNameSchema.safeParse("  A  ").success).toBe(false);
      expect(fullNameSchema.safeParse("A".repeat(101)).success).toBe(false);
    });

    it("rejects control chars, line breaks, bidi controls, unpaired surrogates, digits, and punctuation-only names", () => {
      expect(fullNameSchema.safeParse("Ahmed\nMohamed").success).toBe(false);
      expect(fullNameSchema.safeParse("Ahmed\rMohamed").success).toBe(false);
      expect(fullNameSchema.safeParse("Ahmed\u2028Mohamed").success).toBe(false);
      expect(fullNameSchema.safeParse("Ahmed\tMohamed").success).toBe(false);
      expect(fullNameSchema.safeParse("Ahmed\0Mohamed").success).toBe(false);
      expect(fullNameSchema.safeParse("Ahmed\u202EMohamed").success).toBe(false);
      expect(fullNameSchema.safeParse("Ahmed\u2066Mohamed").success).toBe(false);
      expect(fullNameSchema.safeParse("Ahmed\u200FMohamed").success).toBe(false);
      expect(fullNameSchema.safeParse("Ahmed\uD800").success).toBe(false);
      expect(fullNameSchema.safeParse("Ahmed 123").success).toBe(false);
      expect(fullNameSchema.safeParse("...").success).toBe(false);
      expect(fullNameSchema.safeParse("-- --").success).toBe(false);
    });
  });

  describe("Unicode helpers", () => {
    it("detects unpaired surrogates while accepting valid surrogate pairs", () => {
      expect(hasUnpairedSurrogate("hello")).toBe(false);
      expect(hasUnpairedSurrogate("🔑🔐")).toBe(false);
      expect(hasUnpairedSurrogate("\uD800")).toBe(true);
      expect(hasUnpairedSurrogate("\uDC00")).toBe(true);
      expect(hasUnpairedSurrogate("a\uD800b")).toBe(true);
      expect(hasUnpairedSurrogate("🔑\uDC00")).toBe(true);
      expect(countCodePoints("🔑🔐")).toBe(2);
    });
  });
});

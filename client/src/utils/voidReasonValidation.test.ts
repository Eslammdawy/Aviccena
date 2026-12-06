import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  MAX_VOID_REASON_CODE_POINTS,
  MIN_VOID_REASON_CODE_POINTS,
  checkVoidReason,
  countVoidReasonCodePoints,
  normalizeVoidReason,
  shouldShowVoidReasonError,
  type VoidReasonRuleCategory,
} from "./voidReasonValidation";

interface SharedVoidReasonValidVector {
  name: string;
  note: string;
  input: string;
  normalized: string;
}

interface SharedVoidReasonInvalidVector {
  name: string;
  note: string;
  input: string;
  category: VoidReasonRuleCategory;
}

interface SharedVoidReasonVectorsFile {
  version: number;
  valid: SharedVoidReasonValidVector[];
  invalid: SharedVoidReasonInvalidVector[];
}

function loadSharedVoidReasonVectors(): SharedVoidReasonVectorsFile {
  const filePath = path.resolve(
    import.meta.dirname,
    "../../../shared/void-reason-test-vectors.json",
  );
  if (!fs.existsSync(filePath)) {
    throw new Error(
      `Missing shared void reason test vectors file at ${filePath}. Expected shared/void-reason-test-vectors.json at repository root.`,
    );
  }
  const raw = fs.readFileSync(filePath, "utf8");
  return JSON.parse(raw) as SharedVoidReasonVectorsFile;
}

describe("voidReasonValidation against shared test vectors", () => {
  it("matches every valid and invalid vector in shared/void-reason-test-vectors.json", () => {
    expect(MIN_VOID_REASON_CODE_POINTS).toBe(5);
    expect(MAX_VOID_REASON_CODE_POINTS).toBe(200);

    const shared = loadSharedVoidReasonVectors();
    expect(shared.version).toBe(1);
    expect(shared.valid.length).toBeGreaterThanOrEqual(20);
    expect(shared.invalid.length).toBeGreaterThanOrEqual(20);

    for (const vector of shared.valid) {
      const expectedCodePoints = Array.from(vector.normalized).length;
      expect(normalizeVoidReason(vector.input), vector.name).toBe(
        vector.normalized,
      );
      expect(countVoidReasonCodePoints(vector.input), vector.name).toBe(
        expectedCodePoints,
      );
      expect(checkVoidReason(vector.input), vector.name).toEqual({
        ok: true,
        normalized: vector.normalized,
        codePoints: expectedCodePoints,
      });
    }

    for (const vector of shared.invalid) {
      const result = checkVoidReason(vector.input);
      expect(result.ok, vector.name).toBe(false);
      if (!result.ok) {
        expect(result.category, vector.name).toBe(vector.category);
        expect(result.message.length, vector.name).toBeGreaterThan(0);
        if (vector.input.length >= 2) {
          expect(result.message, `${vector.name} echoed input`).not.toContain(
            vector.input,
          );
        }
      }
    }
  });

  it("shows forbidden, digit-run, and over-max errors immediately while deferring too-short and no-letter until blur or min length", () => {
    const shortCheck = checkVoidReason("ab");
    expect(shouldShowVoidReasonError(shortCheck, false)).toBe(false);
    expect(shouldShowVoidReasonError(shortCheck, true)).toBe(true);

    const noLetterShort = checkVoidReason("1234");
    expect(shouldShowVoidReasonError(noLetterShort, false)).toBe(false);
    expect(shouldShowVoidReasonError(noLetterShort, true)).toBe(true);

    const noLetterFive = checkVoidReason("99999");
    expect(shouldShowVoidReasonError(noLetterFive, false)).toBe(true);

    const forbidden = checkVoidReason("a\nb");
    expect(shouldShowVoidReasonError(forbidden, false)).toBe(true);

    const digitRun = checkVoidReason("Call 01099887766");
    expect(shouldShowVoidReasonError(digitRun, false)).toBe(true);

    const overMax = checkVoidReason("z".repeat(202));
    expect(shouldShowVoidReasonError(overMax, false)).toBe(true);

    const valid = checkVoidReason("Duplicate receipt");
    expect(shouldShowVoidReasonError(valid, false)).toBe(false);
    expect(shouldShowVoidReasonError(valid, true)).toBe(false);
  });
});

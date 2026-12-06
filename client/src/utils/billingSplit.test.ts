import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { PatientSource } from "../api/types";
import { calculateClientSplitPreview } from "./billingSplit";

interface SharedSplitVector {
  name: string;
  note: string;
  input: {
    amount: number;
    patientSource: PatientSource;
    clinicRateBp: number;
    platformRateBp: number;
  };
  expected: {
    clinicAmount: number;
    platformAmount: number;
    doctorAmount: number;
    doctorRateBp: number;
  };
}

interface SharedInvalidSplitCase {
  name: string;
  note: string;
  input: {
    amount: number;
    patientSource: PatientSource;
    clinicRateBp: number;
    platformRateBp: number;
  };
}

interface SharedSplitVectorsFile {
  version: number;
  vectors: SharedSplitVector[];
  invalid: SharedInvalidSplitCase[];
}

function loadSharedSplitVectors(): SharedSplitVectorsFile {
  const filePath = path.resolve(
    import.meta.dirname,
    "../../../shared/split-test-vectors.json",
  );
  if (!fs.existsSync(filePath)) {
    throw new Error(
      `Missing shared split test vectors file at ${filePath}. Expected shared/split-test-vectors.json at repository root.`,
    );
  }
  const raw = fs.readFileSync(filePath, "utf8");
  return JSON.parse(raw) as SharedSplitVectorsFile;
}

describe("calculateClientSplitPreview against shared test vectors", () => {
  it("matches every valid shared vector and returns invalid for every shared invalid case", () => {
    const shared = loadSharedSplitVectors();
    expect(shared.version).toBe(1);
    expect(shared.vectors.length).toBeGreaterThanOrEqual(15);
    expect(shared.invalid.length).toBeGreaterThanOrEqual(6);

    for (const vector of shared.vectors) {
      const result = calculateClientSplitPreview(vector.input);
      expect(result, vector.name).toEqual({
        valid: true,
        clinicRateBp: vector.input.clinicRateBp,
        platformRateBp: vector.input.platformRateBp,
        doctorRateBp: vector.expected.doctorRateBp,
        clinicAmount: vector.expected.clinicAmount,
        platformAmount: vector.expected.platformAmount,
        doctorAmount: vector.expected.doctorAmount,
      });
    }

    for (const invalidCase of shared.invalid) {
      const result = calculateClientSplitPreview(invalidCase.input);
      expect(result, invalidCase.name).toEqual({ valid: false });
    }
  });
});

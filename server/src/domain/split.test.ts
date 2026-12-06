import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { calculateSplit, type PatientSource } from "./split.js";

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

describe("calculateSplit", () => {
  it("matches every shared test vector and rejects every shared invalid case", () => {
    const shared = loadSharedSplitVectors();
    expect(shared.version).toBe(1);
    expect(shared.vectors.length).toBeGreaterThanOrEqual(15);
    expect(shared.invalid.length).toBeGreaterThanOrEqual(6);

    for (const vector of shared.vectors) {
      const result = calculateSplit(
        vector.input.amount,
        vector.input.patientSource,
        vector.input.clinicRateBp,
        vector.input.platformRateBp,
      );

      expect(result, vector.name).toEqual({
        clinicRateBp: vector.input.clinicRateBp,
        platformRateBp: vector.input.platformRateBp,
        doctorRateBp: vector.expected.doctorRateBp,
        clinicAmount: vector.expected.clinicAmount,
        platformAmount: vector.expected.platformAmount,
        doctorAmount: vector.expected.doctorAmount,
      });

      expect(result.clinicAmount, vector.name).toBeGreaterThanOrEqual(0);
      expect(result.platformAmount, vector.name).toBeGreaterThanOrEqual(0);
      expect(result.doctorAmount, vector.name).toBeGreaterThanOrEqual(0);
      expect(
        result.clinicAmount + result.platformAmount + result.doctorAmount,
        vector.name,
      ).toBe(vector.input.amount);
      expect(result.doctorRateBp, vector.name).toBe(
        10_000 - vector.input.clinicRateBp - vector.input.platformRateBp,
      );
    }

    for (const invalidCase of shared.invalid) {
      expect(
        () =>
          calculateSplit(
            invalidCase.input.amount,
            invalidCase.input.patientSource,
            invalidCase.input.clinicRateBp,
            invalidCase.input.platformRateBp,
          ),
        invalidCase.name,
      ).toThrow();
    }
  });

  it("defaults platformRateBp to 0 when omitted", () => {
    expect(calculateSplit(50_000, "clinic", 3000)).toEqual({
      clinicRateBp: 3000,
      platformRateBp: 0,
      doctorRateBp: 7000,
      clinicAmount: 15_000,
      platformAmount: 0,
      doctorAmount: 35_000,
    });
  });

  it("maintains precision without overflow up to MAX_SAFE_INTEGER", () => {
    const largeExact = 9_007_199_254_740_000;
    const resExact = calculateSplit(largeExact, "vezeeta", 2500, 1500);
    expect(resExact.clinicAmount).toBe(2_251_799_813_685_000);
    expect(resExact.platformAmount).toBe(1_351_079_888_211_000);
    expect(resExact.doctorAmount).toBe(5_404_319_552_844_000);
    expect(resExact.clinicAmount + resExact.platformAmount + resExact.doctorAmount).toBe(
      largeExact,
    );

    const maxSafe = Number.MAX_SAFE_INTEGER;
    const resMax = calculateSplit(maxSafe, "vezeeta", 3333, 3333);
    expect(resMax.clinicAmount + resMax.platformAmount + resMax.doctorAmount).toBe(
      maxSafe,
    );
    expect(resMax.clinicAmount).toBeGreaterThanOrEqual(0);
    expect(resMax.platformAmount).toBeGreaterThanOrEqual(0);
    expect(resMax.doctorAmount).toBeGreaterThanOrEqual(0);
  });

  it("always produces non-negative shares summing exactly to amount across edge combinations", () => {
    const amounts = [1, 2, 3, 5, 7, 99, 100, 101, 250, 999, 10_001];
    const rates = [0, 1, 3333, 5000, 6667, 9999, 10_000];

    for (const amount of amounts) {
      for (const clinicRate of rates) {
        for (const platformRate of rates) {
          if (clinicRate + platformRate > 10_000) {
            continue;
          }
          const source: PatientSource = platformRate > 0 ? "vezeeta" : "clinic";
          const split = calculateSplit(amount, source, clinicRate, platformRate);
          expect(split.clinicAmount).toBeGreaterThanOrEqual(0);
          expect(split.platformAmount).toBeGreaterThanOrEqual(0);
          expect(split.doctorAmount).toBeGreaterThanOrEqual(0);
          expect(split.clinicRateBp + split.platformRateBp + split.doctorRateBp).toBe(
            10_000,
          );
          expect(split.clinicAmount + split.platformAmount + split.doctorAmount).toBe(
            amount,
          );
        }
      }
    }
  });

  it("rejects NaN, Infinity, over-10000 single rate, and invalid source strings", () => {
    expect(() => calculateSplit(Number.NaN, "clinic", 3000)).toThrow(
      /positive safe integer/i,
    );
    expect(() => calculateSplit(Number.POSITIVE_INFINITY, "clinic", 3000)).toThrow(
      /positive safe integer/i,
    );
    expect(() => calculateSplit(1000, "clinic", 10_001)).toThrow(
      /between 0 and 10000/i,
    );
    expect(() =>
      calculateSplit(1000, "invalid" as PatientSource, 2000, 0),
    ).toThrow(/Invalid patient source/i);
  });
});

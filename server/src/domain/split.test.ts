import { describe, expect, it } from "vitest";
import { calculateSplit, type PatientSource } from "./split.js";

describe("calculateSplit", () => {
  it("calculates exact splits and defaults platformRateBp to 0", () => {
    expect(calculateSplit(50_000, "clinic", 3000)).toEqual({
      clinicRateBp: 3000,
      platformRateBp: 0,
      doctorRateBp: 7000,
      clinicAmount: 15_000,
      platformAmount: 0,
      doctorAmount: 35_000,
    });

    expect(calculateSplit(50_000, "doctor_referral", 2500, 0)).toEqual({
      clinicRateBp: 2500,
      platformRateBp: 0,
      doctorRateBp: 7500,
      clinicAmount: 12_500,
      platformAmount: 0,
      doctorAmount: 37_500,
    });

    expect(calculateSplit(10_000, "vezeeta", 2000, 1500)).toEqual({
      clinicRateBp: 2000,
      platformRateBp: 1500,
      doctorRateBp: 6500,
      clinicAmount: 2000,
      platformAmount: 1500,
      doctorAmount: 6500,
    });
  });

  it("handles 0% and 100% rates cleanly", () => {
    expect(calculateSplit(12_345, "clinic", 0, 0)).toEqual({
      clinicRateBp: 0,
      platformRateBp: 0,
      doctorRateBp: 10_000,
      clinicAmount: 0,
      platformAmount: 0,
      doctorAmount: 12_345,
    });

    expect(calculateSplit(12_345, "clinic", 10_000, 0)).toEqual({
      clinicRateBp: 10_000,
      platformRateBp: 0,
      doctorRateBp: 0,
      clinicAmount: 12_345,
      platformAmount: 0,
      doctorAmount: 0,
    });

    expect(calculateSplit(12_345, "vezeeta", 0, 10_000)).toEqual({
      clinicRateBp: 0,
      platformRateBp: 10_000,
      doctorRateBp: 0,
      clinicAmount: 0,
      platformAmount: 12_345,
      doctorAmount: 0,
    });
  });

  it("uses half-up rounding on .5 ties and caps platform share when both shares round up", () => {
    // 1 * 5000 / 10000 = 0.5 -> rounds half-up to 1; 3 * 5000 / 10000 = 1.5 -> 2
    expect(calculateSplit(1, "clinic", 5000)).toEqual({
      clinicRateBp: 5000,
      platformRateBp: 0,
      doctorRateBp: 5000,
      clinicAmount: 1,
      platformAmount: 0,
      doctorAmount: 0,
    });
    expect(calculateSplit(3, "clinic", 5000)).toEqual({
      clinicRateBp: 5000,
      platformRateBp: 0,
      doctorRateBp: 5000,
      clinicAmount: 2,
      platformAmount: 0,
      doctorAmount: 1,
    });

    // amount = 101 at 5000/5000: clinic rounds up to 51, platform capped at 101 - 51 = 50, doctor gets 0
    expect(calculateSplit(101, "vezeeta", 5000, 5000)).toEqual({
      clinicRateBp: 5000,
      platformRateBp: 5000,
      doctorRateBp: 0,
      clinicAmount: 51,
      platformAmount: 50,
      doctorAmount: 0,
    });

    // amount = 1 at 5000/5000: clinic = 1, platform = min(1, 0) = 0, doctor = 0
    expect(calculateSplit(1, "vezeeta", 5000, 5000)).toEqual({
      clinicRateBp: 5000,
      platformRateBp: 5000,
      doctorRateBp: 0,
      clinicAmount: 1,
      platformAmount: 0,
      doctorAmount: 0,
    });
  });

  it("maintains precision without overflow for very large amounts up to MAX_SAFE_INTEGER", () => {
    const largeExact = 9_007_199_254_740_000; // divisible by 10_000, within MAX_SAFE_INTEGER
    const resExact = calculateSplit(largeExact, "vezeeta", 2500, 1500);
    expect(resExact.clinicAmount).toBe(2_251_799_813_685_000);
    expect(resExact.platformAmount).toBe(1_351_079_888_211_000);
    expect(resExact.doctorAmount).toBe(5_404_319_552_844_000);
    expect(resExact.clinicAmount + resExact.platformAmount + resExact.doctorAmount).toBe(largeExact);

    const maxSafe = Number.MAX_SAFE_INTEGER;
    const resMax = calculateSplit(maxSafe, "vezeeta", 3333, 3333);
    expect(resMax.clinicAmount + resMax.platformAmount + resMax.doctorAmount).toBe(maxSafe);
    expect(resMax.clinicAmount).toBeGreaterThanOrEqual(0);
    expect(resMax.platformAmount).toBeGreaterThanOrEqual(0);
    expect(resMax.doctorAmount).toBeGreaterThanOrEqual(0);
  });

  it("handles configured transaction caps (1,000,000 and 1,000,000,000 EGP) at largest rates without overflow", () => {
    for (const amount of [1_000_000, 1_000_000_000]) {
      const fullClinic = calculateSplit(amount, "clinic", 10_000, 0);
      expect(fullClinic).toEqual({
        clinicRateBp: 10_000,
        platformRateBp: 0,
        doctorRateBp: 0,
        clinicAmount: amount,
        platformAmount: 0,
        doctorAmount: 0,
      });

      const vezeetaSplit = calculateSplit(amount, "vezeeta", 6667, 3333);
      expect(
        vezeetaSplit.clinicAmount +
          vezeetaSplit.platformAmount +
          vezeetaSplit.doctorAmount,
      ).toBe(amount);
      expect(vezeetaSplit.clinicAmount).toBeGreaterThanOrEqual(0);
      expect(vezeetaSplit.platformAmount).toBeGreaterThanOrEqual(0);
      expect(vezeetaSplit.doctorAmount).toBeGreaterThanOrEqual(0);

      const maxPlatform = calculateSplit(amount, "vezeeta", 0, 10_000);
      expect(maxPlatform).toEqual({
        clinicRateBp: 0,
        platformRateBp: 10_000,
        doctorRateBp: 0,
        clinicAmount: 0,
        platformAmount: amount,
        doctorAmount: 0,
      });
    }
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
          expect(split.clinicRateBp + split.platformRateBp + split.doctorRateBp).toBe(10_000);
          expect(split.clinicAmount + split.platformAmount + split.doctorAmount).toBe(amount);
        }
      }
    }
  });

  it("rejects non-integers, unsafe integers, non-positive amounts, negative rates, over-10000 rates, and non-vezeeta platform rates", () => {
    expect(() => calculateSplit(0, "clinic", 3000)).toThrow(/positive safe integer/i);
    expect(() => calculateSplit(-100, "clinic", 3000)).toThrow(/positive safe integer/i);
    expect(() => calculateSplit(100.5, "clinic", 3000)).toThrow(/positive safe integer/i);
    expect(() => calculateSplit(Number.NaN, "clinic", 3000)).toThrow(/positive safe integer/i);
    expect(() => calculateSplit(Number.POSITIVE_INFINITY, "clinic", 3000)).toThrow(
      /positive safe integer/i,
    );
    expect(() => calculateSplit(Number.MAX_SAFE_INTEGER + 1, "clinic", 3000)).toThrow(
      /positive safe integer/i,
    );

    expect(() => calculateSplit(1000, "clinic", -1)).toThrow(/between 0 and 10000/i);
    expect(() => calculateSplit(1000, "vezeeta", 1000, -1)).toThrow(/between 0 and 10000/i);
    expect(() => calculateSplit(1000, "clinic", 25.5)).toThrow(/between 0 and 10000/i);
    expect(() => calculateSplit(1000, "vezeeta", 1000, 12.5)).toThrow(/between 0 and 10000/i);
    expect(() => calculateSplit(1000, "clinic", 10_001)).toThrow(/between 0 and 10000/i);
    expect(() => calculateSplit(1000, "vezeeta", 6000, 4001)).toThrow(/cannot exceed 10000/i);

    expect(() => calculateSplit(1000, "clinic", 2000, 500)).toThrow(/platformRateBp must be 0/i);
    expect(() => calculateSplit(1000, "doctor_referral", 2000, 1)).toThrow(
      /platformRateBp must be 0/i,
    );
    expect(() => calculateSplit(1000, "invalid" as PatientSource, 2000, 0)).toThrow(
      /Invalid patient source/i,
    );
  });
});

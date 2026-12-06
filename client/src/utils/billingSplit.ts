import type { PatientSource } from "../api/types";

export interface SplitPreviewInput {
  amount: number;
  patientSource: PatientSource;
  clinicRateBp: number;
  platformRateBp: number;
}

export type SplitPreviewResult =
  | {
      valid: true;
      clinicRateBp: number;
      platformRateBp: number;
      doctorRateBp: number;
      clinicAmount: number;
      platformAmount: number;
      doctorAmount: number;
    }
  | { valid: false };

const TOTAL_BASIS_POINTS = 10_000;
const HALF_BASIS_POINTS = 5_000n;
const BASIS_POINTS_DENOM = 10_000n;

function isValidBasisPoints(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0 && value <= TOTAL_BASIS_POINTS;
}

function roundHalfUpBasisPoints(amount: number, rateBp: number): number | null {
  const scaled =
    (BigInt(amount) * BigInt(rateBp) + HALF_BASIS_POINTS) / BASIS_POINTS_DENOM;
  const result = Number(scaled);
  if (!Number.isSafeInteger(result) || result < 0) {
    return null;
  }
  return result;
}

/**
 * Computes the client-side live split preview using the exact same integer
 * half-up BigInt rounding rule as the server's `calculateSplit()`:
 * clinic share rounded half-up first, Vezeeta fee capped at the remaining
 * amount, and the doctor receiving the remainder.
 */
export function calculateClientSplitPreview(
  input: SplitPreviewInput,
): SplitPreviewResult {
  const { amount, patientSource, clinicRateBp, platformRateBp } = input;

  if (
    patientSource !== "doctor_referral" &&
    patientSource !== "clinic" &&
    patientSource !== "vezeeta"
  ) {
    return { valid: false };
  }

  if (!Number.isSafeInteger(amount) || amount <= 0) {
    return { valid: false };
  }

  if (!isValidBasisPoints(clinicRateBp) || !isValidBasisPoints(platformRateBp)) {
    return { valid: false };
  }

  if (patientSource !== "vezeeta" && platformRateBp !== 0) {
    return { valid: false };
  }

  if (clinicRateBp + platformRateBp > TOTAL_BASIS_POINTS) {
    return { valid: false };
  }

  const doctorRateBp = TOTAL_BASIS_POINTS - clinicRateBp - platformRateBp;
  const clinicAmount = roundHalfUpBasisPoints(amount, clinicRateBp);
  const roundedPlatform = roundHalfUpBasisPoints(amount, platformRateBp);

  if (clinicAmount === null || roundedPlatform === null) {
    return { valid: false };
  }

  const platformAmount = Math.min(roundedPlatform, amount - clinicAmount);
  const doctorAmount = amount - clinicAmount - platformAmount;

  if (
    clinicAmount < 0 ||
    platformAmount < 0 ||
    doctorAmount < 0 ||
    clinicAmount + platformAmount + doctorAmount !== amount
  ) {
    return { valid: false };
  }

  return {
    valid: true,
    clinicRateBp,
    platformRateBp,
    doctorRateBp,
    clinicAmount,
    platformAmount,
    doctorAmount,
  };
}

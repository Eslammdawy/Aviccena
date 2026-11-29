export type PatientSource = "doctor_referral" | "clinic" | "vezeeta";

export interface SplitResult {
  clinicRateBp: number;
  platformRateBp: number;
  doctorRateBp: number;
  clinicAmount: number;
  platformAmount: number;
  doctorAmount: number;
}

const TOTAL_BASIS_POINTS = 10_000;
const HALF_BASIS_POINTS = 5_000n;
const BASIS_POINTS_DENOM = 10_000n;

function assertValidSource(source: PatientSource): void {
  if (source !== "doctor_referral" && source !== "clinic" && source !== "vezeeta") {
    throw new Error(`Invalid patient source: ${String(source)}`);
  }
}

function assertPositiveSafeInteger(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive safe integer (got ${String(value)})`);
  }
}

function assertValidBasisPoints(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 0 || value > TOTAL_BASIS_POINTS) {
    throw new Error(
      `${name} must be an integer between 0 and ${TOTAL_BASIS_POINTS} (got ${String(value)})`,
    );
  }
}

function roundHalfUpBasisPoints(amount: number, rateBp: number): number {
  const scaled = (BigInt(amount) * BigInt(rateBp) + HALF_BASIS_POINTS) / BASIS_POINTS_DENOM;
  const result = Number(scaled);
  if (!Number.isSafeInteger(result) || result < 0) {
    throw new Error("Split share overflowed safe integer bounds");
  }
  return result;
}

/**
 * Splits an integer monetary amount (in smallest currency unit) using integer basis points.
 * Uses BigInt half-up rounding for clinic first, caps platform at remaining amount,
 * and assigns the remainder to the doctor so shares always sum exactly to `amount`.
 */
export function calculateSplit(
  amount: number,
  source: PatientSource,
  clinicRateBp: number,
  platformRateBp = 0,
): SplitResult {
  assertPositiveSafeInteger(amount, "amount");
  assertValidSource(source);
  assertValidBasisPoints(clinicRateBp, "clinicRateBp");
  assertValidBasisPoints(platformRateBp, "platformRateBp");

  if (source !== "vezeeta" && platformRateBp !== 0) {
    throw new Error(
      `platformRateBp must be 0 when patient source is "${source}" (got ${platformRateBp})`,
    );
  }

  if (clinicRateBp + platformRateBp > TOTAL_BASIS_POINTS) {
    throw new Error(
      `Combined clinicRateBp (${clinicRateBp}) and platformRateBp (${platformRateBp}) cannot exceed ${TOTAL_BASIS_POINTS}`,
    );
  }

  const doctorRateBp = TOTAL_BASIS_POINTS - clinicRateBp - platformRateBp;
  const clinicAmount = roundHalfUpBasisPoints(amount, clinicRateBp);
  const roundedPlatform = roundHalfUpBasisPoints(amount, platformRateBp);
  const platformAmount = Math.min(roundedPlatform, amount - clinicAmount);
  const doctorAmount = amount - clinicAmount - platformAmount;

  if (
    clinicAmount < 0 ||
    platformAmount < 0 ||
    doctorAmount < 0 ||
    clinicAmount + platformAmount + doctorAmount !== amount
  ) {
    throw new Error("Calculated split amounts are invalid or do not sum to amount");
  }

  return {
    clinicRateBp,
    platformRateBp,
    doctorRateBp,
    clinicAmount,
    platformAmount,
    doctorAmount,
  };
}

import type { PayoutListItem, PayoutMethod } from "../api/types";

export const MATCHING_PAYOUT_WINDOW_MS = 10 * 60 * 1000;

export interface PayoutMatchAttempt {
  readonly doctorId: number;
  readonly forDate: string;
  readonly amount: number;
  readonly method: PayoutMethod;
  readonly preSubmitPayoutIds: ReadonlySet<number>;
  /**
   * Instant of the first submission attempt in server-corrected epoch ms,
   * or `null` when no HTTP `Date` header was observed (skipping the window check).
   */
  readonly submittedAtServerMs: number | null;
}

/**
 * Finds a newly created, non-reversed payout in `payouts` matching `attempt`:
 * - not reversed,
 * - identical `forDate`, `doctorId`, `amount`, and `method`,
 * - `id` was NOT present in `preSubmitPayoutIds`,
 * - if `submittedAtServerMs !== null`, `createdAt` instant is within
 *   `MATCHING_PAYOUT_WINDOW_MS` (10 minutes) of `submittedAtServerMs`.
 */
export function findMatchingRecentPayout(
  payouts: readonly PayoutListItem[],
  attempt: PayoutMatchAttempt,
): PayoutListItem | null {
  for (const payout of payouts) {
    if (payout.reversed) {
      continue;
    }
    if (
      payout.forDate !== attempt.forDate ||
      payout.doctorId !== attempt.doctorId ||
      payout.amount !== attempt.amount ||
      payout.method !== attempt.method
    ) {
      continue;
    }
    if (attempt.preSubmitPayoutIds.has(payout.id)) {
      continue;
    }
    if (attempt.submittedAtServerMs !== null) {
      const createdMs = Date.parse(payout.createdAt);
      if (!Number.isFinite(createdMs)) {
        continue;
      }
      if (Math.abs(createdMs - attempt.submittedAtServerMs) > MATCHING_PAYOUT_WINDOW_MS) {
        continue;
      }
    }
    return payout;
  }
  return null;
}

export function hasMatchingRecentPayout(
  payouts: readonly PayoutListItem[],
  attempt: PayoutMatchAttempt,
): boolean {
  return findMatchingRecentPayout(payouts, attempt) !== null;
}

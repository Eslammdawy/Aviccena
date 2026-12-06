import { afterEach, describe, expect, it, vi } from "vitest";
import {
  apiRequest,
  getServerCorrectedNowMs,
  resetServerClockOffset,
} from "../api/client";
import type { PayoutListItem } from "../api/types";
import {
  MATCHING_PAYOUT_WINDOW_MS,
  findMatchingRecentPayout,
  hasMatchingRecentPayout,
  type PayoutMatchAttempt,
} from "./payoutMatching";

function makePayoutItem(overrides: Partial<PayoutListItem> = {}): PayoutListItem {
  return {
    id: 20,
    reference: "BR1-PAY-2026-0020",
    doctorId: 1,
    doctorName: "Dr. Ahmed Hassan",
    doctorActive: true,
    forDate: "2026-12-06",
    amount: 500,
    method: "cash",
    createdAt: "2026-12-06T12:00:00+02:00",
    reversed: false,
    reversedAt: null,
    ...overrides,
  };
}

function makeAttempt(
  overrides: Partial<PayoutMatchAttempt> = {},
): PayoutMatchAttempt {
  return {
    doctorId: 1,
    forDate: "2026-12-06",
    amount: 500,
    method: "cash",
    preSubmitPayoutIds: new Set<number>([10]),
    submittedAtServerMs: Date.parse("2026-12-06T12:00:00+02:00"),
    ...overrides,
  };
}

describe("payoutMatching", () => {
  afterEach(() => {
    vi.useRealTimers();
    resetServerClockOffset();
  });

  it("uses a 10-minute matching window constant", () => {
    expect(MATCHING_PAYOUT_WINDOW_MS).toBe(10 * 60 * 1000);
  });

  it("matches a newly created non-reversed payout within the 10-minute window", () => {
    const match = makePayoutItem({
      id: 21,
      createdAt: "2026-12-06T12:05:00+02:00",
    });
    const attempt = makeAttempt();

    expect(findMatchingRecentPayout([match], attempt)).toEqual(match);
    expect(hasMatchingRecentPayout([match], attempt)).toBe(true);
  });

  it("never matches a pre-existing identical payout present in the pre-submit snapshot", () => {
    const existing = makePayoutItem({ id: 10 });
    const attempt = makeAttempt({ preSubmitPayoutIds: new Set([10]) });

    expect(findMatchingRecentPayout([existing], attempt)).toBeNull();
    expect(hasMatchingRecentPayout([existing], attempt)).toBe(false);
  });

  it("rejects payouts older than 10 minutes from the submit instant", () => {
    const submitMs = Date.parse("2026-12-06T12:20:00+02:00");
    const elevenMinutesEarlier = makePayoutItem({
      id: 22,
      createdAt: "2026-12-06T12:09:59+02:00",
    });
    const exactlyTenMinutesEarlier = makePayoutItem({
      id: 23,
      createdAt: "2026-12-06T12:10:00+02:00",
    });

    expect(
      findMatchingRecentPayout(
        [elevenMinutesEarlier],
        makeAttempt({ submittedAtServerMs: submitMs }),
      ),
    ).toBeNull();
    expect(
      findMatchingRecentPayout(
        [exactlyTenMinutesEarlier],
        makeAttempt({ submittedAtServerMs: submitMs }),
      ),
    ).toEqual(exactlyTenMinutesEarlier);
  });

  it("never matches a reversed payout", () => {
    const reversed = makePayoutItem({
      id: 24,
      reversed: true,
      reversedAt: "2026-12-06T12:02:00+02:00",
    });
    expect(findMatchingRecentPayout([reversed], makeAttempt())).toBeNull();
  });

  it("requires matching amount, method, doctorId, and forDate", () => {
    const attempt = makeAttempt();
    expect(
      findMatchingRecentPayout([makePayoutItem({ amount: 400 })], attempt),
    ).toBeNull();
    expect(
      findMatchingRecentPayout(
        [makePayoutItem({ method: "bank_transfer" })],
        attempt,
      ),
    ).toBeNull();
    expect(
      findMatchingRecentPayout([makePayoutItem({ doctorId: 2 })], attempt),
    ).toBeNull();
    expect(
      findMatchingRecentPayout(
        [makePayoutItem({ forDate: "2026-12-05" })],
        attempt,
      ),
    ).toBeNull();
  });

  it("still matches when the browser clock is an hour wrong if an HTTP Date header calibrated the offset", async () => {
    vi.useFakeTimers();
    // Browser clock is 1 hour behind real server time
    const realServerMs = Date.parse("2026-12-06T12:00:00+02:00");
    vi.setSystemTime(realServerMs - 60 * 60 * 1000);

    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: {
          "content-type": "application/json",
          date: new Date(realServerMs).toUTCString(),
        },
      }),
    );

    await apiRequest("/api/health");
    const correctedSubmitMs = getServerCorrectedNowMs();
    expect(correctedSubmitMs).toBe(realServerMs);

    const serverRecorded = makePayoutItem({
      id: 30,
      createdAt: "2026-12-06T12:00:05+02:00",
    });
    expect(
      findMatchingRecentPayout(
        [serverRecorded],
        makeAttempt({ submittedAtServerMs: correctedSubmitMs }),
      ),
    ).toEqual(serverRecorded);
  });

  it("skips the time window when no Date header was observed and relies on ID exclusion", () => {
    expect(getServerCorrectedNowMs()).toBeNull();

    const oldLookingPayout = makePayoutItem({
      id: 31,
      createdAt: "2026-12-06T01:00:00+02:00",
    });
    const preExisting = makePayoutItem({
      id: 10,
      createdAt: "2026-12-06T01:00:00+02:00",
    });

    const attempt = makeAttempt({ submittedAtServerMs: null });
    expect(
      findMatchingRecentPayout([preExisting, oldLookingPayout], attempt),
    ).toEqual(oldLookingPayout);
  });
});

import { describe, expect, it } from "vitest";
import {
  extractVoidReasonFieldError,
  mapApiErrorToMessage,
  messages,
} from "./messages";

describe("client API error messages", () => {
  it("maps Step 4.1 and Step 4.2 transaction error codes without placeholders or leaks", () => {
    const alreadyVoidedMsg = mapApiErrorToMessage({
      code: "ALREADY_VOIDED",
      serverMessage: "Raw server detail should never appear",
      isNetworkError: false,
    });
    expect(alreadyVoidedMsg).toBe(messages.errors.ALREADY_VOIDED);
    expect(alreadyVoidedMsg).toBe("This bill has already been voided.");

    const voidClockConflictMsg = mapApiErrorToMessage({
      code: "VOID_CLOCK_CONFLICT",
      serverMessage: "Transaction voided_at cannot be earlier than created_at",
      isNetworkError: false,
    });
    expect(voidClockConflictMsg).toBe(messages.errors.VOID_CLOCK_CONFLICT);
    expect(voidClockConflictMsg).toBe(
      "The bill could not be voided right now. Please try again in a moment.",
    );
    expect(voidClockConflictMsg.toLowerCase()).not.toContain("clock");
    expect(voidClockConflictMsg.toLowerCase()).not.toContain("sqlite");
    expect(voidClockConflictMsg).not.toContain("voided_at");

    const idempotencyMsg = mapApiErrorToMessage({
      code: "IDEMPOTENCY_KEY_REUSED",
      serverMessage: "550e8400-e29b-41d4-a716-446655440000",
      isNetworkError: false,
    });
    expect(idempotencyMsg).toBe(messages.errors.IDEMPOTENCY_KEY_REUSED);
    expect(idempotencyMsg).not.toContain("550e8400");

    expect(
      mapApiErrorToMessage({
        code: "RESERVATION_CANCELLED",
        serverMessage: "Cannot record a payment for a cancelled reservation",
        isNetworkError: false,
      }),
    ).toBe(messages.errors.RESERVATION_CANCELLED);

    expect(
      mapApiErrorToMessage({
        code: "DOCTOR_NOT_FOUND",
        serverMessage: "Doctor not found in this branch",
        isNetworkError: false,
      }),
    ).toBe(messages.errors.DOCTOR_NOT_FOUND);

    expect(
      mapApiErrorToMessage({
        code: "DOCTOR_INACTIVE",
        serverMessage: "Doctor is inactive",
        isNetworkError: false,
      }),
    ).toBe(messages.errors.DOCTOR_INACTIVE);

    expect(
      mapApiErrorToMessage({
        code: "DATE_OUT_OF_WINDOW",
        serverMessage: "Reworded date error mentioning branch 9",
        isNetworkError: false,
      }),
    ).toBe(messages.errors.DATE_OUT_OF_WINDOW);

    expect(
      mapApiErrorToMessage({
        code: "MANAGER_ONLY_OPTION",
        serverMessage: "Reworded manager error",
        isNetworkError: false,
      }),
    ).toBe(messages.errors.MANAGER_ONLY_OPTION);

    expect(
      mapApiErrorToMessage({
        code: "STATUS_CHANGE_MANAGER_ONLY",
        serverMessage: "Reworded status error",
        isNetworkError: false,
      }),
    ).toBe(messages.errors.STATUS_CHANGE_MANAGER_ONLY);
  });

  it("formats RESERVATION_ALREADY_BILLED using existingTransactionCount only as a positive safe integer", () => {
    const countOne = mapApiErrorToMessage({
      code: "RESERVATION_ALREADY_BILLED",
      serverMessage: "BR1-INV-2026-0001 Secret Patient",
      details: { existingTransactionCount: 1 },
      isNetworkError: false,
    });
    expect(countOne).toBe(messages.errors.reservationAlreadyBilledWithCount(1));
    expect(countOne).toContain("1 active bill");
    expect(countOne).not.toContain("BR1-INV-");
    expect(countOne).not.toContain("Secret Patient");

    const countThree = mapApiErrorToMessage({
      code: "RESERVATION_ALREADY_BILLED",
      serverMessage: "ignored",
      details: { existingTransactionCount: 3 },
      isNetworkError: false,
    });
    expect(countThree).toBe(messages.errors.reservationAlreadyBilledWithCount(3));
    expect(countThree).toContain("3 active bills");

    for (const invalidDetails of [
      undefined,
      null,
      {},
      { existingTransactionCount: 0 },
      { existingTransactionCount: -2 },
      { existingTransactionCount: 1.5 },
      { existingTransactionCount: Number.NaN },
      { existingTransactionCount: "2" },
      { existingTransactionCount: { count: 2 } },
      { existingTransactionCount: "Secret Patient" },
    ]) {
      expect(
        mapApiErrorToMessage({
          code: "RESERVATION_ALREADY_BILLED",
          serverMessage: "ignored",
          details: invalidDetails,
          isNetworkError: false,
        }),
      ).toBe(messages.errors.RESERVATION_ALREADY_BILLED);
    }
  });

  it("maps doctor mismatch and void-reason VALIDATION_ERROR messages without returning raw server text or placeholders", () => {
    expect(
      mapApiErrorToMessage({
        code: "VALIDATION_ERROR",
        serverMessage: "Request validation failed",
        details: {
          formErrors: [],
          fieldErrors: {
            doctorId: ["Selected doctor does not match the reservation"],
          },
        },
        isNetworkError: false,
      }),
    ).toBe("Selected doctor does not match the reservation.");

    const voidValidationSamples: Array<[string, string]> = [
      ["Void reason is required", "Void reason is required."],
      [
        "Void reason must be between 5 and 200 characters",
        "Void reason must be between 5 and 200 characters.",
      ],
      [
        "Void reason cannot contain control characters, tabs, or line breaks",
        "Void reason cannot contain control characters, tabs, or line breaks.",
      ],
      [
        "Void reason cannot contain bidirectional control characters",
        "Void reason cannot contain directional control characters.",
      ],
      [
        "Void reason cannot contain zero-width characters",
        "Void reason cannot contain invisible characters.",
      ],
      [
        "Void reason must describe the reason in Arabic or English words",
        "Describe the reason in Arabic or English words.",
      ],
      [
        "Describe the reason in words, without phone numbers",
        "Describe the reason in words, without phone numbers.",
      ],
    ];

    for (const [serverFieldMsg, expectedClientMsg] of voidValidationSamples) {
      expect(
        mapApiErrorToMessage({
          code: "VALIDATION_ERROR",
          serverMessage: "Request validation failed",
          details: {
            formErrors: [],
            fieldErrors: {
              reason: [serverFieldMsg],
            },
          },
          isNetworkError: false,
        }),
      ).toBe(expectedClientMsg);
    }

    // Unmapped server detail or prototype key never leaks
    expect(
      mapApiErrorToMessage({
        code: "VALIDATION_ERROR",
        serverMessage: "toString",
        details: {
          fieldErrors: {
            reason: ["Unmapped raw server string containing Secret Patient"],
          },
        },
        isNetworkError: false,
      }),
    ).toBe(messages.errors.VALIDATION_ERROR);

    for (const value of Object.values(messages.errors)) {
      if (typeof value === "string") {
        expect(value).not.toMatch(/TODO|TBD|\{\{.*\}\}/);
      }
    }
  });

  it("maps TIMEOUT generically and builds over-cap message from details.maxAmountEgp without parsing server text or using the word owed", () => {
    const timeoutMsg = mapApiErrorToMessage({
      code: "TIMEOUT",
      serverMessage: "Raw timeout 999999 EGP",
      isNetworkError: false,
      isTimeout: true,
    });
    expect(timeoutMsg).toBe(messages.errors.TIMEOUT);
    expect(timeoutMsg).not.toContain("999999");

    const overCapMsg = mapApiErrorToMessage({
      code: "VALIDATION_ERROR",
      serverMessage: "amount cannot exceed 999999 EGP (ignored)",
      details: {
        fieldErrors: {
          amount: ["amount cannot exceed 888888 EGP"],
        },
        maxAmountEgp: 500_000,
      },
      isNetworkError: false,
    });
    expect(overCapMsg).toBe("Amount cannot exceed 500,000 EGP.");
    expect(overCapMsg).not.toContain("999999");
    expect(overCapMsg).not.toContain("888888");

    // Non-positive or non-integer maxAmountEgp in details is ignored safely
    for (const badMax of [0, -100, 12.5, "500000", null]) {
      expect(
        mapApiErrorToMessage({
          code: "VALIDATION_ERROR",
          serverMessage: "Request validation failed",
          details: { maxAmountEgp: badMax },
          isNetworkError: false,
        }),
      ).toBe(messages.errors.VALIDATION_ERROR);
    }

    // Never use the word "owed" anywhere in billing messages
    expect(JSON.stringify(messages.billing)).not.toMatch(/\bowed\b/i);
  });

  it("extracts mapped void-reason field errors from details.fieldErrors.reason without leaking raw server text", () => {
    expect(
      extractVoidReasonFieldError({
        fieldErrors: {
          reason: ["Describe the reason in words, without phone numbers"],
        },
      }),
    ).toBe("Describe the reason in words, without phone numbers.");

    expect(
      extractVoidReasonFieldError({
        fieldErrors: {
          reason: ["Unmapped server string Secret Patient 01012345678"],
        },
      }),
    ).toBe(messages.errors.VALIDATION_ERROR);

    expect(
      extractVoidReasonFieldError({
        fieldErrors: {
          branchId: ["Required"],
        },
      }),
    ).toBeNull();

    expect(extractVoidReasonFieldError(undefined)).toBeNull();
    expect(extractVoidReasonFieldError(null)).toBeNull();
    expect(extractVoidReasonFieldError([])).toBeNull();
  });

  it("maps MANAGER_ONLY, PAYOUT_ALREADY_REVERSED, PAYOUT_CLOCK_CONFLICT, and PAYOUT_EXCEEDS_BALANCE safely without leaks or the word owed", () => {
    expect(
      mapApiErrorToMessage({
        code: "MANAGER_ONLY",
        serverMessage: "Raw role message mentioning branch 9",
        isNetworkError: false,
      }),
    ).toBe("Only a manager can do this.");

    expect(
      mapApiErrorToMessage({
        code: "PAYOUT_ALREADY_REVERSED",
        serverMessage: "BR1-PAY-2026-0001 Dr. Salma",
        isNetworkError: false,
      }),
    ).toBe("This payout has already been reversed.");

    const clockMsg = mapApiErrorToMessage({
      code: "PAYOUT_CLOCK_CONFLICT",
      serverMessage: "reversed_at earlier than created_at",
      isNetworkError: false,
    });
    expect(clockMsg).toBe(
      "The payout could not be reversed right now. Please try again in a moment.",
    );
    expect(clockMsg).not.toContain("reversed_at");

    // Positive safe integer -> formatted with commas using formatEgp
    const posMsg = mapApiErrorToMessage({
      code: "PAYOUT_EXCEEDS_BALANCE",
      serverMessage:
        "Reworded server text Dr. Salma submitted 9999 BR1-PAY-2026-0001",
      details: {
        outstandingAmount: 1250,
        doctorName: "Dr. Salma",
        submittedAmount: 9999,
        reference: "BR1-PAY-2026-0001",
      },
      isNetworkError: false,
    });
    expect(posMsg).toBe(
      "That is more than the outstanding balance. At most 1,250 EGP can be paid for this doctor and date.",
    );
    expect(posMsg).not.toContain("Dr. Salma");
    expect(posMsg).not.toContain("9999");
    expect(posMsg).not.toContain("BR1-PAY-");
    expect(posMsg.toLowerCase()).not.toContain("owed");

    // Zero or negative -> neutral none-outstanding message, never shows minus sign or "owed"
    for (const nonPositive of [0, -1, -500]) {
      const msg = mapApiErrorToMessage({
        code: "PAYOUT_EXCEEDS_BALANCE",
        serverMessage: "ignored negative owed text",
        details: { outstandingAmount: nonPositive },
        isNetworkError: false,
      });
      expect(msg).toBe("Nothing is outstanding for this doctor on this date.");
      expect(msg).not.toContain("-");
      expect(msg.toLowerCase()).not.toContain("owed");
    }

    // Missing, malformed, string, decimal, NaN, or unsafe integer -> generic static message
    for (const badDetails of [
      undefined,
      null,
      [],
      "100",
      {},
      { outstandingAmount: "1250" },
      { outstandingAmount: 12.5 },
      { outstandingAmount: Number.NaN },
      { outstandingAmount: Number.POSITIVE_INFINITY },
      { outstandingAmount: Number.MAX_SAFE_INTEGER + 1 },
    ]) {
      const msg = mapApiErrorToMessage({
        code: "PAYOUT_EXCEEDS_BALANCE",
        serverMessage: "ignored",
        details: badDetails,
        isNetworkError: false,
      });
      expect(msg).toBe(
        "That payout is more than the outstanding balance. Reload and try again.",
      );
      expect(msg.toLowerCase()).not.toContain("owed");
    }
  });
});

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  extractVoidReasonFieldError,
  mapApiErrorToMessage,
  mapCsvExportApiErrorToMessage,
  mapPayoutApiErrorToMessage,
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
    // Never mention "payout" or "Reversal reason" anywhere in billing messages
    expect(JSON.stringify(messages.billing)).not.toMatch(/\bpayout\b/i);
    expect(JSON.stringify(messages.billing)).not.toMatch(/reversal reason/i);
  });

  it("extracts mapped void-reason field errors from details.fieldErrors.reason without leaking raw server text and requires a ReasonMessages map", () => {
    expect(
      extractVoidReasonFieldError(
        {
          fieldErrors: {
            reason: ["Describe the reason in words, without phone numbers"],
          },
        },
        messages.billing.voidReasonMessages,
      ),
    ).toBe("Describe the reason in words, without phone numbers.");

    expect(
      extractVoidReasonFieldError(
        {
          fieldErrors: {
            reason: ["Void reason is required"],
          },
        },
        messages.payouts.reversalReasonMessages,
      ),
    ).toBe("Reversal reason is required.");

    expect(
      extractVoidReasonFieldError(
        {
          fieldErrors: {
            reason: ["Unmapped server string Secret Patient 01012345678"],
          },
        },
        messages.billing.voidReasonMessages,
      ),
    ).toBe(messages.billing.voidReasonMessages.genericFallback);

    expect(
      extractVoidReasonFieldError(
        {
          fieldErrors: {
            branchId: ["Required"],
          },
        },
        messages.billing.voidReasonMessages,
      ),
    ).toBeNull();

    expect(
      extractVoidReasonFieldError(undefined, messages.billing.voidReasonMessages),
    ).toBeNull();
    expect(
      extractVoidReasonFieldError(null, messages.billing.voidReasonMessages),
    ).toBeNull();
    expect(
      extractVoidReasonFieldError([], messages.billing.voidReasonMessages),
    ).toBeNull();

    // Type-level check: calling extractVoidReasonFieldError without ReasonMessages fails tsc
    // @ts-expect-error ReasonMessages argument is required
    void (() => extractVoidReasonFieldError({ fieldErrors: { reason: [] } }));
  });

  it("maps payout-specific error codes via mapPayoutApiErrorToMessage without altering Billing/Reception messages", () => {
    // Billing/Reception keep original IDEMPOTENCY_KEY_REUSED and TIMEOUT
    expect(
      mapApiErrorToMessage({
        code: "IDEMPOTENCY_KEY_REUSED",
        serverMessage: "ignored",
        isNetworkError: false,
      }),
    ).toBe("This bill could not be submitted. Please start a new bill.");
    expect(
      mapApiErrorToMessage({
        code: "TIMEOUT",
        serverMessage: "ignored",
        isNetworkError: false,
        isTimeout: true,
      }),
    ).toBe(
      "The request timed out. Please check whether the bill was saved before trying again.",
    );

    // Payouts get payout-specific wording
    const payoutReused = mapPayoutApiErrorToMessage({
      code: "IDEMPOTENCY_KEY_REUSED",
      serverMessage: "ignored",
      isNetworkError: false,
    });
    expect(payoutReused).toBe(
      "This payout could not be submitted. Please start a new payout.",
    );
    expect(payoutReused.toLowerCase()).not.toContain("bill");

    const payoutTimeout = mapPayoutApiErrorToMessage({
      code: "TIMEOUT",
      serverMessage: "ignored",
      isNetworkError: false,
      isTimeout: true,
    });
    expect(payoutTimeout).toBe(
      "The request timed out. Please check whether the payout was saved before trying again.",
    );
    expect(payoutTimeout.toLowerCase()).not.toContain("bill");

    const payoutDoctorNotFound = mapPayoutApiErrorToMessage({
      code: "DOCTOR_NOT_FOUND",
      serverMessage: "ignored",
      isNetworkError: false,
    });
    expect(payoutDoctorNotFound).toBe(
      "The selected doctor was not found in this branch. The balances have been refreshed.",
    );

    // Payout Step 4.6b strings never mention "bill" or "Void reason"
    const { overpaidExplanation: _step46aOverpaidExplanation, ...balancesStep46b } =
      messages.payouts.balances;
    const payoutStringsBundle = JSON.stringify({
      reversalReasonMessages: messages.payouts.reversalReasonMessages,
      errors: messages.payouts.errors,
      payDialog: messages.payouts.payDialog,
      reverseDialog: messages.payouts.reverseDialog,
      balances: balancesStep46b,
      list: messages.payouts.list,
    });
    expect(payoutStringsBundle).not.toMatch(/\bbill\b/i);
    expect(payoutStringsBundle).not.toMatch(/void reason/i);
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

  it("maps EXPORT_TOO_LARGE, EXPORT_BUSY, and EXPORT_TIMEOUT to static strings without maxRows, Retry-After, or leaks, and checks source for display leaks", () => {
    const tooLargeWithDetails = mapApiErrorToMessage({
      code: "EXPORT_TOO_LARGE",
      serverMessage: "Secret patient 150000",
      details: { maxRows: 100000 },
      isNetworkError: false,
    });
    expect(tooLargeWithDetails).toBe(
      "This period has too many rows. Choose a shorter period.",
    );
    expect(tooLargeWithDetails).toBe(messages.errors.EXPORT_TOO_LARGE);
    expect(tooLargeWithDetails).not.toContain("Secret");
    expect(tooLargeWithDetails).not.toMatch(/\d/);

    expect(
      mapApiErrorToMessage({
        code: "EXPORT_TOO_LARGE",
        serverMessage: "ignored",
        isNetworkError: false,
      }),
    ).toBe(messages.errors.EXPORT_TOO_LARGE);

    const busyWithRetryAfter = mapApiErrorToMessage({
      code: "EXPORT_BUSY",
      serverMessage: "ignored",
      retryAfterSeconds: 5,
      isNetworkError: false,
    });
    expect(busyWithRetryAfter).toBe(
      "Another export is running. Try again in a few seconds.",
    );
    expect(busyWithRetryAfter).toBe(messages.errors.EXPORT_BUSY);
    expect(busyWithRetryAfter).not.toMatch(/\d/);

    expect(
      mapApiErrorToMessage({
        code: "EXPORT_BUSY",
        serverMessage: "ignored",
        isNetworkError: false,
      }),
    ).toBe(messages.errors.EXPORT_BUSY);

    const timeoutExportMsg = mapApiErrorToMessage({
      code: "EXPORT_TIMEOUT",
      serverMessage: "Export failed after 60s",
      isNetworkError: false,
    });
    expect(timeoutExportMsg).toBe(
      "The export took too long. Choose a shorter period and try again.",
    );
    expect(timeoutExportMsg).toBe(messages.errors.EXPORT_TIMEOUT);
    expect(timeoutExportMsg).not.toMatch(/\d/);

    // Dedicated CSV export mapper
    for (const exportErr of [
      {
        code: "EXPORT_TOO_LARGE",
        serverMessage: "100000 rows",
        details: { maxRows: 100000 },
        isNetworkError: false,
        expected: "This period has too many rows. Choose a shorter period.",
      },
      {
        code: "EXPORT_BUSY",
        serverMessage: "Retry in 5s",
        retryAfterSeconds: 5,
        isNetworkError: false,
        expected: "Another export is running. Try again in a few seconds.",
      },
      {
        code: "EXPORT_TIMEOUT",
        serverMessage: "Timed out after 60s",
        isNetworkError: false,
        expected: "The export took too long. Choose a shorter period and try again.",
      },
      {
        code: "NETWORK_ERROR",
        serverMessage: "Failed to fetch",
        isNetworkError: true,
        expected:
          "The download did not finish. The file may be incomplete, so try again.",
      },
      {
        code: "TIMEOUT",
        serverMessage: "Timed out at 90s",
        isNetworkError: false,
        isTimeout: true,
        expected:
          "The download did not finish. The file may be incomplete, so try again.",
      },
      {
        code: "TRANSFER_FAILED",
        serverMessage: "Stream destroyed at byte 1234",
        isNetworkError: false,
        expected:
          "The download did not finish. The file may be incomplete, so try again.",
      },
      {
        code: "MANAGER_ONLY",
        serverMessage: "Role changed",
        isNetworkError: false,
        expected: messages.errors.MANAGER_ONLY,
      },
      {
        code: "UNAUTHENTICATED",
        serverMessage: "Expired",
        isNetworkError: false,
        expected: messages.errors.UNAUTHENTICATED,
      },
      {
        code: "UNKNOWN_ERROR",
        serverMessage: "500 Internal error branch 3",
        isNetworkError: false,
        expected: messages.errors.UNKNOWN_ERROR,
      },
    ]) {
      const mapped = mapCsvExportApiErrorToMessage(exportErr);
      expect(mapped).toBe(exportErr.expected);
      expect(mapped).not.toMatch(/\d/);
      expect(mapped).not.toContain("bills_");
      expect(mapped).not.toContain("payouts_");
    }

    // Generic TIMEOUT message remains unchanged
    expect(
      mapApiErrorToMessage({
        code: "TIMEOUT",
        serverMessage: "ignored",
        isNetworkError: false,
        isTimeout: true,
      }),
    ).toBe(
      "The request timed out. Please check whether the bill was saved before trying again.",
    );

    // Grep-style check across production client source: never use maxRows or Retry-After for display text
    const clientSrcRoot = path.resolve(__dirname, "..");
    const stack = [clientSrcRoot];
    while (stack.length > 0) {
      const dir = stack.pop()!;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== "test") {
            stack.push(fullPath);
          }
          continue;
        }
        if (
          !(entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) ||
          entry.name.includes(".test.")
        ) {
          continue;
        }
        const source = fs.readFileSync(fullPath, "utf8");
        const codeWithoutComments = source
          .replace(/\/\*[\s\S]*?\*\//g, "")
          .replace(/\/\/.*$/gm, "");
        expect(codeWithoutComments).not.toContain("maxRows");
        expect(codeWithoutComments).not.toContain("Retry-After");
        if (fullPath.includes(`${path.sep}reports`)) {
          expect(codeWithoutComments).not.toContain("retryAfterSeconds");
        }
      }
    }
    const messagesSource = fs.readFileSync(
      path.resolve(__dirname, "./messages.ts"),
      "utf8",
    );
    const exportSectionStart = messagesSource.indexOf('case "EXPORT_TOO_LARGE"');
    const exportSectionEnd = messagesSource.indexOf('case "NOT_FOUND"');
    expect(exportSectionStart).toBeGreaterThan(-1);
    expect(exportSectionEnd).toBeGreaterThan(exportSectionStart);
    expect(
      messagesSource.slice(exportSectionStart, exportSectionEnd),
    ).not.toContain("retryAfterSeconds");
  });

  it("matches shared/csv-labels-fixture.json for patient sources, payment methods, payout methods, and statuses", () => {
    const fixturePath = path.resolve(
      __dirname,
      "../../../shared/csv-labels-fixture.json",
    );
    const fixture = JSON.parse(fs.readFileSync(fixturePath, "utf8")) as {
      patientSources: Record<string, string>;
      paymentMethods: Record<string, string>;
      payoutMethods: Record<string, string>;
      statuses: Record<string, string>;
    };

    expect(messages.billing.patientSources).toEqual(fixture.patientSources);
    expect(messages.billing.paymentMethods).toEqual(fixture.paymentMethods);
    expect(messages.payouts.list.methods).toEqual(fixture.payoutMethods);
    expect({
      active: messages.users.statusActive,
      voided: messages.billing.list.voidedTag,
      reversed: messages.payouts.list.reversedTag,
    }).toEqual(fixture.statuses);
  });
});

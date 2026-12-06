import { describe, expect, it } from "vitest";
import { ApiError } from "../api/client";
import { messages } from "../i18n/messages";
import {
  mapServerPayoutValidationErrors,
  validatePayoutDraft,
} from "./payoutValidation";

describe("payoutValidation", () => {
  it("accepts Arabic-Indic and ASCII whole EGP amounts within balance and limit", () => {
    const ascii = validatePayoutDraft({
      amountInput: "500",
      method: "cash",
      outstandingAmount: 600,
      maxTransactionAmountEgp: 10_000,
    });
    expect(ascii.isValid).toBe(true);
    expect(ascii.parsedAmount).toBe(500);
    expect(ascii.amountError).toBeNull();
    expect(ascii.methodError).toBeNull();
    expect(ascii.missingSteps).toEqual([]);

    const arabic = validatePayoutDraft({
      amountInput: "٥٠٠",
      method: "bank_transfer",
      outstandingAmount: 500,
      maxTransactionAmountEgp: 10_000,
    });
    expect(arabic.isValid).toBe(true);
    expect(arabic.parsedAmount).toBe(500);
  });

  it("rejects empty, zero, decimals, signs, above outstanding, and above billing limit", () => {
    expect(
      validatePayoutDraft({
        amountInput: "",
        method: null,
        outstandingAmount: 600,
        maxTransactionAmountEgp: 10_000,
      }),
    ).toMatchObject({
      isValid: false,
      amountError: messages.payouts.payDialog.validation.amountRequired,
      methodError: messages.payouts.payDialog.validation.methodRequired,
      missingSteps: [
        messages.payouts.payDialog.missingAmount,
        messages.payouts.payDialog.missingMethod,
      ],
    });

    expect(
      validatePayoutDraft({
        amountInput: "0",
        method: "cash",
        outstandingAmount: 600,
        maxTransactionAmountEgp: 10_000,
      }).amountError,
    ).toBe(messages.payouts.payDialog.validation.amountMustBePositive);

    expect(
      validatePayoutDraft({
        amountInput: "100.5",
        method: "cash",
        outstandingAmount: 600,
        maxTransactionAmountEgp: 10_000,
      }).amountError,
    ).toBe(messages.payouts.payDialog.validation.amountDecimalsRejected);

    expect(
      validatePayoutDraft({
        amountInput: "-100",
        method: "cash",
        outstandingAmount: 600,
        maxTransactionAmountEgp: 10_000,
      }).amountError,
    ).toBe(messages.payouts.payDialog.validation.amountInvalidFormat);

    expect(
      validatePayoutDraft({
        amountInput: "+100",
        method: "cash",
        outstandingAmount: 600,
        maxTransactionAmountEgp: 10_000,
      }).amountError,
    ).toBe(messages.payouts.payDialog.validation.amountInvalidFormat);

    expect(
      validatePayoutDraft({
        amountInput: "700",
        method: "cash",
        outstandingAmount: 600,
        maxTransactionAmountEgp: 10_000,
      }).amountError,
    ).toBe("At most 600 EGP can be paid for this doctor and date.");

    expect(
      validatePayoutDraft({
        amountInput: "1500",
        method: "cash",
        outstandingAmount: 2000,
        maxTransactionAmountEgp: 1000,
      }).amountError,
    ).toBe(
      "At most 1,000 EGP can be recorded in one payout. Enter a smaller amount.",
    );
  });

  it("maps server VALIDATION_ERROR fieldErrors including details.maxAmountEgp safely", () => {
    const mappedOverCap = mapServerPayoutValidationErrors(
      new ApiError({
        status: 400,
        code: "VALIDATION_ERROR",
        serverMessage: "Raw server secret",
        details: {
          fieldErrors: { amount: ["amount cannot exceed 500000 EGP"] },
          maxAmountEgp: 500_000,
        },
      }),
    );
    expect(mappedOverCap).toEqual({
      amountError:
        "At most 500,000 EGP can be recorded in one payout. Enter a smaller amount.",
      methodError: null,
      formError: null,
      firstErrorField: "amount",
    });

    const mappedMethod = mapServerPayoutValidationErrors(
      new ApiError({
        status: 400,
        code: "VALIDATION_ERROR",
        serverMessage: "Request validation failed",
        details: {
          fieldErrors: { method: ["Invalid enum value"] },
        },
      }),
    );
    expect(mappedMethod).toEqual({
      amountError: null,
      methodError: messages.payouts.payDialog.validation.methodRequired,
      formError: null,
      firstErrorField: "method",
    });
  });
});

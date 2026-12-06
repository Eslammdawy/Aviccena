import { describe, expect, it } from "vitest";
import { ApiError } from "../api/client";
import { messages } from "../i18n/messages";
import {
  mapServerTransactionValidationErrors,
  parsePercentageToBasisPoints,
  parseWholeEgpAmount,
  validateNewBillDraft,
} from "./billingValidation";

describe("billing numeric parsing and draft validation", () => {
  it("parses whole EGP amounts in ASCII, Arabic-Indic, and Extended Arabic-Indic digits and rejects invalid formats", () => {
    expect(parseWholeEgpAmount("250", 1_000_000)).toEqual({
      ok: true,
      value: 250,
    });
    expect(parseWholeEgpAmount(" ١٢٥٠ ", 1_000_000)).toEqual({
      ok: true,
      value: 1250,
    });
    expect(parseWholeEgpAmount("۵۰۰", 1_000_000)).toEqual({
      ok: true,
      value: 500,
    });
    // Without a loaded limit, valid positive whole numbers are accepted
    expect(parseWholeEgpAmount("2000000", null)).toEqual({
      ok: true,
      value: 2_000_000,
    });

    for (const invalid of [
      "1,250",
      "EGP 500",
      "500 EGP",
      "-5",
      "+50",
      "12.5",
      "12٫5",
      "1e3",
      "1 000",
      "٠",
      "0",
      "000",
      "abc",
    ]) {
      const res = parseWholeEgpAmount(invalid, 1_000_000);
      expect(res.ok, `expected rejection for "${invalid}"`).toBe(false);
    }

    const overCap = parseWholeEgpAmount("1000001", 1_000_000);
    expect(overCap.ok).toBe(false);
    if (!overCap.ok) {
      expect(overCap.reason).toBe("exceeds_max");
      expect(overCap.error).toContain("1,000,000 EGP");
    }
  });

  it("parses percentages with integer math only across digit systems and decimal separators", () => {
    expect(parsePercentageToBasisPoints("30", { required: true })).toEqual({
      ok: true,
      basisPoints: 3000,
    });
    expect(parsePercentageToBasisPoints("٣٠", { required: true })).toEqual({
      ok: true,
      basisPoints: 3000,
    });
    expect(parsePercentageToBasisPoints("33.33", { required: true })).toEqual({
      ok: true,
      basisPoints: 3333,
    });
    expect(parsePercentageToBasisPoints("٣٣٫٣٣", { required: true })).toEqual({
      ok: true,
      basisPoints: 3333,
    });
    expect(parsePercentageToBasisPoints("۳۰.۵", { required: true })).toEqual({
      ok: true,
      basisPoints: 3050,
    });
    expect(parsePercentageToBasisPoints("0.05", { required: true })).toEqual({
      ok: true,
      basisPoints: 5,
    });
    expect(parsePercentageToBasisPoints("100.00", { required: true })).toEqual({
      ok: true,
      basisPoints: 10_000,
    });
    expect(parsePercentageToBasisPoints("", { required: false })).toEqual({
      ok: true,
      basisPoints: 0,
    });

    for (const bad of [
      "30,5",
      "33.333",
      "101",
      "100.01",
      "-1",
      "1e1",
      ".5",
      "30.",
      "30..5",
      "30%",
    ]) {
      const res = parsePercentageToBasisPoints(bad, { required: true });
      expect(res.ok, `expected rejection for "${bad}"`).toBe(false);
    }
  });

  it("attaches combined-over-100 error to vezeetaPercent and lists missing fields", () => {
    const combinedOver = validateNewBillDraft(
      {
        doctorId: "1",
        reservationId: null,
        amountInput: "500",
        patientSource: "vezeeta",
        clinicPercentInput: "70",
        vezeetaPercentInput: "30.01",
        paymentMethod: "cash",
      },
      1_000_000,
    );

    expect(combinedOver.isValid).toBe(false);
    expect(combinedOver.fieldErrors.clinicPercent).toBeUndefined();
    expect(combinedOver.fieldErrors.vezeetaPercent).toBe(
      messages.billing.newBill.validation.combinedPercentExceeds100,
    );

    const incomplete = validateNewBillDraft(
      {
        doctorId: "",
        reservationId: null,
        amountInput: "",
        patientSource: null,
        clinicPercentInput: "",
        vezeetaPercentInput: "0",
        paymentMethod: null,
      },
      1_000_000,
    );
    expect(incomplete.isValid).toBe(false);
    expect(incomplete.missingFieldLabels).toEqual([
      messages.billing.newBill.fieldNames.doctor,
      messages.billing.newBill.fieldNames.amount,
      messages.billing.newBill.fieldNames.patientSource,
      messages.billing.newBill.fieldNames.clinicPercent,
      messages.billing.newBill.fieldNames.paymentMethod,
    ]);
  });

  it("maps server VALIDATION_ERROR details including doctorId mismatch and maxAmountEgp", () => {
    const doctorMismatch = mapServerTransactionValidationErrors(
      new ApiError({
        status: 400,
        code: "VALIDATION_ERROR",
        serverMessage: "Request validation failed",
        details: {
          fieldErrors: {
            doctorId: ["Selected doctor does not match the reservation"],
          },
        },
      }),
      false,
    );
    expect(doctorMismatch.fieldErrors.doctorId).toBe(
      messages.billing.newBill.validation.doctorMismatch,
    );
    expect(doctorMismatch.firstErrorField).toBe("doctorId");

    const overMax = mapServerTransactionValidationErrors(
      new ApiError({
        status: 400,
        code: "VALIDATION_ERROR",
        serverMessage: "Request validation failed",
        details: {
          fieldErrors: {
            amount: ["amount cannot exceed 500000 EGP"],
          },
          maxAmountEgp: 500_000,
        },
      }),
      false,
    );
    expect(overMax.fieldErrors.amount).toBe("Amount cannot exceed 500,000 EGP.");
    expect(overMax.firstErrorField).toBe("amount");
  });
});

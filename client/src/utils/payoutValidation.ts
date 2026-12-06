import type { ApiError } from "../api/client";
import type { PayoutMethod } from "../api/types";
import { extractMaxAmountEgp, messages } from "../i18n/messages";
import { formatEgp } from "./billingFormat";
import { parseWholeEgpAmount } from "./billingValidation";

export type PayoutFieldKey = "amount" | "method";

export interface PayoutDraftValidationInput {
  amountInput: string;
  method: PayoutMethod | null;
  outstandingAmount: number;
  maxTransactionAmountEgp: number | null;
}

export interface PayoutDraftValidationResult {
  isValid: boolean;
  parsedAmount: number | null;
  amountError: string | null;
  amountErrorCategory:
    | "required"
    | "decimal"
    | "invalid_format"
    | "must_be_positive"
    | "exceeds_limit"
    | "exceeds_balance"
    | null;
  methodError: string | null;
  missingSteps: string[];
}

/**
 * Validates the Pay Doctor form draft using the shared whole-EGP parser
 * (`parseWholeEgpAmount`) and payout-specific limits and wording.
 */
export function validatePayoutDraft(
  input: PayoutDraftValidationInput,
): PayoutDraftValidationResult {
  const v = messages.payouts.payDialog.validation;
  const parsed = parseWholeEgpAmount(input.amountInput, null);

  let parsedAmount: number | null = null;
  let amountError: string | null = null;
  let amountErrorCategory: PayoutDraftValidationResult["amountErrorCategory"] =
    null;

  if (!parsed.ok) {
    switch (parsed.reason) {
      case "required":
        amountErrorCategory = "required";
        amountError = v.amountRequired;
        break;
      case "decimal":
        amountErrorCategory = "decimal";
        amountError = v.amountDecimalsRejected;
        break;
      case "must_be_positive":
        amountErrorCategory = "must_be_positive";
        amountError = v.amountMustBePositive;
        break;
      case "exceeds_max":
      case "invalid_format":
      default:
        amountErrorCategory = "invalid_format";
        amountError = v.amountInvalidFormat;
        break;
    }
  } else {
    parsedAmount = parsed.value;
    if (input.outstandingAmount <= 0) {
      amountError = messages.errors.PAYOUT_EXCEEDS_BALANCE_NONE_OUTSTANDING;
      amountErrorCategory = "exceeds_balance";
    } else if (
      input.maxTransactionAmountEgp !== null &&
      parsed.value > input.maxTransactionAmountEgp
    ) {
      amountError = v.amountExceedsLimit(
        formatEgp(input.maxTransactionAmountEgp),
      );
      amountErrorCategory = "exceeds_limit";
    } else if (parsed.value > input.outstandingAmount) {
      amountError = v.amountExceedsBalance(formatEgp(input.outstandingAmount));
      amountErrorCategory = "exceeds_balance";
    }
  }

  const methodError = input.method === null ? v.methodRequired : null;

  const missingSteps: string[] = [];
  if (amountError !== null) {
    missingSteps.push(messages.payouts.payDialog.missingAmount);
  }
  if (methodError !== null) {
    missingSteps.push(messages.payouts.payDialog.missingMethod);
  }

  return {
    isValid:
      amountError === null && methodError === null && parsedAmount !== null,
    parsedAmount,
    amountError,
    amountErrorCategory,
    methodError,
    missingSteps,
  };
}

export interface ServerPayoutValidationMappingResult {
  amountError: string | null;
  methodError: string | null;
  formError: string | null;
  firstErrorField: PayoutFieldKey | null;
}

function mapAmountFieldServerError(
  rawMsg: string,
  maxAmountEgp: number | null,
): string {
  const v = messages.payouts.payDialog.validation;
  if (maxAmountEgp !== null) {
    return v.amountExceedsLimit(formatEgp(maxAmountEgp));
  }
  if (rawMsg === "amount must be a positive whole number of EGP") {
    return v.amountMustBePositive;
  }
  if (rawMsg === "amount must be a whole number of EGP") {
    return v.amountDecimalsRejected;
  }
  return v.amountInvalidFormat;
}

/**
 * Maps a server `400 VALIDATION_ERROR` response from `POST /api/payouts` to
 * payout dialog field errors without leaking raw server text.
 */
export function mapServerPayoutValidationErrors(
  err: ApiError,
): ServerPayoutValidationMappingResult {
  const maxAmountEgp = extractMaxAmountEgp(err.details);
  const detailsObj =
    typeof err.details === "object" &&
    err.details !== null &&
    !Array.isArray(err.details)
      ? (err.details as { fieldErrors?: unknown })
      : null;
  const rawFieldErrors =
    detailsObj &&
    typeof detailsObj.fieldErrors === "object" &&
    detailsObj.fieldErrors !== null &&
    !Array.isArray(detailsObj.fieldErrors)
      ? (detailsObj.fieldErrors as Record<string, unknown>)
      : null;

  let amountError: string | null = null;
  let methodError: string | null = null;
  let hasOtherFieldError = false;

  if (rawFieldErrors) {
    const amountList = rawFieldErrors.amount;
    if (Array.isArray(amountList) && amountList.length > 0) {
      const firstRaw = typeof amountList[0] === "string" ? amountList[0] : "";
      amountError = mapAmountFieldServerError(firstRaw, maxAmountEgp);
    }

    const methodList = rawFieldErrors.method;
    if (Array.isArray(methodList) && methodList.length > 0) {
      methodError = messages.payouts.payDialog.validation.methodRequired;
    }

    for (const key of Object.keys(rawFieldErrors)) {
      if (key !== "amount" && key !== "method") {
        const list = rawFieldErrors[key];
        if (Array.isArray(list) && list.length > 0) {
          hasOtherFieldError = true;
        }
      }
    }
  }

  if (amountError === null && maxAmountEgp !== null) {
    amountError = messages.payouts.payDialog.validation.amountExceedsLimit(
      formatEgp(maxAmountEgp),
    );
  }

  const firstErrorField: PayoutFieldKey | null =
    amountError !== null ? "amount" : methodError !== null ? "method" : null;

  const formError =
    firstErrorField === null
      ? hasOtherFieldError
        ? messages.errors.VALIDATION_ERROR
        : messages.errors.VALIDATION_ERROR
      : null;

  return {
    amountError,
    methodError,
    formError,
    firstErrorField,
  };
}

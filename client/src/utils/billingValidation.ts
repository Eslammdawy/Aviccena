import type { ApiError } from "../api/client";
import type { PatientSource, PaymentMethod } from "../api/types";
import { extractMaxAmountEgp, messages } from "../i18n/messages";
import { formatEgp } from "./billingFormat";

export type NewBillFieldKey =
  | "doctorId"
  | "reservationId"
  | "amount"
  | "patientSource"
  | "clinicPercent"
  | "vezeetaPercent"
  | "paymentMethod";

export type NewBillFieldErrors = Partial<Record<NewBillFieldKey, string>>;

export type ParsedAmountResult =
  | { ok: true; value: number }
  | {
      ok: false;
      reason:
        | "required"
        | "decimal"
        | "invalid_format"
        | "must_be_positive"
        | "exceeds_max";
      error: string;
    };

export type ParsedBasisPointsResult =
  | { ok: true; basisPoints: number }
  | {
      ok: false;
      reason: "required" | "invalid_format" | "too_many_decimals" | "out_of_range";
      error: string;
    };

export interface ValidatedNewBillFields {
  doctorId: number;
  reservationId: number | null;
  amount: number;
  patientSource: PatientSource;
  clinicRateBp: number;
  platformRateBp: number;
  paymentMethod: PaymentMethod;
}

export interface NewBillValidationResult {
  isValid: boolean;
  fieldErrors: NewBillFieldErrors;
  missingFieldLabels: string[];
  parsedAmount: number | null;
  parsedClinicRateBp: number | null;
  parsedPlatformRateBp: number | null;
  validatedFields: ValidatedNewBillFields | null;
}

const ASCII_DIGITS_ONLY_REGEX = /^[0-9]+$/;
const ALL_ZERO_DIGITS_REGEX = /^0+$/;
const PERCENTAGE_SYNTAX_REGEX = /^([0-9]+)(?:\.([0-9]*))?$/;

/**
 * Converts Arabic-Indic (`\u0660-\u0669`) and Extended Arabic-Indic (`\u06F0-\u06F9`)
 * digits to ASCII `0-9` while leaving all other characters unchanged so invalid
 * characters (commas, currency text, signs, internal spaces, etc.) are rejected cleanly.
 */
export function normalizeIndicDigits(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code >= 0x0660 && code <= 0x0669) {
      out += String.fromCharCode(0x30 + (code - 0x0660));
    } else if (code >= 0x06f0 && code <= 0x06f9) {
      out += String.fromCharCode(0x30 + (code - 0x06f0));
    } else {
      out += raw[i];
    }
  }
  return out;
}

export function parseWholeEgpAmount(
  raw: string,
  maxAmountEgp: number | null,
): ParsedAmountResult {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return {
      ok: false,
      reason: "required",
      error: messages.billing.newBill.validation.amountRequired,
    };
  }

  const ascii = normalizeIndicDigits(trimmed);

  if (!ASCII_DIGITS_ONLY_REGEX.test(ascii)) {
    if (/^[0-9]+(?:[.٫][0-9]*)$/.test(ascii) || /^[.٫][0-9]+$/.test(ascii)) {
      return {
        ok: false,
        reason: "decimal",
        error: messages.billing.newBill.validation.amountDecimalsRejected,
      };
    }
    return {
      ok: false,
      reason: "invalid_format",
      error: messages.billing.newBill.validation.amountInvalidFormat,
    };
  }

  if (ALL_ZERO_DIGITS_REGEX.test(ascii)) {
    return {
      ok: false,
      reason: "must_be_positive",
      error: messages.billing.newBill.validation.amountMustBePositive,
    };
  }

  const big = BigInt(ascii);
  if (maxAmountEgp !== null && big > BigInt(maxAmountEgp)) {
    return {
      ok: false,
      reason: "exceeds_max",
      error: messages.billing.newBill.validation.amountExceedsMax(
        formatEgp(maxAmountEgp),
      ),
    };
  }

  if (big > BigInt(Number.MAX_SAFE_INTEGER)) {
    return {
      ok: false,
      reason: "invalid_format",
      error: messages.billing.newBill.validation.amountInvalidFormat,
    };
  }

  return {
    ok: true,
    value: Number(big),
  };
}

export function parsePercentageToBasisPoints(
  raw: string,
  options: { required: boolean },
): ParsedBasisPointsResult {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    if (options.required) {
      return {
        ok: false,
        reason: "required",
        error: messages.billing.newBill.validation.clinicPercentRequired,
      };
    }
    return { ok: true, basisPoints: 0 };
  }

  const normalized = normalizeIndicDigits(trimmed).replace(/\u066B/g, ".");
  const match = PERCENTAGE_SYNTAX_REGEX.exec(normalized);
  if (!match) {
    return {
      ok: false,
      reason: "invalid_format",
      error: messages.billing.newBill.validation.percentInvalidFormat,
    };
  }

  const intPart = match[1] ?? "";
  const fracPart = match[2];

  // Reject trailing decimal point with no digits (e.g. "30.")
  if (normalized.endsWith(".")) {
    return {
      ok: false,
      reason: "invalid_format",
      error: messages.billing.newBill.validation.percentInvalidFormat,
    };
  }

  if (fracPart !== undefined && fracPart.length > 2) {
    return {
      ok: false,
      reason: "too_many_decimals",
      error: messages.billing.newBill.validation.percentTooManyDecimals,
    };
  }

  const intBig = BigInt(intPart);
  if (intBig > 100n) {
    return {
      ok: false,
      reason: "out_of_range",
      error: messages.billing.newBill.validation.percentOutOfRange,
    };
  }

  const paddedFrac = (fracPart ?? "").padEnd(2, "0");
  const fracValue = Number(paddedFrac);
  const basisPoints = Number(intBig) * 100 + fracValue;

  if (basisPoints < 0 || basisPoints > 10_000) {
    return {
      ok: false,
      reason: "out_of_range",
      error: messages.billing.newBill.validation.percentOutOfRange,
    };
  }

  return {
    ok: true,
    basisPoints,
  };
}

export interface NewBillDraftValidationInput {
  doctorId: string;
  reservationId: number | null;
  amountInput: string;
  patientSource: PatientSource | null;
  clinicPercentInput: string;
  vezeetaPercentInput: string;
  paymentMethod: PaymentMethod | null;
}

export function validateNewBillDraft(
  draft: NewBillDraftValidationInput,
  maxAmountEgp: number | null,
): NewBillValidationResult {
  const fieldErrors: NewBillFieldErrors = {};
  const missingFieldLabels: string[] = [];

  const parsedDoctorId = Number(draft.doctorId);
  const doctorValid =
    draft.doctorId !== "" &&
    Number.isSafeInteger(parsedDoctorId) &&
    parsedDoctorId > 0;
  if (!doctorValid) {
    fieldErrors.doctorId = messages.billing.newBill.validation.doctorRequired;
    missingFieldLabels.push(messages.billing.newBill.fieldNames.doctor);
  }

  const amountResult = parseWholeEgpAmount(draft.amountInput, maxAmountEgp);
  if (!amountResult.ok) {
    fieldErrors.amount = amountResult.error;
    missingFieldLabels.push(messages.billing.newBill.fieldNames.amount);
  }

  if (draft.patientSource === null) {
    fieldErrors.patientSource =
      messages.billing.newBill.validation.patientSourceRequired;
    missingFieldLabels.push(messages.billing.newBill.fieldNames.patientSource);
  }

  const clinicResult = parsePercentageToBasisPoints(draft.clinicPercentInput, {
    required: true,
  });
  if (!clinicResult.ok) {
    fieldErrors.clinicPercent = clinicResult.error;
    missingFieldLabels.push(messages.billing.newBill.fieldNames.clinicPercent);
  }

  let platformRateBp: number | null = 0;
  if (draft.patientSource === "vezeeta") {
    const vezeetaResult = parsePercentageToBasisPoints(
      draft.vezeetaPercentInput,
      { required: false },
    );
    if (!vezeetaResult.ok) {
      fieldErrors.vezeetaPercent = vezeetaResult.error;
      platformRateBp = null;
      missingFieldLabels.push(messages.billing.newBill.fieldNames.vezeetaPercent);
    } else {
      platformRateBp = vezeetaResult.basisPoints;
      if (
        clinicResult.ok &&
        clinicResult.basisPoints + vezeetaResult.basisPoints > 10_000
      ) {
        fieldErrors.vezeetaPercent =
          messages.billing.newBill.validation.combinedPercentExceeds100;
        missingFieldLabels.push(
          messages.billing.newBill.fieldNames.vezeetaPercent,
        );
      }
    }
  }

  if (draft.paymentMethod === null) {
    fieldErrors.paymentMethod =
      messages.billing.newBill.validation.paymentMethodRequired;
    missingFieldLabels.push(messages.billing.newBill.fieldNames.paymentMethod);
  }

  const isValid =
    doctorValid &&
    amountResult.ok &&
    draft.patientSource !== null &&
    clinicResult.ok &&
    platformRateBp !== null &&
    fieldErrors.vezeetaPercent === undefined &&
    draft.paymentMethod !== null;

  return {
    isValid,
    fieldErrors,
    missingFieldLabels,
    parsedAmount: amountResult.ok ? amountResult.value : null,
    parsedClinicRateBp: clinicResult.ok ? clinicResult.basisPoints : null,
    parsedPlatformRateBp: platformRateBp,
    validatedFields:
      isValid &&
      amountResult.ok &&
      draft.patientSource !== null &&
      clinicResult.ok &&
      platformRateBp !== null &&
      draft.paymentMethod !== null
        ? {
            doctorId: parsedDoctorId,
            reservationId: draft.reservationId,
            amount: amountResult.value,
            patientSource: draft.patientSource,
            clinicRateBp: clinicResult.basisPoints,
            platformRateBp,
            paymentMethod: draft.paymentMethod,
          }
        : null,
  };
}

export interface ServerValidationMappingResult {
  fieldErrors: NewBillFieldErrors;
  formError: string | null;
  firstErrorField: NewBillFieldKey | null;
}

const ORDERED_VALIDATION_FIELDS: readonly NewBillFieldKey[] = [
  "doctorId",
  "reservationId",
  "amount",
  "patientSource",
  "clinicPercent",
  "vezeetaPercent",
  "paymentMethod",
];

function mapSingleServerFieldError(
  serverKey: string,
  rawMsg: string,
  maxAmountEgp: number | null,
  isVezeetaSource: boolean,
): { targetField: NewBillFieldKey | null; clientMessage: string } {
  if (serverKey === "doctorId") {
    const clientMessage =
      rawMsg === "Selected doctor does not match the reservation"
        ? messages.billing.newBill.validation.doctorMismatch
        : messages.billing.newBill.validation.doctorRequired;
    return { targetField: "doctorId", clientMessage };
  }
  if (serverKey === "reservationId") {
    return {
      targetField: "reservationId",
      clientMessage: messages.errors.VALIDATION_ERROR,
    };
  }
  if (serverKey === "amount") {
    if (maxAmountEgp !== null) {
      return {
        targetField: "amount",
        clientMessage: messages.billing.newBill.validation.amountExceedsMax(
          formatEgp(maxAmountEgp),
        ),
      };
    }
    if (rawMsg === "amount must be a positive whole number of EGP") {
      return {
        targetField: "amount",
        clientMessage: messages.billing.newBill.validation.amountMustBePositive,
      };
    }
    if (rawMsg === "amount must be a whole number of EGP") {
      return {
        targetField: "amount",
        clientMessage:
          messages.billing.newBill.validation.amountDecimalsRejected,
      };
    }
    return {
      targetField: "amount",
      clientMessage: messages.billing.newBill.validation.amountInvalidFormat,
    };
  }
  if (serverKey === "patientSource") {
    return {
      targetField: "patientSource",
      clientMessage: messages.billing.newBill.validation.patientSourceRequired,
    };
  }
  if (serverKey === "clinicRateBp") {
    if (
      rawMsg === "Combined clinicRateBp and platformRateBp cannot exceed 10000"
    ) {
      return {
        targetField: isVezeetaSource ? "vezeetaPercent" : "clinicPercent",
        clientMessage:
          messages.billing.newBill.validation.combinedPercentExceeds100,
      };
    }
    return {
      targetField: "clinicPercent",
      clientMessage: messages.billing.newBill.validation.percentInvalidFormat,
    };
  }
  if (serverKey === "platformRateBp") {
    return {
      targetField: "vezeetaPercent",
      clientMessage: messages.billing.newBill.validation.percentInvalidFormat,
    };
  }
  if (serverKey === "paymentMethod") {
    return {
      targetField: "paymentMethod",
      clientMessage: messages.billing.newBill.validation.paymentMethodRequired,
    };
  }

  return {
    targetField: null,
    clientMessage: messages.errors.VALIDATION_ERROR,
  };
}

export function mapServerTransactionValidationErrors(
  err: ApiError,
  isVezeetaSource: boolean,
): ServerValidationMappingResult {
  const fieldErrors: NewBillFieldErrors = {};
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

  if (rawFieldErrors) {
    for (const [key, value] of Object.entries(rawFieldErrors)) {
      if (!Array.isArray(value) || value.length === 0) {
        continue;
      }
      const firstRaw = typeof value[0] === "string" ? value[0] : "";
      const mapped = mapSingleServerFieldError(
        key,
        firstRaw,
        maxAmountEgp,
        isVezeetaSource,
      );
      if (mapped.targetField !== null && !fieldErrors[mapped.targetField]) {
        fieldErrors[mapped.targetField] = mapped.clientMessage;
      }
    }
  }

  let firstErrorField: NewBillFieldKey | null = null;
  for (const key of ORDERED_VALIDATION_FIELDS) {
    if (fieldErrors[key]) {
      firstErrorField = key;
      break;
    }
  }

  const formError =
    firstErrorField === null
      ? maxAmountEgp !== null
        ? messages.billing.newBill.validation.amountExceedsMax(
            formatEgp(maxAmountEgp),
          )
        : messages.errors.VALIDATION_ERROR
      : null;

  return {
    fieldErrors,
    formError,
    firstErrorField,
  };
}

import { z } from "zod";
import {
  DEFAULT_MAX_TRANSACTION_AMOUNT_EGP,
  MAX_CONFIGURABLE_TRANSACTION_AMOUNT_EGP,
} from "../config/env.js";
import type { PatientSource } from "../domain/split.js";
import { countCodePoints } from "./auth.js";
import {
  branchIdNumberSchema,
  patientSourceSchema,
  paymentMethodSchema,
} from "./domain.js";
import { doctorIdNumberSchema } from "./reservations.js";
import { normalizeText, validateTextHygiene } from "./textHygiene.js";

export type { PatientSource };
export type PaymentMethod = z.infer<typeof paymentMethodSchema>;
export type BillableReservationStatus = "booked" | "completed" | "no_show";

/**
 * Standard 36-character hyphenated RFC 4122/9562 UUID (versions 1-8, variant 8/9/a/b).
 * Rejects nil UUID, braces, `urn:uuid:` prefix, missing hyphens, and any whitespace.
 * Normalizes valid UUIDs to lowercase without echoing the submitted value on errors.
 */
const RFC_UUID_REGEX =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$/;

export const idempotencyKeySchema = z
  .string({
    required_error: "idempotencyKey is required",
    invalid_type_error: "idempotencyKey must be a valid UUID",
  })
  .regex(RFC_UUID_REGEX, "idempotencyKey must be a valid UUID")
  .transform((value) => value.toLowerCase());

export function createTransactionRequestSchema(
  maxAmountEgp: number = DEFAULT_MAX_TRANSACTION_AMOUNT_EGP,
) {
  if (
    !Number.isSafeInteger(maxAmountEgp) ||
    maxAmountEgp < 1 ||
    maxAmountEgp > MAX_CONFIGURABLE_TRANSACTION_AMOUNT_EGP
  ) {
    throw new Error(
      `maxAmountEgp must be an integer between 1 and ${MAX_CONFIGURABLE_TRANSACTION_AMOUNT_EGP}`,
    );
  }

  return z
    .object({
      branchId: branchIdNumberSchema,
      idempotencyKey: idempotencyKeySchema,
      doctorId: doctorIdNumberSchema,
      reservationId: z
        .number()
        .int("reservationId must be an integer")
        .positive("reservationId must be a positive integer")
        .safe("reservationId must be a safe integer")
        .nullable()
        .optional()
        .default(null),
      amount: z
        .number()
        .int("amount must be a whole number of EGP")
        .positive("amount must be a positive whole number of EGP")
        .safe("amount must be a safe integer")
        .max(maxAmountEgp, `amount cannot exceed ${maxAmountEgp} EGP`),
      patientSource: patientSourceSchema,
      clinicRateBp: z
        .number()
        .int("clinicRateBp must be an integer")
        .min(0, "clinicRateBp must be between 0 and 10000")
        .max(10_000, "clinicRateBp must be between 0 and 10000"),
      platformRateBp: z
        .number()
        .int("platformRateBp must be an integer")
        .min(0, "platformRateBp must be between 0 and 10000")
        .max(10_000, "platformRateBp must be between 0 and 10000")
        .optional()
        .default(0),
      paymentMethod: paymentMethodSchema,
      confirmDuplicate: z.boolean().optional().default(false),
    })
    .strict()
    .superRefine((data, ctx) => {
      if (data.patientSource !== "vezeeta" && data.platformRateBp !== 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["platformRateBp"],
          message: "platformRateBp must be 0 unless patientSource is vezeeta",
        });
      }

      if (data.clinicRateBp + data.platformRateBp > 10_000) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["clinicRateBp"],
          message: "Combined clinicRateBp and platformRateBp cannot exceed 10000",
        });
      }

      if (data.confirmDuplicate === true && data.reservationId === null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["confirmDuplicate"],
          message: "confirmDuplicate cannot be true without a reservationId",
        });
      }
    });
}

export type CreateTransactionRequest = z.infer<
  ReturnType<typeof createTransactionRequestSchema>
>;

export interface SerializableTransactionRow {
  readonly id: number;
  readonly reference: string;
  readonly branch_id: number;
  readonly doctor_id: number;
  readonly reservation_id: number | null;
  readonly business_date: string;
  readonly amount: number;
  readonly clinic_amount: number;
  readonly platform_amount: number;
  readonly doctor_amount: number;
  readonly clinic_rate_bp: number;
  readonly platform_rate_bp: number;
  readonly doctor_rate_bp: number;
  readonly patient_source: PatientSource;
  readonly payment_method: PaymentMethod;
  readonly created_at: string;
}

export interface SerializableTransactionReservationRow {
  readonly status: "booked" | "completed" | "cancelled" | "no_show";
  readonly date: string;
}

export interface TransactionDto {
  readonly id: number;
  readonly reference: string;
  readonly branchId: number;
  readonly doctorId: number;
  readonly reservationId: number | null;
  readonly businessDate: string;
  readonly amount: number;
  readonly clinicAmount: number;
  readonly platformAmount: number;
  readonly doctorAmount: number;
  readonly clinicRateBp: number;
  readonly platformRateBp: number;
  readonly doctorRateBp: number;
  readonly patientSource: PatientSource;
  readonly paymentMethod: PaymentMethod;
  readonly createdAt: string;
  readonly reservationStatus: BillableReservationStatus | null;
  readonly reservationDate: string | null;
}

export interface CreateTransactionResponse {
  readonly transaction: TransactionDto;
}

function toBillableReservationStatus(
  status: SerializableTransactionReservationRow["status"],
): BillableReservationStatus | null {
  if (status === "booked" || status === "completed" || status === "no_show") {
    return status;
  }
  return null;
}

/**
 * Shared explicit serializer for transaction API responses.
 * Lists only safe non-PII fields so new DB columns, idempotency keys, creator IDs,
 * void metadata, or patient data can never leak accidentally.
 */
export function serializeTransaction(
  txRow: SerializableTransactionRow,
  reservationRow: SerializableTransactionReservationRow | null,
): TransactionDto {
  const hasReservation = txRow.reservation_id !== null && reservationRow !== null;

  return {
    id: txRow.id,
    reference: txRow.reference,
    branchId: txRow.branch_id,
    doctorId: txRow.doctor_id,
    reservationId: txRow.reservation_id,
    businessDate: txRow.business_date,
    amount: txRow.amount,
    clinicAmount: txRow.clinic_amount,
    platformAmount: txRow.platform_amount,
    doctorAmount: txRow.doctor_amount,
    clinicRateBp: txRow.clinic_rate_bp,
    platformRateBp: txRow.platform_rate_bp,
    doctorRateBp: txRow.doctor_rate_bp,
    patientSource: txRow.patient_source,
    paymentMethod: txRow.payment_method,
    createdAt: txRow.created_at,
    reservationStatus: hasReservation
      ? toBillableReservationStatus(reservationRow.status)
      : null,
    reservationDate: hasReservation ? reservationRow.date : null,
  };
}

export const MIN_VOID_REASON_CODE_POINTS = 5;
export const MAX_VOID_REASON_CODE_POINTS = 200;

const HAS_ARABIC_OR_LATIN_LETTER_REGEX =
  /(?=\p{L})(?:\p{Script=Latin}|\p{Script=Arabic})/u;
const CONSECUTIVE_DIGITS_8_PLUS_REGEX = /[0-9\u0660-\u0669\u06F0-\u06F9]{8,}/;

/**
 * Shared void reason schema: rejects unpaired surrogates, control characters,
 * tabs/line breaks, U+2028/U+2029, bidi controls, and zero-width characters;
 * collapses Unicode whitespace runs, trims, and normalizes to NFC; enforces
 * 5-200 Unicode code points, >=1 Arabic or Latin letter, and rejects runs of
 * 8+ consecutive digits (ASCII, Arabic-Indic, or Extended Arabic-Indic).
 * Never echoes submitted text in validation messages.
 */
export const voidReasonSchema = z
  .string({
    required_error: "Void reason is required",
    invalid_type_error: "Void reason must be a string",
  })
  .superRefine((raw, ctx) => {
    validateTextHygiene(raw, "Void reason", ctx);
  })
  .transform((raw) => normalizeText(raw))
  .superRefine((normalized, ctx) => {
    const codePointLength = countCodePoints(normalized);
    if (
      codePointLength < MIN_VOID_REASON_CODE_POINTS ||
      codePointLength > MAX_VOID_REASON_CODE_POINTS
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Void reason must be between ${MIN_VOID_REASON_CODE_POINTS} and ${MAX_VOID_REASON_CODE_POINTS} characters`,
      });
      return;
    }

    if (!HAS_ARABIC_OR_LATIN_LETTER_REGEX.test(normalized)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Void reason must describe the reason in Arabic or English words",
      });
      return;
    }

    if (CONSECUTIVE_DIGITS_8_PLUS_REGEX.test(normalized)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Describe the reason in words, without phone numbers",
      });
    }
  });

export const voidTransactionRequestSchema = z
  .object({
    branchId: branchIdNumberSchema,
    reason: voidReasonSchema,
  })
  .strict();

export type VoidTransactionRequest = z.infer<
  typeof voidTransactionRequestSchema
>;

export interface SerializableVoidedTransactionRow {
  readonly id: number;
  readonly reference: string;
  readonly voided_at: string;
}

/**
 * Dedicated explicit serializer for void-bill responses.
 * Lists only `id`, `reference`, and `voidedAt` so `void_reason`, `voided_by`,
 * financial fields, or patient data can never leak.
 */
export function serializeVoidedTransaction(
  row: SerializableVoidedTransactionRow,
) {
  return {
    transaction: {
      id: row.id,
      reference: row.reference,
      voidedAt: row.voided_at,
    },
  };
}

export type VoidTransactionResponse = ReturnType<
  typeof serializeVoidedTransaction
>;
export type VoidedTransactionDto = VoidTransactionResponse["transaction"];

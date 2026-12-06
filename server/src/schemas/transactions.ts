import { z } from "zod";
import {
  DEFAULT_MAX_TRANSACTION_AMOUNT_EGP,
  MAX_CONFIGURABLE_TRANSACTION_AMOUNT_EGP,
} from "../config/env.js";
import type { PatientSource } from "../domain/split.js";
import { countCodePoints } from "./auth.js";
import {
  branchIdNumberSchema,
  branchIdParamSchema,
  cairoDateSchema,
  patientSourceSchema,
  paymentMethodSchema,
  positiveIntParamSchema,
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

export const DEFAULT_TRANSACTIONS_LIST_LIMIT = 100;
export const MAX_TRANSACTIONS_LIST_LIMIT = 200;
export const MAX_TRANSACTIONS_DATE_RANGE_DAYS = 31;
export const PAYMENT_METHODS = [
  "cash",
  "card",
  "insurance",
  "bank_transfer",
] as const satisfies readonly PaymentMethod[];

const MS_PER_CALENDAR_DAY = 86_400_000;

function parseCalendarDateUtcMs(dateStr: string): number {
  const year = Number(dateStr.slice(0, 4));
  const month = Number(dateStr.slice(5, 7));
  const day = Number(dateStr.slice(8, 10));
  return Date.UTC(year, month - 1, day);
}

/**
 * Computes the inclusive number of calendar days between two canonical `YYYY-MM-DD`
 * strings using UTC midnight arithmetic so DST transitions never skew day counts.
 */
export function countInclusiveCalendarDays(
  fromDate: string,
  toDate: string,
): number {
  const fromMs = parseCalendarDateUtcMs(fromDate);
  const toMs = parseCalendarDateUtcMs(toDate);
  return Math.round((toMs - fromMs) / MS_PER_CALENDAR_DAY) + 1;
}

export const listTransactionsQuerySchema = z
  .object({
    branchId: branchIdParamSchema,
    date: cairoDateSchema.optional(),
    fromDate: cairoDateSchema.optional(),
    toDate: cairoDateSchema.optional(),
    doctorId: positiveIntParamSchema.optional(),
    paymentMethod: paymentMethodSchema.optional(),
    includeVoided: z
      .enum(["true", "false"])
      .optional()
      .transform((value) => value === "true"),
    limit: positiveIntParamSchema
      .refine(
        (value) => value <= MAX_TRANSACTIONS_LIST_LIMIT,
        `limit cannot exceed ${MAX_TRANSACTIONS_LIST_LIMIT}`,
      )
      .optional()
      .transform((value) => value ?? DEFAULT_TRANSACTIONS_LIST_LIMIT),
    beforeId: positiveIntParamSchema.optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    const hasDate = data.date !== undefined;
    const hasFromDate = data.fromDate !== undefined;
    const hasToDate = data.toDate !== undefined;

    if (hasDate && (hasFromDate || hasToDate)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["date"],
        message: "date cannot be combined with fromDate or toDate",
      });
    }

    if (hasFromDate !== hasToDate) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [hasFromDate ? "toDate" : "fromDate"],
        message: "fromDate and toDate must both be provided together",
      });
      return;
    }

    if (data.fromDate !== undefined && data.toDate !== undefined) {
      if (data.fromDate > data.toDate) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["fromDate"],
          message: "fromDate cannot be after toDate",
        });
        return;
      }

      const inclusiveDays = countInclusiveCalendarDays(
        data.fromDate,
        data.toDate,
      );
      if (inclusiveDays > MAX_TRANSACTIONS_DATE_RANGE_DAYS) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["toDate"],
          message: `Date range cannot exceed ${MAX_TRANSACTIONS_DATE_RANGE_DAYS} days`,
        });
      }
    }
  });

export type ListTransactionsQuery = z.infer<typeof listTransactionsQuerySchema>;

export interface SerializableTransactionListRow {
  readonly id: number;
  readonly reference: string;
  readonly branch_id: number;
  readonly doctor_id: number;
  readonly reservation_id: number | null;
  readonly reservation_reference: string | null;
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
  readonly voided_at: string | null;
  readonly void_reason: string | null;
}

export interface ReceptionistTransactionListItemDto {
  readonly id: number;
  readonly reference: string;
  readonly branchId: number;
  readonly doctorId: number;
  readonly reservationId: number | null;
  readonly reservationReference: string | null;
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
  readonly voided: boolean;
  readonly voidedAt: string | null;
}

export interface ManagerTransactionListItemDto
  extends ReceptionistTransactionListItemDto {
  readonly voidReason: string | null;
}

export type TransactionListItemDto =
  | ReceptionistTransactionListItemDto
  | ManagerTransactionListItemDto;

export interface SerializeTransactionListItemOptions {
  readonly includeVoidReason: boolean;
}

export function serializeTransactionListItem(
  row: SerializableTransactionListRow,
  options: { readonly includeVoidReason: true },
): ManagerTransactionListItemDto;
export function serializeTransactionListItem(
  row: SerializableTransactionListRow,
  options: { readonly includeVoidReason: false },
): ReceptionistTransactionListItemDto;
export function serializeTransactionListItem(
  row: SerializableTransactionListRow,
  options: SerializeTransactionListItemOptions,
): TransactionListItemDto;
/**
 * Shared explicit serializer for `GET /api/transactions` list items.
 * Never spreads the DB row, omits `idempotency_key`, `created_by`, `voided_by`,
 * and any patient fields, and includes `voidReason` only for managers.
 */
export function serializeTransactionListItem(
  row: SerializableTransactionListRow,
  options: SerializeTransactionListItemOptions,
): TransactionListItemDto {
  const reservationReference =
    row.reservation_id !== null ? row.reservation_reference : null;

  const base: ReceptionistTransactionListItemDto = {
    id: row.id,
    reference: row.reference,
    branchId: row.branch_id,
    doctorId: row.doctor_id,
    reservationId: row.reservation_id,
    reservationReference,
    businessDate: row.business_date,
    amount: row.amount,
    clinicAmount: row.clinic_amount,
    platformAmount: row.platform_amount,
    doctorAmount: row.doctor_amount,
    clinicRateBp: row.clinic_rate_bp,
    platformRateBp: row.platform_rate_bp,
    doctorRateBp: row.doctor_rate_bp,
    patientSource: row.patient_source,
    paymentMethod: row.payment_method,
    createdAt: row.created_at,
    voided: row.voided_at !== null,
    voidedAt: row.voided_at,
  };

  if (options.includeVoidReason) {
    return {
      ...base,
      voidReason: row.void_reason,
    };
  }

  return base;
}

export interface PaymentMethodSummaryDto {
  readonly billCount: number;
  readonly totalAmount: number;
  readonly clinicAmount: number;
  readonly platformAmount: number;
  readonly doctorAmount: number;
}

export interface DoctorAmountByMethodDto {
  readonly cash: number;
  readonly card: number;
  readonly insurance: number;
  readonly bank_transfer: number;
}

export interface DoctorSummaryDto {
  readonly doctorId: number;
  readonly doctorName: string;
  readonly billCount: number;
  readonly totalAmount: number;
  readonly doctorAmount: number;
  readonly doctorAmountByMethod: DoctorAmountByMethodDto;
}

export interface TransactionsSummaryAppliedFiltersDto {
  readonly doctorId: number | null;
  readonly paymentMethod: PaymentMethod | null;
}

export interface TransactionsSummaryDto {
  readonly billCount: number;
  readonly totalAmount: number;
  readonly clinicAmount: number;
  readonly platformAmount: number;
  readonly doctorAmount: number;
  readonly voidedCount: number;
  readonly voidedAmount: number;
  readonly byPaymentMethod: {
    readonly cash: PaymentMethodSummaryDto;
    readonly card: PaymentMethodSummaryDto;
    readonly insurance: PaymentMethodSummaryDto;
    readonly bank_transfer: PaymentMethodSummaryDto;
  };
  readonly byDoctor: readonly DoctorSummaryDto[];
  readonly appliedFilters: TransactionsSummaryAppliedFiltersDto;
}

export interface TransactionsDateWindowDto {
  readonly earliestDate: string | null;
  readonly latestDate: string;
}

export interface ListTransactionsResponse {
  readonly transactions: readonly TransactionListItemDto[];
  readonly nextBeforeId: number | null;
  readonly summary: TransactionsSummaryDto;
  readonly dateWindow: TransactionsDateWindowDto;
}

export interface SerializableTransactionsSummaryRow {
  readonly bill_count: number;
  readonly total_amount: number;
  readonly clinic_amount: number;
  readonly platform_amount: number;
  readonly doctor_amount: number;
  readonly voided_count: number;
  readonly voided_amount: number;
  readonly cash_bill_count: number;
  readonly cash_total_amount: number;
  readonly cash_clinic_amount: number;
  readonly cash_platform_amount: number;
  readonly cash_doctor_amount: number;
  readonly card_bill_count: number;
  readonly card_total_amount: number;
  readonly card_clinic_amount: number;
  readonly card_platform_amount: number;
  readonly card_doctor_amount: number;
  readonly insurance_bill_count: number;
  readonly insurance_total_amount: number;
  readonly insurance_clinic_amount: number;
  readonly insurance_platform_amount: number;
  readonly insurance_doctor_amount: number;
  readonly bank_transfer_bill_count: number;
  readonly bank_transfer_total_amount: number;
  readonly bank_transfer_clinic_amount: number;
  readonly bank_transfer_platform_amount: number;
  readonly bank_transfer_doctor_amount: number;
}

export interface SerializableDoctorSummaryRow {
  readonly doctor_id: number;
  readonly doctor_name: string;
  readonly bill_count: number;
  readonly total_amount: number;
  readonly doctor_amount: number;
  readonly cash_doctor_amount: number;
  readonly card_doctor_amount: number;
  readonly insurance_doctor_amount: number;
  readonly bank_transfer_doctor_amount: number;
}

/**
 * Shared explicit serializer for `GET /api/transactions` summary responses.
 * Always emits all four payment methods in canonical order
 * (`cash`, `card`, `insurance`, `bank_transfer`) and explicit `appliedFilters`.
 */
export function serializeTransactionsSummary(
  overallRow: SerializableTransactionsSummaryRow,
  byDoctorRows: readonly SerializableDoctorSummaryRow[],
  appliedFilters: TransactionsSummaryAppliedFiltersDto,
): TransactionsSummaryDto {
  return {
    billCount: overallRow.bill_count,
    totalAmount: overallRow.total_amount,
    clinicAmount: overallRow.clinic_amount,
    platformAmount: overallRow.platform_amount,
    doctorAmount: overallRow.doctor_amount,
    voidedCount: overallRow.voided_count,
    voidedAmount: overallRow.voided_amount,
    byPaymentMethod: {
      cash: {
        billCount: overallRow.cash_bill_count,
        totalAmount: overallRow.cash_total_amount,
        clinicAmount: overallRow.cash_clinic_amount,
        platformAmount: overallRow.cash_platform_amount,
        doctorAmount: overallRow.cash_doctor_amount,
      },
      card: {
        billCount: overallRow.card_bill_count,
        totalAmount: overallRow.card_total_amount,
        clinicAmount: overallRow.card_clinic_amount,
        platformAmount: overallRow.card_platform_amount,
        doctorAmount: overallRow.card_doctor_amount,
      },
      insurance: {
        billCount: overallRow.insurance_bill_count,
        totalAmount: overallRow.insurance_total_amount,
        clinicAmount: overallRow.insurance_clinic_amount,
        platformAmount: overallRow.insurance_platform_amount,
        doctorAmount: overallRow.insurance_doctor_amount,
      },
      bank_transfer: {
        billCount: overallRow.bank_transfer_bill_count,
        totalAmount: overallRow.bank_transfer_total_amount,
        clinicAmount: overallRow.bank_transfer_clinic_amount,
        platformAmount: overallRow.bank_transfer_platform_amount,
        doctorAmount: overallRow.bank_transfer_doctor_amount,
      },
    },
    byDoctor: byDoctorRows.map((doctorRow) => ({
      doctorId: doctorRow.doctor_id,
      doctorName: doctorRow.doctor_name,
      billCount: doctorRow.bill_count,
      totalAmount: doctorRow.total_amount,
      doctorAmount: doctorRow.doctor_amount,
      doctorAmountByMethod: {
        cash: doctorRow.cash_doctor_amount,
        card: doctorRow.card_doctor_amount,
        insurance: doctorRow.insurance_doctor_amount,
        bank_transfer: doctorRow.bank_transfer_doctor_amount,
      },
    })),
    appliedFilters: {
      doctorId: appliedFilters.doctorId,
      paymentMethod: appliedFilters.paymentMethod,
    },
  };
}

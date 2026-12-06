import { z } from "zod";
import {
  DEFAULT_MAX_TRANSACTION_AMOUNT_EGP,
  MAX_CONFIGURABLE_TRANSACTION_AMOUNT_EGP,
} from "../config/env.js";
import type { DateWindowDto } from "../utils/dateWindow.js";
import {
  branchIdNumberSchema,
  branchIdParamSchema,
  cairoDateSchema,
  payoutMethodSchema,
} from "./domain.js";
import { doctorIdNumberSchema } from "./reservations.js";
import { idempotencyKeySchema, voidReasonSchema } from "./transactions.js";

export type PayoutMethod = z.infer<typeof payoutMethodSchema>;
export const PAYOUT_METHODS = [
  "cash",
  "bank_transfer",
] as const satisfies readonly PayoutMethod[];

export const listPayoutsQuerySchema = z
  .object({
    branchId: branchIdParamSchema,
    date: cairoDateSchema.optional(),
  })
  .strict();

export type ListPayoutsQuery = z.infer<typeof listPayoutsQuerySchema>;

export function createPayoutRequestSchema(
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
      forDate: cairoDateSchema,
      amount: z
        .number()
        .int("amount must be a whole number of EGP")
        .positive("amount must be a positive whole number of EGP")
        .safe("amount must be a safe integer")
        .max(maxAmountEgp, `amount cannot exceed ${maxAmountEgp} EGP`),
      method: payoutMethodSchema,
    })
    .strict();
}

export type CreatePayoutRequest = z.infer<
  ReturnType<typeof createPayoutRequestSchema>
>;

export const reversePayoutRequestSchema = z
  .object({
    branchId: branchIdNumberSchema,
    reason: voidReasonSchema,
  })
  .strict();

export type ReversePayoutRequest = z.infer<typeof reversePayoutRequestSchema>;

export interface SerializableDoctorPayoutBalanceRow {
  readonly doctor_id: number;
  readonly doctor_name: string;
  readonly active: number;
  readonly owed_amount: number;
  readonly paid_amount: number;
  readonly outstanding_amount: number;
}

export interface DoctorPayoutBalanceDto {
  readonly doctorId: number;
  readonly doctorName: string;
  readonly active: boolean;
  readonly owedAmount: number;
  readonly paidAmount: number;
  readonly outstandingAmount: number;
}

/**
 * Explicit serializer for `GET /api/payouts` balance rows.
 * Includes `active` as a boolean and omits any non-balance fields.
 */
export function serializePayoutBalance(
  row: SerializableDoctorPayoutBalanceRow,
): DoctorPayoutBalanceDto {
  return {
    doctorId: row.doctor_id,
    doctorName: row.doctor_name,
    active: row.active === 1,
    owedAmount: row.owed_amount,
    paidAmount: row.paid_amount,
    outstandingAmount: row.outstanding_amount,
  };
}

export interface SerializablePayoutRow {
  readonly id: number;
  readonly reference: string;
  readonly doctor_id: number;
  readonly for_date: string;
  readonly amount: number;
  readonly method: PayoutMethod;
  readonly created_at: string;
}

export interface PayoutDto {
  readonly id: number;
  readonly reference: string;
  readonly doctorId: number;
  readonly forDate: string;
  readonly amount: number;
  readonly method: PayoutMethod;
  readonly createdAt: string;
}

export interface CreatePayoutResponse {
  readonly payout: PayoutDto;
}

/**
 * Explicit serializer for `POST /api/payouts` responses (both 201 and 200 replay).
 * Never spreads the DB row and omits `idempotency_key`, `created_by`, reversal
 * fields, and any patient data.
 */
export function serializePayout(row: SerializablePayoutRow): PayoutDto {
  return {
    id: row.id,
    reference: row.reference,
    doctorId: row.doctor_id,
    forDate: row.for_date,
    amount: row.amount,
    method: row.method,
    createdAt: row.created_at,
  };
}

export interface SerializablePayoutListRow extends SerializablePayoutRow {
  readonly doctor_name: string;
  readonly doctor_active: number;
  readonly reversed_at: string | null;
  readonly reversal_reason: string | null;
}

export interface ReceptionistPayoutListItemDto {
  readonly id: number;
  readonly reference: string;
  readonly doctorId: number;
  readonly doctorName: string;
  readonly doctorActive: boolean;
  readonly forDate: string;
  readonly amount: number;
  readonly method: PayoutMethod;
  readonly createdAt: string;
  readonly reversed: boolean;
  readonly reversedAt: string | null;
}

export interface ManagerPayoutListItemDto extends ReceptionistPayoutListItemDto {
  readonly reversalReason: string | null;
}

export type PayoutListItemDto =
  | ReceptionistPayoutListItemDto
  | ManagerPayoutListItemDto;

export interface SerializePayoutListItemOptions {
  readonly includeReversalReason: boolean;
}

export function serializePayoutListItem(
  row: SerializablePayoutListRow,
  options: { readonly includeReversalReason: true },
): ManagerPayoutListItemDto;
export function serializePayoutListItem(
  row: SerializablePayoutListRow,
  options: { readonly includeReversalReason: false },
): ReceptionistPayoutListItemDto;
export function serializePayoutListItem(
  row: SerializablePayoutListRow,
  options: SerializePayoutListItemOptions,
): PayoutListItemDto;
/**
 * Explicit serializer for `GET /api/payouts` list items.
 * Never spreads the DB row, omits `idempotency_key`, `created_by`, `reversed_by`,
 * and any patient fields, and includes `reversalReason` only for managers.
 */
export function serializePayoutListItem(
  row: SerializablePayoutListRow,
  options: SerializePayoutListItemOptions,
): PayoutListItemDto {
  const base: ReceptionistPayoutListItemDto = {
    id: row.id,
    reference: row.reference,
    doctorId: row.doctor_id,
    doctorName: row.doctor_name,
    doctorActive: row.doctor_active === 1,
    forDate: row.for_date,
    amount: row.amount,
    method: row.method,
    createdAt: row.created_at,
    reversed: row.reversed_at !== null,
    reversedAt: row.reversed_at,
  };

  if (options.includeReversalReason) {
    return {
      ...base,
      reversalReason: row.reversal_reason,
    };
  }

  return base;
}

export type PayoutsDateWindowDto = DateWindowDto;

export interface ListPayoutsResponse {
  readonly balances: readonly DoctorPayoutBalanceDto[];
  readonly payouts: readonly PayoutListItemDto[];
  readonly dateWindow: PayoutsDateWindowDto;
}

export interface SerializableReversedPayoutRow {
  readonly id: number;
  readonly reference: string;
  readonly reversed_at: string;
}

export interface ReversedPayoutDto {
  readonly id: number;
  readonly reference: string;
  readonly reversedAt: string;
}

export interface ReversePayoutResponse {
  readonly payout: ReversedPayoutDto;
}

/**
 * Dedicated explicit serializer for `POST /api/payouts/:id/reverse` responses.
 * Lists only `id`, `reference`, and `reversedAt`.
 */
export function serializeReversedPayout(
  row: SerializableReversedPayoutRow,
): ReversePayoutResponse {
  return {
    payout: {
      id: row.id,
      reference: row.reference,
      reversedAt: row.reversed_at,
    },
  };
}

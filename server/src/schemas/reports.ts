import { z } from "zod";
import type { PatientSource } from "../domain/split.js";
import { isFutureCairoDate } from "../utils/dateWindow.js";
import { branchIdParamSchema, cairoDateSchema } from "./domain.js";
import { countInclusiveCalendarDays, type PaymentMethod } from "./transactions.js";

export const MAX_REVENUE_REPORT_DAYS = 366;

export const PATIENT_SOURCES = [
  "doctor_referral",
  "clinic",
  "vezeeta",
] as const satisfies readonly PatientSource[];

const ALLOWED_REVENUE_QUERY_KEYS = new Set([
  "branchId",
  "scope",
  "fromDate",
  "toDate",
]);

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

export type RevenueReportQuery =
  | {
      readonly scope: "branch";
      readonly branchId: number;
      readonly fromDate: string;
      readonly toDate: string;
    }
  | {
      readonly scope: "all";
      readonly branchId: null;
      readonly fromDate: string;
      readonly toDate: string;
    };

/**
 * Validates `GET /api/reports/revenue` query parameters in a single pass so all
 * simultaneously failing rules are reported in one `400 VALIDATION_ERROR`
 * response without echoing any submitted user input.
 */
export function createRevenueReportQuerySchema(
  todayCairo: string,
): z.ZodType<RevenueReportQuery, z.ZodTypeDef, unknown> {
  return z
    .unknown()
    .superRefine((raw, ctx) => {
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [],
          message: "Query parameters must be an object",
        });
        return;
      }

      const record = raw as Record<string, unknown>;

      for (const key of Object.keys(record)) {
        if (!ALLOWED_REVENUE_QUERY_KEYS.has(key)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [],
            message: "Unknown query parameters are not allowed",
          });
          break;
        }
      }

      for (const key of ALLOWED_REVENUE_QUERY_KEYS) {
        if (hasOwn(record, key) && Array.isArray(record[key])) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [key],
            message: "Duplicate query parameter is not allowed",
          });
        }
      }

      const hasBranchId =
        hasOwn(record, "branchId") && record.branchId !== undefined;
      const hasScope = hasOwn(record, "scope") && record.scope !== undefined;

      if (!hasBranchId && !hasScope) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["branchId"],
          message: 'Provide either branchId or scope="all"',
        });
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["scope"],
          message: 'Provide either branchId or scope="all"',
        });
      } else if (hasBranchId && hasScope) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["branchId"],
          message: "branchId cannot be combined with scope",
        });
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["scope"],
          message: "scope cannot be combined with branchId",
        });
      }

      if (hasBranchId && !Array.isArray(record.branchId)) {
        const parsedBranch = branchIdParamSchema.safeParse(record.branchId);
        if (!parsedBranch.success) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["branchId"],
            message:
              "branchId must be a positive integer without spaces, signs, or leading zeros",
          });
        }
      }

      if (hasScope && !Array.isArray(record.scope)) {
        if (typeof record.scope !== "string" || record.scope !== "all") {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["scope"],
            message: 'scope must be "all"',
          });
        }
      }

      const hasFromDate =
        hasOwn(record, "fromDate") && record.fromDate !== undefined;
      const hasToDate = hasOwn(record, "toDate") && record.toDate !== undefined;

      let validFromDate: string | null = null;
      if (!hasFromDate) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["fromDate"],
          message: "fromDate is required",
        });
      } else if (!Array.isArray(record.fromDate)) {
        if (typeof record.fromDate !== "string") {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["fromDate"],
            message: "Date must be in YYYY-MM-DD format",
          });
        } else {
          const parsedFrom = cairoDateSchema.safeParse(record.fromDate);
          if (!parsedFrom.success) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ["fromDate"],
              message:
                parsedFrom.error.issues[0]?.message ??
                "Date must be in YYYY-MM-DD format",
            });
          } else {
            validFromDate = parsedFrom.data;
          }
        }
      }

      let validToDate: string | null = null;
      if (!hasToDate) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["toDate"],
          message: "toDate is required",
        });
      } else if (!Array.isArray(record.toDate)) {
        if (typeof record.toDate !== "string") {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["toDate"],
            message: "Date must be in YYYY-MM-DD format",
          });
        } else {
          const parsedTo = cairoDateSchema.safeParse(record.toDate);
          if (!parsedTo.success) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ["toDate"],
              message:
                parsedTo.error.issues[0]?.message ??
                "Date must be in YYYY-MM-DD format",
            });
          } else {
            validToDate = parsedTo.data;
          }
        }
      }

      if (
        validFromDate !== null &&
        isFutureCairoDate(validFromDate, todayCairo)
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["fromDate"],
          message: "Date cannot be in the future",
        });
      }

      if (validToDate !== null && isFutureCairoDate(validToDate, todayCairo)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["toDate"],
          message: "Date cannot be in the future",
        });
      }

      if (validFromDate !== null && validToDate !== null) {
        if (validFromDate > validToDate) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["fromDate"],
            message: "fromDate cannot be after toDate",
          });
        } else if (
          countInclusiveCalendarDays(validFromDate, validToDate) >
          MAX_REVENUE_REPORT_DAYS
        ) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["toDate"],
            message: `Date range cannot exceed ${MAX_REVENUE_REPORT_DAYS} days`,
          });
        }
      }
    })
    .transform((raw): RevenueReportQuery => {
      const record = raw as Record<string, unknown>;
      const fromDate = record.fromDate as string;
      const toDate = record.toDate as string;

      if (hasOwn(record, "branchId") && record.branchId !== undefined) {
        return {
          scope: "branch",
          branchId: branchIdParamSchema.parse(record.branchId),
          fromDate,
          toDate,
        };
      }

      return {
        scope: "all",
        branchId: null,
        fromDate,
        toDate,
      };
    });
}

export interface RevenueAmountBreakdownDto {
  readonly billCount: number;
  readonly totalAmount: number;
  readonly clinicAmount: number;
  readonly platformAmount: number;
  readonly doctorAmount: number;
}

export type RevenueReportPeriodDto =
  | {
      readonly fromDate: string;
      readonly toDate: string;
      readonly scope: "branch";
      readonly branchId: number;
    }
  | {
      readonly fromDate: string;
      readonly toDate: string;
      readonly scope: "all";
      readonly branchId: null;
    };

export interface RevenueReportTotalsDto extends RevenueAmountBreakdownDto {
  readonly voidedCount: number;
  readonly voidedAmount: number;
}

export interface RevenueReportBranchRowDto extends RevenueAmountBreakdownDto {
  readonly branchId: number;
  readonly branchCode: string;
  readonly branchName: string;
}

export interface RevenueReportDayRowDto extends RevenueAmountBreakdownDto {
  readonly date: string;
}

export type RevenueReportByPaymentMethodDto = {
  readonly [K in PaymentMethod]: RevenueAmountBreakdownDto;
};

export type RevenueReportByPatientSourceDto = {
  readonly [K in PatientSource]: RevenueAmountBreakdownDto;
};

export interface RevenueReportDoctorRowDto extends RevenueAmountBreakdownDto {
  readonly branchId: number;
  readonly branchCode: string;
  readonly doctorId: number;
  readonly doctorName: string;
  readonly doctorActive: boolean;
}

export interface RevenueReportResponse {
  readonly period: RevenueReportPeriodDto;
  readonly totals: RevenueReportTotalsDto;
  readonly byBranch: readonly RevenueReportBranchRowDto[];
  readonly byDay: readonly RevenueReportDayRowDto[];
  readonly byPaymentMethod: RevenueReportByPaymentMethodDto;
  readonly byPatientSource: RevenueReportByPatientSourceDto;
  readonly byDoctor: readonly RevenueReportDoctorRowDto[];
}

export interface SerializableRevenueReportOverallRow {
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
  readonly doctor_referral_bill_count: number;
  readonly doctor_referral_total_amount: number;
  readonly doctor_referral_clinic_amount: number;
  readonly doctor_referral_platform_amount: number;
  readonly doctor_referral_doctor_amount: number;
  readonly clinic_bill_count: number;
  readonly clinic_total_amount: number;
  readonly clinic_clinic_amount: number;
  readonly clinic_platform_amount: number;
  readonly clinic_doctor_amount: number;
  readonly vezeeta_bill_count: number;
  readonly vezeeta_total_amount: number;
  readonly vezeeta_clinic_amount: number;
  readonly vezeeta_platform_amount: number;
  readonly vezeeta_doctor_amount: number;
}

export interface SerializableRevenueReportBranchRow {
  readonly branch_id: number;
  readonly branch_code: string;
  readonly branch_name: string;
  readonly bill_count: number;
  readonly total_amount: number;
  readonly clinic_amount: number;
  readonly platform_amount: number;
  readonly doctor_amount: number;
}

export interface SerializableRevenueReportDayRow {
  readonly date: string;
  readonly bill_count: number;
  readonly total_amount: number;
  readonly clinic_amount: number;
  readonly platform_amount: number;
  readonly doctor_amount: number;
}

export interface SerializableRevenueReportDoctorRow {
  readonly branch_id: number;
  readonly branch_code: string;
  readonly doctor_id: number;
  readonly doctor_name: string;
  readonly doctor_active: number;
  readonly bill_count: number;
  readonly total_amount: number;
  readonly clinic_amount: number;
  readonly platform_amount: number;
  readonly doctor_amount: number;
}

export interface SerializeRevenueReportInput {
  readonly period: RevenueReportPeriodDto;
  readonly overallRow: SerializableRevenueReportOverallRow;
  readonly byBranchRows: readonly SerializableRevenueReportBranchRow[];
  readonly byDayRows: readonly SerializableRevenueReportDayRow[];
  readonly byDoctorRows: readonly SerializableRevenueReportDoctorRow[];
}

/**
 * Explicit serializer for `GET /api/reports/revenue`.
 * Never spreads DB rows and always emits all canonical keys for
 * `byPaymentMethod` and `byPatientSource` without any patient, creator,
 * idempotency, or reason fields.
 */
export function serializeRevenueReport(
  input: SerializeRevenueReportInput,
): RevenueReportResponse {
  const { period, overallRow, byBranchRows, byDayRows, byDoctorRows } = input;

  const serializedPeriod: RevenueReportPeriodDto =
    period.scope === "branch"
      ? {
          fromDate: period.fromDate,
          toDate: period.toDate,
          scope: "branch",
          branchId: period.branchId,
        }
      : {
          fromDate: period.fromDate,
          toDate: period.toDate,
          scope: "all",
          branchId: null,
        };

  return {
    period: serializedPeriod,
    totals: {
      billCount: overallRow.bill_count,
      totalAmount: overallRow.total_amount,
      clinicAmount: overallRow.clinic_amount,
      platformAmount: overallRow.platform_amount,
      doctorAmount: overallRow.doctor_amount,
      voidedCount: overallRow.voided_count,
      voidedAmount: overallRow.voided_amount,
    },
    byBranch: byBranchRows.map((row) => ({
      branchId: row.branch_id,
      branchCode: row.branch_code,
      branchName: row.branch_name,
      billCount: row.bill_count,
      totalAmount: row.total_amount,
      clinicAmount: row.clinic_amount,
      platformAmount: row.platform_amount,
      doctorAmount: row.doctor_amount,
    })),
    byDay: byDayRows.map((row) => ({
      date: row.date,
      billCount: row.bill_count,
      totalAmount: row.total_amount,
      clinicAmount: row.clinic_amount,
      platformAmount: row.platform_amount,
      doctorAmount: row.doctor_amount,
    })),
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
    byPatientSource: {
      doctor_referral: {
        billCount: overallRow.doctor_referral_bill_count,
        totalAmount: overallRow.doctor_referral_total_amount,
        clinicAmount: overallRow.doctor_referral_clinic_amount,
        platformAmount: overallRow.doctor_referral_platform_amount,
        doctorAmount: overallRow.doctor_referral_doctor_amount,
      },
      clinic: {
        billCount: overallRow.clinic_bill_count,
        totalAmount: overallRow.clinic_total_amount,
        clinicAmount: overallRow.clinic_clinic_amount,
        platformAmount: overallRow.clinic_platform_amount,
        doctorAmount: overallRow.clinic_doctor_amount,
      },
      vezeeta: {
        billCount: overallRow.vezeeta_bill_count,
        totalAmount: overallRow.vezeeta_total_amount,
        clinicAmount: overallRow.vezeeta_clinic_amount,
        platformAmount: overallRow.vezeeta_platform_amount,
        doctorAmount: overallRow.vezeeta_doctor_amount,
      },
    },
    byDoctor: byDoctorRows.map((row) => ({
      branchId: row.branch_id,
      branchCode: row.branch_code,
      doctorId: row.doctor_id,
      doctorName: row.doctor_name,
      doctorActive: row.doctor_active === 1,
      billCount: row.bill_count,
      totalAmount: row.total_amount,
      clinicAmount: row.clinic_amount,
      platformAmount: row.platform_amount,
      doctorAmount: row.doctor_amount,
    })),
  };
}

export type PayoutBalancesReportQuery = RevenueReportQuery;

export const createPayoutBalancesReportQuerySchema =
  createRevenueReportQuerySchema;

export type PayoutBalancesReportPeriodDto = RevenueReportPeriodDto;

export interface PayoutBalanceAmountTotalsDto {
  readonly owedAmount: number;
  readonly paidAmount: number;
  readonly outstandingAmount: number;
  readonly overpaidAmount: number;
}

export type PayoutBalancesReportTotalsDto = PayoutBalanceAmountTotalsDto;

export interface PayoutBalancesReportBranchRowDto
  extends PayoutBalanceAmountTotalsDto {
  readonly branchId: number;
  readonly branchCode: string;
  readonly branchName: string;
}

export interface PayoutBalancesReportDateRowDto {
  readonly date: string;
  readonly owedAmount: number;
  readonly paidAmount: number;
  readonly balanceAmount: number;
}

export interface PayoutBalancesReportDoctorRowDto
  extends PayoutBalanceAmountTotalsDto {
  readonly branchId: number;
  readonly branchCode: string;
  readonly doctorId: number;
  readonly doctorName: string;
  readonly doctorActive: boolean;
  readonly openDateCount: number;
  readonly oldestOpenDate: string | null;
  readonly dates: readonly PayoutBalancesReportDateRowDto[];
}

export interface PayoutBalancesReportResponse {
  readonly period: PayoutBalancesReportPeriodDto;
  readonly totals: PayoutBalancesReportTotalsDto;
  readonly byBranch: readonly PayoutBalancesReportBranchRowDto[];
  readonly byDoctor: readonly PayoutBalancesReportDoctorRowDto[];
}

export interface SerializablePayoutBalancesBranchScopeRow {
  readonly branch_id: number;
  readonly branch_code: string;
  readonly branch_name: string;
}

export interface SerializablePayoutBalancesDoctorRow {
  readonly branch_id: number;
  readonly branch_code: string;
  readonly doctor_id: number;
  readonly doctor_name: string;
  readonly doctor_active: number;
  readonly owed_amount: number;
  readonly paid_amount: number;
  readonly outstanding_amount: number;
  readonly overpaid_amount: number;
  readonly open_date_count: number;
  readonly oldest_open_date: string | null;
}

export interface SerializablePayoutBalancesDateRow {
  readonly branch_id: number;
  readonly doctor_id: number;
  readonly date: string;
  readonly owed_amount: number;
  readonly paid_amount: number;
  readonly balance_amount: number;
}

export interface SerializePayoutBalancesReportInput {
  readonly period: PayoutBalancesReportPeriodDto;
  readonly branchRows: readonly SerializablePayoutBalancesBranchScopeRow[];
  readonly byDoctorRows: readonly SerializablePayoutBalancesDoctorRow[];
  readonly doctorDateRows: readonly SerializablePayoutBalancesDateRow[];
}

/**
 * Explicit serializer for `GET /api/reports/payout-balances`.
 * Never spreads DB rows and omits all patient, creator, reference,
 * idempotency, void-reason, and reversal-reason fields.
 */
export function serializePayoutBalancesReport(
  input: SerializePayoutBalancesReportInput,
): PayoutBalancesReportResponse {
  const { period, branchRows, byDoctorRows, doctorDateRows } = input;

  const serializedPeriod: PayoutBalancesReportPeriodDto =
    period.scope === "branch"
      ? {
          fromDate: period.fromDate,
          toDate: period.toDate,
          scope: "branch",
          branchId: period.branchId,
        }
      : {
          fromDate: period.fromDate,
          toDate: period.toDate,
          scope: "all",
          branchId: null,
        };

  const datesByDoctorKey = new Map<string, PayoutBalancesReportDateRowDto[]>();
  for (const row of doctorDateRows) {
    const key = `${row.branch_id}:${row.doctor_id}`;
    const existing = datesByDoctorKey.get(key);
    const serializedDateRow: PayoutBalancesReportDateRowDto = {
      date: row.date,
      owedAmount: row.owed_amount,
      paidAmount: row.paid_amount,
      balanceAmount: row.balance_amount,
    };
    if (existing) {
      existing.push(serializedDateRow);
    } else {
      datesByDoctorKey.set(key, [serializedDateRow]);
    }
  }

  const branchTotals = new Map<
    number,
    {
      owedAmount: number;
      paidAmount: number;
      outstandingAmount: number;
      overpaidAmount: number;
    }
  >();
  for (const branch of branchRows) {
    branchTotals.set(branch.branch_id, {
      owedAmount: 0,
      paidAmount: 0,
      outstandingAmount: 0,
      overpaidAmount: 0,
    });
  }

  const byDoctor: PayoutBalancesReportDoctorRowDto[] = byDoctorRows.map(
    (row) => {
      const key = `${row.branch_id}:${row.doctor_id}`;
      const bucket = branchTotals.get(row.branch_id);
      if (bucket) {
        bucket.owedAmount += row.owed_amount;
        bucket.paidAmount += row.paid_amount;
        bucket.outstandingAmount += row.outstanding_amount;
        bucket.overpaidAmount += row.overpaid_amount;
      }

      return {
        branchId: row.branch_id,
        branchCode: row.branch_code,
        doctorId: row.doctor_id,
        doctorName: row.doctor_name,
        doctorActive: row.doctor_active === 1,
        owedAmount: row.owed_amount,
        paidAmount: row.paid_amount,
        outstandingAmount: row.outstanding_amount,
        overpaidAmount: row.overpaid_amount,
        openDateCount: row.open_date_count,
        oldestOpenDate: row.oldest_open_date ?? null,
        dates: datesByDoctorKey.get(key) ?? [],
      };
    },
  );

  let totalOwedAmount = 0;
  let totalPaidAmount = 0;
  let totalOutstandingAmount = 0;
  let totalOverpaidAmount = 0;

  const byBranch: PayoutBalancesReportBranchRowDto[] = branchRows.map(
    (branch) => {
      const bucket = branchTotals.get(branch.branch_id) ?? {
        owedAmount: 0,
        paidAmount: 0,
        outstandingAmount: 0,
        overpaidAmount: 0,
      };
      totalOwedAmount += bucket.owedAmount;
      totalPaidAmount += bucket.paidAmount;
      totalOutstandingAmount += bucket.outstandingAmount;
      totalOverpaidAmount += bucket.overpaidAmount;

      return {
        branchId: branch.branch_id,
        branchCode: branch.branch_code,
        branchName: branch.branch_name,
        owedAmount: bucket.owedAmount,
        paidAmount: bucket.paidAmount,
        outstandingAmount: bucket.outstandingAmount,
        overpaidAmount: bucket.overpaidAmount,
      };
    },
  );

  return {
    period: serializedPeriod,
    totals: {
      owedAmount: totalOwedAmount,
      paidAmount: totalPaidAmount,
      outstandingAmount: totalOutstandingAmount,
      overpaidAmount: totalOverpaidAmount,
    },
    byBranch,
    byDoctor,
  };
}

import type Database from "better-sqlite3";
import { Router, type NextFunction, type Request, type Response } from "express";
import { DEFAULT_EXPORT_MAX_DURATION_SECONDS } from "../config/env.js";
import { writeAuditLog } from "../db/audit.js";
import { createSnapshotReaderFactory } from "../db/connection.js";
import { runImmediateTransaction } from "../db/transactions.js";
import {
  BILLS_CSV_HEADERS,
  buildCsvExportFilename,
  CsvExportConcurrencyLimiter,
  DEFAULT_CSV_EXPORT_CHUNK_SIZE,
  DEFAULT_CSV_EXPORT_MAX_CONCURRENT,
  DEFAULT_CSV_EXPORT_MAX_ROWS,
  EXPORT_BUSY_RETRY_AFTER_SECONDS,
  formatBillsCsvRow,
  formatContentDispositionAttachment,
  formatCsvRow,
  formatPayoutsCsvRow,
  PAYOUTS_CSV_HEADERS,
  UTF8_BOM,
  type CsvBillDbRow,
  type CsvPayoutDbRow,
} from "../domain/csvExport.js";
import { AUTH_DENIAL_MESSAGES, requireManagerOnly } from "../middleware/auth.js";
import { AppError, createAuthDenialError } from "../middleware/errorHandler.js";
import {
  createPayoutBalancesReportQuerySchema,
  createRevenueReportQuerySchema,
  MAX_REVENUE_REPORT_DAYS,
  PATIENT_SOURCES,
  serializePayoutBalancesReport,
  serializeRevenueReport,
  type PayoutBalanceAmountTotalsDto,
  type PayoutBalancesReportBranchRowDto,
  type PayoutBalancesReportDateRowDto,
  type PayoutBalancesReportDoctorRowDto,
  type PayoutBalancesReportPeriodDto,
  type PayoutBalancesReportQuery,
  type PayoutBalancesReportResponse,
  type PayoutBalancesReportTotalsDto,
  type RevenueAmountBreakdownDto,
  type RevenueReportBranchRowDto,
  type RevenueReportByPatientSourceDto,
  type RevenueReportByPaymentMethodDto,
  type RevenueReportDayRowDto,
  type RevenueReportDoctorRowDto,
  type RevenueReportPeriodDto,
  type RevenueReportQuery,
  type RevenueReportResponse,
  type RevenueReportTotalsDto,
  type SerializablePayoutBalancesBranchScopeRow,
  type SerializablePayoutBalancesDateRow,
  type SerializablePayoutBalancesDoctorRow,
  type SerializableRevenueReportBranchRow,
  type SerializableRevenueReportDayRow,
  type SerializableRevenueReportDoctorRow,
  type SerializableRevenueReportOverallRow,
} from "../schemas/reports.js";
import { formatCairoDate, formatCairoIsoTimestamp } from "../utils/time.js";

export type {
  PayoutBalanceAmountTotalsDto,
  PayoutBalancesReportBranchRowDto,
  PayoutBalancesReportDateRowDto,
  PayoutBalancesReportDoctorRowDto,
  PayoutBalancesReportPeriodDto,
  PayoutBalancesReportQuery,
  PayoutBalancesReportResponse,
  PayoutBalancesReportTotalsDto,
  RevenueAmountBreakdownDto,
  RevenueReportBranchRowDto,
  RevenueReportByPatientSourceDto,
  RevenueReportByPaymentMethodDto,
  RevenueReportDayRowDto,
  RevenueReportDoctorRowDto,
  RevenueReportPeriodDto,
  RevenueReportQuery,
  RevenueReportResponse,
  RevenueReportTotalsDto,
};
export {
  createPayoutBalancesReportQuerySchema,
  MAX_REVENUE_REPORT_DAYS,
  PATIENT_SOURCES,
  serializePayoutBalancesReport,
  serializeRevenueReport,
};

export interface ReportsRouterDeps {
  db: Database.Database;
  now?: () => Date;
  auditWriter?: typeof writeAuditLog;
  logWarn?: (line: string) => void;
  snapshotReaderFactory?: () => Database.Database;
  exportMaxRows?: number;
  exportChunkSize?: number;
  exportMaxConcurrent?: number;
  exportMaxDurationSeconds?: number;
  /**
   * Optional hook invoked before streaming each chunk (for testing slow clients,
   * concurrent requests, or snapshot isolation).
   */
  onBeforeExportChunk?: (info: {
    report: "bills" | "payouts";
    chunkIndex: number;
    rowsSent: number;
  }) => Promise<void> | void;
}

export interface PreparedReportSqlStatement {
  readonly sql: string;
  readonly params: readonly (string | number)[];
}

export interface RevenueReportQueryPlan {
  readonly overall: PreparedReportSqlStatement;
  readonly byBranch: PreparedReportSqlStatement;
  readonly byDay: PreparedReportSqlStatement;
  readonly byDoctor: PreparedReportSqlStatement;
}

export interface PayoutBalancesReportQueryPlan {
  readonly branches: PreparedReportSqlStatement;
  readonly byDoctor: PreparedReportSqlStatement;
  readonly doctorDates: PreparedReportSqlStatement;
}

export interface CsvExportQueryPlan {
  readonly count: PreparedReportSqlStatement;
  readonly rows: PreparedReportSqlStatement;
}

/**
 * Builds the exact parameterized SQL statements for `GET /api/reports/bills.csv`.
 * Includes active and voided bills ordered by `business_date, unixepoch(created_at), id`,
 * while strictly omitting void reasons, creators/voiders, idempotency keys, and patient PII.
 */
export function buildBillsCsvQueries(
  query: RevenueReportQuery,
): CsvExportQueryPlan {
  const clauses: string[] = [];
  const params: Array<string | number> = [];

  if (query.scope === "branch") {
    clauses.push("t.branch_id = ?");
    params.push(query.branchId);
  }

  clauses.push("t.business_date >= ?");
  params.push(query.fromDate);
  clauses.push("t.business_date <= ?");
  params.push(query.toDate);

  const whereSql = clauses.join(" AND ");

  return {
    count: {
      sql: `SELECT COUNT(*) AS row_count
      FROM transactions t
      WHERE ${whereSql}`,
      params,
    },
    rows: {
      sql: `SELECT
        t.reference AS reference,
        b.name AS branch_name,
        t.business_date AS business_date,
        t.created_at AS created_at,
        d.name AS doctor_name,
        t.patient_source AS patient_source,
        t.payment_method AS payment_method,
        t.amount AS amount,
        t.clinic_amount AS clinic_amount,
        t.platform_amount AS platform_amount,
        t.doctor_amount AS doctor_amount,
        t.clinic_rate_bp AS clinic_rate_bp,
        t.platform_rate_bp AS platform_rate_bp,
        t.doctor_rate_bp AS doctor_rate_bp,
        r.reference AS booking_reference,
        t.voided_at AS voided_at
      FROM transactions t
      INNER JOIN branches b
        ON b.id = t.branch_id
      INNER JOIN doctors d
        ON d.id = t.doctor_id AND d.branch_id = t.branch_id
      LEFT JOIN reservations r
        ON r.id = t.reservation_id AND r.branch_id = t.branch_id AND r.doctor_id = t.doctor_id
      WHERE ${whereSql}
      ORDER BY t.business_date ASC, unixepoch(t.created_at) ASC, t.id ASC`,
      params,
    },
  };
}

/**
 * Builds the exact parameterized SQL statements for `GET /api/reports/payouts.csv`.
 * Includes active and reversed payouts ordered by `for_date, unixepoch(created_at), id`,
 * while strictly omitting reversal reasons, creators/reversers, and idempotency keys.
 */
export function buildPayoutsCsvQueries(
  query: RevenueReportQuery,
): CsvExportQueryPlan {
  const clauses: string[] = [];
  const params: Array<string | number> = [];

  if (query.scope === "branch") {
    clauses.push("p.branch_id = ?");
    params.push(query.branchId);
  }

  clauses.push("p.for_date >= ?");
  params.push(query.fromDate);
  clauses.push("p.for_date <= ?");
  params.push(query.toDate);

  const whereSql = clauses.join(" AND ");

  return {
    count: {
      sql: `SELECT COUNT(*) AS row_count
      FROM doctor_payouts p
      WHERE ${whereSql}`,
      params,
    },
    rows: {
      sql: `SELECT
        p.reference AS reference,
        b.name AS branch_name,
        p.for_date AS for_date,
        p.created_at AS created_at,
        d.name AS doctor_name,
        p.amount AS amount,
        p.method AS method,
        p.reversed_at AS reversed_at
      FROM doctor_payouts p
      INNER JOIN branches b
        ON b.id = p.branch_id
      INNER JOIN doctors d
        ON d.id = p.doctor_id AND d.branch_id = p.branch_id
      WHERE ${whereSql}
      ORDER BY p.for_date ASC, unixepoch(p.created_at) ASC, p.id ASC`,
      params,
    },
  };
}

/**
 * Builds the exact parameterized SQL statements for `GET /api/reports/revenue`.
 * Revenue counts strictly non-voided `transactions` by `business_date` and
 * never reads `reservations` or patient fields.
 */
export function buildRevenueReportQueries(
  query: RevenueReportQuery,
): RevenueReportQueryPlan {
  const buildTxFilter = (alias?: string): {
    whereSql: string;
    params: Array<string | number>;
  } => {
    const col = (name: string) => (alias ? `${alias}.${name}` : name);
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (query.scope === "branch") {
      clauses.push(`${col("branch_id")} = ?`);
      params.push(query.branchId);
    }

    clauses.push(`${col("business_date")} >= ?`);
    params.push(query.fromDate);
    clauses.push(`${col("business_date")} <= ?`);
    params.push(query.toDate);

    return {
      whereSql: clauses.join(" AND "),
      params,
    };
  };

  const txFilterAliased = buildTxFilter("t");
  const txFilterUnaliased = buildTxFilter();

  const overallSql = `SELECT
    COALESCE(SUM(CASE WHEN t.voided_at IS NULL THEN 1 ELSE 0 END), 0) AS bill_count,
    COALESCE(SUM(CASE WHEN t.voided_at IS NULL THEN t.amount ELSE 0 END), 0) AS total_amount,
    COALESCE(SUM(CASE WHEN t.voided_at IS NULL THEN t.clinic_amount ELSE 0 END), 0) AS clinic_amount,
    COALESCE(SUM(CASE WHEN t.voided_at IS NULL THEN t.platform_amount ELSE 0 END), 0) AS platform_amount,
    COALESCE(SUM(CASE WHEN t.voided_at IS NULL THEN t.doctor_amount ELSE 0 END), 0) AS doctor_amount,
    COALESCE(SUM(CASE WHEN t.voided_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS voided_count,
    COALESCE(SUM(CASE WHEN t.voided_at IS NOT NULL THEN t.amount ELSE 0 END), 0) AS voided_amount,
    COALESCE(SUM(CASE WHEN t.voided_at IS NULL AND t.payment_method = 'cash' THEN 1 ELSE 0 END), 0) AS cash_bill_count,
    COALESCE(SUM(CASE WHEN t.voided_at IS NULL AND t.payment_method = 'cash' THEN t.amount ELSE 0 END), 0) AS cash_total_amount,
    COALESCE(SUM(CASE WHEN t.voided_at IS NULL AND t.payment_method = 'cash' THEN t.clinic_amount ELSE 0 END), 0) AS cash_clinic_amount,
    COALESCE(SUM(CASE WHEN t.voided_at IS NULL AND t.payment_method = 'cash' THEN t.platform_amount ELSE 0 END), 0) AS cash_platform_amount,
    COALESCE(SUM(CASE WHEN t.voided_at IS NULL AND t.payment_method = 'cash' THEN t.doctor_amount ELSE 0 END), 0) AS cash_doctor_amount,
    COALESCE(SUM(CASE WHEN t.voided_at IS NULL AND t.payment_method = 'card' THEN 1 ELSE 0 END), 0) AS card_bill_count,
    COALESCE(SUM(CASE WHEN t.voided_at IS NULL AND t.payment_method = 'card' THEN t.amount ELSE 0 END), 0) AS card_total_amount,
    COALESCE(SUM(CASE WHEN t.voided_at IS NULL AND t.payment_method = 'card' THEN t.clinic_amount ELSE 0 END), 0) AS card_clinic_amount,
    COALESCE(SUM(CASE WHEN t.voided_at IS NULL AND t.payment_method = 'card' THEN t.platform_amount ELSE 0 END), 0) AS card_platform_amount,
    COALESCE(SUM(CASE WHEN t.voided_at IS NULL AND t.payment_method = 'card' THEN t.doctor_amount ELSE 0 END), 0) AS card_doctor_amount,
    COALESCE(SUM(CASE WHEN t.voided_at IS NULL AND t.payment_method = 'insurance' THEN 1 ELSE 0 END), 0) AS insurance_bill_count,
    COALESCE(SUM(CASE WHEN t.voided_at IS NULL AND t.payment_method = 'insurance' THEN t.amount ELSE 0 END), 0) AS insurance_total_amount,
    COALESCE(SUM(CASE WHEN t.voided_at IS NULL AND t.payment_method = 'insurance' THEN t.clinic_amount ELSE 0 END), 0) AS insurance_clinic_amount,
    COALESCE(SUM(CASE WHEN t.voided_at IS NULL AND t.payment_method = 'insurance' THEN t.platform_amount ELSE 0 END), 0) AS insurance_platform_amount,
    COALESCE(SUM(CASE WHEN t.voided_at IS NULL AND t.payment_method = 'insurance' THEN t.doctor_amount ELSE 0 END), 0) AS insurance_doctor_amount,
    COALESCE(SUM(CASE WHEN t.voided_at IS NULL AND t.payment_method = 'bank_transfer' THEN 1 ELSE 0 END), 0) AS bank_transfer_bill_count,
    COALESCE(SUM(CASE WHEN t.voided_at IS NULL AND t.payment_method = 'bank_transfer' THEN t.amount ELSE 0 END), 0) AS bank_transfer_total_amount,
    COALESCE(SUM(CASE WHEN t.voided_at IS NULL AND t.payment_method = 'bank_transfer' THEN t.clinic_amount ELSE 0 END), 0) AS bank_transfer_clinic_amount,
    COALESCE(SUM(CASE WHEN t.voided_at IS NULL AND t.payment_method = 'bank_transfer' THEN t.platform_amount ELSE 0 END), 0) AS bank_transfer_platform_amount,
    COALESCE(SUM(CASE WHEN t.voided_at IS NULL AND t.payment_method = 'bank_transfer' THEN t.doctor_amount ELSE 0 END), 0) AS bank_transfer_doctor_amount,
    COALESCE(SUM(CASE WHEN t.voided_at IS NULL AND t.patient_source = 'doctor_referral' THEN 1 ELSE 0 END), 0) AS doctor_referral_bill_count,
    COALESCE(SUM(CASE WHEN t.voided_at IS NULL AND t.patient_source = 'doctor_referral' THEN t.amount ELSE 0 END), 0) AS doctor_referral_total_amount,
    COALESCE(SUM(CASE WHEN t.voided_at IS NULL AND t.patient_source = 'doctor_referral' THEN t.clinic_amount ELSE 0 END), 0) AS doctor_referral_clinic_amount,
    COALESCE(SUM(CASE WHEN t.voided_at IS NULL AND t.patient_source = 'doctor_referral' THEN t.platform_amount ELSE 0 END), 0) AS doctor_referral_platform_amount,
    COALESCE(SUM(CASE WHEN t.voided_at IS NULL AND t.patient_source = 'doctor_referral' THEN t.doctor_amount ELSE 0 END), 0) AS doctor_referral_doctor_amount,
    COALESCE(SUM(CASE WHEN t.voided_at IS NULL AND t.patient_source = 'clinic' THEN 1 ELSE 0 END), 0) AS clinic_bill_count,
    COALESCE(SUM(CASE WHEN t.voided_at IS NULL AND t.patient_source = 'clinic' THEN t.amount ELSE 0 END), 0) AS clinic_total_amount,
    COALESCE(SUM(CASE WHEN t.voided_at IS NULL AND t.patient_source = 'clinic' THEN t.clinic_amount ELSE 0 END), 0) AS clinic_clinic_amount,
    COALESCE(SUM(CASE WHEN t.voided_at IS NULL AND t.patient_source = 'clinic' THEN t.platform_amount ELSE 0 END), 0) AS clinic_platform_amount,
    COALESCE(SUM(CASE WHEN t.voided_at IS NULL AND t.patient_source = 'clinic' THEN t.doctor_amount ELSE 0 END), 0) AS clinic_doctor_amount,
    COALESCE(SUM(CASE WHEN t.voided_at IS NULL AND t.patient_source = 'vezeeta' THEN 1 ELSE 0 END), 0) AS vezeeta_bill_count,
    COALESCE(SUM(CASE WHEN t.voided_at IS NULL AND t.patient_source = 'vezeeta' THEN t.amount ELSE 0 END), 0) AS vezeeta_total_amount,
    COALESCE(SUM(CASE WHEN t.voided_at IS NULL AND t.patient_source = 'vezeeta' THEN t.clinic_amount ELSE 0 END), 0) AS vezeeta_clinic_amount,
    COALESCE(SUM(CASE WHEN t.voided_at IS NULL AND t.patient_source = 'vezeeta' THEN t.platform_amount ELSE 0 END), 0) AS vezeeta_platform_amount,
    COALESCE(SUM(CASE WHEN t.voided_at IS NULL AND t.patient_source = 'vezeeta' THEN t.doctor_amount ELSE 0 END), 0) AS vezeeta_doctor_amount
  FROM transactions t
  WHERE ${txFilterAliased.whereSql}`;

  const branchWhereSql = query.scope === "branch" ? "WHERE b.id = ?" : "";
  const byBranchParams =
    query.scope === "branch"
      ? [...txFilterUnaliased.params, query.branchId]
      : [...txFilterUnaliased.params];

  const byBranchSql = `WITH branch_agg AS (
    SELECT
      branch_id,
      COUNT(*) AS bill_count,
      COALESCE(SUM(amount), 0) AS total_amount,
      COALESCE(SUM(clinic_amount), 0) AS clinic_amount,
      COALESCE(SUM(platform_amount), 0) AS platform_amount,
      COALESCE(SUM(doctor_amount), 0) AS doctor_amount
    FROM transactions
    WHERE ${txFilterUnaliased.whereSql} AND voided_at IS NULL
    GROUP BY branch_id
  )
  SELECT
    b.id AS branch_id,
    b.code AS branch_code,
    b.name AS branch_name,
    COALESCE(a.bill_count, 0) AS bill_count,
    COALESCE(a.total_amount, 0) AS total_amount,
    COALESCE(a.clinic_amount, 0) AS clinic_amount,
    COALESCE(a.platform_amount, 0) AS platform_amount,
    COALESCE(a.doctor_amount, 0) AS doctor_amount
  FROM branches b
  LEFT JOIN branch_agg a ON a.branch_id = b.id
  ${branchWhereSql}
  ORDER BY b.code COLLATE NOCASE ASC, b.id ASC`;

  const byDaySql = `WITH RECURSIVE days(d) AS (
    SELECT ?
    UNION ALL
    SELECT date(d, '+1 day') FROM days WHERE d < ?
  ),
  day_agg AS (
    SELECT
      business_date,
      COUNT(*) AS bill_count,
      COALESCE(SUM(amount), 0) AS total_amount,
      COALESCE(SUM(clinic_amount), 0) AS clinic_amount,
      COALESCE(SUM(platform_amount), 0) AS platform_amount,
      COALESCE(SUM(doctor_amount), 0) AS doctor_amount
    FROM transactions
    WHERE ${txFilterUnaliased.whereSql} AND voided_at IS NULL
    GROUP BY business_date
  )
  SELECT
    days.d AS date,
    COALESCE(a.bill_count, 0) AS bill_count,
    COALESCE(a.total_amount, 0) AS total_amount,
    COALESCE(a.clinic_amount, 0) AS clinic_amount,
    COALESCE(a.platform_amount, 0) AS platform_amount,
    COALESCE(a.doctor_amount, 0) AS doctor_amount
  FROM days
  LEFT JOIN day_agg a ON a.business_date = days.d
  ORDER BY days.d ASC`;

  const byDoctorSql = `SELECT
    t.branch_id AS branch_id,
    b.code AS branch_code,
    t.doctor_id AS doctor_id,
    d.name AS doctor_name,
    d.active AS doctor_active,
    COUNT(*) AS bill_count,
    COALESCE(SUM(t.amount), 0) AS total_amount,
    COALESCE(SUM(t.clinic_amount), 0) AS clinic_amount,
    COALESCE(SUM(t.platform_amount), 0) AS platform_amount,
    COALESCE(SUM(t.doctor_amount), 0) AS doctor_amount
  FROM transactions t
  INNER JOIN doctors d
    ON d.id = t.doctor_id AND d.branch_id = t.branch_id
  INNER JOIN branches b
    ON b.id = t.branch_id
  WHERE ${txFilterAliased.whereSql} AND t.voided_at IS NULL
  GROUP BY t.branch_id, b.code, t.doctor_id, d.name, d.active
  ORDER BY total_amount DESC, d.name COLLATE NOCASE ASC, t.doctor_id ASC`;

  return {
    overall: {
      sql: overallSql,
      params: txFilterAliased.params,
    },
    byBranch: {
      sql: byBranchSql,
      params: byBranchParams,
    },
    byDay: {
      sql: byDaySql,
      params: [query.fromDate, query.toDate, ...txFilterUnaliased.params],
    },
    byDoctor: {
      sql: byDoctorSql,
      params: txFilterAliased.params,
    },
  };
}

/**
 * Builds the exact parameterized SQL statements for `GET /api/reports/payout-balances`.
 * Balances are computed per `(branch_id, doctor_id, date)` first (`owed - paid`
 * over non-voided `transactions` by `business_date` and non-reversed
 * `doctor_payouts` by `for_date`) so an overpayment on one day never cancels
 * debt on another day. Never reads `reservations`, patient data, creators,
 * references, or reasons.
 */
export function buildPayoutBalancesReportQueries(
  query: PayoutBalancesReportQuery,
): PayoutBalancesReportQueryPlan {
  const buildDateFilter = (
    dateColumn: string,
  ): {
    whereSql: string;
    params: Array<string | number>;
  } => {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (query.scope === "branch") {
      clauses.push("branch_id = ?");
      params.push(query.branchId);
    }

    clauses.push(`${dateColumn} >= ?`);
    params.push(query.fromDate);
    clauses.push(`${dateColumn} <= ?`);
    params.push(query.toDate);

    return {
      whereSql: clauses.join(" AND "),
      params,
    };
  };

  const txFilter = buildDateFilter("business_date");
  const payoutFilter = buildDateFilter("for_date");

  const dailyBalancesCte = `WITH daily_events AS (
    SELECT
      branch_id,
      doctor_id,
      business_date AS date,
      doctor_amount AS owed_amount,
      0 AS paid_amount
    FROM transactions
    WHERE ${txFilter.whereSql} AND voided_at IS NULL
    UNION ALL
    SELECT
      branch_id,
      doctor_id,
      for_date AS date,
      0 AS owed_amount,
      amount AS paid_amount
    FROM doctor_payouts
    WHERE ${payoutFilter.whereSql} AND reversed_at IS NULL
  ),
  daily_balances AS (
    SELECT
      branch_id,
      doctor_id,
      date,
      SUM(owed_amount) AS owed_amount,
      SUM(paid_amount) AS paid_amount,
      SUM(owed_amount) - SUM(paid_amount) AS balance_amount
    FROM daily_events
    GROUP BY branch_id, doctor_id, date
    HAVING SUM(owed_amount) != 0 OR SUM(paid_amount) != 0
  )`;

  const branchesSql = `SELECT
    b.id AS branch_id,
    b.code AS branch_code,
    b.name AS branch_name
  FROM branches b
  ${query.scope === "branch" ? "WHERE b.id = ?" : ""}
  ORDER BY b.code COLLATE NOCASE ASC, b.id ASC`;

  const byDoctorSql = `${dailyBalancesCte},
  doctor_agg AS (
    SELECT
      branch_id,
      doctor_id,
      SUM(owed_amount) AS owed_amount,
      SUM(paid_amount) AS paid_amount,
      SUM(CASE WHEN balance_amount > 0 THEN balance_amount ELSE 0 END) AS outstanding_amount,
      SUM(CASE WHEN balance_amount < 0 THEN -balance_amount ELSE 0 END) AS overpaid_amount,
      SUM(CASE WHEN balance_amount > 0 THEN 1 ELSE 0 END) AS open_date_count,
      MIN(CASE WHEN balance_amount > 0 THEN date ELSE NULL END) AS oldest_open_date
    FROM daily_balances
    GROUP BY branch_id, doctor_id
  )
  SELECT
    a.branch_id AS branch_id,
    b.code AS branch_code,
    a.doctor_id AS doctor_id,
    d.name AS doctor_name,
    d.active AS doctor_active,
    a.owed_amount AS owed_amount,
    a.paid_amount AS paid_amount,
    a.outstanding_amount AS outstanding_amount,
    a.overpaid_amount AS overpaid_amount,
    a.open_date_count AS open_date_count,
    a.oldest_open_date AS oldest_open_date
  FROM doctor_agg a
  INNER JOIN doctors d
    ON d.id = a.doctor_id AND d.branch_id = a.branch_id
  INNER JOIN branches b
    ON b.id = a.branch_id
  ORDER BY a.outstanding_amount DESC, a.overpaid_amount DESC, d.name COLLATE NOCASE ASC, a.doctor_id ASC`;

  const doctorDatesSql = `${dailyBalancesCte}
  SELECT
    branch_id,
    doctor_id,
    date,
    owed_amount,
    paid_amount,
    balance_amount
  FROM daily_balances
  WHERE balance_amount != 0
  ORDER BY branch_id ASC, doctor_id ASC, date ASC`;

  const dailyParams = [...txFilter.params, ...payoutFilter.params];

  return {
    branches: {
      sql: branchesSql,
      params: query.scope === "branch" ? [query.branchId] : [],
    },
    byDoctor: {
      sql: byDoctorSql,
      params: dailyParams,
    },
    doctorDates: {
      sql: doctorDatesSql,
      params: dailyParams,
    },
  };
}

function defaultLogWarn(line: string): void {
  if (process.env.NODE_ENV !== "test") {
    console.warn(line);
  }
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

async function writeChunkWithBackpressure(
  res: Response,
  chunk: string,
  shouldAbort: () => boolean,
  registerWaiter: (wakeup: () => void) => () => void,
): Promise<boolean> {
  if (shouldAbort() || res.destroyed) {
    return false;
  }

  const canContinue = res.write(chunk, "utf8");
  if (canContinue) {
    return !shouldAbort() && !res.destroyed;
  }

  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) {
        return;
      }
      settled = true;
      res.off("drain", onDrain);
      unregister();
      resolve();
    };
    const onDrain = () => {
      finish();
    };
    const unregister = registerWaiter(finish);
    res.once("drain", onDrain);
    if (shouldAbort() || res.destroyed || res.writableEnded) {
      finish();
    }
  });

  return !shouldAbort() && !res.destroyed;
}

function destroyExportResponse(res: Response): void {
  try {
    if (!res.destroyed) {
      res.destroy();
    }
    if (res.socket && !res.socket.destroyed) {
      res.socket.destroy();
    }
  } catch {
    // Ignore socket cleanup errors on aborted transfers.
  }
}

export function createReportsRouter(deps: ReportsRouterDeps): Router {
  const router = Router();
  const now = deps.now ?? (() => new Date());
  const auditWriter = deps.auditWriter ?? writeAuditLog;
  const logWarn = deps.logWarn ?? defaultLogWarn;
  const snapshotReaderFactory =
    deps.snapshotReaderFactory ?? createSnapshotReaderFactory(deps.db);
  const exportMaxRows = deps.exportMaxRows ?? DEFAULT_CSV_EXPORT_MAX_ROWS;
  const exportChunkSize = deps.exportChunkSize ?? DEFAULT_CSV_EXPORT_CHUNK_SIZE;
  const exportMaxConcurrent =
    deps.exportMaxConcurrent ?? DEFAULT_CSV_EXPORT_MAX_CONCURRENT;
  const exportMaxDurationSeconds =
    deps.exportMaxDurationSeconds ?? DEFAULT_EXPORT_MAX_DURATION_SECONDS;
  const concurrencyLimiter = new CsvExportConcurrencyLimiter(exportMaxConcurrent);

  router.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  async function handleCsvExport(
    report: "bills" | "payouts",
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    if (!req.auth) {
      next(
        createAuthDenialError(
          401,
          "UNAUTHENTICATED",
          AUTH_DENIAL_MESSAGES.UNAUTHENTICATED,
        ),
      );
      return;
    }

    const auth = req.auth;
    const todayCairo = formatCairoDate(now());
    const parsedQuery = createRevenueReportQuerySchema(todayCairo).safeParse(
      req.query,
    );
    if (!parsedQuery.success) {
      next(parsedQuery.error);
      return;
    }

    const query = parsedQuery.data;

    if (
      query.scope === "branch" &&
      !auth.allowedBranchIds.has(query.branchId)
    ) {
      next(
        createAuthDenialError(
          404,
          "NOT_FOUND",
          AUTH_DENIAL_MESSAGES.BRANCH_NOT_FOUND,
        ),
      );
      return;
    }

    const releaseSlot = concurrencyLimiter.tryAcquire();
    if (!releaseSlot) {
      next(
        new AppError(
          429,
          "EXPORT_BUSY",
          "Too many exports in progress; please try again shortly",
          undefined,
          { retryAfterSeconds: EXPORT_BUSY_RETRY_AFTER_SECONDS },
        ),
      );
      return;
    }

    const startMs = now().getTime();
    const deadlineMs = startMs + exportMaxDurationSeconds * 1000;
    const hasExpired = () => now().getTime() >= deadlineMs;

    let snapshotDb: Database.Database | null = null;
    let rowIterator: IterableIterator<unknown> | null = null;
    let headersSent = false;
    let clientDisconnected = false;
    let abortedByServer = false;
    let streamError: Error | null = null;
    let timedOut = false;
    let rowsSent = 0;
    let deadlineTimer: NodeJS.Timeout | null = null;
    const waiters = new Set<() => void>();

    const wakeWaiters = () => {
      for (const wakeup of waiters) {
        wakeup();
      }
    };

    const registerWaiter = (wakeup: () => void): (() => void) => {
      waiters.add(wakeup);
      return () => {
        waiters.delete(wakeup);
      };
    };

    const onResClose = () => {
      if (!res.writableEnded && !abortedByServer) {
        clientDisconnected = true;
        wakeWaiters();
      }
    };

    const onResError = (err: Error) => {
      if (!abortedByServer) {
        streamError = err;
        wakeWaiters();
      }
    };

    res.on("close", onResClose);
    res.on("error", onResError);

    const recordExportAborted = () => {
      try {
        const abortNow = now();
        runImmediateTransaction(deps.db, () => {
          auditWriter(
            deps.db,
            {
              userId: auth.user.id,
              action: "report.export_aborted",
              entity: "report",
              entityId: null,
              details:
                query.scope === "branch"
                  ? {
                      report,
                      scope: "branch",
                      branchId: query.branchId,
                      rowsSent,
                    }
                  : {
                      report,
                      scope: "all",
                      branchId: null,
                      rowsSent,
                    },
            },
            { now: () => abortNow },
          );
        });
      } catch (auditErr) {
        logWarn(
          `[${formatCairoIsoTimestamp(now())}] WARN Failed to write report.export_aborted audit entry: report=${report} error=${auditErr instanceof Error ? auditErr.name : "UnknownError"}`,
        );
      }
    };

    try {
      snapshotDb = snapshotReaderFactory();
      snapshotDb.exec("BEGIN DEFERRED");

      let filenameScope:
        | { readonly report: "bills" | "payouts"; readonly scope: "all" }
        | {
            readonly report: "bills" | "payouts";
            readonly scope: "branch";
            readonly branchId: number;
            readonly branchCode: string;
          };

      if (query.scope === "branch") {
        const branchRow = snapshotDb
          .prepare("SELECT code FROM branches WHERE id = ?")
          .get(query.branchId) as { code: string } | undefined;
        if (!branchRow) {
          next(
            createAuthDenialError(
              404,
              "NOT_FOUND",
              AUTH_DENIAL_MESSAGES.BRANCH_NOT_FOUND,
            ),
          );
          return;
        }
        filenameScope = {
          report,
          scope: "branch",
          branchId: query.branchId,
          branchCode: branchRow.code,
        };
      } else {
        filenameScope = {
          report,
          scope: "all",
        };
      }

      const plan =
        report === "bills"
          ? buildBillsCsvQueries(query)
          : buildPayoutsCsvQueries(query);

      const countRow = snapshotDb
        .prepare(plan.count.sql)
        .get(...plan.count.params) as { row_count: number };
      const rowCount = countRow.row_count;

      if (rowCount > exportMaxRows) {
        next(
          new AppError(
            409,
            "EXPORT_TOO_LARGE",
            "Export exceeds the maximum allowed row count",
            { maxRows: exportMaxRows },
          ),
        );
        return;
      }

      if (hasExpired()) {
        next(
          new AppError(
            503,
            "EXPORT_TIMEOUT",
            "Export timed out before starting",
          ),
        );
        return;
      }

      const filename = buildCsvExportFilename(
        filenameScope,
        query.fromDate,
        query.toDate,
      );
      const contentDisposition = formatContentDispositionAttachment(filename);

      const auditNow = now();
      runImmediateTransaction(deps.db, () => {
        auditWriter(
          deps.db,
          {
            userId: auth.user.id,
            action: "report.exported",
            entity: "report",
            entityId: null,
            details:
              query.scope === "branch"
                ? {
                    report,
                    scope: "branch",
                    branchId: query.branchId,
                    rowCount,
                  }
                : {
                    report,
                    scope: "all",
                    branchId: null,
                    rowCount,
                  },
          },
          { now: () => auditNow },
        );
      });

      const remainingBeforeSendMs = Math.max(1, deadlineMs - now().getTime());

      deadlineTimer = setTimeout(() => {
        timedOut = true;
        wakeWaiters();
      }, remainingBeforeSendMs);
      deadlineTimer.unref();

      const headersRow =
        report === "bills"
          ? formatCsvRow(BILLS_CSV_HEADERS)
          : formatCsvRow(PAYOUTS_CSV_HEADERS);

      res.status(200);
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", contentDisposition);
      res.setHeader("Cache-Control", "no-store");
      headersSent = true;

      const shouldAbort = () =>
        clientDisconnected ||
        streamError !== null ||
        timedOut ||
        hasExpired();

      const headerWritten = await writeChunkWithBackpressure(
        res,
        `${UTF8_BOM}${headersRow}`,
        shouldAbort,
        registerWaiter,
      );

      if (!headerWritten) {
        if (timedOut || hasExpired()) {
          abortedByServer = true;
          const elapsedSeconds = Math.max(
            0,
            Math.floor((now().getTime() - startMs) / 1000),
          );
          logWarn(
            `[${formatCairoIsoTimestamp(now())}] WARN CSV export timed out: report=${report} elapsedSeconds=${elapsedSeconds}`,
          );
          recordExportAborted();
          destroyExportResponse(res);
        } else if (streamError !== null) {
          abortedByServer = true;
          logWarn(
            `[${formatCairoIsoTimestamp(now())}] WARN CSV export stream aborted: report=${report}`,
          );
          recordExportAborted();
          destroyExportResponse(res);
        }
        return;
      }

      const warnedUnknownColumns = new Set<string>();
      const onUnknownCode = (columnName: string) => {
        if (warnedUnknownColumns.has(columnName)) {
          return;
        }
        warnedUnknownColumns.add(columnName);
        logWarn(
          `[${formatCairoIsoTimestamp(now())}] WARN CSV export encountered unknown code: report=${report} column=${columnName}`,
        );
      };

      const rowsStmt = snapshotDb.prepare(plan.rows.sql);
      rowIterator = rowsStmt.iterate(...plan.rows.params);

      let chunkIndex = 0;
      let exhausted = false;

      while (!exhausted) {
        if (deps.onBeforeExportChunk) {
          await deps.onBeforeExportChunk({
            report,
            chunkIndex,
            rowsSent,
          });
        }

        if (clientDisconnected) {
          return;
        }

        if (timedOut || hasExpired()) {
          abortedByServer = true;
          const elapsedSeconds = Math.max(
            0,
            Math.floor((now().getTime() - startMs) / 1000),
          );
          logWarn(
            `[${formatCairoIsoTimestamp(now())}] WARN CSV export timed out: report=${report} elapsedSeconds=${elapsedSeconds}`,
          );
          recordExportAborted();
          destroyExportResponse(res);
          return;
        }

        if (streamError !== null) {
          abortedByServer = true;
          logWarn(
            `[${formatCairoIsoTimestamp(now())}] WARN CSV export stream aborted: report=${report}`,
          );
          recordExportAborted();
          destroyExportResponse(res);
          return;
        }

        const chunkParts: string[] = [];
        let batchCount = 0;
        while (batchCount < exportChunkSize) {
          const step = rowIterator.next();
          if (step.done) {
            exhausted = true;
            break;
          }
          if (report === "bills") {
            chunkParts.push(
              formatBillsCsvRow(step.value as CsvBillDbRow, onUnknownCode),
            );
          } else {
            chunkParts.push(
              formatPayoutsCsvRow(step.value as CsvPayoutDbRow, onUnknownCode),
            );
          }
          batchCount += 1;
        }

        if (batchCount > 0) {
          const wroteOk = await writeChunkWithBackpressure(
            res,
            chunkParts.join(""),
            shouldAbort,
            registerWaiter,
          );

          if (!wroteOk) {
            if (clientDisconnected) {
              return;
            }
            abortedByServer = true;
            if (timedOut || hasExpired()) {
              const elapsedSeconds = Math.max(
                0,
                Math.floor((now().getTime() - startMs) / 1000),
              );
              logWarn(
                `[${formatCairoIsoTimestamp(now())}] WARN CSV export timed out: report=${report} elapsedSeconds=${elapsedSeconds}`,
              );
            } else {
              logWarn(
                `[${formatCairoIsoTimestamp(now())}] WARN CSV export stream aborted: report=${report}`,
              );
            }
            recordExportAborted();
            destroyExportResponse(res);
            return;
          }

          rowsSent += batchCount;
          chunkIndex += 1;
        }

        if (!exhausted) {
          await yieldToEventLoop();
        }
      }

      if (!clientDisconnected && !res.destroyed && !res.writableEnded) {
        res.end();
      }
    } catch (err) {
      if (!headersSent && !res.headersSent) {
        next(err);
        return;
      }
      if (!clientDisconnected) {
        abortedByServer = true;
        logWarn(
          `[${formatCairoIsoTimestamp(now())}] WARN CSV export failed mid-stream: report=${report}`,
        );
        recordExportAborted();
        destroyExportResponse(res);
      }
    } finally {
      if (deadlineTimer !== null) {
        clearTimeout(deadlineTimer);
        deadlineTimer = null;
      }
      res.off("close", onResClose);
      res.off("error", onResError);
      waiters.clear();

      if (rowIterator) {
        try {
          rowIterator.return?.();
        } catch {
          // Ignore iterator close errors.
        }
        rowIterator = null;
      }

      if (snapshotDb) {
        try {
          if (snapshotDb.inTransaction) {
            snapshotDb.exec("ROLLBACK");
          }
        } catch {
          // Ignore rollback errors during cleanup.
        }
        try {
          if (snapshotDb.open) {
            snapshotDb.close();
          }
        } catch {
          // Ignore close errors during cleanup.
        }
        snapshotDb = null;
      }

      releaseSlot();
    }
  }

  router.get("/bills.csv", requireManagerOnly(), (req, res, next) => {
    void handleCsvExport("bills", req, res, next);
  });

  router.get("/payouts.csv", requireManagerOnly(), (req, res, next) => {
    void handleCsvExport("payouts", req, res, next);
  });

  router.get("/revenue", requireManagerOnly(), (req, res, next) => {
    try {
      if (!req.auth) {
        next(
          createAuthDenialError(
            401,
            "UNAUTHENTICATED",
            AUTH_DENIAL_MESSAGES.UNAUTHENTICATED,
          ),
        );
        return;
      }

      const todayCairo = formatCairoDate(now());
      const parsedQuery = createRevenueReportQuerySchema(todayCairo).safeParse(
        req.query,
      );
      if (!parsedQuery.success) {
        next(parsedQuery.error);
        return;
      }

      const query = parsedQuery.data;

      if (
        query.scope === "branch" &&
        !req.auth.allowedBranchIds.has(query.branchId)
      ) {
        next(
          createAuthDenialError(
            404,
            "NOT_FOUND",
            AUTH_DENIAL_MESSAGES.BRANCH_NOT_FOUND,
          ),
        );
        return;
      }

      const plan = buildRevenueReportQueries(query);

      const { overallRow, byBranchRows, byDayRows, byDoctorRows } =
        deps.db.transaction(() => {
          const overallRow = deps.db
            .prepare(plan.overall.sql)
            .get(...plan.overall.params) as SerializableRevenueReportOverallRow;

          const byBranchRows = deps.db
            .prepare(plan.byBranch.sql)
            .all(
              ...plan.byBranch.params,
            ) as SerializableRevenueReportBranchRow[];

          const byDayRows = deps.db
            .prepare(plan.byDay.sql)
            .all(...plan.byDay.params) as SerializableRevenueReportDayRow[];

          const byDoctorRows = deps.db
            .prepare(plan.byDoctor.sql)
            .all(
              ...plan.byDoctor.params,
            ) as SerializableRevenueReportDoctorRow[];

          return { overallRow, byBranchRows, byDayRows, byDoctorRows };
        })();

      const period: RevenueReportPeriodDto =
        query.scope === "branch"
          ? {
              fromDate: query.fromDate,
              toDate: query.toDate,
              scope: "branch",
              branchId: query.branchId,
            }
          : {
              fromDate: query.fromDate,
              toDate: query.toDate,
              scope: "all",
              branchId: null,
            };

      const responseBody: RevenueReportResponse = serializeRevenueReport({
        period,
        overallRow,
        byBranchRows,
        byDayRows,
        byDoctorRows,
      });

      res.status(200).json(responseBody);
    } catch (err) {
      next(err);
    }
  });

  router.get("/payout-balances", requireManagerOnly(), (req, res, next) => {
    try {
      if (!req.auth) {
        next(
          createAuthDenialError(
            401,
            "UNAUTHENTICATED",
            AUTH_DENIAL_MESSAGES.UNAUTHENTICATED,
          ),
        );
        return;
      }

      const todayCairo = formatCairoDate(now());
      const parsedQuery = createPayoutBalancesReportQuerySchema(
        todayCairo,
      ).safeParse(req.query);
      if (!parsedQuery.success) {
        next(parsedQuery.error);
        return;
      }

      const query = parsedQuery.data;

      if (
        query.scope === "branch" &&
        !req.auth.allowedBranchIds.has(query.branchId)
      ) {
        next(
          createAuthDenialError(
            404,
            "NOT_FOUND",
            AUTH_DENIAL_MESSAGES.BRANCH_NOT_FOUND,
          ),
        );
        return;
      }

      const plan = buildPayoutBalancesReportQueries(query);

      const { branchRows, byDoctorRows, doctorDateRows } =
        deps.db.transaction(() => {
          const branchRows = deps.db
            .prepare(plan.branches.sql)
            .all(
              ...plan.branches.params,
            ) as SerializablePayoutBalancesBranchScopeRow[];

          const byDoctorRows = deps.db
            .prepare(plan.byDoctor.sql)
            .all(
              ...plan.byDoctor.params,
            ) as SerializablePayoutBalancesDoctorRow[];

          const doctorDateRows = deps.db
            .prepare(plan.doctorDates.sql)
            .all(
              ...plan.doctorDates.params,
            ) as SerializablePayoutBalancesDateRow[];

          return { branchRows, byDoctorRows, doctorDateRows };
        })();

      const period: PayoutBalancesReportPeriodDto =
        query.scope === "branch"
          ? {
              fromDate: query.fromDate,
              toDate: query.toDate,
              scope: "branch",
              branchId: query.branchId,
            }
          : {
              fromDate: query.fromDate,
              toDate: query.toDate,
              scope: "all",
              branchId: null,
            };

      const responseBody: PayoutBalancesReportResponse =
        serializePayoutBalancesReport({
          period,
          branchRows,
          byDoctorRows,
          doctorDateRows,
        });

      res.status(200).json(responseBody);
    } catch (err) {
      next(err);
    }
  });

  return router;
}

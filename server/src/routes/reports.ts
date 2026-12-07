import type Database from "better-sqlite3";
import { Router } from "express";
import { AUTH_DENIAL_MESSAGES, requireManagerOnly } from "../middleware/auth.js";
import { createAuthDenialError } from "../middleware/errorHandler.js";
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
import { formatCairoDate } from "../utils/time.js";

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

export function createReportsRouter(deps: ReportsRouterDeps): Router {
  const router = Router();
  const now = deps.now ?? (() => new Date());

  router.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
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

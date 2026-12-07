import type Database from "better-sqlite3";
import { Router } from "express";
import { AUTH_DENIAL_MESSAGES, requireManagerOnly } from "../middleware/auth.js";
import { createAuthDenialError } from "../middleware/errorHandler.js";
import {
  createRevenueReportQuerySchema,
  MAX_REVENUE_REPORT_DAYS,
  PATIENT_SOURCES,
  serializeRevenueReport,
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
  type SerializableRevenueReportBranchRow,
  type SerializableRevenueReportDayRow,
  type SerializableRevenueReportDoctorRow,
  type SerializableRevenueReportOverallRow,
} from "../schemas/reports.js";
import { formatCairoDate } from "../utils/time.js";

export type {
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
export { MAX_REVENUE_REPORT_DAYS, PATIENT_SOURCES, serializeRevenueReport };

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

  return router;
}

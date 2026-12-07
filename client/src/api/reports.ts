import { apiRequest } from "./client";
import type {
  PayoutBalancesReportResponse,
  RevenueReportResponse,
} from "./types";

export type ReportQueryParams =
  | {
      readonly scope: "all";
      readonly fromDate: string;
      readonly toDate: string;
    }
  | {
      readonly scope: "branch";
      readonly branchId: number;
      readonly fromDate: string;
      readonly toDate: string;
    };

export type GetRevenueReportParams = ReportQueryParams;
export type GetPayoutBalancesReportParams = ReportQueryParams;

function buildReportQueryString(params: ReportQueryParams): string {
  const query = new URLSearchParams();

  if (params.scope === "all") {
    query.set("scope", "all");
  } else {
    query.set("branchId", String(params.branchId));
  }

  query.set("fromDate", params.fromDate);
  query.set("toDate", params.toDate);
  return query.toString();
}

/**
 * `GET /api/reports/revenue`.
 * Sends strictly either `scope=all` or `branchId` (never both).
 * Intentionally omits `scopedBranchId` so `403 MANAGER_ONLY` never triggers
 * branch reset logic.
 */
export async function getRevenueReport(
  params: GetRevenueReportParams,
  signal?: AbortSignal,
): Promise<RevenueReportResponse> {
  return await apiRequest<RevenueReportResponse>(
    `/api/reports/revenue?${buildReportQueryString(params)}`,
    {
      method: "GET",
      signal,
    },
  );
}

/**
 * `GET /api/reports/payout-balances`.
 * Sends strictly either `scope=all` or `branchId` (never both).
 * Intentionally omits `scopedBranchId` so `403 MANAGER_ONLY` never triggers
 * branch reset logic.
 */
export async function getPayoutBalancesReport(
  params: GetPayoutBalancesReportParams,
  signal?: AbortSignal,
): Promise<PayoutBalancesReportResponse> {
  return await apiRequest<PayoutBalancesReportResponse>(
    `/api/reports/payout-balances?${buildReportQueryString(params)}`,
    {
      method: "GET",
      signal,
    },
  );
}

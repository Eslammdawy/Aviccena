import { apiBlobRequest, apiRequest } from "./client";
import type {
  PayoutBalancesReportResponse,
  RevenueReportResponse,
} from "./types";
import { parseSafeCsvFilename } from "../utils/csvDownload";

export const CSV_EXPORT_TIMEOUT_MS = 90_000;

export interface CsvDownloadResult {
  readonly blob: Blob;
  readonly filename: string;
}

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

async function downloadReportCsv(
  endpointPath: "/api/reports/bills.csv" | "/api/reports/payouts.csv",
  fallbackFilename: "bills.csv" | "payouts.csv",
  params: ReportQueryParams,
  signal?: AbortSignal,
): Promise<CsvDownloadResult> {
  const response = await apiBlobRequest(
    `${endpointPath}?${buildReportQueryString(params)}`,
    {
      method: "GET",
      signal,
      timeoutMs: CSV_EXPORT_TIMEOUT_MS,
      accept: "text/csv, application/json",
      expectedContentTypePrefix: "text/csv",
    },
  );

  return {
    blob: response.blob,
    filename: parseSafeCsvFilename(response.contentDisposition, fallbackFilename),
  };
}

/**
 * `GET /api/reports/bills.csv`.
 * Sends strictly either `scope=all` or `branchId` (never both), uses
 * credentials, omits `scopedBranchId`, and enforces a 90-second timeout.
 */
export async function getBillsCsv(
  params: ReportQueryParams,
  signal?: AbortSignal,
): Promise<CsvDownloadResult> {
  return await downloadReportCsv("/api/reports/bills.csv", "bills.csv", params, signal);
}

/**
 * `GET /api/reports/payouts.csv`.
 * Sends strictly either `scope=all` or `branchId` (never both), uses
 * credentials, omits `scopedBranchId`, and enforces a 90-second timeout.
 */
export async function getPayoutsCsv(
  params: ReportQueryParams,
  signal?: AbortSignal,
): Promise<CsvDownloadResult> {
  return await downloadReportCsv(
    "/api/reports/payouts.csv",
    "payouts.csv",
    params,
    signal,
  );
}

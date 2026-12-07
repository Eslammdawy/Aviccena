import { apiRequest } from "./client";
import type { RevenueReportResponse } from "./types";

export type GetRevenueReportParams =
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
  const query = new URLSearchParams();

  if (params.scope === "all") {
    query.set("scope", "all");
  } else {
    query.set("branchId", String(params.branchId));
  }

  query.set("fromDate", params.fromDate);
  query.set("toDate", params.toDate);

  return await apiRequest<RevenueReportResponse>(
    `/api/reports/revenue?${query.toString()}`,
    {
      method: "GET",
      signal,
    },
  );
}

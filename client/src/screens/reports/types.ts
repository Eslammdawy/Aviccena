import type {
  AuthBranch,
  PayoutBalancesReportResponse,
  RevenueReportResponse,
} from "../../api/types";
import type {
  PayoutBalancesReportPreset,
  RevenueReportPreset,
} from "../../utils/revenueReport";

export const REPORTS_SHARED_SCOPE_SLICE_KEY = "reports:sharedScope";
export const REPORTS_CACHED_BRANCHES_SLICE_KEY = "reports:cachedBranches";
export const REVENUE_REPORT_STATE_SLICE_KEY = "reports:revenueState";
export const PAYOUT_BALANCES_REPORT_STATE_SLICE_KEY =
  "reports:payoutBalancesState";

export type ReportScopeSelection =
  | { readonly kind: "all" }
  | { readonly kind: "branch"; readonly branchId: number };

export type RevenueScopeSelection = ReportScopeSelection;

export type RevenueChartViewMode = "chart" | "table";

export interface RevenueReportWorkspaceState {
  readonly preset: RevenueReportPreset;
  readonly customFromDate: string;
  readonly customToDate: string;
  readonly chartViewMode: RevenueChartViewMode;
  readonly todayCairoAnchor: string;
}

export interface LoadedRevenueReportState {
  readonly report: RevenueReportResponse;
  readonly loadedPreset: RevenueReportPreset;
  readonly loadedScopeName: string;
}

export interface PayoutBalancesReportWorkspaceState {
  readonly preset: PayoutBalancesReportPreset;
  readonly customFromDate: string;
  readonly customToDate: string;
  readonly onlyAttentionNeeded: boolean;
  readonly todayCairoAnchor: string;
}

export interface LoadedPayoutBalancesReportState {
  readonly report: PayoutBalancesReportResponse;
  readonly loadedPreset: PayoutBalancesReportPreset;
  readonly loadedScopeName: string;
}

export type CachedBranchesSlice = readonly AuthBranch[];

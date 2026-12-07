import type { AuthBranch, RevenueReportResponse } from "../../api/types";
import type { RevenueReportPreset } from "../../utils/revenueReport";

export type RevenueScopeSelection =
  | { readonly kind: "all" }
  | { readonly kind: "branch"; readonly branchId: number };

export type RevenueChartViewMode = "chart" | "table";

export interface RevenueReportWorkspaceState {
  readonly scope: RevenueScopeSelection;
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

export type CachedBranchesSlice = readonly AuthBranch[];

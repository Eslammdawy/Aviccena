import type { AuthBranch, RevenueReportPeriod } from "../../api/types";
import { messages } from "../../i18n/messages";
import type {
  CustomRangeValidationCode,
  ReportPreset,
} from "../../utils/revenueReport";
import type { CachedBranchesSlice, ReportScopeSelection } from "./types";

export const DEFAULT_REPORT_SCOPE: ReportScopeSelection = { kind: "all" };
export const EMPTY_CACHED_BRANCHES: CachedBranchesSlice = [];

export function branchesEqual(
  a: readonly AuthBranch[],
  b: readonly AuthBranch[],
): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (
      !left ||
      !right ||
      left.id !== right.id ||
      left.code !== right.code ||
      left.name !== right.name
    ) {
      return false;
    }
  }
  return true;
}

export function mapCustomValidationMessage(
  code: CustomRangeValidationCode | null,
): string | null {
  if (code === null) {
    return null;
  }
  return messages.reports.revenue.validation[code];
}

export function resolveScopeName(
  period: RevenueReportPeriod,
  branches: readonly AuthBranch[],
  reportBranches: readonly { branchId: number; branchName: string }[],
): string {
  if (period.scope === "all") {
    return messages.reports.revenue.allBranchesOption;
  }
  const fromList = branches.find((b) => b.id === period.branchId)?.name;
  if (fromList) {
    return fromList;
  }
  const fromReport = reportBranches.find(
    (b) => b.branchId === period.branchId,
  )?.branchName;
  return fromReport ?? String(period.branchId);
}

export function isReportSelectionMismatch(
  loadedPeriod: RevenueReportPeriod,
  loadedPreset: ReportPreset,
  currentScope: ReportScopeSelection,
  currentPreset: ReportPreset,
  customFromDate: string,
  customToDate: string,
  activeRange: { readonly fromDate: string; readonly toDate: string },
  customValidationCode: CustomRangeValidationCode | null,
): boolean {
  const scopeMismatch =
    (currentScope.kind === "all" && loadedPeriod.scope !== "all") ||
    (currentScope.kind === "branch" &&
      (loadedPeriod.scope !== "branch" ||
        loadedPeriod.branchId !== currentScope.branchId));

  if (scopeMismatch) {
    return true;
  }

  if (currentPreset === "custom") {
    return (
      customValidationCode !== null ||
      loadedPeriod.fromDate !== customFromDate ||
      loadedPeriod.toDate !== customToDate
    );
  }

  return (
    loadedPreset !== currentPreset ||
    loadedPeriod.fromDate !== activeRange.fromDate ||
    loadedPeriod.toDate !== activeRange.toDate
  );
}

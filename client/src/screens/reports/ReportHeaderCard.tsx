import type { RefObject } from "react";
import type { RevenueReportPeriod } from "../../api/types";
import { messages } from "../../i18n/messages";
import {
  formatReportDate,
  isCurrentMonthToDate,
  type ReportPreset,
} from "../../utils/revenueReport";

export interface ReportHeaderCardProps {
  titlePrefix: string;
  period: RevenueReportPeriod;
  loadedScopeName: string;
  loadedPreset: ReportPreset;
  todayCairo: string;
  isOutOfDate: boolean;
  isReloading: boolean;
  headingRef: RefObject<HTMLHeadingElement | null>;
  outOfDateBadgeLabel: string;
  outOfDateDescription: string;
  updatingLabel: string;
  outOfDateDescId?: string;
}

export function ReportHeaderCard({
  titlePrefix,
  period,
  loadedScopeName,
  loadedPreset,
  todayCairo,
  isOutOfDate,
  isReloading,
  headingRef,
  outOfDateBadgeLabel,
  outOfDateDescription,
  updatingLabel,
  outOfDateDescId = "report-out-of-date-desc",
}: ReportHeaderCardProps) {
  const headingDatePart =
    period.fromDate === period.toDate
      ? formatReportDate(period.fromDate)
      : `${formatReportDate(period.fromDate)} to ${formatReportDate(period.toDate)}`;

  const showMonthToDateSuffix =
    loadedPreset === "this_month" &&
    isCurrentMonthToDate(period.fromDate, period.toDate, todayCairo);

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-5 py-4 shadow-xs text-start">
      <div className="flex flex-wrap items-center gap-3">
        <h1
          ref={headingRef}
          tabIndex={-1}
          className="text-lg font-semibold text-slate-900 focus:outline-none"
        >
          {`${titlePrefix}, `}
          {period.scope === "all" ? (
            messages.reports.revenue.allBranchesOption
          ) : (
            <bdi dir="auto">{loadedScopeName}</bdi>
          )}
          {", "}
          <span dir="ltr">{headingDatePart}</span>
          {showMonthToDateSuffix ? " (month to date)" : null}
        </h1>

        {isOutOfDate ? (
          <span
            data-testid="report-out-of-date-badge"
            aria-describedby={outOfDateDescId}
            className="inline-flex items-center gap-1.5 rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-950"
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 20 20"
              fill="currentColor"
              className="h-3.5 w-3.5 shrink-0 text-amber-800"
            >
              <path
                fillRule="evenodd"
                d="M8.485 2.495c.673-1.167 2.357-1.167 3.03 0l6.28 10.875c.673 1.167-.17 2.625-1.516 2.625H3.72c-1.347 0-2.189-1.458-1.515-2.625L8.485 2.495zM10 6a.75.75 0 01.75.75v3.5a.75.75 0 01-1.5 0v-3.5A.75.75 0 0110 6zm0 9a1 1 0 100-2 1 1 0 000 2z"
                clipRule="evenodd"
              />
            </svg>
            <span>{outOfDateBadgeLabel}</span>
            <span id={outOfDateDescId} className="sr-only">
              {outOfDateDescription}
            </span>
          </span>
        ) : null}
      </div>

      {isReloading ? (
        <span
          role="status"
          aria-live="polite"
          className="rounded-full border border-slate-300 bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700"
        >
          {updatingLabel}
        </span>
      ) : null}
    </div>
  );
}

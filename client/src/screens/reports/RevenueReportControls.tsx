import type { AuthBranch } from "../../api/types";
import { messages } from "../../i18n/messages";
import type { RevenueReportPreset } from "../../utils/revenueReport";
import type { RevenueScopeSelection } from "./types";

const PRESET_ORDER: readonly RevenueReportPreset[] = [
  "today",
  "yesterday",
  "this_week",
  "last_7_days",
  "this_month",
  "last_month",
  "custom",
];

export interface RevenueReportControlsProps {
  scope: RevenueScopeSelection;
  preset: RevenueReportPreset;
  customFromDate: string;
  customToDate: string;
  todayCairo: string;
  customValidationError: string | null;
  branches: readonly AuthBranch[];
  branchesLoadError: boolean;
  isReloading: boolean;
  onScopeChange: (nextScope: RevenueScopeSelection) => void;
  onPresetChange: (nextPreset: RevenueReportPreset) => void;
  onCustomFromDateChange: (nextFromDate: string) => void;
  onCustomToDateChange: (nextToDate: string) => void;
  onRefresh: () => void;
  onRetryBranches: () => void;
}

export function RevenueReportControls({
  scope,
  preset,
  customFromDate,
  customToDate,
  todayCairo,
  customValidationError,
  branches,
  branchesLoadError,
  isReloading,
  onScopeChange,
  onPresetChange,
  onCustomFromDateChange,
  onCustomToDateChange,
  onRefresh,
  onRetryBranches,
}: RevenueReportControlsProps) {
  const scopeSelectValue =
    scope.kind === "all" ? "all" : String(scope.branchId);

  return (
    <section
      aria-labelledby="revenue-controls-heading"
      className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs text-start"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2
          id="revenue-controls-heading"
          className="text-base font-semibold text-slate-900"
        >
          {messages.reports.revenue.controlsHeading}
        </h2>

        <button
          type="button"
          disabled={isReloading || (preset === "custom" && customValidationError !== null)}
          onClick={onRefresh}
          className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {isReloading
            ? messages.reports.revenue.refreshingButton
            : messages.reports.revenue.refreshButton}
        </button>
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="lg:col-span-4">
          <label
            htmlFor="revenue-scope-select"
            className="block text-xs font-medium text-slate-600"
          >
            {messages.reports.revenue.scopeLabel}
          </label>
          <select
            id="revenue-scope-select"
            dir="auto"
            value={scopeSelectValue}
            onChange={(event) => {
              const raw = event.target.value;
              if (raw === "all") {
                onScopeChange({ kind: "all" });
                return;
              }
              const parsedId = Number(raw);
              if (Number.isSafeInteger(parsedId) && parsedId > 0) {
                onScopeChange({ kind: "branch", branchId: parsedId });
              }
            }}
            className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 shadow-xs focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/20"
          >
            <option value="all">
              {messages.reports.revenue.allBranchesOption}
            </option>
            {branches.map((branch) => (
              <option key={branch.id} value={String(branch.id)}>
                {branch.name}
              </option>
            ))}
          </select>

          {branchesLoadError ? (
            <div
              role="status"
              aria-live="polite"
              className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900"
            >
              <span>{messages.reports.revenue.branchListLoadError}</span>
              <button
                type="button"
                onClick={onRetryBranches}
                className="rounded-md border border-amber-300 bg-white px-2 py-0.5 font-medium text-amber-950 hover:bg-amber-100"
              >
                {messages.app.retry}
              </button>
            </div>
          ) : null}
        </div>

        <div className="lg:col-span-8">
          <span
            id="revenue-period-legend"
            className="block text-xs font-medium text-slate-600"
          >
            {messages.reports.revenue.periodLegend}
          </span>
          <div
            role="group"
            aria-labelledby="revenue-period-legend"
            className="mt-1 flex flex-wrap gap-1.5"
          >
            {PRESET_ORDER.map((item) => {
              const isSelected = preset === item;
              return (
                <button
                  key={item}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => onPresetChange(item)}
                  className={
                    isSelected
                      ? "rounded-lg border-2 border-teal-700 bg-teal-50 px-3 py-1.5 text-xs font-semibold text-teal-950"
                      : "rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  }
                >
                  {messages.reports.revenue.presets[item]}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {preset === "custom" ? (
        <div className="mt-4 space-y-2 border-t border-slate-200 pt-4">
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <label
                htmlFor="revenue-from-date"
                className="block text-xs font-medium text-slate-600"
              >
                {messages.reports.revenue.fromDateLabel}
              </label>
              <input
                id="revenue-from-date"
                type="date"
                dir="ltr"
                max={todayCairo}
                value={customFromDate}
                aria-invalid={customValidationError !== null}
                aria-describedby={
                  customValidationError !== null
                    ? "revenue-custom-range-error"
                    : undefined
                }
                onChange={(event) => onCustomFromDateChange(event.target.value)}
                className="mt-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-900 shadow-xs focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/20"
              />
            </div>

            <div>
              <label
                htmlFor="revenue-to-date"
                className="block text-xs font-medium text-slate-600"
              >
                {messages.reports.revenue.toDateLabel}
              </label>
              <input
                id="revenue-to-date"
                type="date"
                dir="ltr"
                max={todayCairo}
                value={customToDate}
                aria-invalid={customValidationError !== null}
                aria-describedby={
                  customValidationError !== null
                    ? "revenue-custom-range-error"
                    : undefined
                }
                onChange={(event) => onCustomToDateChange(event.target.value)}
                className="mt-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-900 shadow-xs focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/20"
              />
            </div>
          </div>

          {customValidationError !== null ? (
            <p
              id="revenue-custom-range-error"
              role="alert"
              className="text-xs font-medium text-rose-700"
            >
              {customValidationError}
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

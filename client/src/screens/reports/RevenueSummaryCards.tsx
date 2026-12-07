import type { RevenueReportPeriod, RevenueReportTotals } from "../../api/types";
import { messages } from "../../i18n/messages";
import { formatEgp } from "../../utils/billingFormat";
import {
  computeAverageBillEgp,
  isCurrentMonthToDate,
  isFirstThreeDaysOfMonth,
  rangeIncludesToday,
  type RevenueReportPreset,
} from "../../utils/revenueReport";

export interface RevenueSummaryCardsProps {
  totals: RevenueReportTotals;
  period: RevenueReportPeriod;
  loadedPreset: RevenueReportPreset;
  todayCairo: string;
}

export function RevenueSummaryCards({
  totals,
  period,
  loadedPreset,
  todayCairo,
}: RevenueSummaryCardsProps) {
  const averageBill = computeAverageBillEgp(
    totals.totalAmount,
    totals.billCount,
  );
  const includesToday = rangeIncludesToday(
    period.fromDate,
    period.toDate,
    todayCairo,
  );
  const showNewMonthNote =
    loadedPreset === "this_month" &&
    isCurrentMonthToDate(period.fromDate, period.toDate, todayCairo) &&
    isFirstThreeDaysOfMonth(todayCairo);

  return (
    <section
      aria-labelledby="revenue-summary-heading"
      className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 shadow-xs text-start"
    >
      <h2
        id="revenue-summary-heading"
        className="text-base font-semibold text-slate-900"
      >
        {messages.reports.revenue.summaryCards.heading}
      </h2>

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
          <dt className="text-xs font-medium text-slate-500">
            {messages.reports.revenue.summaryCards.totalRevenue}
          </dt>
          <dd
            dir="ltr"
            data-testid="summary-total-revenue"
            className="mt-1 text-lg font-semibold tabular-nums text-slate-900"
          >
            {formatEgp(totals.totalAmount)}
          </dd>
        </div>

        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
          <dt className="text-xs font-medium text-slate-500">
            {messages.reports.revenue.summaryCards.clinicShare}
          </dt>
          <dd
            dir="ltr"
            data-testid="summary-clinic-share"
            className="mt-1 text-lg font-semibold tabular-nums text-slate-900"
          >
            {formatEgp(totals.clinicAmount)}
          </dd>
        </div>

        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
          <dt className="text-xs font-medium text-slate-500">
            {messages.reports.revenue.summaryCards.vezeetaFees}
          </dt>
          <dd
            dir="ltr"
            data-testid="summary-vezeeta-fees"
            className="mt-1 text-lg font-semibold tabular-nums text-slate-900"
          >
            {formatEgp(totals.platformAmount)}
          </dd>
        </div>

        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
          <dt className="text-xs font-medium text-slate-500">
            {messages.reports.revenue.summaryCards.doctorsShares}
          </dt>
          <dd
            dir="ltr"
            data-testid="summary-doctors-shares"
            className="mt-1 text-lg font-semibold tabular-nums text-slate-900"
          >
            {formatEgp(totals.doctorAmount)}
          </dd>
        </div>

        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
          <dt className="text-xs font-medium text-slate-500">
            {messages.reports.revenue.summaryCards.bills}
          </dt>
          <dd
            dir="ltr"
            data-testid="summary-bills-count"
            className="mt-1 text-lg font-semibold tabular-nums text-slate-900"
          >
            {totals.billCount}
          </dd>
        </div>

        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
          <dt className="text-xs font-medium text-slate-500">
            {messages.reports.revenue.summaryCards.averageBill}
          </dt>
          <dd
            dir="ltr"
            data-testid="summary-average-bill"
            className="mt-1 text-lg font-semibold tabular-nums text-slate-900"
          >
            {averageBill === null
              ? messages.reports.revenue.summaryCards.nonePlaceholder
              : formatEgp(averageBill)}
          </dd>
        </div>
      </dl>

      <div className="space-y-1.5 text-xs text-slate-600">
        {totals.voidedCount > 0 ? (
          <p className="font-medium text-slate-700">
            {messages.reports.revenue.states.voidedNote(
              totals.voidedCount,
              formatEgp(totals.voidedAmount),
            )}
          </p>
        ) : null}

        {includesToday ? (
          <p className="text-slate-600">
            {messages.reports.revenue.states.stillChangingNote}
          </p>
        ) : null}

        {showNewMonthNote ? (
          <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 font-medium text-amber-900">
            {messages.reports.revenue.states.newMonthNote}
          </p>
        ) : null}

        {totals.billCount === 0 ? (
          <p
            role="status"
            data-testid="summary-empty-notice"
            className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-medium text-slate-700"
          >
            {messages.reports.revenue.states.emptyPeriodNotice}
          </p>
        ) : null}
      </div>
    </section>
  );
}

import type {
  PayoutBalancesReportPeriod,
  PayoutBalancesReportTotals,
} from "../../api/types";
import { messages } from "../../i18n/messages";
import { formatEgp } from "../../utils/billingFormat";
import { rangeIncludesToday } from "../../utils/revenueReport";

export interface PayoutBalancesSummaryCardsProps {
  totals: PayoutBalancesReportTotals;
  period: PayoutBalancesReportPeriod;
  todayCairo: string;
  hasActivity: boolean;
}

export function PayoutBalancesSummaryCards({
  totals,
  period,
  todayCairo,
  hasActivity,
}: PayoutBalancesSummaryCardsProps) {
  const includesToday = rangeIncludesToday(
    period.fromDate,
    period.toDate,
    todayCairo,
  );
  const hasOverpaid = totals.overpaidAmount > 0;
  const noAttentionNeeded =
    hasActivity &&
    totals.outstandingAmount === 0 &&
    totals.overpaidAmount === 0;

  return (
    <section
      aria-labelledby="payout-balances-summary-heading"
      className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 shadow-xs text-start"
    >
      <h2
        id="payout-balances-summary-heading"
        className="text-base font-semibold text-slate-900"
      >
        {messages.reports.payoutBalances.summaryCards.heading}
      </h2>

      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
          <dt className="text-xs font-medium text-slate-500">
            {messages.reports.payoutBalances.summaryCards.doctorsShares}
          </dt>
          <dd
            dir="ltr"
            data-testid="payout-summary-owed"
            className="mt-1 text-lg font-semibold tabular-nums text-slate-900"
          >
            {formatEgp(totals.owedAmount)}
          </dd>
        </div>

        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
          <dt className="text-xs font-medium text-slate-500">
            {messages.reports.payoutBalances.summaryCards.paid}
          </dt>
          <dd
            dir="ltr"
            data-testid="payout-summary-paid"
            className="mt-1 text-lg font-semibold tabular-nums text-slate-900"
          >
            {formatEgp(totals.paidAmount)}
          </dd>
        </div>

        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
          <dt className="text-xs font-medium text-slate-500">
            {messages.reports.payoutBalances.summaryCards.outstanding}
          </dt>
          <dd
            dir="ltr"
            data-testid="payout-summary-outstanding"
            className="mt-1 text-lg font-semibold tabular-nums text-slate-900"
          >
            {formatEgp(totals.outstandingAmount)}
          </dd>
        </div>

        <div
          className={
            hasOverpaid
              ? "rounded-lg border border-amber-300 bg-amber-50 p-3"
              : "rounded-lg border border-slate-200 bg-slate-50 p-3"
          }
        >
          <dt className="text-xs font-medium text-slate-600">
            {messages.reports.payoutBalances.summaryCards.overpaid}
          </dt>
          <dd
            data-testid="payout-summary-overpaid"
            className="mt-1 flex flex-wrap items-center gap-1.5 text-lg font-semibold text-slate-900"
          >
            {hasOverpaid ? (
              <span className="inline-flex items-center gap-1.5 text-amber-950">
                <svg
                  aria-hidden="true"
                  viewBox="0 0 20 20"
                  fill="currentColor"
                  className="h-4 w-4 shrink-0 text-amber-800"
                >
                  <path
                    fillRule="evenodd"
                    d="M8.485 2.495c.673-1.167 2.357-1.167 3.03 0l6.28 10.875c.673 1.167-.17 2.625-1.516 2.625H3.72c-1.347 0-2.189-1.458-1.515-2.625L8.485 2.495zM10 6a.75.75 0 01.75.75v3.5a.75.75 0 01-1.5 0v-3.5A.75.75 0 0110 6zm0 9a1 1 0 100-2 1 1 0 000 2z"
                    clipRule="evenodd"
                  />
                </svg>
                <span className="text-xs font-semibold">
                  {messages.reports.payoutBalances.summaryCards.overpaid}
                </span>
                <span dir="ltr" className="tabular-nums">
                  {formatEgp(totals.overpaidAmount)}
                </span>
              </span>
            ) : (
              <span dir="ltr" className="tabular-nums">
                {formatEgp(totals.overpaidAmount)}
              </span>
            )}
          </dd>
        </div>
      </dl>

      <div className="space-y-1.5 text-xs text-slate-600">
        {hasOverpaid ? (
          <p
            data-testid="payout-overpaid-explanation"
            className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 font-medium text-amber-950"
          >
            {messages.reports.payoutBalances.summaryCards.overpaidExplanation}
          </p>
        ) : null}

        {includesToday ? (
          <p className="text-slate-600">
            {messages.reports.payoutBalances.states.stillChangingNote}
          </p>
        ) : null}

        {!hasActivity ? (
          <p
            role="status"
            data-testid="payout-summary-empty-notice"
            className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-medium text-slate-700"
          >
            {messages.reports.payoutBalances.states.emptyActivityNotice}
          </p>
        ) : noAttentionNeeded ? (
          <p
            role="status"
            data-testid="payout-summary-no-attention-notice"
            className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-medium text-slate-700"
          >
            {messages.reports.payoutBalances.states.noAttentionNeededNotice}
          </p>
        ) : null}
      </div>
    </section>
  );
}

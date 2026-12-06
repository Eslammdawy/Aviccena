import { messages } from "../../i18n/messages";
import { formatEgp } from "../../utils/billingFormat";
import type { CashContextStatus, PayoutTotals } from "./types";

export interface PayoutsTotalsPanelProps {
  totals: PayoutTotals;
  cashStatus: CashContextStatus;
  cashAmount: number | null;
  isReloading: boolean;
  isCashReloading: boolean;
}

export function PayoutsTotalsPanel({
  totals,
  cashStatus,
  cashAmount,
  isReloading,
  isCashReloading,
}: PayoutsTotalsPanelProps) {
  const showCashContext =
    cashStatus === "loading" || cashStatus === "loaded";
  const isCashBusy =
    isReloading || isCashReloading || cashStatus === "loading";
  const showUpdatingBadge = isReloading || isCashBusy;

  return (
    <section
      aria-labelledby="payouts-totals-heading"
      aria-busy={isReloading || isCashBusy}
      className={`space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-xs text-start transition-opacity ${
        isReloading ? "opacity-60" : ""
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3
          id="payouts-totals-heading"
          className="text-base font-semibold text-slate-900"
        >
          {messages.payouts.totals.heading}
        </h3>

        {showUpdatingBadge ? (
          <span
            role="status"
            aria-live="polite"
            className="rounded-full border border-slate-300 bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700"
          >
            {messages.payouts.states.updating}
          </span>
        ) : null}
      </div>

      <dl
        className={`grid grid-cols-1 gap-3 sm:grid-cols-3 ${
          totals.overpaid > 0 ? "lg:grid-cols-4" : ""
        }`}
      >
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
          <dt className="text-xs font-medium text-slate-500">
            {messages.payouts.totals.doctorsSharesLabel}
          </dt>
          <dd
            dir="ltr"
            className="mt-1 text-lg font-semibold tabular-nums text-slate-900"
          >
            {formatEgp(totals.doctorsShares)}
          </dd>
        </div>

        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
          <dt className="text-xs font-medium text-slate-500">
            {messages.payouts.totals.paidLabel}
          </dt>
          <dd
            dir="ltr"
            className="mt-1 text-lg font-semibold tabular-nums text-slate-900"
          >
            {formatEgp(totals.paid)}
          </dd>
        </div>

        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
          <dt className="text-xs font-medium text-slate-500">
            {messages.payouts.totals.outstandingLabel}
          </dt>
          <dd
            dir="ltr"
            className="mt-1 text-lg font-semibold tabular-nums text-slate-900"
          >
            {formatEgp(totals.outstanding)}
          </dd>
        </div>

        {totals.overpaid > 0 ? (
          <div className="rounded-lg border border-amber-300 bg-amber-50 p-3">
            <dt className="flex items-center gap-1.5 text-xs font-medium text-amber-950">
              <svg
                aria-hidden="true"
                viewBox="0 0 20 20"
                fill="currentColor"
                className="h-4 w-4 shrink-0 text-amber-800"
              >
                <path
                  fillRule="evenodd"
                  d="M8.485 2.495c.673-1.167 2.357-1.167 3.03 0l6.28 10.875c.673 1.167-.17 2.625-1.516 2.625H3.72c-1.347 0-2.189-1.458-1.515-2.625L8.485 2.495zM10 5a.75.75 0 01.75.75v3.5a.75.75 0 01-1.5 0v-3.5A.75.75 0 0110 5zm0 9a1 1 0 100-2 1 1 0 000 2z"
                  clipRule="evenodd"
                />
              </svg>
              <span>{messages.payouts.totals.overpaidLabel}</span>
            </dt>
            <dd
              dir="ltr"
              className="mt-1 text-lg font-semibold tabular-nums text-amber-950"
            >
              {formatEgp(totals.overpaid)}
            </dd>
          </div>
        ) : null}
      </dl>

      {showCashContext ? (
        <div
          data-testid="payouts-cash-context"
          aria-busy={isCashBusy}
          className={`rounded-lg border border-slate-200 bg-slate-50/70 p-4 transition-opacity ${
            isCashBusy ? "opacity-60" : ""
          }`}
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <span className="text-xs font-medium text-slate-600">
              {messages.payouts.totals.cashReceivedLabel}
            </span>
            <span
              dir="ltr"
              className="text-base font-semibold tabular-nums text-slate-900"
            >
              {cashStatus === "loaded" && cashAmount !== null
                ? formatEgp(cashAmount)
                : messages.payouts.totals.cashLoadingPlaceholder}
            </span>
          </div>
          <p className="mt-1.5 text-xs text-slate-600">
            {messages.payouts.totals.cashReceivedNote}
          </p>
        </div>
      ) : null}
    </section>
  );
}

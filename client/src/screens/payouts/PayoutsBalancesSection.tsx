import type { RefObject } from "react";
import type { DoctorPayoutBalance } from "../../api/types";
import { messages } from "../../i18n/messages";
import { formatEgp } from "../../utils/billingFormat";

export interface PayoutsBalancesSectionProps {
  balances: readonly DoctorPayoutBalance[];
  loadedDate: string;
  isReloading: boolean;
  isBusyAction: boolean;
  headingRef?: RefObject<HTMLHeadingElement | null>;
  onRequestPay: (balance: DoctorPayoutBalance) => void;
}

export function PayoutsBalancesSection({
  balances,
  loadedDate,
  isReloading,
  isBusyAction,
  headingRef,
  onRequestPay,
}: PayoutsBalancesSectionProps) {
  return (
    <section
      aria-labelledby="payouts-balances-heading"
      aria-busy={isReloading}
      className={`rounded-xl border border-slate-200 bg-white p-5 shadow-xs text-start transition-opacity ${
        isReloading ? "opacity-60" : ""
      }`}
    >
      <h3
        id="payouts-balances-heading"
        ref={headingRef}
        tabIndex={-1}
        className="text-base font-semibold text-slate-900 focus:outline-none"
      >
        {messages.payouts.balances.heading}
      </h3>

      {balances.length === 0 ? (
        <p className="mt-4 py-4 text-sm text-slate-600">
          {messages.payouts.states.emptyBalances}
        </p>
      ) : (
        <div className="mt-3 overflow-x-auto">
          <table className="block w-full border-collapse text-start text-sm md:table">
            <caption className="sr-only">
              {messages.payouts.balances.caption}
            </caption>
            <thead className="hidden border-b border-slate-200 text-xs font-semibold text-slate-500 md:table-header-group">
              <tr>
                <th scope="col" className="px-3 py-2 text-start">
                  {messages.payouts.balances.columns.doctor}
                </th>
                <th scope="col" className="px-3 py-2 text-start">
                  {messages.payouts.balances.columns.owed}
                </th>
                <th scope="col" className="px-3 py-2 text-start">
                  {messages.payouts.balances.columns.paid}
                </th>
                <th scope="col" className="px-3 py-2 text-start">
                  {messages.payouts.balances.columns.outstanding}
                </th>
                <th scope="col" className="px-3 py-2 text-start">
                  {messages.payouts.balances.columns.actions}
                </th>
              </tr>
            </thead>
            <tbody className="block space-y-3 md:table-row-group md:divide-y md:divide-slate-200 md:space-y-0">
              {balances.map((balance) => {
                const isOverpaid = balance.outstandingAmount < 0;
                const isSettled = balance.outstandingAmount === 0;
                const canPay = balance.outstandingAmount > 0;
                const disabledReason = isOverpaid
                  ? messages.payouts.balances.overpaidReason
                  : isSettled
                    ? messages.payouts.balances.nothingToPayReason
                    : null;
                const reasonId = `pay-disabled-reason-${balance.doctorId}`;

                return (
                  <tr
                    key={balance.doctorId}
                    data-doctor-balance-id={balance.doctorId}
                    tabIndex={-1}
                    className="block rounded-lg border border-slate-200 bg-white p-3 focus:outline-none focus:ring-2 focus:ring-teal-600 md:table-row md:rounded-none md:border-x-0 md:border-t-0 md:p-0"
                  >
                    <th
                      scope="row"
                      className="flex items-center justify-between gap-2 pb-1 text-start font-medium text-slate-900 md:table-cell md:px-3 md:py-2.5"
                    >
                      <span
                        aria-hidden="true"
                        className="text-xs font-medium text-slate-500 md:hidden"
                      >
                        {messages.payouts.balances.columns.doctor}
                      </span>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <bdi dir="auto" className="text-sm text-slate-900">
                          {balance.doctorName}
                        </bdi>
                        {!balance.active ? (
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-700">
                            {messages.payouts.balances.inactiveDoctorTag}
                          </span>
                        ) : null}
                      </div>
                    </th>

                    <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2.5">
                      <span
                        aria-hidden="true"
                        className="text-xs font-medium text-slate-500 md:hidden"
                      >
                        {messages.payouts.balances.columns.owed}
                      </span>
                      <span dir="ltr" className="tabular-nums text-slate-800">
                        {formatEgp(balance.owedAmount)}
                      </span>
                    </td>

                    <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2.5">
                      <span
                        aria-hidden="true"
                        className="text-xs font-medium text-slate-500 md:hidden"
                      >
                        {messages.payouts.balances.columns.paid}
                      </span>
                      <span dir="ltr" className="tabular-nums text-slate-800">
                        {formatEgp(balance.paidAmount)}
                      </span>
                    </td>

                    <td className="flex flex-col items-start gap-1 py-0.5 md:table-cell md:px-3 md:py-2.5">
                      <div className="flex w-full items-center justify-between gap-2 md:block">
                        <span
                          aria-hidden="true"
                          className="text-xs font-medium text-slate-500 md:hidden"
                        >
                          {messages.payouts.balances.columns.outstanding}
                        </span>
                        {isOverpaid ? (
                          <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-xs font-semibold text-amber-950">
                            <svg
                              aria-hidden="true"
                              viewBox="0 0 20 20"
                              fill="currentColor"
                              className="h-3.5 w-3.5 shrink-0 text-amber-800"
                            >
                              <path
                                fillRule="evenodd"
                                d="M8.485 2.495c.673-1.167 2.357-1.167 3.03 0l6.28 10.875c.673 1.167-.17 2.625-1.516 2.625H3.72c-1.347 0-2.189-1.458-1.515-2.625L8.485 2.495zM10 5a.75.75 0 01.75.75v3.5a.75.75 0 01-1.5 0v-3.5A.75.75 0 0110 5zm0 9a1 1 0 100-2 1 1 0 000 2z"
                                clipRule="evenodd"
                              />
                            </svg>
                            <span>
                              {messages.payouts.balances.overpaidBy(
                                formatEgp(Math.abs(balance.outstandingAmount)),
                              )}
                            </span>
                          </span>
                        ) : isSettled ? (
                          <span className="inline-flex rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-900">
                            {messages.payouts.balances.settledLabel}
                          </span>
                        ) : (
                          <span
                            dir="ltr"
                            className="font-semibold tabular-nums text-slate-900"
                          >
                            {formatEgp(balance.outstandingAmount)}
                          </span>
                        )}
                      </div>

                      {isOverpaid ? (
                        <p className="text-xs text-amber-950">
                          {messages.payouts.balances.overpaidExplanation}
                        </p>
                      ) : null}
                    </td>

                    <td className="flex items-center justify-between gap-2 pt-2 md:table-cell md:px-3 md:py-2.5 md:align-top">
                      <span
                        aria-hidden="true"
                        className="text-xs font-medium text-slate-500 md:hidden"
                      >
                        {messages.payouts.balances.columns.actions}
                      </span>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          data-pay-doctor-id={balance.doctorId}
                          disabled={!canPay || isReloading || isBusyAction}
                          aria-label={messages.payouts.balances.payButtonAriaLabel(
                            balance.doctorName,
                            loadedDate,
                          )}
                          aria-describedby={
                            disabledReason !== null ? reasonId : undefined
                          }
                          onClick={() => onRequestPay(balance)}
                          className="rounded-md bg-teal-700 px-3 py-1 text-xs font-semibold text-white hover:bg-teal-800 focus:outline-none focus:ring-2 focus:ring-teal-600 focus:ring-offset-1 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500"
                        >
                          {messages.payouts.balances.payButton}
                        </button>
                        {disabledReason !== null ? (
                          <span
                            id={reasonId}
                            className="text-xs text-slate-600"
                          >
                            {disabledReason}
                          </span>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

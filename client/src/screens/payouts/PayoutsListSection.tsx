import type { RefObject } from "react";
import type {
  ManagerPayoutListItem,
  PayoutListItem,
  UserRole,
} from "../../api/types";
import { messages } from "../../i18n/messages";
import {
  formatCairoTimestampForDate,
  formatEgp,
} from "../../utils/billingFormat";

export interface PayoutsListSectionProps {
  userRole: UserRole;
  payouts: readonly PayoutListItem[];
  loadedDate: string;
  isReloading: boolean;
  isReversing: boolean;
  headingRef?: RefObject<HTMLHeadingElement | null>;
  onRequestReverse?: (payout: PayoutListItem) => void;
}

function getReversalReason(payout: PayoutListItem): string | null {
  if (!("reversalReason" in payout)) {
    return null;
  }
  return (payout as ManagerPayoutListItem).reversalReason;
}

export function PayoutsListSection({
  userRole,
  payouts,
  loadedDate,
  isReloading,
  isReversing,
  headingRef,
  onRequestReverse,
}: PayoutsListSectionProps) {
  const isManager = userRole === "manager";

  return (
    <section
      aria-labelledby="payouts-list-heading"
      aria-busy={isReloading}
      className={`rounded-xl border border-slate-200 bg-white p-5 shadow-xs text-start transition-opacity ${
        isReloading ? "opacity-60" : ""
      }`}
    >
      <h3
        id="payouts-list-heading"
        ref={headingRef}
        tabIndex={-1}
        className="text-base font-semibold text-slate-900 focus:outline-none"
      >
        {messages.payouts.list.heading}
      </h3>

      {payouts.length === 0 ? (
        <p className="mt-4 py-4 text-sm text-slate-600">
          {messages.payouts.states.emptyPayouts}
        </p>
      ) : (
        <div className="mt-3 overflow-x-auto">
          <table className="block w-full border-collapse text-start text-sm md:table">
            <caption className="sr-only">
              {messages.payouts.list.caption}
            </caption>
            <thead className="hidden border-b border-slate-200 text-xs font-semibold text-slate-500 md:table-header-group">
              <tr>
                <th scope="col" className="px-2.5 py-2 text-start">
                  {messages.payouts.list.columns.reference}
                </th>
                <th scope="col" className="px-2.5 py-2 text-start">
                  {messages.payouts.list.columns.doctor}
                </th>
                <th scope="col" className="px-2.5 py-2 text-start">
                  {messages.payouts.list.columns.amount}
                </th>
                <th scope="col" className="px-2.5 py-2 text-start">
                  {messages.payouts.list.columns.method}
                </th>
                <th scope="col" className="px-2.5 py-2 text-start">
                  {messages.payouts.list.columns.time}
                </th>
                <th scope="col" className="px-2.5 py-2 text-start">
                  {messages.payouts.list.columns.status}
                </th>
              </tr>
            </thead>
            <tbody className="block space-y-3 md:table-row-group md:divide-y md:divide-slate-200 md:space-y-0">
              {payouts.map((payout) => {
                const reversalReason = isManager
                  ? getReversalReason(payout)
                  : null;
                const rowBgClass = payout.reversed
                  ? "bg-slate-50/80"
                  : "bg-white";

                return (
                  <tr
                    key={payout.id}
                    data-payout-id={payout.id}
                    tabIndex={-1}
                    className={`block rounded-lg border border-slate-200 p-3 focus:outline-none focus:ring-2 focus:ring-teal-600 md:table-row md:rounded-none md:border-x-0 md:border-t-0 md:p-0 ${rowBgClass}`}
                  >
                    <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-2.5 md:py-2.5">
                      <span
                        aria-hidden="true"
                        className="text-xs font-medium text-slate-500 md:hidden"
                      >
                        {messages.payouts.list.columns.reference}
                      </span>
                      <span
                        dir="ltr"
                        className="font-mono text-xs font-semibold text-slate-900"
                      >
                        {payout.reference}
                      </span>
                    </td>

                    <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-2.5 md:py-2.5">
                      <span
                        aria-hidden="true"
                        className="text-xs font-medium text-slate-500 md:hidden"
                      >
                        {messages.payouts.list.columns.doctor}
                      </span>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <bdi dir="auto" className="text-sm text-slate-900">
                          {payout.doctorName}
                        </bdi>
                        {!payout.doctorActive ? (
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-700">
                            {messages.payouts.list.inactiveDoctorTag}
                          </span>
                        ) : null}
                      </div>
                    </td>

                    <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-2.5 md:py-2.5">
                      <span
                        aria-hidden="true"
                        className="text-xs font-medium text-slate-500 md:hidden"
                      >
                        {messages.payouts.list.columns.amount}
                      </span>
                      <span
                        dir="ltr"
                        className="font-semibold tabular-nums text-slate-900"
                      >
                        {formatEgp(payout.amount)}
                      </span>
                    </td>

                    <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-2.5 md:py-2.5">
                      <span
                        aria-hidden="true"
                        className="text-xs font-medium text-slate-500 md:hidden"
                      >
                        {messages.payouts.list.columns.method}
                      </span>
                      <span className="text-xs text-slate-700">
                        {messages.payouts.list.methods[payout.method]}
                      </span>
                    </td>

                    <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-2.5 md:py-2.5">
                      <span
                        aria-hidden="true"
                        className="text-xs font-medium text-slate-500 md:hidden"
                      >
                        {messages.payouts.list.columns.time}
                      </span>
                      <span className="text-xs text-slate-700">
                        {messages.payouts.list.recordedLabel}{" "}
                        <time
                          dateTime={payout.createdAt}
                          dir="ltr"
                          className="tabular-nums"
                        >
                          {formatCairoTimestampForDate(
                            payout.createdAt,
                            loadedDate,
                          )}
                        </time>
                      </span>
                    </td>

                    <td className="flex flex-col items-start gap-1 pt-1 md:table-cell md:px-2.5 md:py-2.5 md:align-top">
                      <div className="flex w-full items-center justify-between gap-2 md:block">
                        <span
                          aria-hidden="true"
                          className="text-xs font-medium text-slate-500 md:hidden"
                        >
                          {messages.payouts.list.columns.status}
                        </span>
                        {payout.reversed ? (
                          <span className="inline-flex rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-xs font-medium text-rose-900">
                            {messages.payouts.list.reversedTag}
                          </span>
                        ) : isManager && onRequestReverse ? (
                          <button
                            type="button"
                            data-reverse-payout-id={payout.id}
                            disabled={isReloading || isReversing}
                            aria-label={messages.payouts.list.reverseButtonAriaLabel(
                              payout.reference,
                            )}
                            onClick={() => onRequestReverse(payout)}
                            className="rounded-md border border-rose-300 bg-white px-2 py-0.5 text-xs font-medium text-rose-800 hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            {messages.payouts.list.reverseButton}
                          </button>
                        ) : (
                          <span className="text-xs text-slate-400">
                            {messages.payouts.list.nonePlaceholder}
                          </span>
                        )}
                      </div>

                      {payout.reversed ? (
                        <div className="mt-1 space-y-0.5 text-xs text-slate-600">
                          {payout.reversedAt !== null ? (
                            <div>
                              <span>
                                {messages.payouts.list.reversedAtLabel}{" "}
                              </span>
                              <time
                                dateTime={payout.reversedAt}
                                dir="ltr"
                                className="tabular-nums"
                              >
                                {formatCairoTimestampForDate(
                                  payout.reversedAt,
                                  loadedDate,
                                )}
                              </time>
                            </div>
                          ) : null}
                          {isManager && reversalReason !== null ? (
                            <div>
                              <span>
                                {messages.payouts.list.reversalReasonLabel}:{" "}
                              </span>
                              <bdi dir="auto">{reversalReason}</bdi>
                            </div>
                          ) : null}
                        </div>
                      ) : null}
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

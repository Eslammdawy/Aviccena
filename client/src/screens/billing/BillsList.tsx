import type { RefObject } from "react";
import type {
  ManagerTransactionListItem,
  TransactionListItem,
  TransactionsSummary,
  UserRole,
} from "../../api/types";
import { messages } from "../../i18n/messages";
import {
  formatBasisPointsPercent,
  formatCairoTimestamp,
  formatEgp,
} from "../../utils/billingFormat";
import type { BillingDateMode, DoctorDisplayInfo } from "./types";

export interface BillsListProps {
  userRole: UserRole;
  transactions: readonly TransactionListItem[];
  summary: TransactionsSummary | null;
  loadedMode: BillingDateMode;
  nextBeforeId: number | null;
  isReloading: boolean;
  isLoadingMore: boolean;
  loadMoreError: string | null;
  showDelayedBillNote?: boolean;
  listHeadingRef?: RefObject<HTMLHeadingElement | null>;
  isVoiding?: boolean;
  onRequestVoid?: (bill: TransactionListItem) => void;
  resolveDoctorDisplay: (doctorId: number) => DoctorDisplayInfo;
  onLoadMore: () => void;
  onRetryLoadMore: () => void;
}

function getVoidReason(bill: TransactionListItem): string | null {
  if (!("voidReason" in bill)) {
    return null;
  }
  return (bill as ManagerTransactionListItem).voidReason;
}

export function BillsList({
  userRole,
  transactions,
  summary,
  loadedMode,
  nextBeforeId,
  isReloading,
  isLoadingMore,
  loadMoreError,
  showDelayedBillNote = false,
  listHeadingRef,
  isVoiding = false,
  onRequestVoid,
  resolveDoctorDisplay,
  onLoadMore,
  onRetryLoadMore,
}: BillsListProps) {
  const isManager = userRole === "manager";
  const includeDateInTime = loadedMode === "range";

  return (
    <section
      aria-labelledby="billing-list-heading"
      className={`rounded-xl border border-slate-200 bg-white p-5 shadow-xs text-start transition-opacity ${
        isReloading && transactions.length > 0 ? "opacity-60" : ""
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3
          id="billing-list-heading"
          ref={listHeadingRef}
          tabIndex={-1}
          className="rounded text-base font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-500"
        >
          {messages.billing.list.heading}
        </h3>
        {showDelayedBillNote ? (
          <p
            data-testid="delayed-bill-note"
            className="text-xs font-medium text-amber-900"
          >
            {messages.billing.newBill.ambiguous.delayedAppearanceNote}
          </p>
        ) : null}
      </div>

      {transactions.length === 0 ? (
        <p className="mt-4 py-6 text-center text-sm text-slate-600">
          {summary !== null && summary.voidedCount > 0
            ? messages.billing.states.emptyBillsVoided
            : messages.billing.states.emptyBillsNone}
        </p>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="block w-full border-collapse text-start text-sm md:table">
            <caption className="sr-only">{messages.billing.list.caption}</caption>
            <thead className="hidden border-b border-slate-200 text-xs font-semibold text-slate-500 md:table-header-group">
              <tr>
                <th scope="col" className="px-2.5 py-2 text-start">
                  {messages.billing.list.columns.reference}
                </th>
                <th scope="col" className="px-2.5 py-2 text-start">
                  {messages.billing.list.columns.reservation}
                </th>
                <th scope="col" className="px-2.5 py-2 text-start">
                  {messages.billing.list.columns.doctor}
                </th>
                <th scope="col" className="px-2.5 py-2 text-start">
                  {messages.billing.list.columns.source}
                </th>
                <th scope="col" className="px-2.5 py-2 text-start">
                  {messages.billing.list.columns.method}
                </th>
                <th scope="col" className="px-2.5 py-2 text-start">
                  {messages.billing.list.columns.amount}
                </th>
                <th scope="col" className="px-2.5 py-2 text-start">
                  {messages.billing.list.columns.clinic}
                </th>
                <th scope="col" className="px-2.5 py-2 text-start">
                  {messages.billing.list.columns.vezeeta}
                </th>
                <th scope="col" className="px-2.5 py-2 text-start">
                  {messages.billing.list.columns.doctorShare}
                </th>
                <th scope="col" className="px-2.5 py-2 text-start">
                  {messages.billing.list.columns.time}
                </th>
                <th scope="col" className="px-2.5 py-2 text-start">
                  {messages.billing.list.columns.status}
                </th>
              </tr>
            </thead>
            <tbody className="block space-y-3 md:table-row-group md:divide-y md:divide-slate-200 md:space-y-0">
              {transactions.map((bill) => {
                const doctorInfo = resolveDoctorDisplay(bill.doctorId);
                const voidReason = isManager ? getVoidReason(bill) : null;
                const rowBgClass = bill.voided ? "bg-slate-50/80" : "bg-white";

                return (
                  <tr
                    key={bill.id}
                    data-bill-id={bill.id}
                    className={`block rounded-lg border border-slate-200 p-3 md:table-row md:rounded-none md:border-x-0 md:border-t-0 md:p-0 ${rowBgClass}`}
                  >
                    <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-2.5 md:py-2.5">
                      <span aria-hidden="true" className="text-xs font-medium text-slate-500 md:hidden">
                        {messages.billing.list.columns.reference}
                      </span>
                      <span
                        dir="ltr"
                        className="font-mono text-xs font-semibold text-slate-900"
                      >
                        {bill.reference}
                      </span>
                    </td>

                    <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-2.5 md:py-2.5">
                      <span aria-hidden="true" className="text-xs font-medium text-slate-500 md:hidden">
                        {messages.billing.list.columns.reservation}
                      </span>
                      {bill.reservationReference !== null ? (
                        <span
                          dir="ltr"
                          className="font-mono text-xs text-slate-700"
                        >
                          {bill.reservationReference}
                        </span>
                      ) : (
                        <span className="text-xs text-slate-400">
                          {messages.billing.list.nonePlaceholder}
                        </span>
                      )}
                    </td>

                    <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-2.5 md:py-2.5">
                      <span aria-hidden="true" className="text-xs font-medium text-slate-500 md:hidden">
                        {messages.billing.list.columns.doctor}
                      </span>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <bdi dir="auto" className="text-sm text-slate-900">
                          {doctorInfo.name}
                        </bdi>
                        {doctorInfo.inactive ? (
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-700">
                            {messages.billing.list.inactiveDoctorTag}
                          </span>
                        ) : null}
                      </div>
                    </td>

                    <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-2.5 md:py-2.5">
                      <span aria-hidden="true" className="text-xs font-medium text-slate-500 md:hidden">
                        {messages.billing.list.columns.source}
                      </span>
                      <span className="text-xs text-slate-700">
                        {messages.billing.patientSources[bill.patientSource]}
                      </span>
                    </td>

                    <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-2.5 md:py-2.5">
                      <span aria-hidden="true" className="text-xs font-medium text-slate-500 md:hidden">
                        {messages.billing.list.columns.method}
                      </span>
                      <span className="text-xs text-slate-700">
                        {messages.billing.paymentMethods[bill.paymentMethod]}
                      </span>
                    </td>

                    <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-2.5 md:py-2.5">
                      <span aria-hidden="true" className="text-xs font-medium text-slate-500 md:hidden">
                        {messages.billing.list.columns.amount}
                      </span>
                      <span
                        dir="ltr"
                        className="font-semibold tabular-nums text-slate-900"
                      >
                        {formatEgp(bill.amount)}
                      </span>
                    </td>

                    <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-2.5 md:py-2.5">
                      <span aria-hidden="true" className="text-xs font-medium text-slate-500 md:hidden">
                        {messages.billing.list.columns.clinic}
                      </span>
                      <div dir="ltr" className="tabular-nums text-slate-800">
                        <div>{formatEgp(bill.clinicAmount)}</div>
                        <div className="text-xs text-slate-500">
                          {formatBasisPointsPercent(bill.clinicRateBp)}
                        </div>
                      </div>
                    </td>

                    <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-2.5 md:py-2.5">
                      <span aria-hidden="true" className="text-xs font-medium text-slate-500 md:hidden">
                        {messages.billing.list.columns.vezeeta}
                      </span>
                      {bill.patientSource === "vezeeta" ? (
                        <div dir="ltr" className="tabular-nums text-slate-800">
                          <div>{formatEgp(bill.platformAmount)}</div>
                          <div className="text-xs text-slate-500">
                            {formatBasisPointsPercent(bill.platformRateBp)}
                          </div>
                        </div>
                      ) : (
                        <span className="text-xs text-slate-400">
                          {messages.billing.list.nonePlaceholder}
                        </span>
                      )}
                    </td>

                    <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-2.5 md:py-2.5">
                      <span aria-hidden="true" className="text-xs font-medium text-slate-500 md:hidden">
                        {messages.billing.list.columns.doctorShare}
                      </span>
                      <div dir="ltr" className="tabular-nums text-slate-900">
                        <div>{formatEgp(bill.doctorAmount)}</div>
                        <div className="text-xs text-slate-500">
                          {formatBasisPointsPercent(bill.doctorRateBp)}
                        </div>
                      </div>
                    </td>

                    <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-2.5 md:py-2.5">
                      <span aria-hidden="true" className="text-xs font-medium text-slate-500 md:hidden">
                        {messages.billing.list.columns.time}
                      </span>
                      <span dir="ltr" className="text-xs tabular-nums text-slate-700">
                        {formatCairoTimestamp(bill.createdAt, {
                          includeDate: includeDateInTime,
                        })}
                      </span>
                    </td>

                    <td className="flex flex-col items-start gap-1 pt-1 md:table-cell md:px-2.5 md:py-2.5 md:align-top">
                      <div className="flex w-full items-center justify-between gap-2 md:block">
                        <span aria-hidden="true" className="text-xs font-medium text-slate-500 md:hidden">
                          {messages.billing.list.columns.status}
                        </span>
                        {bill.voided ? (
                          <span className="inline-flex rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-xs font-medium text-rose-900">
                            {messages.billing.list.voidedTag}
                          </span>
                        ) : isManager && onRequestVoid ? (
                          <button
                            type="button"
                            disabled={isReloading || isLoadingMore || isVoiding}
                            aria-label={messages.billing.list.voidButtonAriaLabel(
                              bill.reference,
                            )}
                            onClick={() => onRequestVoid(bill)}
                            className="rounded-md border border-rose-300 bg-white px-2 py-0.5 text-xs font-medium text-rose-800 hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            {messages.billing.list.voidButton}
                          </button>
                        ) : (
                          <span className="text-xs text-slate-400">
                            {messages.billing.list.nonePlaceholder}
                          </span>
                        )}
                      </div>

                      {isManager && bill.voided ? (
                        <div className="mt-1 space-y-0.5 text-xs text-slate-600">
                          {bill.voidedAt !== null ? (
                            <div>
                              <span>{messages.billing.list.voidedAtLabel}: </span>
                              <span dir="ltr" className="tabular-nums">
                                {formatCairoTimestamp(bill.voidedAt, {
                                  includeDate: includeDateInTime,
                                })}
                              </span>
                            </div>
                          ) : null}
                          {voidReason !== null ? (
                            <div>
                              <span>{messages.billing.list.voidReasonLabel}: </span>
                              <bdi dir="auto">{voidReason}</bdi>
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

      <p className="mt-4 text-xs text-slate-500">
        {messages.billing.list.roundingFootnote}
      </p>

      {nextBeforeId !== null ? (
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={isLoadingMore || isReloading}
            onClick={onLoadMore}
            className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isLoadingMore
              ? messages.billing.buttons.loadingMore
              : messages.billing.buttons.loadMore}
          </button>

          {loadMoreError !== null ? (
            <div
              role="alert"
              className="flex flex-wrap items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs text-rose-900"
            >
              <span>
                {messages.billing.states.loadMoreErrorPrefix} {loadMoreError}
              </span>
              <button
                type="button"
                disabled={isLoadingMore}
                onClick={onRetryLoadMore}
                className="rounded border border-rose-300 bg-white px-2.5 py-0.5 text-xs font-medium text-rose-900 hover:bg-rose-100 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {messages.app.retry}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

import type { PaymentMethod, TransactionsSummary } from "../../api/types";
import { messages } from "../../i18n/messages";
import { formatEgp } from "../../utils/billingFormat";
import type { BillingDateMode } from "./types";

const PAYMENT_METHODS_ORDER: readonly PaymentMethod[] = [
  "cash",
  "card",
  "insurance",
  "bank_transfer",
];

export interface BillingSummaryPanelProps {
  summary: TransactionsSummary;
  loadedMode: BillingDateMode;
  isReloading: boolean;
  isOutOfDate: boolean;
  onClearFilters?: () => void;
}

export function BillingSummaryPanel({
  summary,
  loadedMode,
  isReloading,
  isOutOfDate,
  onClearFilters,
}: BillingSummaryPanelProps) {
  const isFiltered =
    summary.appliedFilters.doctorId !== null ||
    summary.appliedFilters.paymentMethod !== null;

  const summaryHeading =
    loadedMode === "range"
      ? messages.billing.summary.headingRange
      : messages.billing.summary.headingSingleDay;

  const byDoctorHeading =
    loadedMode === "range"
      ? messages.billing.summary.byDoctorHeadingRange
      : messages.billing.summary.byDoctorHeadingSingleDay;

  const byDoctorCaption =
    loadedMode === "range"
      ? messages.billing.summary.byDoctorCaptionRange
      : messages.billing.summary.byDoctorCaptionSingleDay;

  const doctorsComparisonLabel = isFiltered
    ? messages.billing.summary.doctorsShareFiltered
    : loadedMode === "range"
      ? messages.billing.summary.doctorsSharesRange
      : messages.billing.summary.doctorsSharesSingleDay;

  const cashComparisonLabel = isFiltered
    ? messages.billing.summary.cashReceivedFiltered
    : loadedMode === "range"
      ? messages.billing.summary.cashReceivedRange
      : messages.billing.summary.cashReceivedSingleDay;

  const cashReceivedAmount = summary.byPaymentMethod.cash.totalAmount;
  const doctorsExceedCashDiff = summary.doctorAmount - cashReceivedAmount;
  const showCashComparisonNotice = !isFiltered && doctorsExceedCashDiff > 0;

  return (
    <section
      aria-labelledby="billing-summary-heading"
      aria-busy={isReloading}
      className={`space-y-5 rounded-xl border border-slate-200 bg-white p-5 shadow-xs text-start transition-opacity ${
        isReloading ? "opacity-60" : ""
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3
            id="billing-summary-heading"
            className="text-base font-semibold text-slate-900"
          >
            {summaryHeading}
          </h3>
          {isFiltered ? (
            <>
              <span className="inline-flex items-center rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-950">
                {messages.billing.summary.filteredViewLabel}
              </span>
              {onClearFilters ? (
                <button
                  type="button"
                  onClick={onClearFilters}
                  className="rounded-lg border border-amber-300 bg-white px-2.5 py-0.5 text-xs font-medium text-amber-950 hover:bg-amber-100"
                >
                  {messages.billing.buttons.clearFilters}
                </button>
              ) : null}
            </>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isReloading ? (
            <span
              role="status"
              aria-live="polite"
              className="rounded-full border border-slate-300 bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700"
            >
              {messages.billing.states.updating}
            </span>
          ) : null}
          {isOutOfDate ? (
            <span className="rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-900">
              {messages.billing.states.outOfDate}
            </span>
          ) : null}
        </div>
      </div>

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
          <dt className="text-xs font-medium text-slate-500">
            {messages.billing.summary.billCountLabel}
          </dt>
          <dd
            dir="ltr"
            className="mt-1 text-lg font-semibold tabular-nums text-slate-900"
          >
            {summary.billCount}
          </dd>
        </div>

        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
          <dt className="text-xs font-medium text-slate-500">
            {messages.billing.summary.totalAmountLabel}
          </dt>
          <dd
            dir="ltr"
            className="mt-1 text-lg font-semibold tabular-nums text-slate-900"
          >
            {formatEgp(summary.totalAmount)}
          </dd>
        </div>

        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
          <dt className="text-xs font-medium text-slate-500">
            {messages.billing.summary.clinicShareLabel}
          </dt>
          <dd
            dir="ltr"
            className="mt-1 text-lg font-semibold tabular-nums text-slate-900"
          >
            {formatEgp(summary.clinicAmount)}
          </dd>
        </div>

        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
          <dt className="text-xs font-medium text-slate-500">
            {messages.billing.summary.vezeetaShareLabel}
          </dt>
          <dd
            dir="ltr"
            className="mt-1 text-lg font-semibold tabular-nums text-slate-900"
          >
            {formatEgp(summary.platformAmount)}
          </dd>
        </div>

        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
          <dt className="text-xs font-medium text-slate-500">
            {messages.billing.summary.doctorsShareLabel}
          </dt>
          <dd
            dir="ltr"
            className="mt-1 text-lg font-semibold tabular-nums text-slate-900"
          >
            {formatEgp(summary.doctorAmount)}
          </dd>
        </div>
      </dl>

      <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-4">
        {isFiltered ? (
          <div className="mb-2">
            <span className="inline-flex items-center rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-950">
              {messages.billing.summary.filteredViewLabel}
            </span>
          </div>
        ) : null}

        <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="rounded-lg border border-slate-200 bg-white p-3">
            <dt className="text-xs font-medium text-slate-600">
              {doctorsComparisonLabel}
            </dt>
            <dd
              dir="ltr"
              className="mt-1 text-base font-semibold tabular-nums text-slate-900"
            >
              {formatEgp(summary.doctorAmount)}
            </dd>
          </div>

          <div className="rounded-lg border border-slate-200 bg-white p-3">
            <dt className="text-xs font-medium text-slate-600">
              {cashComparisonLabel}
            </dt>
            <dd
              dir="ltr"
              className="mt-1 text-base font-semibold tabular-nums text-slate-900"
            >
              {formatEgp(cashReceivedAmount)}
            </dd>
          </div>
        </dl>

        {showCashComparisonNotice ? (
          <p className="mt-3 flex items-center gap-2 text-xs font-medium text-slate-700">
            <svg
              aria-hidden="true"
              viewBox="0 0 20 20"
              fill="currentColor"
              className="h-4 w-4 shrink-0 text-slate-600"
            >
              <path
                fillRule="evenodd"
                d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a.75.75 0 000 1.5h.253a.25.25 0 01.244.304l-.459 2.066A1.75 1.75 0 0010.747 15H11a.75.75 0 000-1.5h-.253a.25.25 0 01-.244-.304l.459-2.066A1.75 1.75 0 009.253 9H9z"
                clipRule="evenodd"
              />
            </svg>
            <span>
              {messages.billing.summary.doctorsExceedCash(
                formatEgp(doctorsExceedCashDiff),
              )}
            </span>
          </p>
        ) : null}
      </div>

      {summary.voidedCount > 0 ? (
        <p className="text-xs font-medium text-slate-600">
          {messages.billing.summary.voidedNote(
            summary.voidedCount,
            formatEgp(summary.voidedAmount),
          )}
        </p>
      ) : null}

      <div>
        <table className="block w-full border-collapse text-start text-sm md:table">
          <caption className="mb-2 block text-start text-sm font-semibold text-slate-900 md:table-caption">
            {messages.billing.summary.paymentMethodCaption}
          </caption>
          <thead className="hidden border-b border-slate-200 text-xs font-semibold text-slate-500 md:table-header-group">
            <tr>
              <th scope="col" className="px-3 py-2 text-start">
                {messages.billing.summary.paymentMethodColumns.method}
              </th>
              <th scope="col" className="px-3 py-2 text-start">
                {messages.billing.summary.paymentMethodColumns.bills}
              </th>
              <th scope="col" className="px-3 py-2 text-start">
                {messages.billing.summary.paymentMethodColumns.total}
              </th>
              <th scope="col" className="px-3 py-2 text-start">
                {messages.billing.summary.paymentMethodColumns.clinic}
              </th>
              <th scope="col" className="px-3 py-2 text-start">
                {messages.billing.summary.paymentMethodColumns.vezeeta}
              </th>
              <th scope="col" className="px-3 py-2 text-start">
                {messages.billing.summary.paymentMethodColumns.doctors}
              </th>
            </tr>
          </thead>
          <tbody className="block space-y-2 md:table-row-group md:divide-y md:divide-slate-200 md:space-y-0">
            {PAYMENT_METHODS_ORDER.map((method) => {
              const row = summary.byPaymentMethod[method];
              return (
                <tr
                  key={method}
                  className="block rounded-lg border border-slate-200 bg-white p-3 md:table-row md:rounded-none md:border-x-0 md:border-t-0 md:p-0"
                >
                  <th
                    scope="row"
                    className="flex items-center justify-between gap-2 pb-1 text-start font-medium text-slate-900 md:table-cell md:px-3 md:py-2"
                  >
                    <span aria-hidden="true" className="text-xs font-medium text-slate-500 md:hidden">
                      {messages.billing.summary.paymentMethodColumns.method}
                    </span>
                    <span>{messages.billing.paymentMethods[method]}</span>
                  </th>
                  <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
                    <span aria-hidden="true" className="text-xs font-medium text-slate-500 md:hidden">
                      {messages.billing.summary.paymentMethodColumns.bills}
                    </span>
                    <span dir="ltr" className="tabular-nums text-slate-800">
                      {row.billCount}
                    </span>
                  </td>
                  <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
                    <span aria-hidden="true" className="text-xs font-medium text-slate-500 md:hidden">
                      {messages.billing.summary.paymentMethodColumns.total}
                    </span>
                    <span dir="ltr" className="tabular-nums text-slate-900">
                      {formatEgp(row.totalAmount)}
                    </span>
                  </td>
                  <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
                    <span aria-hidden="true" className="text-xs font-medium text-slate-500 md:hidden">
                      {messages.billing.summary.paymentMethodColumns.clinic}
                    </span>
                    <span dir="ltr" className="tabular-nums text-slate-700">
                      {formatEgp(row.clinicAmount)}
                    </span>
                  </td>
                  <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
                    <span aria-hidden="true" className="text-xs font-medium text-slate-500 md:hidden">
                      {messages.billing.summary.paymentMethodColumns.vezeeta}
                    </span>
                    <span dir="ltr" className="tabular-nums text-slate-700">
                      {formatEgp(row.platformAmount)}
                    </span>
                  </td>
                  <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
                    <span aria-hidden="true" className="text-xs font-medium text-slate-500 md:hidden">
                      {messages.billing.summary.paymentMethodColumns.doctors}
                    </span>
                    <span dir="ltr" className="tabular-nums text-slate-900">
                      {formatEgp(row.doctorAmount)}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
          <tfoot className="mt-2 block border-t-2 border-slate-300 bg-slate-50 font-semibold md:mt-0 md:table-footer-group">
            <tr className="block rounded-lg border border-slate-200 p-3 md:table-row md:rounded-none md:border-none md:p-0">
              <th
                scope="row"
                className="flex items-center justify-between gap-2 pb-1 text-start text-slate-900 md:table-cell md:px-3 md:py-2"
              >
                <span aria-hidden="true" className="text-xs font-medium text-slate-500 md:hidden">
                  {messages.billing.summary.paymentMethodColumns.method}
                </span>
                <span>{messages.billing.summary.totalRowLabel}</span>
              </th>
              <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
                <span aria-hidden="true" className="text-xs font-medium text-slate-500 md:hidden">
                  {messages.billing.summary.paymentMethodColumns.bills}
                </span>
                <span dir="ltr" className="tabular-nums text-slate-900">
                  {summary.billCount}
                </span>
              </td>
              <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
                <span aria-hidden="true" className="text-xs font-medium text-slate-500 md:hidden">
                  {messages.billing.summary.paymentMethodColumns.total}
                </span>
                <span dir="ltr" className="tabular-nums text-slate-900">
                  {formatEgp(summary.totalAmount)}
                </span>
              </td>
              <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
                <span aria-hidden="true" className="text-xs font-medium text-slate-500 md:hidden">
                  {messages.billing.summary.paymentMethodColumns.clinic}
                </span>
                <span dir="ltr" className="tabular-nums text-slate-900">
                  {formatEgp(summary.clinicAmount)}
                </span>
              </td>
              <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
                <span aria-hidden="true" className="text-xs font-medium text-slate-500 md:hidden">
                  {messages.billing.summary.paymentMethodColumns.vezeeta}
                </span>
                <span dir="ltr" className="tabular-nums text-slate-900">
                  {formatEgp(summary.platformAmount)}
                </span>
              </td>
              <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
                <span aria-hidden="true" className="text-xs font-medium text-slate-500 md:hidden">
                  {messages.billing.summary.paymentMethodColumns.doctors}
                </span>
                <span dir="ltr" className="tabular-nums text-slate-900">
                  {formatEgp(summary.doctorAmount)}
                </span>
              </td>
            </tr>
          </tfoot>
        </table>
      </div>

      <div>
        <h4 className="text-sm font-semibold text-slate-900">
          {byDoctorHeading}
        </h4>

        {summary.byDoctor.length === 0 ? (
          <p className="mt-2 py-3 text-sm text-slate-600">
            {summary.voidedCount > 0
              ? messages.billing.states.emptyByDoctorVoided
              : messages.billing.states.emptyByDoctorNone}
          </p>
        ) : (
          <table className="mt-2 block w-full border-collapse text-start text-sm md:table">
            <caption className="sr-only">{byDoctorCaption}</caption>
            <thead className="hidden border-b border-slate-200 text-xs font-semibold text-slate-500 md:table-header-group">
              <tr>
                <th scope="col" className="px-3 py-2 text-start">
                  {messages.billing.summary.byDoctorColumns.doctor}
                </th>
                <th scope="col" className="px-3 py-2 text-start">
                  {messages.billing.summary.byDoctorColumns.bills}
                </th>
                <th scope="col" className="px-3 py-2 text-start">
                  {messages.billing.summary.byDoctorColumns.total}
                </th>
                <th scope="col" className="px-3 py-2 text-start">
                  {messages.billing.summary.byDoctorColumns.doctorShare}
                </th>
                <th scope="col" className="px-3 py-2 text-start">
                  {messages.billing.summary.byDoctorColumns.cash}
                </th>
                <th scope="col" className="px-3 py-2 text-start">
                  {messages.billing.summary.byDoctorColumns.card}
                </th>
                <th scope="col" className="px-3 py-2 text-start">
                  {messages.billing.summary.byDoctorColumns.insurance}
                </th>
                <th scope="col" className="px-3 py-2 text-start">
                  {messages.billing.summary.byDoctorColumns.bankTransfer}
                </th>
              </tr>
            </thead>
            <tbody className="block space-y-2 md:table-row-group md:divide-y md:divide-slate-200 md:space-y-0">
              {summary.byDoctor.map((doctorRow) => (
                <tr
                  key={doctorRow.doctorId}
                  className="block rounded-lg border border-slate-200 bg-white p-3 md:table-row md:rounded-none md:border-x-0 md:border-t-0 md:p-0"
                >
                  <th
                    scope="row"
                    className="flex items-center justify-between gap-2 pb-1 text-start font-medium text-slate-900 md:table-cell md:px-3 md:py-2"
                  >
                    <span aria-hidden="true" className="text-xs font-medium text-slate-500 md:hidden">
                      {messages.billing.summary.byDoctorColumns.doctor}
                    </span>
                    <bdi dir="auto">{doctorRow.doctorName}</bdi>
                  </th>
                  <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
                    <span aria-hidden="true" className="text-xs font-medium text-slate-500 md:hidden">
                      {messages.billing.summary.byDoctorColumns.bills}
                    </span>
                    <span dir="ltr" className="tabular-nums text-slate-800">
                      {doctorRow.billCount}
                    </span>
                  </td>
                  <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
                    <span aria-hidden="true" className="text-xs font-medium text-slate-500 md:hidden">
                      {messages.billing.summary.byDoctorColumns.total}
                    </span>
                    <span dir="ltr" className="tabular-nums text-slate-900">
                      {formatEgp(doctorRow.totalAmount)}
                    </span>
                  </td>
                  <td className="flex flex-wrap items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
                    <span aria-hidden="true" className="text-xs font-medium text-slate-500 md:hidden">
                      {messages.billing.summary.byDoctorColumns.doctorShare}
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        dir="ltr"
                        className="font-semibold tabular-nums text-slate-900"
                      >
                        {formatEgp(doctorRow.doctorAmount)}
                      </span>
                      {isFiltered ? (
                        <span className="rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-950">
                          {messages.billing.summary.filteredViewLabel}
                        </span>
                      ) : null}
                    </div>
                  </td>
                  <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
                    <span aria-hidden="true" className="text-xs font-medium text-slate-500 md:hidden">
                      {messages.billing.summary.byDoctorColumns.cash}
                    </span>
                    <span dir="ltr" className="tabular-nums text-slate-700">
                      {formatEgp(doctorRow.doctorAmountByMethod.cash)}
                    </span>
                  </td>
                  <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
                    <span aria-hidden="true" className="text-xs font-medium text-slate-500 md:hidden">
                      {messages.billing.summary.byDoctorColumns.card}
                    </span>
                    <span dir="ltr" className="tabular-nums text-slate-700">
                      {formatEgp(doctorRow.doctorAmountByMethod.card)}
                    </span>
                  </td>
                  <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
                    <span aria-hidden="true" className="text-xs font-medium text-slate-500 md:hidden">
                      {messages.billing.summary.byDoctorColumns.insurance}
                    </span>
                    <span dir="ltr" className="tabular-nums text-slate-700">
                      {formatEgp(doctorRow.doctorAmountByMethod.insurance)}
                    </span>
                  </td>
                  <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
                    <span aria-hidden="true" className="text-xs font-medium text-slate-500 md:hidden">
                      {messages.billing.summary.byDoctorColumns.bankTransfer}
                    </span>
                    <span dir="ltr" className="tabular-nums text-slate-700">
                      {formatEgp(doctorRow.doctorAmountByMethod.bank_transfer)}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}

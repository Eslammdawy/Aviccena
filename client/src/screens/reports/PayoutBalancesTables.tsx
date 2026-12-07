import { Fragment, useEffect, useState } from "react";
import type {
  PayoutBalancesReportDateRow,
  PayoutBalancesReportResponse,
} from "../../api/types";
import { messages } from "../../i18n/messages";
import { formatEgp } from "../../utils/billingFormat";
import {
  DOCTOR_TABLE_INITIAL_LIMIT,
  formatReportDate,
} from "../../utils/revenueReport";

function WarningTriangleIcon() {
  return (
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
  );
}

function OverpaidAmountCell({ amount }: { amount: number }) {
  if (amount > 0) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-xs font-semibold text-amber-950">
        <WarningTriangleIcon />
        <span>{messages.reports.payoutBalances.tables.overpaidWord}</span>
        <span dir="ltr" className="tabular-nums">
          {formatEgp(amount)}
        </span>
      </span>
    );
  }
  return (
    <span dir="ltr" className="tabular-nums text-slate-700">
      {formatEgp(amount)}
    </span>
  );
}

function DoctorDatesPanel({
  doctorName,
  branchCode,
  dates,
}: {
  doctorName: string;
  branchCode: string;
  dates: readonly PayoutBalancesReportDateRow[];
}) {
  if (dates.length === 0) {
    return (
      <p role="status" className="text-sm text-slate-600">
        {messages.reports.payoutBalances.tables.settledDatesMessage}
      </p>
    );
  }

  return (
    <table className="block w-full border-collapse text-start text-xs md:table">
      <caption className="sr-only">
        {messages.reports.payoutBalances.tables.datesTableCaption(
          doctorName,
          branchCode,
        )}
      </caption>
      <thead className="hidden border-b border-slate-200 text-xs font-semibold text-slate-500 md:table-header-group">
        <tr>
          <th scope="col" className="px-3 py-1.5 text-start">
            {messages.reports.payoutBalances.tables.columns.date}
          </th>
          <th scope="col" className="px-3 py-1.5 text-start">
            {messages.reports.payoutBalances.tables.columns.doctorsShares}
          </th>
          <th scope="col" className="px-3 py-1.5 text-start">
            {messages.reports.payoutBalances.tables.columns.paid}
          </th>
          <th scope="col" className="px-3 py-1.5 text-start">
            {messages.reports.payoutBalances.tables.columns.balance}
          </th>
        </tr>
      </thead>
      <tbody className="block space-y-2 md:table-row-group md:divide-y md:divide-slate-200 md:space-y-0">
        {dates.map((dateRow) => (
          <tr
            key={dateRow.date}
            className="block rounded-md border border-slate-200 bg-white p-2.5 md:table-row md:rounded-none md:border-x-0 md:border-t-0 md:bg-transparent md:p-0"
          >
            <th
              scope="row"
              className="flex items-center justify-between gap-2 pb-1 text-start font-medium text-slate-900 md:table-cell md:px-3 md:py-1.5"
            >
              <span
                aria-hidden="true"
                className="text-xs font-medium text-slate-500 md:hidden"
              >
                {messages.reports.payoutBalances.tables.columns.date}
              </span>
              <span dir="ltr" className="tabular-nums">
                {formatReportDate(dateRow.date)}
              </span>
            </th>
            <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-1.5">
              <span
                aria-hidden="true"
                className="text-xs font-medium text-slate-500 md:hidden"
              >
                {messages.reports.payoutBalances.tables.columns.doctorsShares}
              </span>
              <span dir="ltr" className="tabular-nums text-slate-800">
                {formatEgp(dateRow.owedAmount)}
              </span>
            </td>
            <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-1.5">
              <span
                aria-hidden="true"
                className="text-xs font-medium text-slate-500 md:hidden"
              >
                {messages.reports.payoutBalances.tables.columns.paid}
              </span>
              <span dir="ltr" className="tabular-nums text-slate-800">
                {formatEgp(dateRow.paidAmount)}
              </span>
            </td>
            <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-1.5">
              <span
                aria-hidden="true"
                className="text-xs font-medium text-slate-500 md:hidden"
              >
                {messages.reports.payoutBalances.tables.columns.balance}
              </span>
              {dateRow.balanceAmount < 0 ? (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-xs font-semibold text-amber-950">
                  <WarningTriangleIcon />
                  <span>
                    {messages.reports.payoutBalances.tables.overpaidBy(
                      formatEgp(Math.abs(dateRow.balanceAmount)),
                    )}
                  </span>
                </span>
              ) : (
                <span
                  dir="ltr"
                  className="font-semibold tabular-nums text-slate-900"
                >
                  {formatEgp(dateRow.balanceAmount)}
                </span>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export interface PayoutBalancesTablesProps {
  report: PayoutBalancesReportResponse;
  onlyAttentionNeeded: boolean;
  onToggleOnlyAttentionNeeded: (next: boolean) => void;
}

export function PayoutBalancesTables({
  report,
  onlyAttentionNeeded,
  onToggleOnlyAttentionNeeded,
}: PayoutBalancesTablesProps) {
  const [showAllDoctors, setShowAllDoctors] = useState(false);
  const [expandedDoctorKeys, setExpandedDoctorKeys] = useState<
    ReadonlySet<string>
  >(() => new Set());

  useEffect(() => {
    setShowAllDoctors(false);
    setExpandedDoctorKeys(new Set());
  }, [report.period]);

  const settledCount = report.byDoctor.filter(
    (row) => row.outstandingAmount === 0 && row.overpaidAmount === 0,
  ).length;

  const filteredDoctors = onlyAttentionNeeded
    ? report.byDoctor.filter(
        (row) => row.outstandingAmount > 0 || row.overpaidAmount > 0,
      )
    : report.byDoctor;

  const hasTruncatedRows =
    filteredDoctors.length > DOCTOR_TABLE_INITIAL_LIMIT && !showAllDoctors;
  const visibleDoctors = hasTruncatedRows
    ? filteredDoctors.slice(0, DOCTOR_TABLE_INITIAL_LIMIT)
    : filteredDoctors;

  const hasHiddenDoctors = visibleDoctors.length < report.byDoctor.length;
  const doctorTotalRowLabel = hasHiddenDoctors
    ? messages.reports.payoutBalances.tables.totalAllDoctorsLabel(
        report.byDoctor.length,
      )
    : messages.reports.payoutBalances.tables.totalRowLabel;

  const toggleDoctorExpanded = (doctorKey: string): void => {
    setExpandedDoctorKeys((prev) => {
      const next = new Set(prev);
      if (next.has(doctorKey)) {
        next.delete(doctorKey);
      } else {
        next.add(doctorKey);
      }
      return next;
    });
  };

  return (
    <div className="space-y-4">
      {report.period.scope === "all" ? (
        <section
          aria-labelledby="payout-by-branch-heading"
          className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 shadow-xs text-start"
        >
          <h2
            id="payout-by-branch-heading"
            className="text-base font-semibold text-slate-900"
          >
            {messages.reports.payoutBalances.tables.byBranchHeading}
          </h2>

          <table className="block w-full border-collapse text-start text-sm md:table">
            <caption className="sr-only">
              {messages.reports.payoutBalances.tables.byBranchCaption}
            </caption>
            <thead className="hidden border-b border-slate-200 text-xs font-semibold text-slate-500 md:table-header-group">
              <tr>
                <th scope="col" className="px-3 py-2 text-start">
                  {messages.reports.payoutBalances.tables.columns.branch}
                </th>
                <th scope="col" className="px-3 py-2 text-start">
                  {messages.reports.payoutBalances.tables.columns.doctorsShares}
                </th>
                <th scope="col" className="px-3 py-2 text-start">
                  {messages.reports.payoutBalances.tables.columns.paid}
                </th>
                <th scope="col" className="px-3 py-2 text-start">
                  {messages.reports.payoutBalances.tables.columns.outstanding}
                </th>
                <th scope="col" className="px-3 py-2 text-start">
                  {messages.reports.payoutBalances.tables.columns.overpaid}
                </th>
              </tr>
            </thead>

            <tbody className="block space-y-2 md:table-row-group md:divide-y md:divide-slate-200 md:space-y-0">
              {report.byBranch.map((row) => (
                <tr
                  key={row.branchId}
                  data-testid={`payout-branch-row-${row.branchId}`}
                  className="block rounded-lg border border-slate-200 bg-white p-3 md:table-row md:rounded-none md:border-x-0 md:border-t-0 md:p-0"
                >
                  <th
                    scope="row"
                    className="flex items-center justify-between gap-2 pb-1 text-start font-medium text-slate-900 md:table-cell md:px-3 md:py-2"
                  >
                    <span
                      aria-hidden="true"
                      className="text-xs font-medium text-slate-500 md:hidden"
                    >
                      {messages.reports.payoutBalances.tables.columns.branch}
                    </span>
                    <span className="inline-flex flex-wrap items-center gap-1.5">
                      <span
                        dir="ltr"
                        className="rounded bg-slate-100 px-1.5 py-0.5 text-xs font-semibold text-slate-700"
                      >
                        {row.branchCode}
                      </span>
                      <bdi dir="auto">{row.branchName}</bdi>
                    </span>
                  </th>
                  <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
                    <span
                      aria-hidden="true"
                      className="text-xs font-medium text-slate-500 md:hidden"
                    >
                      {
                        messages.reports.payoutBalances.tables.columns
                          .doctorsShares
                      }
                    </span>
                    <span dir="ltr" className="tabular-nums text-slate-800">
                      {formatEgp(row.owedAmount)}
                    </span>
                  </td>
                  <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
                    <span
                      aria-hidden="true"
                      className="text-xs font-medium text-slate-500 md:hidden"
                    >
                      {messages.reports.payoutBalances.tables.columns.paid}
                    </span>
                    <span dir="ltr" className="tabular-nums text-slate-800">
                      {formatEgp(row.paidAmount)}
                    </span>
                  </td>
                  <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
                    <span
                      aria-hidden="true"
                      className="text-xs font-medium text-slate-500 md:hidden"
                    >
                      {
                        messages.reports.payoutBalances.tables.columns
                          .outstanding
                      }
                    </span>
                    <span
                      dir="ltr"
                      className="font-semibold tabular-nums text-slate-900"
                    >
                      {formatEgp(row.outstandingAmount)}
                    </span>
                  </td>
                  <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
                    <span
                      aria-hidden="true"
                      className="text-xs font-medium text-slate-500 md:hidden"
                    >
                      {messages.reports.payoutBalances.tables.columns.overpaid}
                    </span>
                    <OverpaidAmountCell amount={row.overpaidAmount} />
                  </td>
                </tr>
              ))}
            </tbody>

            <tfoot className="mt-2 block border-t-2 border-slate-300 bg-slate-50 font-semibold md:mt-0 md:table-footer-group">
              <tr className="block rounded-lg border border-slate-200 p-3 md:table-row md:rounded-none md:border-none md:p-0">
                <th
                  scope="row"
                  className="flex items-center justify-between gap-2 pb-1 text-start text-slate-900 md:table-cell md:px-3 md:py-2"
                >
                  <span
                    aria-hidden="true"
                    className="text-xs font-medium text-slate-500 md:hidden"
                  >
                    {messages.reports.payoutBalances.tables.columns.branch}
                  </span>
                  <span>
                    {messages.reports.payoutBalances.tables.totalRowLabel}
                  </span>
                </th>
                <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
                  <span
                    aria-hidden="true"
                    className="text-xs font-medium text-slate-500 md:hidden"
                  >
                    {
                      messages.reports.payoutBalances.tables.columns
                        .doctorsShares
                    }
                  </span>
                  <span dir="ltr" className="tabular-nums text-slate-900">
                    {formatEgp(report.totals.owedAmount)}
                  </span>
                </td>
                <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
                  <span
                    aria-hidden="true"
                    className="text-xs font-medium text-slate-500 md:hidden"
                  >
                    {messages.reports.payoutBalances.tables.columns.paid}
                  </span>
                  <span dir="ltr" className="tabular-nums text-slate-900">
                    {formatEgp(report.totals.paidAmount)}
                  </span>
                </td>
                <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
                  <span
                    aria-hidden="true"
                    className="text-xs font-medium text-slate-500 md:hidden"
                  >
                    {
                      messages.reports.payoutBalances.tables.columns
                        .outstanding
                    }
                  </span>
                  <span dir="ltr" className="tabular-nums text-slate-900">
                    {formatEgp(report.totals.outstandingAmount)}
                  </span>
                </td>
                <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
                  <span
                    aria-hidden="true"
                    className="text-xs font-medium text-slate-500 md:hidden"
                  >
                    {messages.reports.payoutBalances.tables.columns.overpaid}
                  </span>
                  <OverpaidAmountCell amount={report.totals.overpaidAmount} />
                </td>
              </tr>
            </tfoot>
          </table>
        </section>
      ) : null}

      <section
        aria-labelledby="payout-by-doctor-heading"
        className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 shadow-xs text-start"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2
            id="payout-by-doctor-heading"
            className="text-base font-semibold text-slate-900"
          >
            {messages.reports.payoutBalances.tables.byDoctorHeading}
          </h2>

          <div className="flex flex-wrap items-center gap-3">
            <label
              htmlFor="payout-attention-switch"
              className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-800"
            >
              <input
                id="payout-attention-switch"
                type="checkbox"
                role="switch"
                aria-checked={onlyAttentionNeeded}
                checked={onlyAttentionNeeded}
                onChange={(event) =>
                  onToggleOnlyAttentionNeeded(event.target.checked)
                }
                className="h-4 w-4 rounded border-slate-300 text-teal-700 focus:ring-2 focus:ring-teal-600"
              />
              <span>
                {messages.reports.payoutBalances.tables.attentionSwitchLabel}
              </span>
            </label>

            <span
              data-testid="payout-settled-count"
              className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700"
            >
              {onlyAttentionNeeded
                ? messages.reports.payoutBalances.tables.hiddenSettledCount(
                    settledCount,
                  )
                : messages.reports.payoutBalances.tables.shownSettledCount(
                    settledCount,
                  )}
            </span>
          </div>
        </div>

        <table className="block w-full border-collapse text-start text-sm md:table">
          <caption className="sr-only">
            {messages.reports.payoutBalances.tables.byDoctorCaption}
          </caption>
          <thead className="hidden border-b border-slate-200 text-xs font-semibold text-slate-500 md:table-header-group">
            <tr>
              <th scope="col" className="px-3 py-2 text-start">
                {messages.reports.payoutBalances.tables.columns.doctor}
              </th>
              <th scope="col" className="px-3 py-2 text-start">
                {messages.reports.payoutBalances.tables.columns.doctorsShares}
              </th>
              <th scope="col" className="px-3 py-2 text-start">
                {messages.reports.payoutBalances.tables.columns.paid}
              </th>
              <th scope="col" className="px-3 py-2 text-start">
                {messages.reports.payoutBalances.tables.columns.outstanding}
              </th>
              <th scope="col" className="px-3 py-2 text-start">
                {messages.reports.payoutBalances.tables.columns.overpaid}
              </th>
              <th scope="col" className="px-3 py-2 text-start">
                {messages.reports.payoutBalances.tables.columns.openDays}
              </th>
              <th scope="col" className="px-3 py-2 text-start">
                {messages.reports.payoutBalances.tables.columns.oldestOpenDay}
              </th>
            </tr>
          </thead>

          <tbody className="block space-y-2 md:table-row-group md:divide-y md:divide-slate-200 md:space-y-0">
            {report.byDoctor.length === 0 ? (
              <tr className="block rounded-lg border border-slate-200 bg-white p-3 md:table-row md:rounded-none md:border-x-0 md:border-t-0 md:p-0">
                <td
                  colSpan={7}
                  className="block py-2 text-sm text-slate-600 md:table-cell md:px-3 md:py-3"
                >
                  {messages.reports.payoutBalances.states.emptyActivityNotice}
                </td>
              </tr>
            ) : visibleDoctors.length === 0 ? (
              <tr className="block rounded-lg border border-slate-200 bg-white p-3 md:table-row md:rounded-none md:border-x-0 md:border-t-0 md:p-0">
                <td
                  colSpan={7}
                  className="block py-2 text-sm text-slate-600 md:table-cell md:px-3 md:py-3"
                >
                  {
                    messages.reports.payoutBalances.states
                      .noAttentionNeededNotice
                  }
                </td>
              </tr>
            ) : (
              visibleDoctors.map((row) => {
                const doctorKey = `${row.branchId}:${row.doctorId}`;
                const isExpanded = expandedDoctorKeys.has(doctorKey);
                const panelId = `payout-doctor-dates-panel-${row.branchId}-${row.doctorId}`;

                return (
                  <Fragment key={doctorKey}>
                    <tr
                      data-testid={`payout-doctor-row-${row.branchId}-${row.doctorId}`}
                      className="block rounded-lg border border-slate-200 bg-white p-3 md:table-row md:rounded-none md:border-x-0 md:border-t-0 md:p-0"
                    >
                      <th
                        scope="row"
                        className="flex flex-wrap items-center justify-between gap-2 pb-1 text-start font-medium text-slate-900 md:table-cell md:px-3 md:py-2"
                      >
                        <span
                          aria-hidden="true"
                          className="text-xs font-medium text-slate-500 md:hidden"
                        >
                          {
                            messages.reports.payoutBalances.tables.columns
                              .doctor
                          }
                        </span>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="inline-flex flex-wrap items-center gap-1.5">
                            <bdi dir="auto">{row.doctorName}</bdi>
                            <span
                              dir="ltr"
                              className="rounded bg-slate-100 px-1.5 py-0.5 text-xs font-semibold text-slate-700"
                            >
                              {row.branchCode}
                            </span>
                            {!row.doctorActive ? (
                              <span className="rounded-full border border-slate-300 bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700">
                                {
                                  messages.reports.payoutBalances.tables
                                    .inactiveDoctorTag
                                }
                              </span>
                            ) : null}
                          </span>

                          <button
                            type="button"
                            aria-expanded={isExpanded}
                            aria-controls={panelId}
                            aria-label={messages.reports.payoutBalances.tables.expandDoctorDatesAriaLabel(
                              row.doctorName,
                              row.branchCode,
                            )}
                            onClick={() => toggleDoctorExpanded(doctorKey)}
                            className="rounded-md border border-slate-300 bg-white px-2 py-0.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                          >
                            {isExpanded
                              ? messages.reports.payoutBalances.tables
                                  .expandButtonHide
                              : messages.reports.payoutBalances.tables
                                  .expandButtonShow}
                          </button>
                        </div>
                      </th>
                      <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
                        <span
                          aria-hidden="true"
                          className="text-xs font-medium text-slate-500 md:hidden"
                        >
                          {
                            messages.reports.payoutBalances.tables.columns
                              .doctorsShares
                          }
                        </span>
                        <span dir="ltr" className="tabular-nums text-slate-800">
                          {formatEgp(row.owedAmount)}
                        </span>
                      </td>
                      <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
                        <span
                          aria-hidden="true"
                          className="text-xs font-medium text-slate-500 md:hidden"
                        >
                          {messages.reports.payoutBalances.tables.columns.paid}
                        </span>
                        <span dir="ltr" className="tabular-nums text-slate-800">
                          {formatEgp(row.paidAmount)}
                        </span>
                      </td>
                      <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
                        <span
                          aria-hidden="true"
                          className="text-xs font-medium text-slate-500 md:hidden"
                        >
                          {
                            messages.reports.payoutBalances.tables.columns
                              .outstanding
                          }
                        </span>
                        <span
                          dir="ltr"
                          className="font-semibold tabular-nums text-slate-900"
                        >
                          {formatEgp(row.outstandingAmount)}
                        </span>
                      </td>
                      <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
                        <span
                          aria-hidden="true"
                          className="text-xs font-medium text-slate-500 md:hidden"
                        >
                          {
                            messages.reports.payoutBalances.tables.columns
                              .overpaid
                          }
                        </span>
                        <OverpaidAmountCell amount={row.overpaidAmount} />
                      </td>
                      <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
                        <span
                          aria-hidden="true"
                          className="text-xs font-medium text-slate-500 md:hidden"
                        >
                          {
                            messages.reports.payoutBalances.tables.columns
                              .openDays
                          }
                        </span>
                        <span dir="ltr" className="tabular-nums text-slate-800">
                          {row.openDateCount}
                        </span>
                      </td>
                      <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
                        <span
                          aria-hidden="true"
                          className="text-xs font-medium text-slate-500 md:hidden"
                        >
                          {
                            messages.reports.payoutBalances.tables.columns
                              .oldestOpenDay
                          }
                        </span>
                        {row.oldestOpenDate !== null ? (
                          <span
                            dir="ltr"
                            className="tabular-nums text-slate-800"
                          >
                            {formatReportDate(row.oldestOpenDate)}
                          </span>
                        ) : (
                          <span className="text-slate-500">
                            {
                              messages.reports.payoutBalances.tables
                                .nonePlaceholder
                            }
                          </span>
                        )}
                      </td>
                    </tr>

                    {isExpanded ? (
                      <tr
                        id={panelId}
                        data-testid={`payout-doctor-dates-${row.branchId}-${row.doctorId}`}
                        className="block rounded-lg border border-slate-200 bg-slate-50 p-3 md:table-row md:rounded-none md:border-x-0 md:border-t-0 md:p-0"
                      >
                        <td
                          colSpan={7}
                          className="block md:table-cell md:px-4 md:py-3"
                        >
                          <DoctorDatesPanel
                            doctorName={row.doctorName}
                            branchCode={row.branchCode}
                            dates={row.dates}
                          />
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                );
              })
            )}
          </tbody>

          <tfoot className="mt-2 block border-t-2 border-slate-300 bg-slate-50 font-semibold md:mt-0 md:table-footer-group">
            <tr className="block rounded-lg border border-slate-200 p-3 md:table-row md:rounded-none md:border-none md:p-0">
              <th
                scope="row"
                className="flex items-center justify-between gap-2 pb-1 text-start text-slate-900 md:table-cell md:px-3 md:py-2"
              >
                <span
                  aria-hidden="true"
                  className="text-xs font-medium text-slate-500 md:hidden"
                >
                  {messages.reports.payoutBalances.tables.columns.doctor}
                </span>
                <span>{doctorTotalRowLabel}</span>
              </th>
              <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
                <span
                  aria-hidden="true"
                  className="text-xs font-medium text-slate-500 md:hidden"
                >
                  {messages.reports.payoutBalances.tables.columns.doctorsShares}
                </span>
                <span dir="ltr" className="tabular-nums text-slate-900">
                  {formatEgp(report.totals.owedAmount)}
                </span>
              </td>
              <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
                <span
                  aria-hidden="true"
                  className="text-xs font-medium text-slate-500 md:hidden"
                >
                  {messages.reports.payoutBalances.tables.columns.paid}
                </span>
                <span dir="ltr" className="tabular-nums text-slate-900">
                  {formatEgp(report.totals.paidAmount)}
                </span>
              </td>
              <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
                <span
                  aria-hidden="true"
                  className="text-xs font-medium text-slate-500 md:hidden"
                >
                  {messages.reports.payoutBalances.tables.columns.outstanding}
                </span>
                <span dir="ltr" className="tabular-nums text-slate-900">
                  {formatEgp(report.totals.outstandingAmount)}
                </span>
              </td>
              <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
                <span
                  aria-hidden="true"
                  className="text-xs font-medium text-slate-500 md:hidden"
                >
                  {messages.reports.payoutBalances.tables.columns.overpaid}
                </span>
                <OverpaidAmountCell amount={report.totals.overpaidAmount} />
              </td>
              <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
                <span
                  aria-hidden="true"
                  className="text-xs font-medium text-slate-500 md:hidden"
                >
                  {messages.reports.payoutBalances.tables.columns.openDays}
                </span>
                <span className="text-slate-500">
                  {messages.reports.payoutBalances.tables.nonePlaceholder}
                </span>
              </td>
              <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
                <span
                  aria-hidden="true"
                  className="text-xs font-medium text-slate-500 md:hidden"
                >
                  {messages.reports.payoutBalances.tables.columns.oldestOpenDay}
                </span>
                <span className="text-slate-500">
                  {messages.reports.payoutBalances.tables.nonePlaceholder}
                </span>
              </td>
            </tr>
          </tfoot>
        </table>

        {filteredDoctors.length > DOCTOR_TABLE_INITIAL_LIMIT ? (
          <div className="pt-1">
            <button
              type="button"
              aria-expanded={showAllDoctors}
              onClick={() => setShowAllDoctors((prev) => !prev)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              {showAllDoctors
                ? messages.reports.payoutBalances.tables.showTopDoctors(
                    DOCTOR_TABLE_INITIAL_LIMIT,
                  )
                : messages.reports.payoutBalances.tables.showAllDoctors(
                    filteredDoctors.length,
                  )}
            </button>
          </div>
        ) : null}
      </section>
    </div>
  );
}

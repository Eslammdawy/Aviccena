import { useEffect, useState, type ReactNode } from "react";
import type {
  PatientSource,
  PaymentMethod,
  RevenueAmountBreakdown,
  RevenueReportResponse,
  RevenueReportTotals,
} from "../../api/types";
import { messages } from "../../i18n/messages";
import { formatEgp } from "../../utils/billingFormat";
import {
  DOCTOR_TABLE_INITIAL_LIMIT,
  formatRevenueShare,
} from "../../utils/revenueReport";

const PAYMENT_METHOD_ORDER: readonly PaymentMethod[] = [
  "cash",
  "card",
  "insurance",
  "bank_transfer",
];

const PATIENT_SOURCE_ORDER: readonly PatientSource[] = [
  "doctor_referral",
  "clinic",
  "vezeeta",
];

function BreakdownMetricCells({
  row,
  periodTotal,
}: {
  row: RevenueAmountBreakdown;
  periodTotal: number;
}) {
  return (
    <>
      <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
        <span
          aria-hidden="true"
          className="text-xs font-medium text-slate-500 md:hidden"
        >
          {messages.reports.revenue.tables.columns.bills}
        </span>
        <span dir="ltr" className="tabular-nums text-slate-800">
          {row.billCount}
        </span>
      </td>
      <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
        <span
          aria-hidden="true"
          className="text-xs font-medium text-slate-500 md:hidden"
        >
          {messages.reports.revenue.tables.columns.total}
        </span>
        <span dir="ltr" className="tabular-nums text-slate-900">
          {formatEgp(row.totalAmount)}
        </span>
      </td>
      <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
        <span
          aria-hidden="true"
          className="text-xs font-medium text-slate-500 md:hidden"
        >
          {messages.reports.revenue.tables.columns.share}
        </span>
        <span dir="ltr" className="tabular-nums text-slate-700">
          {formatRevenueShare(row.totalAmount, periodTotal)}
        </span>
      </td>
      <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
        <span
          aria-hidden="true"
          className="text-xs font-medium text-slate-500 md:hidden"
        >
          {messages.reports.revenue.tables.columns.clinic}
        </span>
        <span dir="ltr" className="tabular-nums text-slate-700">
          {formatEgp(row.clinicAmount)}
        </span>
      </td>
      <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
        <span
          aria-hidden="true"
          className="text-xs font-medium text-slate-500 md:hidden"
        >
          {messages.reports.revenue.tables.columns.vezeetaFees}
        </span>
        <span dir="ltr" className="tabular-nums text-slate-700">
          {formatEgp(row.platformAmount)}
        </span>
      </td>
      <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
        <span
          aria-hidden="true"
          className="text-xs font-medium text-slate-500 md:hidden"
        >
          {messages.reports.revenue.tables.columns.doctorsShares}
        </span>
        <span dir="ltr" className="tabular-nums text-slate-900">
          {formatEgp(row.doctorAmount)}
        </span>
      </td>
    </>
  );
}

function BreakdownTableFrame({
  headingId,
  headingText,
  captionText,
  nameColumnLabel,
  totals,
  totalRowLabel = messages.reports.revenue.tables.totalRowLabel,
  footerAction,
  children,
}: {
  headingId: string;
  headingText: string;
  captionText: string;
  nameColumnLabel: string;
  totals: RevenueReportTotals;
  totalRowLabel?: string;
  footerAction?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section
      aria-labelledby={headingId}
      className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 shadow-xs text-start"
    >
      <h2 id={headingId} className="text-base font-semibold text-slate-900">
        {headingText}
      </h2>

      <table className="block w-full border-collapse text-start text-sm md:table">
        <caption className="sr-only">{captionText}</caption>
        <thead className="hidden border-b border-slate-200 text-xs font-semibold text-slate-500 md:table-header-group">
          <tr>
            <th scope="col" className="px-3 py-2 text-start">
              {nameColumnLabel}
            </th>
            <th scope="col" className="px-3 py-2 text-start">
              {messages.reports.revenue.tables.columns.bills}
            </th>
            <th scope="col" className="px-3 py-2 text-start">
              {messages.reports.revenue.tables.columns.total}
            </th>
            <th scope="col" className="px-3 py-2 text-start">
              {messages.reports.revenue.tables.columns.share}
            </th>
            <th scope="col" className="px-3 py-2 text-start">
              {messages.reports.revenue.tables.columns.clinic}
            </th>
            <th scope="col" className="px-3 py-2 text-start">
              {messages.reports.revenue.tables.columns.vezeetaFees}
            </th>
            <th scope="col" className="px-3 py-2 text-start">
              {messages.reports.revenue.tables.columns.doctorsShares}
            </th>
          </tr>
        </thead>

        <tbody className="block space-y-2 md:table-row-group md:divide-y md:divide-slate-200 md:space-y-0">
          {children}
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
                {nameColumnLabel}
              </span>
              <span>{totalRowLabel}</span>
            </th>
            <BreakdownMetricCells
              row={totals}
              periodTotal={totals.totalAmount}
            />
          </tr>
        </tfoot>
      </table>

      {footerAction}
    </section>
  );
}

export interface RevenueBreakdownTablesProps {
  report: RevenueReportResponse;
}

export function RevenueBreakdownTables({ report }: RevenueBreakdownTablesProps) {
  const [showAllDoctors, setShowAllDoctors] = useState(false);

  useEffect(() => {
    setShowAllDoctors(false);
  }, [report.period]);

  const hasHiddenDoctors =
    report.byDoctor.length > DOCTOR_TABLE_INITIAL_LIMIT && !showAllDoctors;
  const visibleDoctors = hasHiddenDoctors
    ? report.byDoctor.slice(0, DOCTOR_TABLE_INITIAL_LIMIT)
    : report.byDoctor;

  const doctorTotalRowLabel = hasHiddenDoctors
    ? messages.reports.revenue.tables.totalAllDoctorsLabel(
        report.byDoctor.length,
      )
    : messages.reports.revenue.tables.totalRowLabel;

  return (
    <div className="space-y-4">
      {report.period.scope === "all" ? (
        <BreakdownTableFrame
          headingId="revenue-by-branch-heading"
          headingText={messages.reports.revenue.tables.byBranchHeading}
          captionText={messages.reports.revenue.tables.byBranchCaption}
          nameColumnLabel={messages.reports.revenue.tables.columns.branch}
          totals={report.totals}
        >
          {report.byBranch.map((row) => (
            <tr
              key={row.branchId}
              data-testid={`branch-row-${row.branchId}`}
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
                  {messages.reports.revenue.tables.columns.branch}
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
              <BreakdownMetricCells
                row={row}
                periodTotal={report.totals.totalAmount}
              />
            </tr>
          ))}
        </BreakdownTableFrame>
      ) : null}

      <BreakdownTableFrame
        headingId="revenue-by-payment-method-heading"
        headingText={messages.reports.revenue.tables.byPaymentMethodHeading}
        captionText={messages.reports.revenue.tables.byPaymentMethodCaption}
        nameColumnLabel={messages.reports.revenue.tables.columns.method}
        totals={report.totals}
      >
        {PAYMENT_METHOD_ORDER.map((method) => {
          const row = report.byPaymentMethod[method];
          return (
            <tr
              key={method}
              data-testid={`payment-method-row-${method}`}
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
                  {messages.reports.revenue.tables.columns.method}
                </span>
                <span>{messages.billing.paymentMethods[method]}</span>
              </th>
              <BreakdownMetricCells
                row={row}
                periodTotal={report.totals.totalAmount}
              />
            </tr>
          );
        })}
      </BreakdownTableFrame>

      <BreakdownTableFrame
        headingId="revenue-by-patient-source-heading"
        headingText={messages.reports.revenue.tables.byPatientSourceHeading}
        captionText={messages.reports.revenue.tables.byPatientSourceCaption}
        nameColumnLabel={messages.reports.revenue.tables.columns.source}
        totals={report.totals}
      >
        {PATIENT_SOURCE_ORDER.map((source) => {
          const row = report.byPatientSource[source];
          return (
            <tr
              key={source}
              data-testid={`patient-source-row-${source}`}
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
                  {messages.reports.revenue.tables.columns.source}
                </span>
                <span>{messages.billing.patientSources[source]}</span>
              </th>
              <BreakdownMetricCells
                row={row}
                periodTotal={report.totals.totalAmount}
              />
            </tr>
          );
        })}
      </BreakdownTableFrame>

      <BreakdownTableFrame
        headingId="revenue-by-doctor-heading"
        headingText={messages.reports.revenue.tables.byDoctorHeading}
        captionText={messages.reports.revenue.tables.byDoctorCaption}
        nameColumnLabel={messages.reports.revenue.tables.columns.doctor}
        totals={report.totals}
        totalRowLabel={doctorTotalRowLabel}
        footerAction={
          report.byDoctor.length > DOCTOR_TABLE_INITIAL_LIMIT ? (
            <div className="pt-1">
              <button
                type="button"
                aria-expanded={showAllDoctors}
                onClick={() => setShowAllDoctors((prev) => !prev)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                {showAllDoctors
                  ? messages.reports.revenue.tables.showTopDoctors(
                      DOCTOR_TABLE_INITIAL_LIMIT,
                    )
                  : messages.reports.revenue.tables.showAllDoctors(
                      report.byDoctor.length,
                    )}
              </button>
            </div>
          ) : null
        }
      >
        {report.byDoctor.length === 0 ? (
          <tr className="block rounded-lg border border-slate-200 bg-white p-3 md:table-row md:rounded-none md:border-x-0 md:border-t-0 md:p-0">
            <td
              colSpan={7}
              className="block py-2 text-sm text-slate-600 md:table-cell md:px-3 md:py-3"
            >
              {messages.reports.revenue.states.emptyPeriodNotice}
            </td>
          </tr>
        ) : (
          visibleDoctors.map((row) => (
            <tr
              key={`${row.branchId}:${row.doctorId}`}
              data-testid={`doctor-row-${row.branchId}-${row.doctorId}`}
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
                  {messages.reports.revenue.tables.columns.doctor}
                </span>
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
                      {messages.reports.revenue.tables.inactiveDoctorTag}
                    </span>
                  ) : null}
                </span>
              </th>
              <BreakdownMetricCells
                row={row}
                periodTotal={report.totals.totalAmount}
              />
            </tr>
          ))
        )}
      </BreakdownTableFrame>
    </div>
  );
}

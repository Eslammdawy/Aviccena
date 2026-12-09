import type { RefObject } from "react";
import { messages } from "../../i18n/messages";
import type { CsvExportKind } from "./useReportCsvExport";

export interface ReportCsvExportControlProps {
  readonly kind: CsvExportKind;
  readonly idPrefix: string;
  readonly hasLoadedReport: boolean;
  readonly isPreparing: boolean;
  readonly disabledReason: string | null;
  readonly errorMessage: string | null;
  readonly statusNote: string | null;
  readonly liveAnnouncement: string;
  readonly downloadButtonRef: RefObject<HTMLButtonElement | null>;
  readonly errorBannerRef: RefObject<HTMLDivElement | null>;
  readonly onDownload: () => void;
  readonly onCancel: () => void;
}

export function ReportCsvExportControl({
  kind,
  idPrefix,
  hasLoadedReport,
  isPreparing,
  disabledReason,
  errorMessage,
  statusNote,
  liveAnnouncement,
  downloadButtonRef,
  errorBannerRef,
  onDownload,
  onCancel,
}: ReportCsvExportControlProps) {
  const buttonLabel =
    kind === "bills"
      ? messages.reports.csvExport.billsButton
      : messages.reports.csvExport.payoutsButton;

  const inclusionNote =
    kind === "bills"
      ? messages.reports.csvExport.billsNote
      : messages.reports.csvExport.payoutsNote;

  const disabledReasonId = `${idPrefix}-csv-disabled-reason`;
  const isDisabled = isPreparing || disabledReason !== null;

  return (
    <div className="flex flex-col items-start gap-2 text-start sm:items-end">
      <div className="flex flex-wrap items-center gap-2">
        <button
          ref={downloadButtonRef}
          type="button"
          disabled={isDisabled}
          aria-describedby={
            disabledReason !== null && !isPreparing ? disabledReasonId : undefined
          }
          onClick={onDownload}
          className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 shadow-2xs hover:bg-slate-50 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500"
        >
          {buttonLabel}
        </button>

        {isPreparing ? (
          <>
            <span
              data-testid="csv-export-preparing"
              className="text-xs font-medium text-slate-700"
            >
              {messages.reports.csvExport.preparing}
            </span>
            <button
              type="button"
              onClick={onCancel}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              {messages.app.cancel}
            </button>
          </>
        ) : null}

        {hasLoadedReport ? (
          <p
            data-testid="csv-export-notes"
            className="text-xs text-slate-600"
          >
            {`${inclusionNote} ${messages.reports.csvExport.financialDataNote}`}
          </p>
        ) : null}
      </div>

      {!isPreparing && disabledReason !== null ? (
        <p
          id={disabledReasonId}
          data-testid="csv-export-disabled-reason"
          className="text-xs text-slate-600"
        >
          {disabledReason}
        </p>
      ) : null}

      {statusNote !== null ? (
        <p
          data-testid="csv-export-status-note"
          className="text-xs text-slate-700"
        >
          {statusNote}
        </p>
      ) : null}

      {errorMessage !== null ? (
        <div
          ref={errorBannerRef}
          role="alert"
          tabIndex={-1}
          data-testid="csv-export-error-banner"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-900 focus:outline-2 focus:outline-offset-2 focus:outline-rose-600 text-start"
        >
          <span>{errorMessage}</span>
          <button
            type="button"
            disabled={isDisabled}
            onClick={onDownload}
            className="shrink-0 rounded-md border border-rose-300 bg-white px-2.5 py-1 text-xs font-medium text-rose-900 hover:bg-rose-100 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {messages.app.retry}
          </button>
        </div>
      ) : null}

      <div
        aria-live="polite"
        className="sr-only"
        data-testid="csv-export-live-region"
      >
        {liveAnnouncement}
      </div>
    </div>
  );
}

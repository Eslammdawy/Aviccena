import { useRef } from "react";
import { ModalDialog } from "../../components/ModalDialog";
import { messages } from "../../i18n/messages";
import type { StatusDialogRequest } from "./types";

export interface StatusActionDialogProps {
  request: StatusDialogRequest | null;
  isSubmitting: boolean;
  errorMessage: string | null;
  onClose: () => void;
  onConfirm: () => void;
}

function getCorrectionDescription(
  fromStatus: "completed" | "no_show",
  toStatus: "booked" | "completed" | "no_show",
): string {
  if (fromStatus === "completed" && toStatus === "no_show") {
    return messages.reception.correctionDialog.descriptions.completedToNoShow;
  }
  if (fromStatus === "completed" && toStatus === "booked") {
    return messages.reception.correctionDialog.descriptions.completedToBooked;
  }
  if (fromStatus === "no_show" && toStatus === "completed") {
    return messages.reception.correctionDialog.descriptions.noShowToCompleted;
  }
  return messages.reception.correctionDialog.descriptions.noShowToBooked;
}

export function StatusActionDialog({
  request,
  isSubmitting,
  errorMessage,
  onClose,
  onConfirm,
}: StatusActionDialogProps) {
  const cancelOrKeepButtonRef = useRef<HTMLButtonElement | null>(null);

  const isOpen = request !== null;
  const isCancel = request?.kind === "cancel";
  const title = isCancel
    ? messages.reception.cancelDialog.title
    : messages.reception.correctionDialog.title;

  return (
    <ModalDialog
      isOpen={isOpen}
      title={title}
      titleId="reception-status-dialog-title"
      onClose={onClose}
      isBusy={isSubmitting}
      initialFocusRef={cancelOrKeepButtonRef}
    >
      {request ? (
        <div className="space-y-4 text-start">
          {errorMessage ? (
            <div
              role="alert"
              className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-900"
            >
              {errorMessage}
            </div>
          ) : null}

          {request.kind === "cancel" ? (
            <p className="text-sm text-slate-700">
              {messages.reception.cancelDialog.warning}
            </p>
          ) : (
            <p className="text-sm text-slate-700">
              {getCorrectionDescription(request.fromStatus, request.toStatus)}
            </p>
          )}

          <dl className="grid gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-xs font-medium text-slate-500">
                {request.kind === "cancel"
                  ? messages.reception.cancelDialog.timeLabel
                  : messages.reception.correctionDialog.timeLabel}
              </dt>
              <dd className="mt-0.5 font-medium text-slate-900">
                <span dir="ltr">{request.time}</span>
              </dd>
            </div>
            <div>
              <dt className="text-xs font-medium text-slate-500">
                {request.kind === "cancel"
                  ? messages.reception.cancelDialog.doctorLabel
                  : messages.reception.correctionDialog.doctorLabel}
              </dt>
              <dd className="mt-0.5 font-medium text-slate-900">
                <bdi dir="auto">{request.doctorLabel}</bdi>
              </dd>
            </div>
          </dl>

          <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
            <button
              ref={cancelOrKeepButtonRef}
              type="button"
              disabled={isSubmitting}
              onClick={onClose}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {request.kind === "cancel"
                ? messages.reception.cancelDialog.keepButton
                : messages.app.cancel}
            </button>
            <button
              type="button"
              disabled={isSubmitting}
              onClick={onConfirm}
              className={
                request.kind === "cancel"
                  ? "rounded-lg bg-rose-700 px-4 py-2 text-sm font-medium text-white hover:bg-rose-800 disabled:cursor-not-allowed disabled:opacity-60"
                  : "rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
              }
            >
              {request.kind === "cancel"
                ? isSubmitting
                  ? messages.reception.cancelDialog.submittingButton
                  : messages.reception.cancelDialog.confirmButton
                : isSubmitting
                  ? messages.reception.correctionDialog.submittingButton
                  : messages.reception.correctionDialog.confirmButton}
            </button>
          </div>
        </div>
      ) : null}
    </ModalDialog>
  );
}

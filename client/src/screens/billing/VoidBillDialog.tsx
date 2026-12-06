import { useId, type KeyboardEvent, type RefObject } from "react";
import type { PatientSource, PaymentMethod } from "../../api/types";
import { ModalDialog } from "../../components/ModalDialog";
import { messages } from "../../i18n/messages";
import { formatEgp } from "../../utils/billingFormat";
import {
  MAX_VOID_REASON_CODE_POINTS,
  checkVoidReason,
  shouldShowVoidReasonError,
} from "../../utils/voidReasonValidation";

/** Non-patient bill details shown in the void dialog. Never holds patient data. */
export interface VoidBillTarget {
  id: number;
  reference: string;
  amount: number;
  doctorName: string;
  paymentMethod: PaymentMethod;
  patientSource: PatientSource;
}

export interface VoidBillDialogProps {
  target: VoidBillTarget | null;
  reason: string;
  reasonTouched: boolean;
  serverReasonError: string | null;
  formError: string | null;
  isAmbiguous: boolean;
  isSubmitting: boolean;
  reasonInputRef: RefObject<HTMLTextAreaElement | null>;
  returnFocusRef: RefObject<HTMLElement | null>;
  onReasonChange: (value: string) => void;
  onReasonBlur: () => void;
  onClose: () => void;
  onSubmit: () => void;
}

export function VoidBillDialog({
  target,
  reason,
  reasonTouched,
  serverReasonError,
  formError,
  isAmbiguous,
  isSubmitting,
  reasonInputRef,
  returnFocusRef,
  onReasonChange,
  onReasonBlur,
  onClose,
  onSubmit,
}: VoidBillDialogProps) {
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const reasonId = `${baseId}-reason`;
  const hintId = `${baseId}-hint`;
  const countId = `${baseId}-count`;
  const errorId = `${baseId}-error`;

  const t = messages.billing.voidDialog;
  const check = checkVoidReason(reason, messages.billing.voidReasonMessages);
  const clientError =
    !check.ok && shouldShowVoidReasonError(check, reasonTouched)
      ? check.message
      : null;
  const visibleReasonError = serverReasonError ?? clientError;
  const isOverMax = check.codePoints > MAX_VOID_REASON_CODE_POINTS;
  const canSubmit = check.ok && !isSubmitting;

  const describedBy = [hintId, countId, visibleReasonError ? errorId : null]
    .filter((id): id is string => id !== null)
    .join(" ");

  const handleReasonKeyDown = (
    event: KeyboardEvent<HTMLTextAreaElement>,
  ): void => {
    // The server rejects line breaks: Enter never inserts one and never submits.
    if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault();
    }
  };

  const handleClose = (): void => {
    if (isSubmitting) {
      return;
    }
    onClose();
  };

  const handleSubmit = (): void => {
    if (!canSubmit) {
      return;
    }
    onSubmit();
  };

  return (
    <ModalDialog
      isOpen={target !== null}
      title={t.title}
      titleId={titleId}
      onClose={handleClose}
      isBusy={isSubmitting}
      initialFocusRef={reasonInputRef}
      returnFocusRef={returnFocusRef}
    >
      {target !== null ? (
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            handleSubmit();
          }}
          className="space-y-4 text-start"
        >
          <dl
            aria-label={t.detailsCaption}
            data-testid="void-bill-details"
            className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm"
          >
            <dt className="text-slate-500">{t.referenceLabel}</dt>
            <dd dir="ltr" className="text-start font-mono text-xs font-semibold text-slate-900">
              {target.reference}
            </dd>
            <dt className="text-slate-500">{t.amountLabel}</dt>
            <dd dir="ltr" className="text-start font-semibold tabular-nums text-slate-900">
              {formatEgp(target.amount)}
            </dd>
            <dt className="text-slate-500">{t.doctorLabel}</dt>
            <dd className="text-slate-900">
              <bdi dir="auto">{target.doctorName}</bdi>
            </dd>
            <dt className="text-slate-500">{t.paymentMethodLabel}</dt>
            <dd className="text-slate-900">
              {messages.billing.paymentMethods[target.paymentMethod]}
            </dd>
            <dt className="text-slate-500">{t.sourceLabel}</dt>
            <dd className="text-slate-900">
              {messages.billing.patientSources[target.patientSource]}
            </dd>
          </dl>

          <p className="text-sm font-medium text-rose-900">{t.irreversibleNote}</p>

          <div className="space-y-1.5">
            <label htmlFor={reasonId} className="block text-sm font-medium text-slate-900">
              {t.reasonLabel}
            </label>
            <textarea
              id={reasonId}
              ref={reasonInputRef}
              dir="auto"
              rows={3}
              value={reason}
              readOnly={isSubmitting}
              autoComplete="off"
              spellCheck
              aria-invalid={visibleReasonError !== null}
              aria-describedby={describedBy}
              onChange={(event) => onReasonChange(event.target.value)}
              onBlur={onReasonBlur}
              onKeyDown={handleReasonKeyDown}
              className={`block w-full resize-y rounded-lg border px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 ${
                visibleReasonError !== null
                  ? "border-rose-400 focus:ring-rose-500"
                  : "border-slate-300 focus:ring-slate-500"
              }`}
            />
            <div className="flex flex-wrap items-start justify-between gap-2">
              <p id={hintId} className="text-xs text-slate-600">
                {t.reasonHint}
              </p>
              <p
                id={countId}
                data-testid="void-reason-count"
                dir="ltr"
                className={`shrink-0 text-xs tabular-nums ${
                  isOverMax ? "font-semibold text-rose-700" : "text-slate-500"
                }`}
              >
                {t.characterCount(check.codePoints, MAX_VOID_REASON_CODE_POINTS)}
              </p>
            </div>
            {visibleReasonError !== null ? (
              <p id={errorId} className="text-xs font-medium text-rose-700">
                {visibleReasonError}
              </p>
            ) : null}
          </div>

          {formError !== null ? (
            <div
              role="alert"
              className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-900"
            >
              {formError}
            </div>
          ) : null}

          {isAmbiguous ? (
            <div
              role="alert"
              data-testid="void-ambiguous"
              className="space-y-1 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-950"
            >
              <p className="font-semibold">{t.ambiguousTitle}</p>
              <p>{t.ambiguousNote}</p>
            </div>
          ) : null}

          <div className="flex flex-wrap justify-end gap-2 border-t border-slate-100 pt-4">
            <button
              type="button"
              disabled={isSubmitting}
              onClick={handleClose}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {t.backButton}
            </button>
            <button
              type="submit"
              disabled={!canSubmit}
              className="rounded-lg bg-rose-700 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isSubmitting
                ? t.submittingButton
                : isAmbiguous
                  ? t.retryButton
                  : t.confirmButton}
            </button>
          </div>
        </form>
      ) : null}
    </ModalDialog>
  );
}

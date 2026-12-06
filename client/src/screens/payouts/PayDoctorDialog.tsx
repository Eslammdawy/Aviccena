import { useEffect, useId, useRef, type FormEvent, type RefObject } from "react";
import type { PayoutMethod } from "../../api/types";
import { ModalDialog } from "../../components/ModalDialog";
import { messages } from "../../i18n/messages";
import { formatEgp } from "../../utils/billingFormat";
import type { PayoutDraftValidationResult } from "../../utils/payoutValidation";

export type PayDialogStep =
  | "form"
  | "confirm"
  | "ambiguous_locked"
  | "confirm_discard"
  | "checking_balance";

const PAYOUT_METHOD_ORDER: readonly PayoutMethod[] = ["cash", "bank_transfer"];

export interface PayDoctorDialogProps {
  isOpen: boolean;
  doctorName: string;
  forDate: string;
  currentOutstanding: number;
  step: PayDialogStep;
  amountInput: string;
  method: PayoutMethod | null;
  amountTouched: boolean;
  methodTouched: boolean;
  serverAmountError: string | null;
  serverMethodError: string | null;
  formError: string | null;
  resetNotice: string | null;
  showMatchingLockedHint: boolean;
  showMatchingResetHint: boolean;
  checkReloadError: string | null;
  isSubmitting: boolean;
  validation: PayoutDraftValidationResult;
  amountInputRef: RefObject<HTMLInputElement | null>;
  returnFocusRef: RefObject<HTMLElement | null>;
  onAmountChange: (value: string) => void;
  onAmountBlur: () => void;
  onMethodChange: (method: PayoutMethod) => void;
  onMethodBlur: () => void;
  onContinueToConfirm: () => void;
  onBackToForm: () => void;
  onConfirmRecord: () => void;
  onRetryLocked: () => void;
  onRequestDiscard: () => void;
  onKeepLocked: () => void;
  onConfirmDiscard: () => void;
  onRetryBalanceCheck: () => void;
  onClose: () => void;
}

export function PayDoctorDialog({
  isOpen,
  doctorName,
  forDate,
  currentOutstanding,
  step,
  amountInput,
  method,
  amountTouched,
  methodTouched,
  serverAmountError,
  serverMethodError,
  formError,
  resetNotice,
  showMatchingLockedHint,
  showMatchingResetHint,
  checkReloadError,
  isSubmitting,
  validation,
  amountInputRef,
  returnFocusRef,
  onAmountChange,
  onAmountBlur,
  onMethodChange,
  onMethodBlur,
  onContinueToConfirm,
  onBackToForm,
  onConfirmRecord,
  onRetryLocked,
  onRequestDiscard,
  onKeepLocked,
  onConfirmDiscard,
  onRetryBalanceCheck,
  onClose,
}: PayDoctorDialogProps) {
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const amountId = `${baseId}-amount`;
  const amountErrorId = `${baseId}-amount-error`;
  const methodErrorId = `${baseId}-method-error`;
  const missingId = `${baseId}-missing`;

  const confirmBackButtonRef = useRef<HTMLButtonElement | null>(null);
  const retryButtonRef = useRef<HTMLButtonElement | null>(null);
  const keepLockedButtonRef = useRef<HTMLButtonElement | null>(null);
  const retryReloadButtonRef = useRef<HTMLButtonElement | null>(null);
  const checkingStatusRef = useRef<HTMLDivElement | null>(null);
  const prevStepRef = useRef<PayDialogStep>(step);

  const t = messages.payouts.payDialog;

  const isLockedOrChecking =
    step === "ambiguous_locked" ||
    step === "confirm_discard" ||
    step === "checking_balance";

  // Keep modal close locked during any active request or ambiguous/checking state.
  const modalIsBusy = isSubmitting || isLockedOrChecking;

  useEffect(() => {
    if (!isOpen) {
      prevStepRef.current = step;
      return;
    }

    const prevStep = prevStepRef.current;
    prevStepRef.current = step;

    if (prevStep === step) {
      return;
    }

    if (step === "confirm") {
      confirmBackButtonRef.current?.focus();
    } else if (step === "ambiguous_locked") {
      retryButtonRef.current?.focus();
    } else if (step === "confirm_discard") {
      keepLockedButtonRef.current?.focus();
    } else if (step === "checking_balance") {
      if (checkReloadError !== null) {
        retryReloadButtonRef.current?.focus();
      } else {
        checkingStatusRef.current?.focus();
      }
    } else if (step === "form") {
      amountInputRef.current?.focus();
    }
  }, [amountInputRef, checkReloadError, isOpen, step]);

  useEffect(() => {
    if (isOpen && step === "checking_balance" && checkReloadError !== null) {
      retryReloadButtonRef.current?.focus();
    }
  }, [checkReloadError, isOpen, step]);

  const showClientAmountError =
    validation.amountError !== null &&
    (amountTouched || amountInput.trim().length > 0);
  const visibleAmountError =
    serverAmountError ?? (showClientAmountError ? validation.amountError : null);

  const visibleMethodError =
    serverMethodError ?? (methodTouched ? validation.methodError : null);

  const handleModalClose = (): void => {
    if (modalIsBusy) {
      return;
    }
    if (step === "confirm") {
      onBackToForm();
      return;
    }
    onClose();
  };

  const handleFormSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (step !== "form" || isSubmitting || !validation.isValid) {
      return;
    }
    onContinueToConfirm();
  };

  const dialogTitle =
    step === "confirm"
      ? t.confirmTitle
      : step === "confirm_discard"
        ? t.discardTitle
        : t.title;

  const fieldsDisabled =
    isSubmitting ||
    step === "ambiguous_locked" ||
    step === "confirm_discard" ||
    step === "checking_balance";

  return (
    <ModalDialog
      isOpen={isOpen}
      title={dialogTitle}
      titleId={titleId}
      onClose={handleModalClose}
      isBusy={modalIsBusy}
      initialFocusRef={amountInputRef}
      returnFocusRef={returnFocusRef}
    >
      {step === "confirm" && validation.parsedAmount !== null && method !== null ? (
        <div className="space-y-4 text-start">
          <dl
            aria-label={t.detailsCaption}
            data-testid="pay-confirm-details"
            className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm"
          >
            <dt className="text-slate-500">{t.doctorLabel}</dt>
            <dd className="font-medium text-slate-900">
              <bdi dir="auto">{doctorName}</bdi>
            </dd>
            <dt className="text-slate-500">{t.dateLabel}</dt>
            <dd dir="ltr" className="text-start font-medium tabular-nums text-slate-900">
              {forDate}
            </dd>
            <dt className="text-slate-500">{t.amountLabel}</dt>
            <dd dir="ltr" className="text-start font-semibold tabular-nums text-slate-900">
              {formatEgp(validation.parsedAmount)}
            </dd>
            <dt className="text-slate-500">{t.methodLegend}</dt>
            <dd className="font-medium text-slate-900">
              {messages.payouts.list.methods[method]}
            </dd>
          </dl>

          <div className="flex flex-wrap justify-end gap-2 border-t border-slate-100 pt-4">
            <button
              ref={confirmBackButtonRef}
              type="button"
              disabled={isSubmitting}
              onClick={onBackToForm}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {t.backButton}
            </button>
            <button
              type="button"
              disabled={isSubmitting}
              onClick={onConfirmRecord}
              className="rounded-lg bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isSubmitting ? t.submittingButton : t.confirmButton}
            </button>
          </div>
        </div>
      ) : step === "confirm_discard" ? (
        <div className="space-y-4 text-start">
          <p className="text-sm text-slate-700">{t.ambiguous.discardMessage}</p>
          <div className="flex flex-wrap justify-end gap-2 border-t border-slate-100 pt-4">
            <button
              ref={keepLockedButtonRef}
              type="button"
              onClick={onKeepLocked}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50"
            >
              {t.keepLockedButton}
            </button>
            <button
              type="button"
              onClick={onConfirmDiscard}
              className="rounded-lg bg-rose-700 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-800"
            >
              {t.discardButton}
            </button>
          </div>
        </div>
      ) : (
        <form noValidate onSubmit={handleFormSubmit} className="space-y-4 text-start">
          <dl
            aria-label={t.detailsCaption}
            data-testid="pay-doctor-details"
            className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm"
          >
            <dt className="text-slate-500">{t.doctorLabel}</dt>
            <dd className="font-medium text-slate-900">
              <bdi dir="auto">{doctorName}</bdi>
            </dd>
            <dt className="text-slate-500">{t.dateLabel}</dt>
            <dd dir="ltr" className="text-start tabular-nums text-slate-900">
              {forDate}
            </dd>
            <dt className="text-slate-500">{t.outstandingLabel}</dt>
            <dd dir="ltr" className="text-start font-semibold tabular-nums text-slate-900">
              {formatEgp(currentOutstanding)}
            </dd>
          </dl>

          {resetNotice !== null && step === "form" ? (
            <div
              role="alert"
              data-testid="payout-reset-notice"
              className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-900"
            >
              {resetNotice}
            </div>
          ) : null}

          {showMatchingResetHint && step === "form" ? (
            <div
              role="status"
              data-testid="payout-matching-reset-hint"
              className="rounded-lg border border-teal-200 bg-teal-50 px-3 py-2 text-xs font-medium text-teal-950"
            >
              {t.ambiguous.matchingResetHint}
            </div>
          ) : null}

          {formError !== null && step === "form" ? (
            <div
              role="alert"
              data-testid="payout-form-error"
              className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-900"
            >
              {formError}
            </div>
          ) : null}

          {step === "checking_balance" ? (
            <div
              ref={checkingStatusRef}
              tabIndex={-1}
              data-testid="payout-checking-balance"
              className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-800 focus:outline-none"
            >
              {checkReloadError !== null ? (
                <div role="alert" className="space-y-2 text-rose-900">
                  <p className="font-semibold">{t.reloadFailedTitle}</p>
                  <p className="text-xs">{checkReloadError}</p>
                  <button
                    ref={retryReloadButtonRef}
                    type="button"
                    onClick={onRetryBalanceCheck}
                    className="rounded-lg bg-teal-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-teal-800"
                  >
                    {t.retryReloadButton}
                  </button>
                </div>
              ) : (
                <p role="status" aria-live="polite" className="font-medium">
                  {t.checkingLatestBalance}
                </p>
              )}
            </div>
          ) : null}

          {step === "ambiguous_locked" ? (
            <div
              role="alert"
              data-testid="payout-locked-banner"
              className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3.5 text-sm text-amber-950"
            >
              <p className="font-semibold">{t.ambiguous.title}</p>
              <p className="text-xs text-amber-900">{t.ambiguous.guidance}</p>
              {showMatchingLockedHint ? (
                <p
                  data-testid="payout-matching-locked-hint"
                  className="rounded border border-teal-200 bg-teal-50 px-2.5 py-1.5 text-xs font-medium text-teal-950"
                >
                  {t.ambiguous.matchingLockedHint}
                </p>
              ) : null}
            </div>
          ) : null}

          <div>
            <label
              htmlFor={amountId}
              className="block text-sm font-medium text-slate-800"
            >
              {t.amountLabel}
            </label>
            <input
              ref={amountInputRef}
              id={amountId}
              type="text"
              inputMode="numeric"
              dir="ltr"
              value={amountInput}
              disabled={fieldsDisabled}
              placeholder={t.amountPlaceholder}
              aria-invalid={visibleAmountError !== null ? "true" : undefined}
              aria-describedby={
                visibleAmountError !== null ? amountErrorId : undefined
              }
              onChange={(event) => onAmountChange(event.target.value)}
              onBlur={onAmountBlur}
              className={`mt-1 block w-full rounded-lg border bg-white px-3 py-2 text-sm text-slate-900 shadow-xs focus:outline-none focus:ring-2 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500 ${
                visibleAmountError !== null
                  ? "border-rose-400 focus:border-rose-500 focus:ring-rose-500/20"
                  : "border-slate-300 focus:border-teal-600 focus:ring-teal-600/20"
              }`}
            />
            {visibleAmountError !== null ? (
              <p
                id={amountErrorId}
                role="alert"
                className="mt-1 text-xs font-medium text-rose-700"
              >
                {visibleAmountError}
              </p>
            ) : null}
          </div>

          <fieldset disabled={fieldsDisabled}>
            <legend className="text-sm font-medium text-slate-800">
              {t.methodLegend}
            </legend>
            <div className="mt-1.5 grid grid-cols-2 gap-2">
              {PAYOUT_METHOD_ORDER.map((option) => (
                <label
                  key={option}
                  className="flex cursor-pointer items-center gap-2 rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50"
                >
                  <input
                    type="radio"
                    name={`${baseId}-method`}
                    value={option}
                    checked={method === option}
                    onChange={() => onMethodChange(option)}
                    onBlur={onMethodBlur}
                    className="h-4 w-4 border-slate-300 text-teal-700 focus:ring-2 focus:ring-teal-600"
                  />
                  <span>{messages.payouts.list.methods[option]}</span>
                </label>
              ))}
            </div>
            {visibleMethodError !== null ? (
              <p
                id={methodErrorId}
                role="alert"
                className="mt-1 text-xs font-medium text-rose-700"
              >
                {visibleMethodError}
              </p>
            ) : null}
          </fieldset>

          {step === "form" ? (
            <div className="space-y-2 border-t border-slate-100 pt-4">
              {!validation.isValid && validation.missingSteps.length > 0 ? (
                <p id={missingId} className="text-xs text-slate-600">
                  {t.missingPrefix} {validation.missingSteps.join(", ")}
                </p>
              ) : null}
              <div className="flex flex-wrap justify-end gap-2">
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={onClose}
                  className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {t.cancelButton}
                </button>
                <button
                  type="submit"
                  disabled={!validation.isValid || isSubmitting}
                  aria-describedby={!validation.isValid ? missingId : undefined}
                  className="rounded-lg bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {t.payButton}
                </button>
              </div>
            </div>
          ) : step === "ambiguous_locked" ? (
            <div className="flex flex-wrap justify-end gap-2 border-t border-slate-100 pt-4">
              <button
                ref={retryButtonRef}
                type="button"
                disabled={isSubmitting}
                onClick={onRetryLocked}
                className="rounded-lg bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isSubmitting ? t.submittingButton : t.retryButton}
              </button>
              <button
                type="button"
                disabled={isSubmitting}
                onClick={onRequestDiscard}
                className="rounded-lg border border-amber-400 bg-white px-4 py-2 text-sm font-medium text-amber-950 hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {t.discardButton}
              </button>
            </div>
          ) : null}
        </form>
      )}
    </ModalDialog>
  );
}

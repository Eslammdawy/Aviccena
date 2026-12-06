import { useRef } from "react";
import type { PatientSource, PaymentMethod } from "../../api/types";
import { ModalDialog } from "../../components/ModalDialog";
import { messages } from "../../i18n/messages";
import {
  formatBasisPointsPercent,
  formatEgp,
} from "../../utils/billingFormat";
import { calculateClientSplitPreview } from "../../utils/billingSplit";
import type { NewBillPendingDialog } from "./types";

export interface ConfirmSaveSummary {
  doctorName: string;
  bookingReference: string | null;
  bookingTime: string | null;
  amount: number;
  patientSource: PatientSource;
  paymentMethod: PaymentMethod;
  clinicRateBp: number;
  platformRateBp: number;
}

export interface NewBillDialogsProps {
  pendingDialog: NewBillPendingDialog;
  confirmSummary: ConfirmSaveSummary | null;
  duplicateExistingCount: number | null;
  isSubmitting: boolean;
  onCloseDialog: () => void;
  onConfirmSave: () => void;
  onConfirmDuplicate: () => void;
  onConfirmClear: () => void;
  onConfirmDiscard: () => void;
}

export function NewBillDialogs({
  pendingDialog,
  confirmSummary,
  duplicateExistingCount,
  isSubmitting,
  onCloseDialog,
  onConfirmSave,
  onConfirmDuplicate,
  onConfirmClear,
  onConfirmDiscard,
}: NewBillDialogsProps) {
  const backButtonRef = useRef<HTMLButtonElement | null>(null);
  const cancelDuplicateRef = useRef<HTMLButtonElement | null>(null);
  const keepEditingRef = useRef<HTMLButtonElement | null>(null);
  const keepLockedRef = useRef<HTMLButtonElement | null>(null);

  const preview =
    confirmSummary !== null
      ? calculateClientSplitPreview({
          amount: confirmSummary.amount,
          patientSource: confirmSummary.patientSource,
          clinicRateBp: confirmSummary.clinicRateBp,
          platformRateBp: confirmSummary.platformRateBp,
        })
      : { valid: false as const };

  return (
    <>
      <ModalDialog
        isOpen={pendingDialog === "confirm_save" && confirmSummary !== null}
        title={messages.billing.newBill.confirmDialog.title}
        titleId="new-bill-confirm-save-title"
        onClose={onCloseDialog}
        isBusy={isSubmitting}
        initialFocusRef={backButtonRef}
      >
        {confirmSummary ? (
          <div className="space-y-4">
            <dl className="grid grid-cols-1 gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-xs text-slate-500">
                  {messages.billing.newBill.confirmDialog.doctorLabel}
                </dt>
                <dd className="font-medium text-slate-900">
                  <bdi dir="auto">{confirmSummary.doctorName}</bdi>
                </dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">
                  {messages.billing.newBill.confirmDialog.bookingLabel}
                </dt>
                <dd className="font-medium text-slate-900">
                  {confirmSummary.bookingReference !== null ? (
                    <span>
                      {messages.billing.newBill.confirmDialog.linkedBookingPrefix}
                      :{" "}
                      <span dir="ltr" className="font-mono">
                        {confirmSummary.bookingReference}
                      </span>
                      {confirmSummary.bookingTime ? (
                        <span dir="ltr"> ({confirmSummary.bookingTime})</span>
                      ) : null}
                    </span>
                  ) : (
                    messages.billing.newBill.confirmDialog.walkInValue
                  )}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">
                  {messages.billing.newBill.confirmDialog.amountLabel}
                </dt>
                <dd dir="ltr" className="font-semibold tabular-nums text-slate-900">
                  {formatEgp(confirmSummary.amount)}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">
                  {messages.billing.newBill.confirmDialog.paymentMethodLabel}
                </dt>
                <dd className="font-medium text-slate-900">
                  {messages.billing.paymentMethods[confirmSummary.paymentMethod]}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">
                  {messages.billing.newBill.confirmDialog.patientSourceLabel}
                </dt>
                <dd className="font-medium text-slate-900">
                  {messages.billing.patientSources[confirmSummary.patientSource]}
                </dd>
              </div>
              {preview.valid ? (
                <>
                  <div>
                    <dt className="text-xs text-slate-500">
                      {messages.billing.newBill.confirmDialog.clinicShareLabel}
                    </dt>
                    <dd dir="ltr" className="font-semibold tabular-nums text-slate-900">
                      {formatEgp(preview.clinicAmount)} (
                      {formatBasisPointsPercent(preview.clinicRateBp)})
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-slate-500">
                      {messages.billing.newBill.confirmDialog.vezeetaShareLabel}
                    </dt>
                    <dd dir="ltr" className="font-semibold tabular-nums text-slate-900">
                      {formatEgp(preview.platformAmount)} (
                      {formatBasisPointsPercent(preview.platformRateBp)})
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-slate-500">
                      {messages.billing.newBill.confirmDialog.doctorShareLabel}
                    </dt>
                    <dd dir="ltr" className="font-semibold tabular-nums text-slate-900">
                      {formatEgp(preview.doctorAmount)} (
                      {formatBasisPointsPercent(preview.doctorRateBp)})
                    </dd>
                  </div>
                </>
              ) : null}
            </dl>

            <div className="flex flex-wrap justify-end gap-2">
              <button
                ref={backButtonRef}
                type="button"
                disabled={isSubmitting}
                onClick={onCloseDialog}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {messages.billing.newBill.confirmDialog.backButton}
              </button>
              <button
                type="button"
                disabled={isSubmitting}
                onClick={onConfirmSave}
                className="rounded-lg bg-teal-700 px-4 py-2 text-sm font-medium text-white hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {isSubmitting
                  ? messages.billing.newBill.confirmDialog.submittingButton
                  : messages.billing.newBill.confirmDialog.confirmButton}
              </button>
            </div>
          </div>
        ) : null}
      </ModalDialog>

      <ModalDialog
        isOpen={pendingDialog === "confirm_duplicate"}
        title={messages.billing.newBill.duplicateDialog.title}
        titleId="new-bill-confirm-duplicate-title"
        onClose={onCloseDialog}
        isBusy={isSubmitting}
        initialFocusRef={cancelDuplicateRef}
      >
        <div className="space-y-4">
          <p className="text-sm text-slate-700">
            {duplicateExistingCount !== null
              ? messages.billing.newBill.duplicateDialog.messageWithCount(
                  duplicateExistingCount,
                )
              : messages.billing.newBill.duplicateDialog.messageFallback}
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <button
              ref={cancelDuplicateRef}
              type="button"
              disabled={isSubmitting}
              onClick={onCloseDialog}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {messages.billing.newBill.duplicateDialog.cancelButton}
            </button>
            <button
              type="button"
              disabled={isSubmitting}
              onClick={onConfirmDuplicate}
              className="rounded-lg bg-amber-600 px-4 py-2 text-sm font-medium text-white hover:bg-amber-700 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isSubmitting
                ? messages.billing.newBill.duplicateDialog.submittingButton
                : messages.billing.newBill.duplicateDialog.confirmButton}
            </button>
          </div>
        </div>
      </ModalDialog>

      <ModalDialog
        isOpen={pendingDialog === "confirm_clear"}
        title={messages.billing.newBill.clearDialog.title}
        titleId="new-bill-confirm-clear-title"
        onClose={onCloseDialog}
        initialFocusRef={keepEditingRef}
      >
        <div className="space-y-4">
          <p className="text-sm text-slate-700">
            {messages.billing.newBill.clearDialog.message}
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <button
              ref={keepEditingRef}
              type="button"
              onClick={onCloseDialog}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              {messages.billing.newBill.clearDialog.keepButton}
            </button>
            <button
              type="button"
              onClick={onConfirmClear}
              className="rounded-lg bg-rose-700 px-4 py-2 text-sm font-medium text-white hover:bg-rose-800"
            >
              {messages.billing.newBill.clearDialog.confirmButton}
            </button>
          </div>
        </div>
      </ModalDialog>

      <ModalDialog
        isOpen={pendingDialog === "confirm_discard"}
        title={messages.billing.newBill.discardDialog.title}
        titleId="new-bill-confirm-discard-title"
        onClose={onCloseDialog}
        initialFocusRef={keepLockedRef}
      >
        <div className="space-y-4">
          <p className="text-sm text-slate-700">
            {messages.billing.newBill.discardDialog.message}
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <button
              ref={keepLockedRef}
              type="button"
              onClick={onCloseDialog}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              {messages.billing.newBill.discardDialog.keepButton}
            </button>
            <button
              type="button"
              onClick={onConfirmDiscard}
              className="rounded-lg bg-rose-700 px-4 py-2 text-sm font-medium text-white hover:bg-rose-800"
            >
              {messages.billing.newBill.discardDialog.confirmButton}
            </button>
          </div>
        </div>
      </ModalDialog>
    </>
  );
}

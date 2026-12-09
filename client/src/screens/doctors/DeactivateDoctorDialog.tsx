import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { ApiError } from "../../api/client";
import { updateDoctorRequest } from "../../api/doctors";
import { getPayoutBalancesReport } from "../../api/reports";
import type { Doctor } from "../../api/types";
import { ModalDialog } from "../../components/ModalDialog";
import { mapApiErrorToMessage, messages } from "../../i18n/messages";
import { formatEgp } from "../../utils/billingFormat";
import { addDaysToIsoDate, getCairoTodayDate } from "../../utils/cairoDate";
import { useWorkspaceData } from "../../workspace/WorkspaceDataContext";

type BalanceCheckState =
  | { readonly status: "idle" }
  | { readonly status: "loading" }
  | {
      readonly status: "loaded";
      readonly outstandingAmount: number;
      readonly overpaidAmount: number;
    }
  | { readonly status: "error" };

export interface DeactivateDoctorDialogProps {
  doctor: Doctor | null;
  onClose: () => void;
  onDoctorDeactivated: (doctor: Doctor) => void;
  onManagerOnly: () => Promise<void>;
  onCheckManagerOnly: () => Promise<boolean>;
  onDoctorNotFound: () => void;
  returnFocusRef?: RefObject<HTMLElement | null>;
}

export function DeactivateDoctorDialog({
  doctor,
  onClose,
  onDoctorDeactivated,
  onManagerOnly,
  onCheckManagerOnly,
  onDoctorNotFound,
  returnFocusRef,
}: DeactivateDoctorDialogProps) {
  const { branchId, runScopedRequest } = useWorkspaceData();

  const [balanceState, setBalanceState] = useState<BalanceCheckState>({
    status: "idle",
  });
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [upcomingBookingsError, setUpcomingBookingsError] = useState<
    string | null
  >(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [balanceCheckNonce, setBalanceCheckNonce] = useState(0);
  const [pendingFocusAlert, setPendingFocusAlert] = useState(false);

  const isSubmittingRef = useRef(false);
  const balanceSeqRef = useRef(0);
  const activeBalanceControllerRef = useRef<AbortController | null>(null);
  const activeSubmitControllerRef = useRef<AbortController | null>(null);
  const upcomingAlertRef = useRef<HTMLDivElement | null>(null);
  const cancelButtonRef = useRef<HTMLButtonElement | null>(null);

  const isOpen = doctor !== null;
  const doctorId = doctor?.id ?? null;

  useEffect(() => {
    if (doctorId === null) {
      activeBalanceControllerRef.current?.abort();
      activeBalanceControllerRef.current = null;
      activeSubmitControllerRef.current?.abort();
      activeSubmitControllerRef.current = null;
      balanceSeqRef.current += 1;
      isSubmittingRef.current = false;
      setIsSubmitting(false);
      setUpcomingBookingsError(null);
      setFormError(null);
      setPendingFocusAlert(false);
      setBalanceState({ status: "idle" });
      return;
    }

    setUpcomingBookingsError(null);
    setFormError(null);
    setPendingFocusAlert(false);
    isSubmittingRef.current = false;
    setIsSubmitting(false);
  }, [doctorId]);

  useEffect(() => {
    if (doctorId === null) {
      return;
    }

    activeBalanceControllerRef.current?.abort();
    const controller = new AbortController();
    activeBalanceControllerRef.current = controller;

    const seq = balanceSeqRef.current + 1;
    balanceSeqRef.current = seq;
    setBalanceState({ status: "loading" });

    const toDate = getCairoTodayDate();
    const fromDate = addDaysToIsoDate(toDate, -365);

    void (async () => {
      try {
        const result = await runScopedRequest(async (branchSignal) => {
          const onBranchAbort = (): void => {
            controller.abort();
          };
          if (branchSignal.aborted) {
            controller.abort();
          } else {
            branchSignal.addEventListener("abort", onBranchAbort, {
              once: true,
            });
          }

          try {
            return await getPayoutBalancesReport(
              {
                scope: "branch",
                branchId,
                fromDate,
                toDate,
              },
              controller.signal,
            );
          } finally {
            branchSignal.removeEventListener("abort", onBranchAbort);
          }
        });

        if (activeBalanceControllerRef.current === controller) {
          activeBalanceControllerRef.current = null;
        }

        if (
          !result.ok ||
          controller.signal.aborted ||
          seq !== balanceSeqRef.current
        ) {
          return;
        }

        const matchedRow = result.data.byDoctor.find(
          (row) => row.doctorId === doctorId && row.branchId === branchId,
        );
        setBalanceState({
          status: "loaded",
          outstandingAmount: matchedRow?.outstandingAmount ?? 0,
          overpaidAmount: matchedRow?.overpaidAmount ?? 0,
        });
      } catch (err) {
        if (activeBalanceControllerRef.current === controller) {
          activeBalanceControllerRef.current = null;
        }

        if (
          controller.signal.aborted ||
          seq !== balanceSeqRef.current ||
          (err instanceof ApiError && (err.isAborted || err.status === 401))
        ) {
          return;
        }

        if (
          err instanceof ApiError &&
          err.status === 403 &&
          err.code === "MANAGER_ONLY"
        ) {
          const demoted = await onCheckManagerOnly();
          if (demoted || controller.signal.aborted || seq !== balanceSeqRef.current) {
            return;
          }
        }

        setBalanceState({ status: "error" });
      }
    })();

    return () => {
      controller.abort();
      if (activeBalanceControllerRef.current === controller) {
        activeBalanceControllerRef.current = null;
      }
    };
  }, [
    balanceCheckNonce,
    branchId,
    doctorId,
    onCheckManagerOnly,
    runScopedRequest,
  ]);

  useEffect(() => {
    return () => {
      activeBalanceControllerRef.current?.abort();
      activeBalanceControllerRef.current = null;
      activeSubmitControllerRef.current?.abort();
      activeSubmitControllerRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!isOpen || !pendingFocusAlert || !upcomingBookingsError) {
      return;
    }
    setPendingFocusAlert(false);
    upcomingAlertRef.current?.focus();
  }, [isOpen, pendingFocusAlert, upcomingBookingsError]);

  const handleClose = useCallback((): void => {
    if (isSubmittingRef.current) {
      return;
    }
    activeBalanceControllerRef.current?.abort();
    activeBalanceControllerRef.current = null;
    onClose();
  }, [onClose]);

  const handleConfirm = async (): Promise<void> => {
    if (
      !doctor ||
      isSubmittingRef.current ||
      balanceState.status === "loading" ||
      upcomingBookingsError !== null
    ) {
      return;
    }

    isSubmittingRef.current = true;
    setIsSubmitting(true);
    setFormError(null);

    const controller = new AbortController();
    activeSubmitControllerRef.current = controller;

    try {
      const result = await runScopedRequest(async (branchSignal) => {
        const onBranchAbort = (): void => {
          controller.abort();
        };
        if (branchSignal.aborted) {
          controller.abort();
        } else {
          branchSignal.addEventListener("abort", onBranchAbort, { once: true });
        }

        try {
          return await updateDoctorRequest(
            doctor.id,
            {
              branchId,
              active: false,
            },
            controller.signal,
          );
        } finally {
          branchSignal.removeEventListener("abort", onBranchAbort);
        }
      });

      if (activeSubmitControllerRef.current === controller) {
        activeSubmitControllerRef.current = null;
      }

      if (!result.ok || controller.signal.aborted) {
        isSubmittingRef.current = false;
        setIsSubmitting(false);
        return;
      }

      activeBalanceControllerRef.current?.abort();
      activeBalanceControllerRef.current = null;
      isSubmittingRef.current = false;
      setIsSubmitting(false);
      onDoctorDeactivated(result.data);
    } catch (err) {
      if (activeSubmitControllerRef.current === controller) {
        activeSubmitControllerRef.current = null;
      }

      isSubmittingRef.current = false;
      setIsSubmitting(false);

      if (
        controller.signal.aborted ||
        (err instanceof ApiError && (err.isAborted || err.status === 401))
      ) {
        return;
      }

      if (err instanceof ApiError) {
        if (err.status === 403 && err.code === "MANAGER_ONLY") {
          await onManagerOnly();
          return;
        }

        if (
          err.status === 404 &&
          (err.code === "NOT_FOUND" || err.code === "DOCTOR_NOT_FOUND")
        ) {
          onDoctorNotFound();
          return;
        }

        if (err.status === 409 && err.code === "DOCTOR_HAS_UPCOMING_BOOKINGS") {
          setUpcomingBookingsError(
            messages.doctors.deactivateDialog.upcomingBookingsError,
          );
          setPendingFocusAlert(true);
          return;
        }

        setFormError(mapApiErrorToMessage(err));
        return;
      }

      setFormError(messages.errors.UNKNOWN_ERROR);
    }
  };

  const confirmDisabled =
    isSubmitting ||
    balanceState.status === "loading" ||
    balanceState.status === "idle" ||
    upcomingBookingsError !== null;

  return (
    <ModalDialog
      isOpen={isOpen}
      title={
        <>
          {messages.doctors.deactivateDialog.titlePrefix}{" "}
          <span dir="auto">{doctor?.name ?? ""}</span>
        </>
      }
      titleId="deactivate-doctor-dialog-title"
      onClose={handleClose}
      isBusy={isSubmitting}
      initialFocusRef={cancelButtonRef}
      returnFocusRef={returnFocusRef}
    >
      <div className="space-y-4 text-start">
        <p className="text-sm text-slate-700">
          {messages.doctors.deactivateDialog.description}
        </p>

        {balanceState.status === "loading" || balanceState.status === "idle" ? (
          <div
            role="status"
            aria-live="polite"
            className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-700"
          >
            {messages.doctors.deactivateDialog.checkingBalance}
          </div>
        ) : balanceState.status === "error" ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-950"
          >
            <span>{messages.doctors.deactivateDialog.checkFailed}</span>
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => setBalanceCheckNonce((prev) => prev + 1)}
              className="shrink-0 rounded-md border border-amber-300 bg-white px-2.5 py-1 text-xs font-medium text-amber-950 hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {messages.app.retry}
            </button>
          </div>
        ) : balanceState.outstandingAmount > 0 ||
          balanceState.overpaidAmount > 0 ? (
          <div
            role="status"
            className="flex items-start gap-2.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2.5 text-sm text-amber-950"
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 20 20"
              fill="currentColor"
              className="mt-0.5 h-5 w-5 shrink-0 text-amber-700"
            >
              <path
                fillRule="evenodd"
                d="M8.485 2.495c.673-1.167 2.357-1.167 3.03 0l6.28 10.875c.673 1.167-.17 2.625-1.516 2.625H3.72c-1.347 0-2.189-1.458-1.515-2.625L8.485 2.495zM10 6a.75.75 0 01.75.75v3.5a.75.75 0 01-1.5 0v-3.5A.75.75 0 0110 6zm0 9a1 1 0 100-2 1 1 0 000 2z"
                clipRule="evenodd"
              />
            </svg>
            <div className="space-y-1.5">
              {balanceState.outstandingAmount > 0 ? (
                <p>
                  {messages.doctors.deactivateDialog.owedWarningBefore}
                  <span dir="ltr" className="font-semibold">
                    {formatEgp(balanceState.outstandingAmount)}
                  </span>
                  {messages.doctors.deactivateDialog.owedWarningAfter}
                </p>
              ) : null}
              {balanceState.overpaidAmount > 0 ? (
                <p>
                  {messages.doctors.deactivateDialog.overpaidWarningBefore}
                  <span dir="ltr" className="font-semibold">
                    {formatEgp(balanceState.overpaidAmount)}
                  </span>
                  {messages.doctors.deactivateDialog.overpaidWarningAfter}
                </p>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-700">
            {messages.doctors.deactivateDialog.noUnpaidBalance}
          </div>
        )}

        {upcomingBookingsError ? (
          <div
            ref={upcomingAlertRef}
            role="alert"
            tabIndex={-1}
            className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2.5 text-sm text-rose-900 focus:outline-none focus:ring-2 focus:ring-rose-500"
          >
            {upcomingBookingsError}
          </div>
        ) : null}

        {formError ? (
          <div
            role="alert"
            className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-900"
          >
            {formError}
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
          <button
            ref={cancelButtonRef}
            type="button"
            disabled={isSubmitting}
            onClick={handleClose}
            className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {messages.app.cancel}
          </button>
          <button
            type="button"
            disabled={confirmDisabled}
            onClick={() => void handleConfirm()}
            className="rounded-lg bg-rose-700 px-4 py-2 text-sm font-medium text-white hover:bg-rose-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isSubmitting
              ? messages.doctors.deactivateDialog.submitting
              : messages.doctors.deactivateDialog.confirm}
          </button>
        </div>
      </div>
    </ModalDialog>
  );
}

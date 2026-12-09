import {
  useEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { ApiError } from "../../api/client";
import { updateDoctorRequest } from "../../api/doctors";
import type { Doctor } from "../../api/types";
import { ModalDialog } from "../../components/ModalDialog";
import { mapApiErrorToMessage, messages } from "../../i18n/messages";
import { useWorkspaceData } from "../../workspace/WorkspaceDataContext";

export interface ReactivateDoctorDialogProps {
  doctor: Doctor | null;
  onClose: () => void;
  onDoctorReactivated: (doctor: Doctor) => void;
  onManagerOnly: () => Promise<void>;
  onDoctorNotFound: () => void;
  returnFocusRef?: RefObject<HTMLElement | null>;
}

export function ReactivateDoctorDialog({
  doctor,
  onClose,
  onDoctorReactivated,
  onManagerOnly,
  onDoctorNotFound,
  returnFocusRef,
}: ReactivateDoctorDialogProps) {
  const { branchId, runScopedRequest } = useWorkspaceData();

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [pendingFocusError, setPendingFocusError] = useState(false);

  const isSubmittingRef = useRef(false);
  const activeControllerRef = useRef<AbortController | null>(null);
  const errorAlertRef = useRef<HTMLDivElement | null>(null);
  const cancelButtonRef = useRef<HTMLButtonElement | null>(null);

  const isOpen = doctor !== null;

  useEffect(() => {
    if (doctor !== null) {
      setFormError(null);
      setPendingFocusError(false);
      setIsSubmitting(false);
      isSubmittingRef.current = false;
      return;
    }

    activeControllerRef.current?.abort();
    activeControllerRef.current = null;
    isSubmittingRef.current = false;
    setIsSubmitting(false);
  }, [doctor]);

  useEffect(() => {
    return () => {
      activeControllerRef.current?.abort();
      activeControllerRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!isOpen || !pendingFocusError || !formError) {
      return;
    }
    setPendingFocusError(false);
    errorAlertRef.current?.focus();
  }, [formError, isOpen, pendingFocusError]);

  const handleClose = (): void => {
    if (isSubmittingRef.current) {
      return;
    }
    onClose();
  };

  const handleConfirm = async (): Promise<void> => {
    if (!doctor || isSubmittingRef.current) {
      return;
    }

    isSubmittingRef.current = true;
    setIsSubmitting(true);
    setFormError(null);

    const controller = new AbortController();
    activeControllerRef.current = controller;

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
              active: true,
            },
            controller.signal,
          );
        } finally {
          branchSignal.removeEventListener("abort", onBranchAbort);
        }
      });

      if (activeControllerRef.current === controller) {
        activeControllerRef.current = null;
      }

      if (!result.ok || controller.signal.aborted) {
        isSubmittingRef.current = false;
        setIsSubmitting(false);
        return;
      }

      isSubmittingRef.current = false;
      setIsSubmitting(false);
      onDoctorReactivated(result.data);
    } catch (err) {
      if (activeControllerRef.current === controller) {
        activeControllerRef.current = null;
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

        setFormError(mapApiErrorToMessage(err));
        if (err.code === "DOCTOR_NAME_TAKEN") {
          setPendingFocusError(true);
        }
        return;
      }

      setFormError(messages.errors.UNKNOWN_ERROR);
    }
  };

  return (
    <ModalDialog
      isOpen={isOpen}
      title={
        <>
          {messages.doctors.reactivateDialog.titlePrefix}{" "}
          <span dir="auto">{doctor?.name ?? ""}</span>
        </>
      }
      titleId="reactivate-doctor-dialog-title"
      onClose={handleClose}
      isBusy={isSubmitting}
      initialFocusRef={cancelButtonRef}
      returnFocusRef={returnFocusRef}
    >
      <div className="space-y-4 text-start">
        <p className="text-sm text-slate-700">
          {messages.doctors.reactivateDialog.description}
        </p>

        {formError ? (
          <div
            ref={errorAlertRef}
            role="alert"
            tabIndex={-1}
            className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2.5 text-sm text-rose-900 focus:outline-none focus:ring-2 focus:ring-rose-500"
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
            disabled={isSubmitting}
            onClick={() => void handleConfirm()}
            className="rounded-lg bg-teal-700 px-4 py-2 text-sm font-medium text-white hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {isSubmitting
              ? messages.doctors.reactivateDialog.submitting
              : messages.doctors.reactivateDialog.confirm}
          </button>
        </div>
      </div>
    </ModalDialog>
  );
}

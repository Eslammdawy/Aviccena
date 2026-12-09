import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type RefObject,
} from "react";
import { ApiError } from "../../api/client";
import { updateDoctorRequest } from "../../api/doctors";
import type { Doctor } from "../../api/types";
import { ModalDialog } from "../../components/ModalDialog";
import { mapApiErrorToMessage, messages } from "../../i18n/messages";
import {
  mapDoctorValidationErrorToField,
  normalizeDoctorText,
  validateDoctorName,
  validateDoctorSpecialty,
} from "../../utils/receptionValidation";
import { useWorkspaceData } from "../../workspace/WorkspaceDataContext";

export interface EditDoctorDialogProps {
  doctor: Doctor | null;
  onClose: () => void;
  onNoOpClose: () => void;
  onDoctorUpdated: (doctor: Doctor) => void;
  onManagerOnly: () => Promise<void>;
  onDoctorNotFound: () => void;
  returnFocusRef?: RefObject<HTMLElement | null>;
}

export function EditDoctorDialog({
  doctor,
  onClose,
  onNoOpClose,
  onDoctorUpdated,
  onManagerOnly,
  onDoctorNotFound,
  returnFocusRef,
}: EditDoctorDialogProps) {
  const { branchId, runScopedRequest } = useWorkspaceData();

  const [name, setName] = useState("");
  const [specialty, setSpecialty] = useState("");
  const [nameError, setNameError] = useState<string | null>(null);
  const [specialtyError, setSpecialtyError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [pendingFocus, setPendingFocus] = useState<"name" | "specialty" | null>(
    null,
  );

  const isSubmittingRef = useRef(false);
  const activeControllerRef = useRef<AbortController | null>(null);
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const specialtyInputRef = useRef<HTMLInputElement | null>(null);

  const isOpen = doctor !== null;

  useEffect(() => {
    if (doctor !== null) {
      setName(doctor.name);
      setSpecialty(doctor.specialty);
      setNameError(null);
      setSpecialtyError(null);
      setFormError(null);
      setIsSubmitting(false);
      setPendingFocus(null);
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
    if (!isOpen || isSubmitting || !pendingFocus) {
      return;
    }
    const target = pendingFocus;
    setPendingFocus(null);
    if (target === "name") {
      nameInputRef.current?.focus();
    } else {
      specialtyInputRef.current?.focus();
    }
  }, [isOpen, isSubmitting, pendingFocus]);

  const handleClose = (): void => {
    if (isSubmittingRef.current) {
      return;
    }
    onClose();
  };

  const handleSubmit = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    if (!doctor || isSubmittingRef.current) {
      return;
    }

    const nextNameError = validateDoctorName(name);
    const nextSpecialtyError = validateDoctorSpecialty(specialty);
    setNameError(nextNameError);
    setSpecialtyError(nextSpecialtyError);
    setFormError(null);

    if (nextNameError) {
      nameInputRef.current?.focus();
      return;
    }
    if (nextSpecialtyError) {
      specialtyInputRef.current?.focus();
      return;
    }

    const normalizedName = normalizeDoctorText(name);
    const normalizedSpecialty = normalizeDoctorText(specialty);
    const nameChanged = normalizedName !== doctor.name;
    const specialtyChanged = normalizedSpecialty !== doctor.specialty;

    if (!nameChanged && !specialtyChanged) {
      onNoOpClose();
      return;
    }

    isSubmittingRef.current = true;
    setIsSubmitting(true);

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
              ...(nameChanged ? { name: normalizedName } : {}),
              ...(specialtyChanged ? { specialty: normalizedSpecialty } : {}),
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
      onDoctorUpdated(result.data);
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

        if (err.code === "DOCTOR_NAME_TAKEN") {
          setNameError(mapApiErrorToMessage(err));
          setPendingFocus("name");
          return;
        }

        if (err.code === "VALIDATION_ERROR") {
          const field = mapDoctorValidationErrorToField(err.serverMessage);
          const translated = mapApiErrorToMessage(err);
          if (field === "name") {
            setNameError(translated);
            setPendingFocus("name");
            return;
          }
          if (field === "specialty") {
            setSpecialtyError(translated);
            setPendingFocus("specialty");
            return;
          }
        }

        setFormError(mapApiErrorToMessage(err));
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
          {messages.doctors.editDialog.titlePrefix}{" "}
          <span dir="auto">{doctor?.name ?? ""}</span>
        </>
      }
      titleId="edit-doctor-dialog-title"
      onClose={handleClose}
      isBusy={isSubmitting}
      initialFocusRef={nameInputRef}
      returnFocusRef={returnFocusRef}
    >
      <form
        noValidate
        onSubmit={(event) => void handleSubmit(event)}
        className="space-y-4 text-start"
      >
        {formError ? (
          <div
            role="alert"
            className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-900"
          >
            {formError}
          </div>
        ) : null}

        <div>
          <label
            htmlFor="edit-doctor-name"
            className="block text-sm font-medium text-slate-800"
          >
            {messages.doctors.editDialog.nameLabel}
          </label>
          <input
            ref={nameInputRef}
            id="edit-doctor-name"
            type="text"
            dir="auto"
            value={name}
            disabled={isSubmitting}
            aria-invalid={nameError ? "true" : undefined}
            aria-describedby={nameError ? "edit-doctor-name-error" : undefined}
            onChange={(event) => {
              setName(event.target.value);
              if (nameError) {
                setNameError(null);
              }
              if (formError) {
                setFormError(null);
              }
            }}
            className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/20 disabled:bg-slate-50"
          />
          {nameError ? (
            <p
              id="edit-doctor-name-error"
              role="alert"
              className="mt-1 text-xs text-rose-700"
            >
              {nameError}
            </p>
          ) : null}
        </div>

        <div>
          <label
            htmlFor="edit-doctor-specialty"
            className="block text-sm font-medium text-slate-800"
          >
            {messages.doctors.editDialog.specialtyLabel}
          </label>
          <input
            ref={specialtyInputRef}
            id="edit-doctor-specialty"
            type="text"
            dir="auto"
            value={specialty}
            disabled={isSubmitting}
            aria-invalid={specialtyError ? "true" : undefined}
            aria-describedby={
              specialtyError ? "edit-doctor-specialty-error" : undefined
            }
            onChange={(event) => {
              setSpecialty(event.target.value);
              if (specialtyError) {
                setSpecialtyError(null);
              }
              if (formError) {
                setFormError(null);
              }
            }}
            className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/20 disabled:bg-slate-50"
          />
          {specialtyError ? (
            <p
              id="edit-doctor-specialty-error"
              role="alert"
              className="mt-1 text-xs text-rose-700"
            >
              {specialtyError}
            </p>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
          <button
            type="button"
            disabled={isSubmitting}
            onClick={handleClose}
            className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {messages.app.cancel}
          </button>
          <button
            type="submit"
            disabled={isSubmitting}
            className="rounded-lg bg-teal-700 px-4 py-2 text-sm font-medium text-white hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {isSubmitting
              ? messages.doctors.editDialog.submitting
              : messages.doctors.editDialog.submit}
          </button>
        </div>
      </form>
    </ModalDialog>
  );
}

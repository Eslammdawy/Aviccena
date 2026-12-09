import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type RefObject,
} from "react";
import { ApiError } from "../../api/client";
import { createDoctorRequest } from "../../api/doctors";
import type { Doctor } from "../../api/types";
import { ModalDialog } from "../../components/ModalDialog";
import { mapApiErrorToMessage, messages } from "../../i18n/messages";
import {
  mapDoctorValidationErrorToField,
  validateDoctorName,
  validateDoctorSpecialty,
} from "../../utils/receptionValidation";
import { useWorkspaceData } from "../../workspace/WorkspaceDataContext";

export interface AddDoctorDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onDoctorCreated: (doctor: Doctor) => void;
  returnFocusRef?: RefObject<HTMLElement | null>;
  duplicateNameHint?: string;
}

export function AddDoctorDialog({
  isOpen,
  onClose,
  onDoctorCreated,
  returnFocusRef,
  duplicateNameHint,
}: AddDoctorDialogProps) {
  const { branchId, runScopedRequest } = useWorkspaceData();

  const [name, setName] = useState("");
  const [specialty, setSpecialty] = useState("");
  const [nameError, setNameError] = useState<string | null>(null);
  const [isDuplicateNameError, setIsDuplicateNameError] = useState(false);
  const [specialtyError, setSpecialtyError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [pendingFocus, setPendingFocus] = useState<"name" | "specialty" | null>(
    null,
  );

  const isSubmittingRef = useRef(false);
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const specialtyInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (isOpen) {
      setName("");
      setSpecialty("");
      setNameError(null);
      setIsDuplicateNameError(false);
      setSpecialtyError(null);
      setFormError(null);
      setIsSubmitting(false);
      setPendingFocus(null);
      isSubmittingRef.current = false;
    }
  }, [isOpen]);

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
    if (isSubmittingRef.current) {
      return;
    }

    const nextNameError = validateDoctorName(name);
    const nextSpecialtyError = validateDoctorSpecialty(specialty);
    setNameError(nextNameError);
    setIsDuplicateNameError(false);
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

    isSubmittingRef.current = true;
    setIsSubmitting(true);

    try {
      const result = await runScopedRequest(async (signal) => {
        return await createDoctorRequest(
          {
            branchId,
            name,
            specialty,
          },
          signal,
        );
      });

      if (!result.ok) {
        return;
      }

      isSubmittingRef.current = false;
      setIsSubmitting(false);
      onDoctorCreated(result.data);
    } catch (err) {
      isSubmittingRef.current = false;
      setIsSubmitting(false);

      if (err instanceof ApiError && (err.isAborted || err.status === 401)) {
        return;
      }

      if (err instanceof ApiError) {
        if (err.code === "DOCTOR_NAME_TAKEN") {
          setNameError(mapApiErrorToMessage(err));
          setIsDuplicateNameError(true);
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
      title={messages.reception.addDoctorDialog.title}
      titleId="add-doctor-dialog-title"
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
            htmlFor="add-doctor-name"
            className="block text-sm font-medium text-slate-800"
          >
            {messages.reception.addDoctorDialog.nameLabel}
          </label>
          <input
            ref={nameInputRef}
            id="add-doctor-name"
            type="text"
            dir="auto"
            value={name}
            disabled={isSubmitting}
            aria-invalid={nameError ? "true" : undefined}
            aria-describedby={nameError ? "add-doctor-name-error" : undefined}
            onChange={(event) => {
              setName(event.target.value);
              if (nameError) {
                setNameError(null);
                setIsDuplicateNameError(false);
              }
              if (formError) {
                setFormError(null);
              }
            }}
            className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/20 disabled:bg-slate-50"
          />
          {nameError ? (
            <div
              id="add-doctor-name-error"
              role="alert"
              className="mt-1 space-y-0.5 text-xs text-rose-700"
            >
              <p>{nameError}</p>
              {isDuplicateNameError && duplicateNameHint ? (
                <p>{duplicateNameHint}</p>
              ) : null}
            </div>
          ) : null}
        </div>

        <div>
          <label
            htmlFor="add-doctor-specialty"
            className="block text-sm font-medium text-slate-800"
          >
            {messages.reception.addDoctorDialog.specialtyLabel}
          </label>
          <input
            ref={specialtyInputRef}
            id="add-doctor-specialty"
            type="text"
            dir="auto"
            value={specialty}
            disabled={isSubmitting}
            aria-invalid={specialtyError ? "true" : undefined}
            aria-describedby={
              specialtyError ? "add-doctor-specialty-error" : undefined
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
              id="add-doctor-specialty-error"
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
              ? messages.reception.addDoctorDialog.submitting
              : messages.reception.addDoctorDialog.submit}
          </button>
        </div>
      </form>
    </ModalDialog>
  );
}

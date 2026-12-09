import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type RefObject,
} from "react";
import { ApiError } from "../../api/client";
import { updateReservationDetailsRequest } from "../../api/reservations";
import type {
  Reservation,
  UpdateReservationDetailsPayload,
} from "../../api/types";
import { ModalDialog } from "../../components/ModalDialog";
import {
  extractReservationValidationFieldErrors,
  mapApiErrorToMessage,
  messages,
  type ReservationDetailFieldKey,
} from "../../i18n/messages";
import {
  mapReservationValidationErrorToField,
  normalizePatientNameClient,
  normalizePhoneClient,
  normalizeRoomClient,
  validateBookingDate,
  validateBookingTime,
  validatePatientName,
  validatePhone,
  validateRoom,
} from "../../utils/receptionValidation";
import { useWorkspaceData } from "../../workspace/WorkspaceDataContext";

export interface EditBookingDialogProps {
  reservation: Reservation | null;
  doctorLabel: string;
  isDoctorInactive: boolean;
  todayCairo: string;
  onClose: () => void;
  onUpdated: (updated: Reservation) => void;
  onLocked: (message: string) => void;
  onNotFound: () => void;
  returnFocusRef?: RefObject<HTMLElement | null>;
}

type EditFieldErrors = Partial<Record<ReservationDetailFieldKey, string>>;

export function EditBookingDialog({
  reservation,
  doctorLabel,
  isDoctorInactive,
  todayCairo,
  onClose,
  onUpdated,
  onLocked,
  onNotFound,
  returnFocusRef,
}: EditBookingDialogProps) {
  const { branchId, runScopedRequest } = useWorkspaceData();

  const [patientName, setPatientName] = useState("");
  const [phone, setPhone] = useState("");
  const [room, setRoom] = useState("");
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");

  const [serverFieldErrors, setServerFieldErrors] = useState<EditFieldErrors>(
    {},
  );
  const [slotError, setSlotError] = useState<string | null>(null);
  const [doctorInactiveError, setDoctorInactiveError] = useState<string | null>(
    null,
  );
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [pendingFocus, setPendingFocus] =
    useState<ReservationDetailFieldKey | null>(null);

  const isSubmittingRef = useRef(false);
  const submitSeqRef = useRef(0);
  const activeControllerRef = useRef<AbortController | null>(null);

  const patientNameInputRef = useRef<HTMLInputElement | null>(null);
  const phoneInputRef = useRef<HTMLInputElement | null>(null);
  const roomInputRef = useRef<HTMLInputElement | null>(null);
  const dateInputRef = useRef<HTMLInputElement | null>(null);
  const timeInputRef = useRef<HTMLInputElement | null>(null);

  const isOpen = reservation !== null;

  useEffect(() => {
    if (reservation !== null) {
      activeControllerRef.current?.abort();
      activeControllerRef.current = null;
      submitSeqRef.current += 1;
      isSubmittingRef.current = false;

      setPatientName(reservation.patientName);
      setPhone(reservation.phone);
      setRoom(reservation.room ?? "");
      setDate(reservation.date);
      setTime(reservation.time);
      setServerFieldErrors({});
      setSlotError(null);
      setDoctorInactiveError(null);
      setFormError(null);
      setIsSubmitting(false);
      setPendingFocus(null);
      return;
    }

    activeControllerRef.current?.abort();
    activeControllerRef.current = null;
    submitSeqRef.current += 1;
    isSubmittingRef.current = false;
    setIsSubmitting(false);
  }, [reservation]);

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
    switch (target) {
      case "patientName":
        patientNameInputRef.current?.focus();
        break;
      case "phone":
        phoneInputRef.current?.focus();
        break;
      case "room":
        roomInputRef.current?.focus();
        break;
      case "date":
        dateInputRef.current?.focus();
        break;
      case "time":
        timeInputRef.current?.focus();
        break;
    }
  }, [isOpen, isSubmitting, pendingFocus]);

  const computed = useMemo(() => {
    if (!reservation) {
      return {
        hasChanges: false,
        hasValidationErrors: false,
        clientFieldErrors: {} as EditFieldErrors,
        payload: null as UpdateReservationDetailsPayload | null,
        dateChanged: false,
        timeChanged: false,
      };
    }

    const normalizedPatientName = normalizePatientNameClient(patientName);
    const normalizedPhone = normalizePhoneClient(phone);
    const normalizedRoom = normalizeRoomClient(room);

    const patientNameChanged = normalizedPatientName !== reservation.patientName;
    const phoneChanged = normalizedPhone !== reservation.phone;
    const roomChanged = normalizedRoom !== reservation.room;
    const dateChanged = date !== reservation.date;
    const timeChanged = time !== reservation.time;

    const clientFieldErrors: EditFieldErrors = {};

    const patientNameErr = validatePatientName(patientName);
    if (patientNameErr) {
      clientFieldErrors.patientName = patientNameErr;
    }

    const phoneErr = validatePhone(phone);
    if (phoneErr) {
      clientFieldErrors.phone = phoneErr;
    }

    const roomErr = validateRoom(room);
    if (roomErr) {
      clientFieldErrors.room = roomErr;
    }

    if (dateChanged) {
      const dateErr = validateBookingDate(date, todayCairo);
      if (dateErr) {
        clientFieldErrors.date = dateErr;
      }
    }

    if (timeChanged) {
      const timeErr = validateBookingTime(time);
      if (timeErr) {
        clientFieldErrors.time = timeErr;
      }
    }

    const hasChanges =
      patientNameChanged ||
      phoneChanged ||
      roomChanged ||
      dateChanged ||
      timeChanged;

    const hasValidationErrors = Object.keys(clientFieldErrors).length > 0;

    const payload: UpdateReservationDetailsPayload = {
      branchId,
      ...(patientNameChanged ? { patientName: normalizedPatientName } : {}),
      ...(phoneChanged && normalizedPhone !== null
        ? { phone: normalizedPhone }
        : {}),
      ...(dateChanged ? { date } : {}),
      ...(timeChanged ? { time } : {}),
      ...(roomChanged ? { room: normalizedRoom } : {}),
    };

    return {
      hasChanges,
      hasValidationErrors,
      clientFieldErrors,
      payload,
      dateChanged,
      timeChanged,
    };
  }, [branchId, date, patientName, phone, reservation, room, time, todayCairo]);

  const displayedErrors: EditFieldErrors = {
    patientName:
      computed.clientFieldErrors.patientName ?? serverFieldErrors.patientName,
    phone: computed.clientFieldErrors.phone ?? serverFieldErrors.phone,
    room: computed.clientFieldErrors.room ?? serverFieldErrors.room,
    date: computed.clientFieldErrors.date ?? serverFieldErrors.date,
    time: computed.clientFieldErrors.time ?? serverFieldErrors.time,
  };

  const clearServerErrorForField = (field: ReservationDetailFieldKey): void => {
    setServerFieldErrors((prev) => {
      if (!prev[field]) {
        return prev;
      }
      const next = { ...prev };
      delete next[field];
      return next;
    });
    if (field === "date" || field === "time" || field === "room") {
      setSlotError(null);
    }
    if (field === "date" || field === "time") {
      setDoctorInactiveError(null);
    }
    if (formError) {
      setFormError(null);
    }
  };

  const handleClose = (): void => {
    activeControllerRef.current?.abort();
    activeControllerRef.current = null;
    submitSeqRef.current += 1;
    isSubmittingRef.current = false;
    setIsSubmitting(false);
    onClose();
  };

  const handleSubmit = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    if (
      !reservation ||
      !computed.payload ||
      !computed.hasChanges ||
      computed.hasValidationErrors ||
      isSubmittingRef.current
    ) {
      return;
    }

    isSubmittingRef.current = true;
    setIsSubmitting(true);
    setServerFieldErrors({});
    setSlotError(null);
    setDoctorInactiveError(null);
    setFormError(null);

    const seq = submitSeqRef.current + 1;
    submitSeqRef.current = seq;

    const controller = new AbortController();
    activeControllerRef.current = controller;

    const submittedDateChanged = computed.dateChanged;
    const submittedTimeChanged = computed.timeChanged;
    const submittedDate = date;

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
          return await updateReservationDetailsRequest(
            reservation.id,
            computed.payload!,
            controller.signal,
          );
        } finally {
          branchSignal.removeEventListener("abort", onBranchAbort);
        }
      });

      if (activeControllerRef.current === controller) {
        activeControllerRef.current = null;
      }

      if (
        !result.ok ||
        controller.signal.aborted ||
        seq !== submitSeqRef.current
      ) {
        isSubmittingRef.current = false;
        setIsSubmitting(false);
        return;
      }

      isSubmittingRef.current = false;
      setIsSubmitting(false);
      onUpdated(result.data);
    } catch (err) {
      if (activeControllerRef.current === controller) {
        activeControllerRef.current = null;
      }

      if (
        controller.signal.aborted ||
        seq !== submitSeqRef.current ||
        (err instanceof ApiError && (err.isAborted || err.status === 401))
      ) {
        isSubmittingRef.current = false;
        setIsSubmitting(false);
        return;
      }

      isSubmittingRef.current = false;
      setIsSubmitting(false);

      if (err instanceof ApiError) {
        const translated = mapApiErrorToMessage(err);

        if (err.code === "RESERVATION_NOT_EDITABLE") {
          onLocked(translated);
          return;
        }

        if (err.status === 404 && err.code === "NOT_FOUND") {
          onNotFound();
          return;
        }

        if (err.code === "SLOT_TAKEN") {
          setSlotError(translated);
          setPendingFocus(submittedTimeChanged || !submittedDateChanged ? "time" : "date");
          return;
        }

        if (err.code === "DOCTOR_INACTIVE") {
          setDoctorInactiveError(translated);
          setPendingFocus(submittedDateChanged ? "date" : "time");
          return;
        }

        if (err.code === "RESERVATION_IN_PAST") {
          if (submittedDate === todayCairo && submittedTimeChanged) {
            setServerFieldErrors({ time: translated });
            setPendingFocus("time");
          } else {
            setServerFieldErrors({ date: translated });
            setPendingFocus("date");
          }
          return;
        }

        if (err.code === "RESERVATION_TOO_FAR_AHEAD") {
          setServerFieldErrors({ date: translated });
          setPendingFocus("date");
          return;
        }

        if (err.code === "VALIDATION_ERROR") {
          const fromDetails = extractReservationValidationFieldErrors(err.details);
          const detailKeys = Object.keys(fromDetails) as ReservationDetailFieldKey[];
          if (detailKeys.length > 0) {
            setServerFieldErrors(fromDetails);
            setPendingFocus(detailKeys[0]!);
            return;
          }

          const mappedField = mapReservationValidationErrorToField(
            err.serverMessage,
          );
          if (mappedField && mappedField !== "doctorId") {
            setServerFieldErrors({ [mappedField]: translated });
            setPendingFocus(mappedField);
            return;
          }
        }

        setFormError(translated);
        return;
      }

      setFormError(messages.errors.UNKNOWN_ERROR);
    }
  };

  return (
    <ModalDialog
      isOpen={isOpen}
      title={messages.reception.editDialog.title}
      titleId="edit-booking-dialog-title"
      onClose={handleClose}
      isBusy={false}
      initialFocusRef={patientNameInputRef}
      returnFocusRef={returnFocusRef}
    >
      {reservation ? (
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

          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-slate-600">
                {messages.reception.editDialog.doctorLabel}
              </span>
              <span dir="ltr" className="font-mono text-xs text-slate-600">
                {reservation.reference}
              </span>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              <bdi dir="auto" className="text-sm font-medium text-slate-900">
                {doctorLabel}
              </bdi>
              {isDoctorInactive ? (
                <span className="rounded bg-slate-200 px-1.5 py-0.5 text-[11px] font-medium text-slate-700">
                  {messages.reception.badges.inactiveDoctor}
                </span>
              ) : null}
            </div>
            <p className="mt-1 text-xs text-slate-600">
              {messages.reception.editDialog.doctorReadonlyHint}
            </p>
            {doctorInactiveError ? (
              <p
                role="alert"
                className="mt-2 rounded-md border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs text-rose-800"
              >
                {doctorInactiveError}
              </p>
            ) : null}
          </div>

          <div>
            <label
              htmlFor="edit-booking-patient-name"
              className="block text-sm font-medium text-slate-800"
            >
              {messages.reception.fields.patientName}
            </label>
            <input
              ref={patientNameInputRef}
              id="edit-booking-patient-name"
              type="text"
              dir="auto"
              value={patientName}
              disabled={isSubmitting}
              aria-invalid={displayedErrors.patientName ? "true" : undefined}
              aria-describedby={
                displayedErrors.patientName
                  ? "edit-booking-patient-name-error"
                  : undefined
              }
              onChange={(event) => {
                setPatientName(event.target.value);
                clearServerErrorForField("patientName");
              }}
              className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/20 disabled:bg-slate-50"
            />
            {displayedErrors.patientName ? (
              <p
                id="edit-booking-patient-name-error"
                role="alert"
                className="mt-1 text-xs text-rose-700"
              >
                {displayedErrors.patientName}
              </p>
            ) : null}
          </div>

          <div>
            <label
              htmlFor="edit-booking-phone"
              className="block text-sm font-medium text-slate-800"
            >
              {messages.reception.fields.phone}
            </label>
            <input
              ref={phoneInputRef}
              id="edit-booking-phone"
              type="tel"
              dir="ltr"
              value={phone}
              disabled={isSubmitting}
              aria-invalid={displayedErrors.phone ? "true" : undefined}
              aria-describedby={
                displayedErrors.phone ? "edit-booking-phone-error" : undefined
              }
              onChange={(event) => {
                setPhone(event.target.value);
                clearServerErrorForField("phone");
              }}
              className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/20 disabled:bg-slate-50"
            />
            {displayedErrors.phone ? (
              <p
                id="edit-booking-phone-error"
                role="alert"
                className="mt-1 text-xs text-rose-700"
              >
                {displayedErrors.phone}
              </p>
            ) : null}
          </div>

          <div className="space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="edit-booking-date"
                  className="block text-sm font-medium text-slate-800"
                >
                  {messages.reception.fields.date}
                </label>
                <input
                  ref={dateInputRef}
                  id="edit-booking-date"
                  type="date"
                  dir="ltr"
                  value={date}
                  disabled={isSubmitting}
                  aria-invalid={
                    displayedErrors.date || slotError ? "true" : undefined
                  }
                  aria-describedby={
                    [
                      displayedErrors.date ? "edit-booking-date-error" : "",
                      slotError ? "edit-booking-slot-error" : "",
                    ]
                      .filter(Boolean)
                      .join(" ") || undefined
                  }
                  onChange={(event) => {
                    setDate(event.target.value);
                    clearServerErrorForField("date");
                  }}
                  className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/20 disabled:bg-slate-50"
                />
                {displayedErrors.date ? (
                  <p
                    id="edit-booking-date-error"
                    role="alert"
                    className="mt-1 text-xs text-rose-700"
                  >
                    {displayedErrors.date}
                  </p>
                ) : null}
              </div>

              <div>
                <label
                  htmlFor="edit-booking-time"
                  className="block text-sm font-medium text-slate-800"
                >
                  {messages.reception.fields.time}
                </label>
                <input
                  ref={timeInputRef}
                  id="edit-booking-time"
                  type="time"
                  dir="ltr"
                  value={time}
                  disabled={isSubmitting}
                  aria-invalid={
                    displayedErrors.time || slotError ? "true" : undefined
                  }
                  aria-describedby={
                    [
                      displayedErrors.time ? "edit-booking-time-error" : "",
                      slotError ? "edit-booking-slot-error" : "",
                    ]
                      .filter(Boolean)
                      .join(" ") || undefined
                  }
                  onChange={(event) => {
                    setTime(event.target.value);
                    clearServerErrorForField("time");
                  }}
                  className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/20 disabled:bg-slate-50"
                />
                {displayedErrors.time ? (
                  <p
                    id="edit-booking-time-error"
                    role="alert"
                    className="mt-1 text-xs text-rose-700"
                  >
                    {displayedErrors.time}
                  </p>
                ) : null}
              </div>
            </div>

            <div>
              <label
                htmlFor="edit-booking-room"
                className="block text-sm font-medium text-slate-800"
              >
                {messages.reception.fields.room}
              </label>
              <input
                ref={roomInputRef}
                id="edit-booking-room"
                type="text"
                dir="auto"
                value={room}
                disabled={isSubmitting}
                aria-invalid={
                  displayedErrors.room || slotError ? "true" : undefined
                }
                aria-describedby={
                  [
                    displayedErrors.room ? "edit-booking-room-error" : "",
                    slotError ? "edit-booking-slot-error" : "",
                  ]
                    .filter(Boolean)
                    .join(" ") || undefined
                }
                onChange={(event) => {
                  setRoom(event.target.value);
                  clearServerErrorForField("room");
                }}
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/20 disabled:bg-slate-50"
              />
              {displayedErrors.room ? (
                <p
                  id="edit-booking-room-error"
                  role="alert"
                  className="mt-1 text-xs text-rose-700"
                >
                  {displayedErrors.room}
                </p>
              ) : null}
            </div>

            {slotError ? (
              <p
                id="edit-booking-slot-error"
                role="alert"
                className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-900"
              >
                {slotError}
              </p>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={handleClose}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              {messages.app.cancel}
            </button>
            <button
              type="submit"
              disabled={
                isSubmitting ||
                !computed.hasChanges ||
                computed.hasValidationErrors
              }
              className="rounded-lg bg-teal-700 px-4 py-2 text-sm font-medium text-white hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isSubmitting
                ? messages.reception.editDialog.submitting
                : messages.reception.editDialog.submit}
            </button>
          </div>
        </form>
      ) : null}
    </ModalDialog>
  );
}

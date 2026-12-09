import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { ApiError } from "../api/client";
import { listDoctors } from "../api/doctors";
import {
  createReservationRequest,
  listReservations,
  updateReservationStatusRequest,
} from "../api/reservations";
import type { Doctor, Reservation, ReservationStatus } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { mapApiErrorToMessage, messages } from "../i18n/messages";
import { addDaysToIsoDate, getCairoTodayDate } from "../utils/cairoDate";
import {
  mapReservationValidationErrorToField,
  validateBookingDate,
  validateBookingTime,
  validatePatientName,
  validatePhone,
  validateRoom,
} from "../utils/receptionValidation";
import {
  useWorkspaceData,
  useWorkspaceSlice,
} from "../workspace/WorkspaceDataContext";
import { AddDoctorDialog } from "./reception/AddDoctorDialog";
import { BookingForm } from "./reception/BookingForm";
import { DailySchedule } from "./reception/DailySchedule";
import { EditBookingDialog } from "./reception/EditBookingDialog";
import { StatusActionDialog } from "./reception/StatusActionDialog";
import type {
  BookingDraftState,
  BookingFieldErrors,
  BookingFieldKey,
  HighlightState,
  ReceptionBannerState,
  ScheduleFiltersState,
  StatusDialogRequest,
} from "./reception/types";

const EMPTY_DOCTORS: Doctor[] = [];
const EMPTY_RESERVATIONS: Reservation[] = [];
const HIGHLIGHT_DURATION_MS = 5000;

function rowHasActionButtons(
  status: ReservationStatus,
  userRole: "receptionist" | "manager",
): boolean {
  if (status === "booked") {
    return true;
  }
  if (userRole === "manager" && (status === "completed" || status === "no_show")) {
    return true;
  }
  return false;
}

type PendingPostLoadAction =
  | { kind: "new"; reservationId: number }
  | { kind: "find_taken"; doctorId: number; date: string; time: string }
  | { kind: "edited"; reservationId: number }
  | { kind: "focus_heading" }
  | null;

type PendingFocusTarget =
  | {
      kind: "row";
      reservationId: number;
      focusActionButton: boolean;
    }
  | {
      kind: "edit_button";
      reservationId: number;
    }
  | {
      kind: "heading";
    }
  | null;

interface EditTargetState {
  reservation: Reservation;
  doctorLabel: string;
  isDoctorInactive: boolean;
}

export function ReceptionScreen() {
  const { user, checkSessionNow } = useAuth();
  const { branchId, clearSlice, registerCleanup, runScopedRequest } =
    useWorkspaceData();

  const todayCairo = useMemo(() => getCairoTodayDate(), []);
  const initialFilters = useMemo<ScheduleFiltersState>(
    () => ({
      date: todayCairo,
      doctorId: null,
      status: "all",
    }),
    [todayCairo],
  );
  const initialDraft = useMemo<BookingDraftState>(
    () => ({
      doctorId: "",
      date: todayCairo,
      dateManuallyEdited: false,
      time: "",
      patientName: "",
      phone: "",
      room: "",
    }),
    [todayCairo],
  );

  const [doctors, setDoctors] = useWorkspaceSlice<Doctor[]>(
    "reception:doctors",
    EMPTY_DOCTORS,
  );
  const [reservations, setReservations] = useWorkspaceSlice<Reservation[]>(
    "reception:reservations",
    EMPTY_RESERVATIONS,
  );
  const [filters, setFilters] = useWorkspaceSlice<ScheduleFiltersState>(
    "reception:filters",
    initialFilters,
  );
  const [draft, setDraft] = useWorkspaceSlice<BookingDraftState>(
    "reception:bookingDraft",
    initialDraft,
  );

  const [isLoadingDoctors, setIsLoadingDoctors] = useState(true);
  const [doctorsLoadError, setDoctorsLoadError] = useState<string | null>(null);
  const [doctorNotice, setDoctorNotice] = useState<string | null>(null);
  const [doctorsReloadNonce, setDoctorsReloadNonce] = useState(0);

  const [isLoadingSchedule, setIsLoadingSchedule] = useState(true);
  const [scheduleLoadError, setScheduleLoadError] = useState<string | null>(
    null,
  );
  const [scheduleReloadNonce, setScheduleReloadNonce] = useState(0);

  const [fieldErrors, setFieldErrors] = useState<BookingFieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [isBookingSubmitting, setIsBookingSubmitting] = useState(false);

  const [banner, setBanner] = useState<ReceptionBannerState>(null);
  const [highlight, setHighlight] = useState<HighlightState>(null);
  const [selectedRowId, setSelectedRowId] = useState<number | null>(null);

  const [isAddDoctorOpen, setIsAddDoctorOpen] = useState(false);
  const [addDoctorReturnTarget, setAddDoctorReturnTarget] = useState<
    "button" | "date"
  >("button");

  const [statusDialogRequest, setStatusDialogRequest] =
    useState<StatusDialogRequest | null>(null);
  const [editTarget, setEditTarget] = useState<EditTargetState | null>(null);
  const [isDialogSubmitting, setIsDialogSubmitting] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [updatingReservationIds, setUpdatingReservationIds] = useState<
    Set<number>
  >(() => new Set());

  const [pendingFocusTarget, setPendingFocusTarget] =
    useState<PendingFocusTarget>(null);
  const [pendingBookingFocus, setPendingBookingFocus] =
    useState<BookingFieldKey | null>(null);

  const draftRef = useRef(draft);
  draftRef.current = draft;

  const isBookingSubmittingRef = useRef(false);
  const isDialogSubmittingRef = useRef(false);
  const updatingIdsRef = useRef<Set<number>>(new Set());
  const doctorsRequestSeqRef = useRef(0);
  const scheduleRequestSeqRef = useRef(0);
  const pendingPostLoadRef = useRef<PendingPostLoadAction>(null);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const doctorSelectRef = useRef<HTMLSelectElement | null>(null);
  const addDoctorButtonRef = useRef<HTMLButtonElement | null>(null);
  const dateInputRef = useRef<HTMLInputElement | null>(null);
  const timeInputRef = useRef<HTMLInputElement | null>(null);
  const patientNameInputRef = useRef<HTMLInputElement | null>(null);
  const phoneInputRef = useRef<HTMLInputElement | null>(null);
  const roomInputRef = useRef<HTMLInputElement | null>(null);
  const rowRefs = useRef<Map<number, HTMLLIElement>>(new Map());
  const editButtonRefs = useRef<Map<number, HTMLButtonElement>>(new Map());
  const editReturnFocusRef = useRef<HTMLElement | null>(null);
  const pageHeadingRef = useRef<HTMLHeadingElement | null>(null);

  const bookingRefs = useMemo(
    () => ({
      doctorSelect: doctorSelectRef,
      addDoctorButton: addDoctorButtonRef,
      dateInput: dateInputRef,
      timeInput: timeInputRef,
      patientNameInput: patientNameInputRef,
      phoneInput: phoneInputRef,
      roomInput: roomInputRef,
    }),
    [],
  );

  const clearHighlightTimer = useCallback(() => {
    if (highlightTimerRef.current !== null) {
      clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return registerCleanup(() => {
      clearHighlightTimer();
    });
  }, [clearHighlightTimer, registerCleanup]);

  const applyHighlightWithAutoClear = useCallback(
    (nextHighlight: HighlightState) => {
      clearHighlightTimer();
      setHighlight(nextHighlight);
      if (nextHighlight && nextHighlight.kind === "new") {
        highlightTimerRef.current = setTimeout(() => {
          highlightTimerRef.current = null;
          setHighlight((prev) =>
            prev?.kind === "new" &&
            prev.reservationId === nextHighlight.reservationId
              ? null
              : prev,
          );
        }, HIGHLIGHT_DURATION_MS);
      }
    },
    [clearHighlightTimer],
  );

  const loadDoctorsFromServer = useCallback(async (): Promise<
    Doctor[] | null
  > => {
    if (!user) {
      return null;
    }

    const seq = doctorsRequestSeqRef.current + 1;
    doctorsRequestSeqRef.current = seq;
    setIsLoadingDoctors(true);
    setDoctorsLoadError(null);

    try {
      const result = await runScopedRequest(async (signal) => {
        return await listDoctors(
          {
            branchId,
            includeInactive: user.role === "manager" ? true : undefined,
          },
          signal,
        );
      });

      if (!result.ok || seq !== doctorsRequestSeqRef.current) {
        return null;
      }

      setDoctors(result.data);
      setIsLoadingDoctors(false);

      const selectedId = draftRef.current.doctorId;
      if (selectedId !== "") {
        const stillActive = result.data.some(
          (doctor) => String(doctor.id) === selectedId && doctor.active,
        );
        if (!stillActive) {
          setDraft((prev) =>
            prev.doctorId === selectedId ? { ...prev, doctorId: "" } : prev,
          );
          setDoctorNotice(messages.reception.states.selectedDoctorBecameInactive);
        }
      }

      return result.data;
    } catch (err) {
      if (seq !== doctorsRequestSeqRef.current) {
        return null;
      }
      if (err instanceof ApiError && err.isAborted) {
        return null;
      }
      setIsLoadingDoctors(false);
      setDoctorsLoadError(
        err instanceof ApiError
          ? mapApiErrorToMessage(err)
          : messages.errors.UNKNOWN_ERROR,
      );
      return null;
    }
  }, [branchId, runScopedRequest, setDoctors, setDraft, user]);

  useEffect(() => {
    void loadDoctorsFromServer();
  }, [loadDoctorsFromServer, doctorsReloadNonce]);

  useEffect(() => {
    if (!user) {
      return;
    }

    const seq = scheduleRequestSeqRef.current + 1;
    scheduleRequestSeqRef.current = seq;
    setIsLoadingSchedule(true);
    setScheduleLoadError(null);

    void (async () => {
      try {
        const result = await runScopedRequest(async (signal) => {
          return await listReservations(
            {
              branchId,
              date: filters.date,
              doctorId: filters.doctorId ?? undefined,
              status: filters.status === "all" ? undefined : filters.status,
            },
            signal,
          );
        });

        if (!result.ok || seq !== scheduleRequestSeqRef.current) {
          return;
        }

        setReservations(result.data);
        setIsLoadingSchedule(false);

        const pendingAction = pendingPostLoadRef.current;
        if (pendingAction) {
          pendingPostLoadRef.current = null;

          if (pendingAction.kind === "new") {
            applyHighlightWithAutoClear({
              kind: "new",
              reservationId: pendingAction.reservationId,
            });
          } else if (pendingAction.kind === "edited") {
            const updatedVisible = result.data.some(
              (item) =>
                item.id === pendingAction.reservationId &&
                item.status === "booked",
            );
            setPendingFocusTarget(
              updatedVisible
                ? {
                    kind: "edit_button",
                    reservationId: pendingAction.reservationId,
                  }
                : { kind: "heading" },
            );
          } else if (pendingAction.kind === "focus_heading") {
            setPendingFocusTarget({ kind: "heading" });
          } else if (pendingAction.kind === "find_taken") {
            const match = result.data.find(
              (item) =>
                item.doctorId === pendingAction.doctorId &&
                item.date === pendingAction.date &&
                item.time === pendingAction.time &&
                item.status !== "cancelled",
            );

            if (match) {
              applyHighlightWithAutoClear({
                kind: "taken",
                reservationId: match.id,
              });
              setBanner({
                kind: "message",
                tone: "warning",
                text: messages.reception.notices.slotTakenAnnouncement(
                  pendingAction.time,
                ),
              });
            } else {
              applyHighlightWithAutoClear(null);
              setBanner({
                kind: "message",
                tone: "warning",
                text: messages.reception.notices.slotTakenNotFound,
              });
            }
          }
        }
      } catch (err) {
        if (seq !== scheduleRequestSeqRef.current) {
          return;
        }
        if (err instanceof ApiError && err.isAborted) {
          return;
        }
        pendingPostLoadRef.current = null;
        setIsLoadingSchedule(false);
        setScheduleLoadError(
          err instanceof ApiError
            ? mapApiErrorToMessage(err)
            : messages.errors.UNKNOWN_ERROR,
        );
      }
    })();
  }, [
    applyHighlightWithAutoClear,
    branchId,
    filters.date,
    filters.doctorId,
    filters.status,
    runScopedRequest,
    scheduleReloadNonce,
    setReservations,
    user,
  ]);

  useEffect(() => {
    if (!highlight) {
      return;
    }
    const rowEl = rowRefs.current.get(highlight.reservationId);
    rowEl?.scrollIntoView?.({ block: "nearest" });
  }, [highlight, reservations]);

  useEffect(() => {
    if (!pendingFocusTarget) {
      return;
    }
    const target = pendingFocusTarget;
    setPendingFocusTarget(null);

    if (target.kind === "heading") {
      pageHeadingRef.current?.focus();
      return;
    }

    if (target.kind === "edit_button") {
      const editBtn = editButtonRefs.current.get(target.reservationId);
      if (editBtn && editBtn.isConnected && !editBtn.disabled) {
        editBtn.focus();
      } else {
        pageHeadingRef.current?.focus();
      }
      return;
    }

    const rowEl = rowRefs.current.get(target.reservationId);
    if (!rowEl) {
      return;
    }
    if (target.focusActionButton) {
      const firstButton = rowEl.querySelector<HTMLButtonElement>(
        "button:not([disabled])",
      );
      if (firstButton) {
        firstButton.focus();
        return;
      }
    }
    rowEl.focus();
  }, [pendingFocusTarget, reservations]);

  const activeDoctors = useMemo(
    () => doctors.filter((doctor) => doctor.active),
    [doctors],
  );

  const clearBannerIfSuccessOrNotice = useCallback(() => {
    setBanner(null);
  }, []);

  const focusField = useCallback((field: BookingFieldKey): void => {
    switch (field) {
      case "doctorId":
        doctorSelectRef.current?.focus();
        break;
      case "date":
        dateInputRef.current?.focus();
        break;
      case "time":
        timeInputRef.current?.focus();
        break;
      case "patientName":
        patientNameInputRef.current?.focus();
        break;
      case "phone":
        phoneInputRef.current?.focus();
        break;
      case "room":
        roomInputRef.current?.focus();
        break;
    }
  }, []);

  useEffect(() => {
    if (!pendingBookingFocus || isBookingSubmitting) {
      return;
    }
    if (pendingBookingFocus === "doctorId" && isLoadingDoctors) {
      return;
    }
    const target = pendingBookingFocus;
    setPendingBookingFocus(null);
    focusField(target);
  }, [focusField, isBookingSubmitting, isLoadingDoctors, pendingBookingFocus]);

  const handleBookingFieldChange = <K extends keyof BookingDraftState>(
    field: K,
    value: BookingDraftState[K],
    clearErrorKey?: BookingFieldKey,
  ): void => {
    clearBannerIfSuccessOrNotice();
    if (field === "doctorId") {
      setDoctorNotice(null);
    }
    setDraft((prev) => ({
      ...prev,
      [field]: value,
      ...(field === "date" ? { dateManuallyEdited: true } : {}),
    }));
    if (clearErrorKey) {
      setFieldErrors((prev) => {
        if (!prev[clearErrorKey]) {
          return prev;
        }
        const next = { ...prev };
        delete next[clearErrorKey];
        return next;
      });
    }
    if (formError) {
      setFormError(null);
    }
  };

  const updateScheduleDate = (nextDate: string): void => {
    clearBannerIfSuccessOrNotice();
    applyHighlightWithAutoClear(null);
    setFilters((prev) => ({
      ...prev,
      date: nextDate,
    }));
    setDraft((prev) =>
      prev.dateManuallyEdited ? prev : { ...prev, date: nextDate },
    );
  };

  const handleBookingSubmit = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    if (isBookingSubmittingRef.current) {
      return;
    }

    clearBannerIfSuccessOrNotice();
    applyHighlightWithAutoClear(null);
    setDoctorNotice(null);
    setFormError(null);

    const nextErrors: BookingFieldErrors = {};
    const parsedDoctorId = Number(draft.doctorId);
    if (
      draft.doctorId === "" ||
      !Number.isSafeInteger(parsedDoctorId) ||
      parsedDoctorId <= 0
    ) {
      nextErrors.doctorId = messages.reception.validation.doctorRequired;
    }

    const dateError = validateBookingDate(draft.date, todayCairo);
    if (dateError) {
      nextErrors.date = dateError;
    }

    const timeError = validateBookingTime(draft.time);
    if (timeError) {
      nextErrors.time = timeError;
    }

    const patientNameError = validatePatientName(draft.patientName);
    if (patientNameError) {
      nextErrors.patientName = patientNameError;
    }

    const phoneError = validatePhone(draft.phone);
    if (phoneError) {
      nextErrors.phone = phoneError;
    }

    const roomError = validateRoom(draft.room);
    if (roomError) {
      nextErrors.room = roomError;
    }

    setFieldErrors(nextErrors);

    const orderedFields: BookingFieldKey[] = [
      "doctorId",
      "date",
      "time",
      "patientName",
      "phone",
      "room",
    ];
    for (const key of orderedFields) {
      if (nextErrors[key]) {
        focusField(key);
        return;
      }
    }

    isBookingSubmittingRef.current = true;
    setIsBookingSubmitting(true);

    const submittedDoctorId = parsedDoctorId;
    const submittedDate = draft.date;
    const submittedTime = draft.time;
    const submittedPatientName = draft.patientName;
    const submittedPhone = draft.phone;
    const submittedRoom = draft.room.trim() === "" ? null : draft.room;

    try {
      const result = await runScopedRequest(async (signal) => {
        return await createReservationRequest(
          {
            branchId,
            doctorId: submittedDoctorId,
            patientName: submittedPatientName,
            phone: submittedPhone,
            date: submittedDate,
            time: submittedTime,
            room: submittedRoom,
          },
          signal,
        );
      });

      if (!result.ok) {
        return;
      }

      isBookingSubmittingRef.current = false;
      setIsBookingSubmitting(false);

      const created = result.data;
      const filtersHideNew =
        (filters.doctorId !== null && filters.doctorId !== created.doctorId) ||
        (filters.status !== "all" && filters.status !== created.status);

      pendingPostLoadRef.current = {
        kind: "new",
        reservationId: created.id,
      };

      setFilters((prev) => ({
        date: created.date,
        doctorId: filtersHideNew ? null : prev.doctorId,
        status: filtersHideNew ? "all" : prev.status,
      }));
      setScheduleReloadNonce((n) => n + 1);

      setDraft({
        doctorId: "",
        date: created.date,
        dateManuallyEdited: false,
        time: "",
        patientName: "",
        phone: "",
        room: "",
      });
      setFieldErrors({});
      setFormError(null);
      setBanner({
        kind: "booking_created",
        reference: created.reference,
        date: created.date,
        time: created.time,
        filtersReset: filtersHideNew,
      });

      setPendingBookingFocus("doctorId");
    } catch (err) {
      isBookingSubmittingRef.current = false;
      setIsBookingSubmitting(false);

      if (err instanceof ApiError && err.isAborted) {
        return;
      }

      if (err instanceof ApiError) {
        const translated = mapApiErrorToMessage(err);

        if (err.code === "SLOT_TAKEN") {
          setFieldErrors({ time: translated });
          setPendingBookingFocus("time");

          pendingPostLoadRef.current = {
            kind: "find_taken",
            doctorId: submittedDoctorId,
            date: submittedDate,
            time: submittedTime,
          };
          setFilters((prev) => ({
            date: submittedDate,
            doctorId:
              prev.doctorId !== null && prev.doctorId !== submittedDoctorId
                ? null
                : prev.doctorId,
            status:
              prev.status === "cancelled" ? "all" : prev.status,
          }));
          setScheduleReloadNonce((n) => n + 1);
          return;
        }

        if (err.code === "DOCTOR_NOT_FOUND" || err.code === "DOCTOR_INACTIVE") {
          setFieldErrors({ doctorId: translated });
          setDoctorsReloadNonce((n) => n + 1);
          setPendingBookingFocus("doctorId");
          return;
        }

        if (err.code === "RESERVATION_IN_PAST") {
          if (submittedDate === todayCairo) {
            setFieldErrors({ time: translated });
            setPendingBookingFocus("time");
          } else {
            setFieldErrors({ date: translated });
            setPendingBookingFocus("date");
          }
          return;
        }

        if (err.code === "RESERVATION_TOO_FAR_AHEAD") {
          setFieldErrors({ date: translated });
          setPendingBookingFocus("date");
          return;
        }

        if (err.code === "VALIDATION_ERROR") {
          const targetField = mapReservationValidationErrorToField(
            err.serverMessage,
          );
          if (targetField) {
            setFieldErrors({ [targetField]: translated });
            setPendingBookingFocus(targetField);
            return;
          }
        }

        setFormError(translated);
        return;
      }

      setFormError(messages.errors.UNKNOWN_ERROR);
    }
  };

  const handleOpenAddDoctor = (): void => {
    clearBannerIfSuccessOrNotice();
    setAddDoctorReturnTarget("button");
    setIsAddDoctorOpen(true);
  };

  const handleDoctorCreated = async (createdDoctor: Doctor): Promise<void> => {
    setAddDoctorReturnTarget("date");
    setIsAddDoctorOpen(false);
    setDoctorNotice(null);
    setFieldErrors((prev) => {
      if (!prev.doctorId) {
        return prev;
      }
      const next = { ...prev };
      delete next.doctorId;
      return next;
    });

    const reloadedDoctors = await loadDoctorsFromServer();
    if (reloadedDoctors !== null) {
      setDraft((prev) => ({
        ...prev,
        doctorId: String(createdDoctor.id),
      }));
      setBanner({
        kind: "message",
        tone: "success",
        text: messages.reception.notices.doctorAdded,
      });
    } else {
      setDoctors((prev) =>
        prev.some((item) => item.id === createdDoctor.id)
          ? prev
          : [...prev, createdDoctor],
      );
      setDoctorsLoadError(null);
      setDraft((prev) => ({
        ...prev,
        doctorId: String(createdDoctor.id),
      }));
      setBanner({
        kind: "message",
        tone: "warning",
        text: messages.reception.notices.doctorReloadFailedAfterAdd,
      });
    }
  };

  const applyServerStatusUpdate = async (
    reservationId: number,
    targetStatus: ReservationStatus,
    fromDialog: boolean,
  ): Promise<void> => {
    if (updatingIdsRef.current.has(reservationId)) {
      return;
    }

    clearBannerIfSuccessOrNotice();
    const nextUpdating = new Set(updatingIdsRef.current);
    nextUpdating.add(reservationId);
    updatingIdsRef.current = nextUpdating;
    setUpdatingReservationIds(new Set(nextUpdating));

    if (fromDialog) {
      isDialogSubmittingRef.current = true;
      setIsDialogSubmitting(true);
      setDialogError(null);
    }

    try {
      const result = await runScopedRequest(async (signal) => {
        return await updateReservationStatusRequest(
          reservationId,
          {
            branchId,
            status: targetStatus,
          },
          signal,
        );
      });

      const afterSet = new Set(updatingIdsRef.current);
      afterSet.delete(reservationId);
      updatingIdsRef.current = afterSet;
      setUpdatingReservationIds(new Set(afterSet));

      if (!result.ok) {
        return;
      }

      if (fromDialog) {
        isDialogSubmittingRef.current = false;
        setIsDialogSubmitting(false);
        setStatusDialogRequest(null);
      }

      const updated = result.data;
      const previousIndex = reservations.findIndex(
        (item) => item.id === updated.id,
      );
      const keepInCurrentFilter =
        filters.status === "all" || filters.status === updated.status;
      const nextList = keepInCurrentFilter
        ? reservations.map((item) => (item.id === updated.id ? updated : item))
        : reservations.filter((item) => item.id !== updated.id);

      setReservations(nextList);
      setBanner({
        kind: "message",
        tone: "success",
        text: messages.reception.notices.statusUpdated(
          messages.reception.statuses[updated.status],
          updated.time,
        ),
      });

      const currentRole = user?.role ?? "receptionist";
      const stillHasButtons =
        keepInCurrentFilter &&
        rowHasActionButtons(updated.status, currentRole);

      if (stillHasButtons) {
        setPendingFocusTarget({
          kind: "row",
          reservationId: updated.id,
          focusActionButton: true,
        });
      } else if (nextList.length > 0) {
        const nextCandidateIndex = keepInCurrentFilter
          ? previousIndex + 1
          : previousIndex;
        const nextRow =
          nextList[nextCandidateIndex] ??
          nextList[Math.max(0, nextList.length - 1)];
        if (nextRow) {
          setPendingFocusTarget({
            kind: "row",
            reservationId: nextRow.id,
            focusActionButton: false,
          });
        }
      }
    } catch (err) {
      const afterSet = new Set(updatingIdsRef.current);
      afterSet.delete(reservationId);
      updatingIdsRef.current = afterSet;
      setUpdatingReservationIds(new Set(afterSet));

      if (fromDialog) {
        isDialogSubmittingRef.current = false;
        setIsDialogSubmitting(false);
      }

      if (err instanceof ApiError && err.isAborted) {
        return;
      }

      if (err instanceof ApiError) {
        const isExpectedConflictOrAuthError =
          err.code === "INVALID_STATUS_TRANSITION" ||
          err.code === "RESERVATION_HAS_PAYMENT" ||
          err.code === "STATUS_CHANGE_MANAGER_ONLY" ||
          err.code === "FORBIDDEN" ||
          err.code === "NOT_FOUND";

        if (isExpectedConflictOrAuthError) {
          if (fromDialog) {
            setStatusDialogRequest(null);
            setDialogError(null);
          }
          setBanner({
            kind: "message",
            tone: "error",
            text: mapApiErrorToMessage(err),
          });
          if (
            err.code === "FORBIDDEN" ||
            err.code === "STATUS_CHANGE_MANAGER_ONLY"
          ) {
            void checkSessionNow();
          }
          setScheduleReloadNonce((n) => n + 1);
          return;
        }

        if (fromDialog) {
          setDialogError(mapApiErrorToMessage(err));
          return;
        }

        setBanner({
          kind: "message",
          tone: "error",
          text: mapApiErrorToMessage(err),
        });
        return;
      }

      if (fromDialog) {
        setDialogError(messages.errors.UNKNOWN_ERROR);
      } else {
        setBanner({
          kind: "message",
          tone: "error",
          text: messages.errors.UNKNOWN_ERROR,
        });
      }
    }
  };

  if (!user) {
    return null;
  }

  return (
    <div className="space-y-4 text-start">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h2
            ref={pageHeadingRef}
            tabIndex={-1}
            className="text-lg font-semibold text-slate-900 focus:outline-none"
          >
            {messages.reception.pageTitle}
          </h2>
          <p className="text-sm text-slate-600">
            {messages.reception.pageSubtitle}
          </p>
        </div>
      </div>

      {banner ? (
        <div
          role="status"
          aria-live="polite"
          className={
            banner.kind === "booking_created" || banner.tone === "success"
              ? "flex items-center justify-between gap-3 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-950"
              : banner.tone === "warning"
                ? "flex items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950"
                : banner.tone === "error"
                  ? "flex items-center justify-between gap-3 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-950"
                  : "flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-4 py-3 text-sm text-slate-800"
          }
        >
          <span>
            {banner.kind === "booking_created" ? (
              <>
                {messages.reception.notices.bookingCreatedPrefix}{" "}
                <span dir="ltr" className="font-medium">
                  {banner.date}
                </span>{" "}
                {messages.reception.notices.bookingCreatedAt}{" "}
                <span dir="ltr" className="font-medium">
                  {banner.time}
                </span>
                . {messages.reception.notices.bookingCreatedReferenceLabel}:{" "}
                <span dir="ltr" className="font-mono font-semibold">
                  {banner.reference}
                </span>
                .
                {banner.filtersReset
                  ? ` ${messages.reception.notices.bookingCreatedFiltersReset}`
                  : ""}
              </>
            ) : (
              banner.text
            )}
          </span>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="shrink-0 rounded-md border border-current/20 bg-white px-2.5 py-1 text-xs font-medium hover:bg-slate-50"
          >
            {messages.app.dismiss}
          </button>
        </div>
      ) : null}

      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
        <div className="order-2 lg:order-none">
          <BookingForm
            draft={draft}
            activeDoctors={activeDoctors}
            isLoadingDoctors={isLoadingDoctors}
            doctorsLoadError={doctorsLoadError}
            doctorNotice={doctorNotice}
            todayCairo={todayCairo}
            fieldErrors={fieldErrors}
            formError={formError}
            isSubmitting={isBookingSubmitting}
            refs={bookingRefs}
            onFieldChange={handleBookingFieldChange}
            onOpenAddDoctor={handleOpenAddDoctor}
            onRetryDoctors={() => setDoctorsReloadNonce((n) => n + 1)}
            onSubmit={(event) => void handleBookingSubmit(event)}
          />
        </div>

        <div className="order-1 lg:order-none">
          <DailySchedule
            userRole={user.role}
            doctors={doctors}
            reservations={reservations}
            filters={filters}
            todayCairo={todayCairo}
            isLoading={isLoadingSchedule}
            loadError={scheduleLoadError}
            highlight={highlight}
            selectedRowId={selectedRowId}
            updatingReservationIds={updatingReservationIds}
            rowRefs={rowRefs}
            editButtonRefs={editButtonRefs}
            onDateChange={updateScheduleDate}
            onShiftDate={(deltaDays) =>
              updateScheduleDate(addDaysToIsoDate(filters.date, deltaDays))
            }
            onResetToday={() => updateScheduleDate(todayCairo)}
            onDoctorFilterChange={(doctorId) => {
              clearBannerIfSuccessOrNotice();
              applyHighlightWithAutoClear(null);
              setFilters((prev) => ({ ...prev, doctorId }));
            }}
            onStatusFilterChange={(status) => {
              clearBannerIfSuccessOrNotice();
              applyHighlightWithAutoClear(null);
              setFilters((prev) => ({ ...prev, status }));
            }}
            onRetrySchedule={() => setScheduleReloadNonce((n) => n + 1)}
            onSelectRow={(reservationId) => {
              if (banner?.kind === "booking_created") {
                setBanner(null);
              }
              setSelectedRowId((prev) =>
                prev === reservationId ? null : reservationId,
              );
            }}
            onDirectStatusChange={(reservation, targetStatus) => {
              void applyServerStatusUpdate(
                reservation.id,
                targetStatus,
                false,
              );
            }}
            onOpenEditDialog={(reservation, doctorLabel, isDoctorInactive) => {
              if (reservation.status !== "booked") {
                return;
              }
              clearBannerIfSuccessOrNotice();
              editReturnFocusRef.current =
                editButtonRefs.current.get(reservation.id) ?? null;
              setEditTarget({
                reservation,
                doctorLabel,
                isDoctorInactive,
              });
            }}
            onOpenCancelDialog={(reservation, doctorLabel) => {
              clearBannerIfSuccessOrNotice();
              setDialogError(null);
              setStatusDialogRequest({
                kind: "cancel",
                reservationId: reservation.id,
                time: reservation.time,
                doctorLabel,
                fromStatus: "booked",
                toStatus: "cancelled",
              });
            }}
            onOpenCorrectionDialog={(reservation, doctorLabel, targetStatus) => {
              if (
                reservation.status !== "completed" &&
                reservation.status !== "no_show"
              ) {
                return;
              }
              clearBannerIfSuccessOrNotice();
              setDialogError(null);
              setStatusDialogRequest({
                kind: "correction",
                reservationId: reservation.id,
                time: reservation.time,
                doctorLabel,
                fromStatus: reservation.status,
                toStatus: targetStatus,
              });
            }}
          />
        </div>
      </div>

      <AddDoctorDialog
        isOpen={isAddDoctorOpen}
        onClose={() => setIsAddDoctorOpen(false)}
        onDoctorCreated={(doctor) => void handleDoctorCreated(doctor)}
        returnFocusRef={
          addDoctorReturnTarget === "date" ? dateInputRef : undefined
        }
      />

      <EditBookingDialog
        reservation={editTarget?.reservation ?? null}
        doctorLabel={editTarget?.doctorLabel ?? ""}
        isDoctorInactive={editTarget?.isDoctorInactive ?? false}
        todayCairo={todayCairo}
        returnFocusRef={editReturnFocusRef}
        onClose={() => setEditTarget(null)}
        onUpdated={(updated) => {
          clearSlice("billing:doctorBookings");
          editReturnFocusRef.current =
            editButtonRefs.current.get(updated.id) ?? pageHeadingRef.current;
          setEditTarget(null);
          setBanner({
            kind: "message",
            tone: "success",
            text: messages.reception.notices.bookingUpdated,
          });
          pendingPostLoadRef.current = {
            kind: "edited",
            reservationId: updated.id,
          };
          setScheduleReloadNonce((n) => n + 1);
        }}
        onLocked={(message) => {
          clearSlice("billing:doctorBookings");
          editReturnFocusRef.current = pageHeadingRef.current;
          setEditTarget(null);
          setBanner({
            kind: "message",
            tone: "error",
            text: message,
          });
          pendingPostLoadRef.current = { kind: "focus_heading" };
          setScheduleReloadNonce((n) => n + 1);
        }}
        onNotFound={() => {
          clearSlice("billing:doctorBookings");
          editReturnFocusRef.current = pageHeadingRef.current;
          setEditTarget(null);
          setBanner({
            kind: "message",
            tone: "neutral",
            text: messages.reception.notices.bookingNotFound,
          });
          pendingPostLoadRef.current = { kind: "focus_heading" };
          setScheduleReloadNonce((n) => n + 1);
        }}
      />

      <StatusActionDialog
        request={statusDialogRequest}
        isSubmitting={isDialogSubmitting}
        errorMessage={dialogError}
        onClose={() => {
          if (!isDialogSubmittingRef.current) {
            setStatusDialogRequest(null);
            setDialogError(null);
          }
        }}
        onConfirm={() => {
          if (!statusDialogRequest || isDialogSubmittingRef.current) {
            return;
          }
          void applyServerStatusUpdate(
            statusDialogRequest.reservationId,
            statusDialogRequest.toStatus,
            true,
          );
        }}
      />
    </div>
  );
}

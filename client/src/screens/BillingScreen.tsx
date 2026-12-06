import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, isAmbiguousTransactionError } from "../api/client";
import { listDoctors } from "../api/doctors";
import { listReservations } from "../api/reservations";
import {
  createTransactionRequest,
  getBillingLimits,
  listTransactions,
  voidTransactionRequest,
} from "../api/transactions";
import type {
  BillingLimits,
  CreateTransactionPayload,
  Doctor,
  ListTransactionsParams,
  PatientSource,
  PaymentMethod,
  TransactionListItem,
} from "../api/types";
import { useAuth } from "../auth/AuthContext";
import {
  extractExistingTransactionCount,
  extractVoidReasonFieldError,
  mapApiErrorToMessage,
  messages,
} from "../i18n/messages";
import {
  MAX_BILLING_RANGE_DAYS,
  countInclusiveCalendarDays,
  formatEgp,
} from "../utils/billingFormat";
import {
  mapServerTransactionValidationErrors,
  validateNewBillDraft,
  type NewBillFieldErrors,
  type NewBillFieldKey,
} from "../utils/billingValidation";
import { checkVoidReason } from "../utils/voidReasonValidation";
import {
  addDaysToIsoDate,
  getCairoTodayDate,
  isValidIsoDate,
} from "../utils/cairoDate";
import {
  useWorkspaceData,
  useWorkspaceSlice,
} from "../workspace/WorkspaceDataContext";
import { BillingControls } from "./billing/BillingControls";
import { BillingSummaryPanel } from "./billing/BillingSummaryPanel";
import { BillsList } from "./billing/BillsList";
import { NewBillCard } from "./billing/NewBillCard";
import {
  NewBillDialogs,
  type ConfirmSaveSummary,
} from "./billing/NewBillDialogs";
import { VoidBillDialog, type VoidBillTarget } from "./billing/VoidBillDialog";
import type {
  BillSavedBannerInfo,
  BillingDataState,
  BillingDateMode,
  BillingFiltersState,
  DoctorBookingsSliceState,
  DoctorDisplayInfo,
  DoctorFilterOption,
  NewBillDraftState,
} from "./billing/types";

const EMPTY_DOCTORS: Doctor[] = [];
const EMPTY_SEEN_DOCTOR_NAMES: Record<number, string> = {};
const EMPTY_BOOKINGS_SLICE: DoctorBookingsSliceState = {
  doctorId: null,
  date: null,
  reservations: [],
};
const AMBIGUOUS_DELAYED_RELOAD_MS = 5_000;
const MATCHING_BILL_WINDOW_MS = 10 * 60 * 1000;

function generateIdempotencyKey(): string {
  return crypto.randomUUID();
}

function createFreshNewBillDraft(
  businessDate: string,
  businessDateConfirmedFromServer = false,
): NewBillDraftState {
  return {
    doctorId: "",
    reservationId: null,
    amountInput: "",
    patientSource: null,
    clinicPercentInput: "",
    vezeetaPercentInput: "0",
    paymentMethod: null,
    idempotencyKey: generateIdempotencyKey(),
    businessDate,
    businessDateConfirmedFromServer,
    pendingDialog: "none",
    duplicateExistingCount: null,
    lockedState: null,
  };
}

function isDraftDirty(draft: NewBillDraftState): boolean {
  return (
    draft.doctorId !== "" ||
    draft.reservationId !== null ||
    draft.amountInput.trim() !== "" ||
    draft.patientSource !== null ||
    draft.clinicPercentInput.trim() !== "" ||
    (draft.patientSource === "vezeeta" &&
      draft.vezeetaPercentInput.trim() !== "0") ||
    draft.paymentMethod !== null
  );
}

function validateDateRange(
  fromDate: string,
  toDate: string,
  latestDate: string,
): string | null {
  if (!isValidIsoDate(fromDate) || !isValidIsoDate(toDate)) {
    return messages.billing.validation.invalidDate;
  }
  if (fromDate > toDate) {
    return messages.billing.validation.rangeOrderInvalid;
  }
  if (toDate > latestDate) {
    return messages.billing.validation.dateInFuture;
  }
  if (countInclusiveCalendarDays(fromDate, toDate) > MAX_BILLING_RANGE_DAYS) {
    return messages.billing.validation.rangeTooLong;
  }
  return null;
}

function clampToAllowedDate(
  requestedDate: string,
  earliestDate: string | null,
  latestDate: string,
): string {
  if (earliestDate !== null && requestedDate < earliestDate) {
    return earliestDate;
  }
  if (requestedDate > latestDate) {
    return latestDate;
  }
  return latestDate;
}

function linkAbortSignals(
  parentSignal: AbortSignal,
  localController: AbortController,
): () => void {
  if (parentSignal.aborted) {
    localController.abort();
    return () => {};
  }
  const onAbort = (): void => {
    localController.abort();
  };
  parentSignal.addEventListener("abort", onAbort, { once: true });
  return () => {
    parentSignal.removeEventListener("abort", onAbort);
  };
}

export function BillingScreen() {
  const { user, checkSessionNow } = useAuth();
  const { branchId, registerCleanup, runScopedRequest } = useWorkspaceData();

  const todayCairo = useMemo(() => getCairoTodayDate(), []);

  const initialFilters = useMemo<BillingFiltersState>(
    () => ({
      mode: "single",
      singleDate: todayCairo,
      fromDate: todayCairo,
      toDate: todayCairo,
      doctorId: null,
      paymentMethod: null,
      includeVoided: false,
    }),
    [todayCairo],
  );

  const initialData = useMemo<BillingDataState>(
    () => ({
      transactions: [],
      nextBeforeId: null,
      summary: null,
      dateWindow: null,
      loadedMode: "single",
    }),
    [],
  );

  const initialNewBillDraft = useMemo<NewBillDraftState>(
    () => createFreshNewBillDraft(todayCairo, false),
    [todayCairo],
  );

  const [doctors, setDoctors] = useWorkspaceSlice<Doctor[]>(
    "billing:doctors",
    EMPTY_DOCTORS,
  );
  const [seenDoctorNames, setSeenDoctorNames] = useWorkspaceSlice<
    Record<number, string>
  >("billing:seenDoctorNames", EMPTY_SEEN_DOCTOR_NAMES);
  const [filters, setFilters] = useWorkspaceSlice<BillingFiltersState>(
    "billing:filters",
    initialFilters,
  );
  const [data, setData] = useWorkspaceSlice<BillingDataState>(
    "billing:data",
    initialData,
  );
  const [limits, setLimits] = useWorkspaceSlice<BillingLimits | null>(
    "billing:limits",
    null,
  );
  const [newBillDraft, setNewBillDraft] =
    useWorkspaceSlice<NewBillDraftState>(
      "billing:newBillDraft",
      initialNewBillDraft,
    );
  const [doctorBookings, setDoctorBookings] =
    useWorkspaceSlice<DoctorBookingsSliceState>(
      "billing:doctorBookings",
      EMPTY_BOOKINGS_SLICE,
    );

  const [doctorsLoaded, setDoctorsLoaded] = useState(false);
  const [isLoadingDoctors, setIsLoadingDoctors] = useState(true);
  const [doctorsLoadError, setDoctorsLoadError] = useState<string | null>(null);
  const [doctorsReloadNonce, setDoctorsReloadNonce] = useState(0);

  const [isLoadingBookings, setIsLoadingBookings] = useState(false);
  const [bookingsLoadError, setBookingsLoadError] = useState<string | null>(
    null,
  );
  const [bookingsReloadNonce, setBookingsReloadNonce] = useState(0);

  const [isReloading, setIsReloading] = useState(true);
  const [reloadError, setReloadError] = useState<string | null>(null);
  const [noticeMessage, setNoticeMessage] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const [liveAnnouncement, setLiveAnnouncement] = useState("");
  const [shouldFocusBanner, setShouldFocusBanner] = useState(false);

  const [touchedFields, setTouchedFields] = useState<
    Partial<Record<NewBillFieldKey, boolean>>
  >({});
  const [serverFieldErrors, setServerFieldErrors] =
    useState<NewBillFieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [savedBanner, setSavedBanner] = useState<BillSavedBannerInfo | null>(
    null,
  );
  const [dateChangedNotice, setDateChangedNotice] = useState<string | null>(
    null,
  );
  const [isSubmittingBill, setIsSubmittingBill] = useState(false);
  const [pendingFocusField, setPendingFocusField] =
    useState<NewBillFieldKey | null>(null);

  const [voidTarget, setVoidTarget] = useState<VoidBillTarget | null>(null);
  const [voidReason, setVoidReason] = useState("");
  const [voidReasonTouched, setVoidReasonTouched] = useState(false);
  const [voidServerReasonError, setVoidServerReasonError] = useState<
    string | null
  >(null);
  const [voidFormError, setVoidFormError] = useState<string | null>(null);
  const [voidIsAmbiguous, setVoidIsAmbiguous] = useState(false);
  const [isVoiding, setIsVoiding] = useState(false);

  const doctorsRequestSeqRef = useRef(0);
  const bookingsRequestSeqRef = useRef(0);
  const activeBookingsControllerRef = useRef<AbortController | null>(null);
  const limitsFetchingRef = useRef(false);
  const listRequestSeqRef = useRef(0);
  const activeListControllerRef = useRef<AbortController | null>(null);
  const preserveNoticeOnNextReloadRef = useRef(false);
  const isSubmittingBillRef = useRef(false);
  const isVoidingRef = useRef(false);
  const activeVoidControllerRef = useRef<AbortController | null>(null);
  const ambiguousReloadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const errorBannerRef = useRef<HTMLDivElement | null>(null);
  const noticeBannerRef = useRef<HTMLDivElement | null>(null);
  const billsHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const voidReasonInputRef = useRef<HTMLTextAreaElement | null>(null);
  const voidReturnFocusRef = useRef<HTMLElement | null>(null);
  const doctorSelectRef = useRef<HTMLSelectElement | null>(null);
  const amountInputRef = useRef<HTMLInputElement | null>(null);
  const clinicPercentInputRef = useRef<HTMLInputElement | null>(null);
  const vezeetaPercentInputRef = useRef<HTMLInputElement | null>(null);
  const saveButtonRef = useRef<HTMLButtonElement | null>(null);

  const dataRef = useRef(data);
  dataRef.current = data;
  const filtersRef = useRef(filters);
  filtersRef.current = filters;
  const draftRef = useRef(newBillDraft);
  draftRef.current = newBillDraft;
  const limitsRef = useRef(limits);
  limitsRef.current = limits;

  const isManager = user?.role === "manager";
  const effectiveLatestDate = data.dateWindow?.latestDate ?? todayCairo;
  const effectiveEarliestDate =
    !isManager ? (data.dateWindow?.earliestDate ?? null) : null;

  const isRangeMode = isManager && filters.mode === "range";
  const rangeValidationError = isRangeMode
    ? validateDateRange(filters.fromDate, filters.toDate, effectiveLatestDate)
    : null;

  const clearAmbiguousReloadTimer = useCallback(() => {
    if (ambiguousReloadTimerRef.current !== null) {
      clearTimeout(ambiguousReloadTimerRef.current);
      ambiguousReloadTimerRef.current = null;
    }
  }, []);

  const resetVoidDialogState = useCallback(() => {
    setVoidTarget(null);
    setVoidReason("");
    setVoidReasonTouched(false);
    setVoidServerReasonError(null);
    setVoidFormError(null);
    setVoidIsAmbiguous(false);
  }, []);

  useEffect(() => {
    // Persist initial NewBillDraft (including its generated idempotencyKey)
    // inside WorkspaceDataProvider so it survives Reception <-> Billing navigation.
    setNewBillDraft((prev) => prev);
  }, [setNewBillDraft]);

  useEffect(() => {
    return registerCleanup(() => {
      activeListControllerRef.current?.abort();
      activeListControllerRef.current = null;
      activeBookingsControllerRef.current?.abort();
      activeBookingsControllerRef.current = null;
      activeVoidControllerRef.current?.abort();
      activeVoidControllerRef.current = null;
      isVoidingRef.current = false;
      setIsVoiding(false);
      resetVoidDialogState();
      clearAmbiguousReloadTimer();
    });
  }, [clearAmbiguousReloadTimer, registerCleanup, resetVoidDialogState]);

  const fetchBillingLimitsIfNeeded = useCallback(() => {
    if (!user || limitsRef.current !== null || limitsFetchingRef.current) {
      return;
    }
    limitsFetchingRef.current = true;
    void (async () => {
      try {
        const result = await runScopedRequest(async (signal) => {
          return await getBillingLimits(signal);
        });
        if (!result.ok) {
          return;
        }
        if (result.data !== null) {
          setLimits(result.data);
        }
      } catch {
        // Keep form usable without client-side max check when limits fetch fails
      } finally {
        limitsFetchingRef.current = false;
      }
    })();
  }, [runScopedRequest, setLimits, user]);

  useEffect(() => {
    fetchBillingLimitsIfNeeded();
  }, [fetchBillingLimitsIfNeeded]);

  const handleCairoDateRollover = useCallback(
    (newCairoDate: string) => {
      const currentDraft = draftRef.current;
      if (newCairoDate <= currentDraft.businessDate) {
        return;
      }

      if (currentDraft.lockedState !== null) {
        setNewBillDraft((prev) => ({
          ...prev,
          businessDate: newCairoDate,
          businessDateConfirmedFromServer: true,
          lockedState: prev.lockedState
            ? { ...prev.lockedState, startedOnEarlierDay: true }
            : null,
        }));
      } else {
        setNewBillDraft(createFreshNewBillDraft(newCairoDate, true));
        setDoctorBookings(EMPTY_BOOKINGS_SLICE);
        setTouchedFields({});
        setServerFieldErrors({});
        setFormError(null);
        setSavedBanner(null);
        setDateChangedNotice(messages.billing.newBill.dateChangedNotice);
        setLiveAnnouncement(messages.billing.newBill.dateChangedNotice);
      }

      if (
        filtersRef.current.mode === "single" &&
        filtersRef.current.singleDate === currentDraft.businessDate
      ) {
        setFilters((prev) => ({
          ...prev,
          singleDate: newCairoDate,
        }));
      } else {
        setReloadNonce((n) => n + 1);
      }
    },
    [setDoctorBookings, setFilters, setNewBillDraft],
  );

  // Sync draft businessDate with server dateWindow.latestDate & detect date rollover
  useEffect(() => {
    const serverLatest = data.dateWindow?.latestDate;
    if (!serverLatest) {
      return;
    }
    const currentDraft = draftRef.current;
    if (!currentDraft.businessDateConfirmedFromServer) {
      if (serverLatest > currentDraft.businessDate) {
        handleCairoDateRollover(serverLatest);
      } else {
        setNewBillDraft((prev) =>
          prev.businessDateConfirmedFromServer
            ? prev
            : {
                ...prev,
                businessDate: serverLatest,
                businessDateConfirmedFromServer: true,
              },
        );
      }
      return;
    }

    if (serverLatest > currentDraft.businessDate) {
      handleCairoDateRollover(serverLatest);
    }
  }, [data.dateWindow?.latestDate, handleCairoDateRollover, setNewBillDraft]);

  // Check for Cairo date change on window focus
  useEffect(() => {
    const onWindowFocus = (): void => {
      const currentCairoToday = getCairoTodayDate();
      if (currentCairoToday > draftRef.current.businessDate) {
        handleCairoDateRollover(currentCairoToday);
      }
    };

    window.addEventListener("focus", onWindowFocus);
    return () => {
      window.removeEventListener("focus", onWindowFocus);
    };
  }, [handleCairoDateRollover]);

  const mergeSeenDoctorNames = useCallback(
    (entries: ReadonlyArray<{ id: number; name: string }>) => {
      if (entries.length === 0) {
        return;
      }
      setSeenDoctorNames((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const entry of entries) {
          if (next[entry.id] !== entry.name) {
            next[entry.id] = entry.name;
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    },
    [setSeenDoctorNames],
  );

  // Load branch doctors for the filter dropdown, New bill dropdown, and name lookup
  useEffect(() => {
    if (!user) {
      return;
    }
    const seq = doctorsRequestSeqRef.current + 1;
    doctorsRequestSeqRef.current = seq;
    setDoctorsLoaded(false);
    setIsLoadingDoctors(true);
    setDoctorsLoadError(null);

    void (async () => {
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
          return;
        }

        setDoctors(result.data);
        setDoctorsLoaded(true);
        setIsLoadingDoctors(false);
        setDoctorsLoadError(null);
        mergeSeenDoctorNames(
          result.data.map((doctor) => ({ id: doctor.id, name: doctor.name })),
        );
      } catch (err) {
        if (seq !== doctorsRequestSeqRef.current) {
          return;
        }
        if (err instanceof ApiError && err.isAborted) {
          return;
        }
        setDoctorsLoaded(false);
        setIsLoadingDoctors(false);
        if (err instanceof ApiError && err.status === 401) {
          return;
        }
        setDoctorsLoadError(
          err instanceof ApiError
            ? mapApiErrorToMessage(err)
            : messages.errors.UNKNOWN_ERROR,
        );
      }
    })();
  }, [
    branchId,
    doctorsReloadNonce,
    mergeSeenDoctorNames,
    runScopedRequest,
    setDoctors,
    user,
  ]);

  // Load today's billable bookings for the selected doctor in the New bill form
  const selectedNewBillDoctorId = useMemo(() => {
    const parsed = Number(newBillDraft.doctorId);
    return newBillDraft.doctorId !== "" &&
      Number.isSafeInteger(parsed) &&
      parsed > 0
      ? parsed
      : null;
  }, [newBillDraft.doctorId]);

  useEffect(() => {
    if (!user || selectedNewBillDoctorId === null || isRangeMode) {
      activeBookingsControllerRef.current?.abort();
      activeBookingsControllerRef.current = null;
      bookingsRequestSeqRef.current += 1;
      setIsLoadingBookings(false);
      setBookingsLoadError(null);
      if (selectedNewBillDoctorId === null) {
        setDoctorBookings(EMPTY_BOOKINGS_SLICE);
      }
      return;
    }

    activeBookingsControllerRef.current?.abort();
    const requestController = new AbortController();
    activeBookingsControllerRef.current = requestController;

    const seq = bookingsRequestSeqRef.current + 1;
    bookingsRequestSeqRef.current = seq;
    setIsLoadingBookings(true);
    setBookingsLoadError(null);

    const targetDoctorId = selectedNewBillDoctorId;
    const targetDate = effectiveLatestDate;

    void (async () => {
      try {
        const result = await runScopedRequest(async (branchSignal) => {
          const unlink = linkAbortSignals(branchSignal, requestController);
          try {
            return await listReservations(
              {
                branchId,
                date: targetDate,
                doctorId: targetDoctorId,
              },
              requestController.signal,
            );
          } finally {
            unlink();
          }
        });

        if (
          !result.ok ||
          seq !== bookingsRequestSeqRef.current ||
          requestController.signal.aborted
        ) {
          return;
        }

        if (activeBookingsControllerRef.current === requestController) {
          activeBookingsControllerRef.current = null;
        }

        const billable = result.data
          .filter((res) => res.status !== "cancelled")
          .sort((a, b) => a.time.localeCompare(b.time) || a.id - b.id);

        setDoctorBookings({
          doctorId: targetDoctorId,
          date: targetDate,
          reservations: billable,
        });
        setIsLoadingBookings(false);
        setBookingsLoadError(null);
      } catch (err) {
        if (
          seq !== bookingsRequestSeqRef.current ||
          requestController.signal.aborted ||
          (err instanceof ApiError && err.isAborted)
        ) {
          return;
        }

        if (activeBookingsControllerRef.current === requestController) {
          activeBookingsControllerRef.current = null;
        }

        setIsLoadingBookings(false);
        if (err instanceof ApiError && err.status === 401) {
          return;
        }

        setDoctorBookings({
          doctorId: targetDoctorId,
          date: targetDate,
          reservations: [],
        });
        setBookingsLoadError(
          err instanceof ApiError
            ? mapApiErrorToMessage(err)
            : messages.errors.UNKNOWN_ERROR,
        );
      }
    })();
  }, [
    bookingsReloadNonce,
    branchId,
    effectiveLatestDate,
    isRangeMode,
    runScopedRequest,
    selectedNewBillDoctorId,
    setDoctorBookings,
    user,
  ]);

  // Reload transactions + summary whenever mode, dates, filters, or reloadNonce change
  useEffect(() => {
    if (!user) {
      return;
    }

    if (isRangeMode && rangeValidationError !== null) {
      activeListControllerRef.current?.abort();
      activeListControllerRef.current = null;
      listRequestSeqRef.current += 1;
      setIsReloading(false);
      setIsLoadingMore(false);
      return;
    }

    activeListControllerRef.current?.abort();
    const requestController = new AbortController();
    activeListControllerRef.current = requestController;

    const seq = listRequestSeqRef.current + 1;
    listRequestSeqRef.current = seq;

    const preserveNotice = preserveNoticeOnNextReloadRef.current;
    preserveNoticeOnNextReloadRef.current = false;

    setIsReloading(true);
    setIsLoadingMore(false);
    setLoadMoreError(null);
    setReloadError(null);
    if (!preserveNotice) {
      setNoticeMessage(null);
      setShouldFocusBanner(false);
    }

    const requestMode: BillingDateMode = isRangeMode ? "range" : "single";
    const queryParams: ListTransactionsParams = {
      branchId,
      ...(requestMode === "range"
        ? {
            fromDate: filters.fromDate,
            toDate: filters.toDate,
          }
        : {
            date: filters.singleDate,
          }),
      ...(filters.doctorId !== null ? { doctorId: filters.doctorId } : {}),
      ...(filters.paymentMethod !== null
        ? { paymentMethod: filters.paymentMethod }
        : {}),
      ...(user.role === "manager" && filters.includeVoided
        ? { includeVoided: true }
        : {}),
    };

    void (async () => {
      try {
        const result = await runScopedRequest(async (branchSignal) => {
          const unlink = linkAbortSignals(branchSignal, requestController);
          try {
            return await listTransactions(
              queryParams,
              requestController.signal,
            );
          } finally {
            unlink();
          }
        });

        if (
          !result.ok ||
          seq !== listRequestSeqRef.current ||
          requestController.signal.aborted
        ) {
          return;
        }

        if (activeListControllerRef.current === requestController) {
          activeListControllerRef.current = null;
        }

        setData({
          transactions: result.data.transactions,
          nextBeforeId: result.data.nextBeforeId,
          summary: result.data.summary,
          dateWindow: result.data.dateWindow,
          loadedMode: requestMode,
        });
        mergeSeenDoctorNames(
          result.data.summary.byDoctor.map((doc) => ({
            id: doc.doctorId,
            name: doc.doctorName,
          })),
        );
        setIsReloading(false);
        setReloadError(null);
        if (!preserveNotice) {
          setNoticeMessage(null);
        }
      } catch (err) {
        if (
          seq !== listRequestSeqRef.current ||
          requestController.signal.aborted ||
          (err instanceof ApiError && err.isAborted)
        ) {
          return;
        }

        if (activeListControllerRef.current === requestController) {
          activeListControllerRef.current = null;
        }

        setIsReloading(false);

        if (err instanceof ApiError && err.status === 401) {
          return;
        }

        // Clear stale bills and summary on reload failure so no prior-query figures remain
        setData((prev) => ({
          ...prev,
          transactions: [],
          nextBeforeId: null,
          summary: null,
          loadedMode: requestMode,
        }));

        if (err instanceof ApiError && err.code === "DATE_OUT_OF_WINDOW") {
          const msg = mapApiErrorToMessage(err);
          const currentWindow = dataRef.current.dateWindow;
          const clampedDate = clampToAllowedDate(
            filters.singleDate,
            currentWindow?.earliestDate ?? null,
            currentWindow?.latestDate ?? todayCairo,
          );
          if (clampedDate !== filters.singleDate) {
            preserveNoticeOnNextReloadRef.current = true;
            setFilters((prev) => ({
              ...prev,
              mode: "single",
              singleDate: clampedDate,
            }));
          }
          setNoticeMessage(msg);
          setLiveAnnouncement(msg);
          setShouldFocusBanner(true);
          return;
        }

        if (err instanceof ApiError && err.code === "MANAGER_ONLY_OPTION") {
          const msg = mapApiErrorToMessage(err);
          if (filters.mode !== "single" || filters.includeVoided) {
            preserveNoticeOnNextReloadRef.current = true;
            setFilters((prev) => ({
              ...prev,
              mode: "single",
              includeVoided: false,
            }));
          }
          setNoticeMessage(msg);
          setLiveAnnouncement(msg);
          setShouldFocusBanner(true);
          return;
        }

        const msg =
          err instanceof ApiError
            ? mapApiErrorToMessage(err)
            : messages.errors.UNKNOWN_ERROR;
        setNoticeMessage(null);
        setReloadError(msg);
        setLiveAnnouncement(msg);
        setShouldFocusBanner(true);
      }
    })();
  }, [
    branchId,
    filters.doctorId,
    filters.fromDate,
    filters.includeVoided,
    filters.paymentMethod,
    filters.singleDate,
    filters.toDate,
    isRangeMode,
    mergeSeenDoctorNames,
    rangeValidationError,
    reloadNonce,
    runScopedRequest,
    setData,
    setFilters,
    todayCairo,
    user,
  ]);

  useEffect(() => {
    if (!shouldFocusBanner) {
      return;
    }
    if (reloadError !== null) {
      setShouldFocusBanner(false);
      errorBannerRef.current?.focus();
    } else if (noticeMessage !== null) {
      setShouldFocusBanner(false);
      noticeBannerRef.current?.focus();
    }
  }, [noticeMessage, reloadError, shouldFocusBanner]);

  // Focus target field on New bill form when requested
  useEffect(() => {
    if (!pendingFocusField || isSubmittingBill) {
      return;
    }
    if (pendingFocusField === "doctorId" && isLoadingDoctors) {
      return;
    }
    const target = pendingFocusField;
    setPendingFocusField(null);

    switch (target) {
      case "doctorId":
        doctorSelectRef.current?.focus();
        break;
      case "amount":
        amountInputRef.current?.focus();
        break;
      case "clinicPercent":
        clinicPercentInputRef.current?.focus();
        break;
      case "vezeetaPercent":
        vezeetaPercentInputRef.current?.focus();
        break;
      default:
        break;
    }
  }, [isLoadingDoctors, isSubmittingBill, pendingFocusField]);

  const doctorsById = useMemo(
    () => new Map<number, Doctor>(doctors.map((doctor) => [doctor.id, doctor])),
    [doctors],
  );

  const activeDoctors = useMemo(
    () => doctors.filter((doctor) => doctor.active),
    [doctors],
  );

  const byDoctorNameMap = useMemo(() => {
    const map = new Map<number, string>();
    for (const entry of data.summary?.byDoctor ?? []) {
      map.set(entry.doctorId, entry.doctorName);
    }
    return map;
  }, [data.summary]);

  const resolveDoctorDisplay = useCallback(
    (doctorId: number): DoctorDisplayInfo => {
      const fromDoctors = doctorsById.get(doctorId);
      if (fromDoctors !== undefined) {
        return {
          name: fromDoctors.name,
          inactive: !fromDoctors.active,
        };
      }

      const fromSummary = byDoctorNameMap.get(doctorId);
      if (fromSummary !== undefined) {
        return {
          name: fromSummary,
          inactive: doctorsLoaded,
        };
      }

      const fromSeen = seenDoctorNames[doctorId];
      if (fromSeen !== undefined) {
        return {
          name: fromSeen,
          inactive: doctorsLoaded,
        };
      }

      return {
        name: messages.billing.list.inactiveDoctorFallback,
        inactive: true,
      };
    },
    [byDoctorNameMap, doctorsById, doctorsLoaded, seenDoctorNames],
  );

  const doctorOptions = useMemo<DoctorFilterOption[]>(() => {
    const options: DoctorFilterOption[] = doctors.map((doctor) => ({
      id: doctor.id,
      name: doctor.name,
      specialty: doctor.specialty,
      active: doctor.active,
    }));

    if (
      filters.doctorId !== null &&
      !doctorsById.has(filters.doctorId)
    ) {
      const resolved = resolveDoctorDisplay(filters.doctorId);
      options.push({
        id: filters.doctorId,
        name: resolved.name,
        specialty: null,
        active: false,
      });
    }

    return options;
  }, [doctors, doctorsById, filters.doctorId, resolveDoctorDisplay]);

  const currentDoctorBookings = useMemo(() => {
    if (
      selectedNewBillDoctorId === null ||
      doctorBookings.doctorId !== selectedNewBillDoctorId ||
      doctorBookings.date !== effectiveLatestDate
    ) {
      return [];
    }
    return doctorBookings.reservations;
  }, [
    doctorBookings.date,
    doctorBookings.doctorId,
    doctorBookings.reservations,
    effectiveLatestDate,
    selectedNewBillDoctorId,
  ]);

  const billedReservationRefs = useMemo(() => {
    const set = new Set<string>();
    if (
      data.loadedMode !== "single" ||
      filters.singleDate !== effectiveLatestDate
    ) {
      return set;
    }
    for (const bill of data.transactions) {
      if (!bill.voided && bill.reservationReference !== null) {
        set.add(bill.reservationReference);
      }
    }
    return set;
  }, [
    data.loadedMode,
    data.transactions,
    effectiveLatestDate,
    filters.singleDate,
  ]);

  const newBillValidation = useMemo(
    () =>
      validateNewBillDraft(
        {
          doctorId: newBillDraft.doctorId,
          reservationId: newBillDraft.reservationId,
          amountInput: newBillDraft.amountInput,
          patientSource: newBillDraft.patientSource,
          clinicPercentInput: newBillDraft.clinicPercentInput,
          vezeetaPercentInput: newBillDraft.vezeetaPercentInput,
          paymentMethod: newBillDraft.paymentMethod,
        },
        limits?.maxTransactionAmountEgp ?? null,
      ),
    [limits?.maxTransactionAmountEgp, newBillDraft],
  );

  const matchingBillFound = useMemo(() => {
    const locked = newBillDraft.lockedState;
    if (!locked || data.loadedMode !== "single") {
      return false;
    }
    const p = locked.payload;
    return data.transactions.some((bill) => {
      if (
        bill.voided ||
        bill.doctorId !== p.doctorId ||
        bill.amount !== p.amount ||
        bill.paymentMethod !== p.paymentMethod ||
        bill.patientSource !== p.patientSource ||
        bill.reservationId !== p.reservationId ||
        bill.clinicRateBp !== p.clinicRateBp ||
        bill.platformRateBp !== p.platformRateBp
      ) {
        return false;
      }
      const createdMs = Date.parse(bill.createdAt);
      if (Number.isNaN(createdMs)) {
        return false;
      }
      return (
        Math.abs(createdMs - locked.lockedAtMs) <= MATCHING_BILL_WINDOW_MS
      );
    });
  }, [data.loadedMode, data.transactions, newBillDraft.lockedState]);

  const clearBannerForUserAction = (): void => {
    preserveNoticeOnNextReloadRef.current = false;
    setReloadError(null);
    setNoticeMessage(null);
    setLiveAnnouncement("");
  };

  const handleModeChange = (nextMode: BillingDateMode): void => {
    if (!isManager || filters.mode === nextMode) {
      return;
    }
    clearBannerForUserAction();
    setFilters((prev) =>
      nextMode === "range"
        ? {
            ...prev,
            mode: "range",
            fromDate: prev.singleDate,
            toDate: prev.singleDate,
          }
        : {
            ...prev,
            mode: "single",
          },
    );
  };

  const handleSingleDateChange = (nextDate: string): void => {
    clearBannerForUserAction();
    setFilters((prev) => ({
      ...prev,
      singleDate: nextDate,
    }));
  };

  const handleShiftSingleDate = (deltaDays: number): void => {
    const nextDate = addDaysToIsoDate(filters.singleDate, deltaDays);
    if (
      effectiveEarliestDate !== null &&
      nextDate < effectiveEarliestDate
    ) {
      return;
    }
    if (nextDate > effectiveLatestDate) {
      return;
    }
    clearBannerForUserAction();
    setFilters((prev) => ({
      ...prev,
      singleDate: nextDate,
    }));
  };

  const handleResetToday = (): void => {
    if (filters.singleDate === effectiveLatestDate) {
      return;
    }
    clearBannerForUserAction();
    setFilters((prev) => ({
      ...prev,
      singleDate: effectiveLatestDate,
    }));
  };

  const handleFromDateChange = (nextFromDate: string): void => {
    clearBannerForUserAction();
    setFilters((prev) => ({
      ...prev,
      fromDate: nextFromDate,
    }));
  };

  const handleToDateChange = (nextToDate: string): void => {
    clearBannerForUserAction();
    setFilters((prev) => ({
      ...prev,
      toDate: nextToDate,
    }));
  };

  const handleDoctorFilterChange = (doctorId: number | null): void => {
    clearBannerForUserAction();
    setFilters((prev) => ({
      ...prev,
      doctorId,
    }));
  };

  const handlePaymentMethodFilterChange = (
    paymentMethod: PaymentMethod | null,
  ): void => {
    clearBannerForUserAction();
    setFilters((prev) => ({
      ...prev,
      paymentMethod,
    }));
  };

  const handleIncludeVoidedChange = (includeVoided: boolean): void => {
    if (!isManager) {
      return;
    }
    clearBannerForUserAction();
    setFilters((prev) => ({
      ...prev,
      includeVoided,
    }));
  };

  const handleClearFilters = (): void => {
    if (filters.doctorId === null && filters.paymentMethod === null) {
      return;
    }
    clearBannerForUserAction();
    setFilters((prev) => ({
      ...prev,
      doctorId: null,
      paymentMethod: null,
    }));
  };

  const handleRefresh = (): void => {
    clearBannerForUserAction();
    setReloadNonce((n) => n + 1);
  };

  const handleLoadMore = async (): Promise<void> => {
    if (!user || isReloading || isLoadingMore) {
      return;
    }
    const cursor = data.nextBeforeId;
    if (cursor === null) {
      return;
    }

    activeListControllerRef.current?.abort();
    const requestController = new AbortController();
    activeListControllerRef.current = requestController;

    const seq = listRequestSeqRef.current + 1;
    listRequestSeqRef.current = seq;

    setIsLoadingMore(true);
    setLoadMoreError(null);

    const queryParams: ListTransactionsParams = {
      branchId,
      ...(isRangeMode
        ? {
            fromDate: filters.fromDate,
            toDate: filters.toDate,
          }
        : {
            date: filters.singleDate,
          }),
      ...(filters.doctorId !== null ? { doctorId: filters.doctorId } : {}),
      ...(filters.paymentMethod !== null
        ? { paymentMethod: filters.paymentMethod }
        : {}),
      ...(user.role === "manager" && filters.includeVoided
        ? { includeVoided: true }
        : {}),
      beforeId: cursor,
    };

    try {
      const result = await runScopedRequest(async (branchSignal) => {
        const unlink = linkAbortSignals(branchSignal, requestController);
        try {
          return await listTransactions(queryParams, requestController.signal);
        } finally {
          unlink();
        }
      });

      if (
        !result.ok ||
        seq !== listRequestSeqRef.current ||
        requestController.signal.aborted
      ) {
        return;
      }

      if (activeListControllerRef.current === requestController) {
        activeListControllerRef.current = null;
      }

      setData((prev) => {
        const existingIds = new Set(prev.transactions.map((item) => item.id));
        const appended = result.data.transactions.filter(
          (item) => !existingIds.has(item.id),
        );
        return {
          ...prev,
          transactions: [...prev.transactions, ...appended],
          nextBeforeId: result.data.nextBeforeId,
          dateWindow: result.data.dateWindow,
          // Never change or replace prev.summary when paging
        };
      });
      setIsLoadingMore(false);
    } catch (err) {
      if (
        seq !== listRequestSeqRef.current ||
        requestController.signal.aborted ||
        (err instanceof ApiError && err.isAborted)
      ) {
        return;
      }

      if (activeListControllerRef.current === requestController) {
        activeListControllerRef.current = null;
      }

      setIsLoadingMore(false);

      if (err instanceof ApiError && err.status === 401) {
        return;
      }

      setLoadMoreError(
        err instanceof ApiError
          ? mapApiErrorToMessage(err)
          : messages.errors.UNKNOWN_ERROR,
      );
    }
  };

  // --- New Bill Form Handlers ---

  const clearServerFieldError = (field: NewBillFieldKey): void => {
    setServerFieldErrors((prev) => {
      if (!prev[field]) {
        return prev;
      }
      const next = { ...prev };
      delete next[field];
      return next;
    });
  };

  const resetFormToNewBill = useCallback(
    (nextBusinessDate: string, confirmedFromServer: boolean) => {
      clearAmbiguousReloadTimer();
      setNewBillDraft(
        createFreshNewBillDraft(nextBusinessDate, confirmedFromServer),
      );
      setDoctorBookings(EMPTY_BOOKINGS_SLICE);
      setTouchedFields({});
      setServerFieldErrors({});
      setFormError(null);
    },
    [clearAmbiguousReloadTimer, setDoctorBookings, setNewBillDraft],
  );

  const switchListToTodayForBill = useCallback(
    (
      targetDate: string,
      billDoctorId: number,
      billPaymentMethod: PaymentMethod,
    ): { filtersChanged: boolean; clearedFilters: boolean } => {
      const current = filtersRef.current;
      const modeChanged = current.mode !== "single";
      const dateChanged = current.singleDate !== targetDate;
      const doctorCleared =
        current.doctorId !== null && current.doctorId !== billDoctorId;
      const methodCleared =
        current.paymentMethod !== null &&
        current.paymentMethod !== billPaymentMethod;
      const filtersChanged =
        modeChanged || dateChanged || doctorCleared || methodCleared;
      const clearedFilters = doctorCleared || methodCleared;

      activeListControllerRef.current?.abort();
      activeListControllerRef.current = null;

      if (filtersChanged) {
        preserveNoticeOnNextReloadRef.current = true;
        setFilters((prev) => ({
          ...prev,
          mode: "single",
          singleDate: targetDate,
          doctorId: doctorCleared ? null : prev.doctorId,
          paymentMethod: methodCleared ? null : prev.paymentMethod,
        }));
      }

      setReloadNonce((n) => n + 1);
      return { filtersChanged, clearedFilters };
    },
    [setFilters],
  );

  const submitBillPayload = async (
    payload: CreateTransactionPayload,
    meta: {
      doctorName: string;
      linkedBookingReference: string | null;
      linkedBookingTime: string | null;
    },
  ): Promise<void> => {
    if (isSubmittingBillRef.current) {
      return;
    }

    isSubmittingBillRef.current = true;
    setIsSubmittingBill(true);
    setFormError(null);
    setServerFieldErrors({});

    try {
      const result = await runScopedRequest(async (signal) => {
        return await createTransactionRequest(payload, signal);
      });

      if (!result.ok) {
        isSubmittingBillRef.current = false;
        setIsSubmittingBill(false);
        return;
      }

      isSubmittingBillRef.current = false;
      setIsSubmittingBill(false);

      const created = result.data;
      const targetToday = created.businessDate || effectiveLatestDate;
      const { filtersChanged, clearedFilters } = switchListToTodayForBill(
        targetToday,
        created.doctorId,
        created.paymentMethod,
      );

      if (filtersChanged) {
        setNoticeMessage(
          clearedFilters
            ? messages.billing.newBill.notices.switchedToTodayAndClearedFilters
            : messages.billing.newBill.notices.switchedToToday,
        );
      } else {
        setNoticeMessage(null);
      }

      setSavedBanner({
        reference: created.reference,
        amount: created.amount,
        clinicAmount: created.clinicAmount,
        platformAmount: created.platformAmount,
        doctorAmount: created.doctorAmount,
        filtersChanged,
        clearedFilters,
      });

      const savedAnnouncement =
        messages.billing.newBill.notices.billSavedAnnouncement(
          created.reference,
          formatEgp(created.amount),
        );
      const filterAnnouncement = clearedFilters
        ? ` ${messages.billing.newBill.notices.switchedToTodayAndClearedFilters}`
        : filtersChanged
          ? ` ${messages.billing.newBill.notices.switchedToToday}`
          : "";
      setLiveAnnouncement(`${savedAnnouncement}${filterAnnouncement}`);
      setDateChangedNotice(null);

      resetFormToNewBill(
        targetToday,
        draftRef.current.businessDateConfirmedFromServer ||
          dataRef.current.dateWindow !== null,
      );
      setPendingFocusField("doctorId");
    } catch (err) {
      isSubmittingBillRef.current = false;
      setIsSubmittingBill(false);

      if (err instanceof ApiError && err.isAborted) {
        return;
      }

      if (err instanceof ApiError && err.status === 401) {
        return;
      }

      if (isAmbiguousTransactionError(err)) {
        const lockedAtMs = Date.now();
        setSavedBanner(null);
        setNewBillDraft((prev) => ({
          ...prev,
          pendingDialog: "none",
          duplicateExistingCount: null,
          lockedState: {
            payload,
            doctorName: meta.doctorName,
            linkedBookingReference: meta.linkedBookingReference,
            linkedBookingTime: meta.linkedBookingTime,
            lockedAtMs,
            startedOnEarlierDay:
              prev.lockedState?.startedOnEarlierDay ?? false,
            keyReusedError: false,
          },
        }));

        const { filtersChanged, clearedFilters } = switchListToTodayForBill(
          effectiveLatestDate,
          payload.doctorId,
          payload.paymentMethod,
        );

        const filterMsg = clearedFilters
          ? messages.billing.newBill.notices.switchedToTodayAndClearedFilters
          : filtersChanged
            ? messages.billing.newBill.notices.switchedToToday
            : null;
        if (filterMsg) {
          setNoticeMessage(filterMsg);
        }
        setLiveAnnouncement(
          filterMsg
            ? `${messages.billing.newBill.ambiguous.bannerTitle} ${filterMsg}`
            : messages.billing.newBill.ambiguous.bannerTitle,
        );

        clearAmbiguousReloadTimer();
        ambiguousReloadTimerRef.current = setTimeout(() => {
          ambiguousReloadTimerRef.current = null;
          if (draftRef.current.lockedState !== null) {
            setReloadNonce((n) => n + 1);
          }
        }, AMBIGUOUS_DELAYED_RELOAD_MS);
        return;
      }

      if (err instanceof ApiError) {
        if (err.code === "RESERVATION_ALREADY_BILLED") {
          const existingCount = extractExistingTransactionCount(err.details);
          setNewBillDraft((prev) => ({
            ...prev,
            pendingDialog: "confirm_duplicate",
            duplicateExistingCount: existingCount,
          }));
          return;
        }

        if (err.code === "IDEMPOTENCY_KEY_REUSED") {
          if (draftRef.current.lockedState !== null) {
            setNewBillDraft((prev) => ({
              ...prev,
              pendingDialog: "none",
              lockedState: prev.lockedState
                ? { ...prev.lockedState, keyReusedError: true }
                : null,
            }));
            setLiveAnnouncement(messages.errors.IDEMPOTENCY_KEY_REUSED);
            return;
          }

          resetFormToNewBill(
            effectiveLatestDate,
            draftRef.current.businessDateConfirmedFromServer,
          );
          setFormError(messages.errors.IDEMPOTENCY_KEY_REUSED);
          setLiveAnnouncement(messages.errors.IDEMPOTENCY_KEY_REUSED);
          setPendingFocusField("doctorId");
          return;
        }

        if (err.code === "RESERVATION_CANCELLED") {
          setNewBillDraft((prev) => ({
            ...prev,
            pendingDialog: "none",
            duplicateExistingCount: null,
            reservationId: null,
          }));
          setFormError(mapApiErrorToMessage(err));
          setLiveAnnouncement(mapApiErrorToMessage(err));
          setBookingsReloadNonce((n) => n + 1);
          return;
        }

        if (
          err.code === "DOCTOR_INACTIVE" ||
          err.code === "DOCTOR_NOT_FOUND"
        ) {
          const msg =
            err.code === "DOCTOR_INACTIVE"
              ? messages.billing.newBill.validation.doctorInactiveBilling
              : mapApiErrorToMessage(err);
          setNewBillDraft((prev) => ({
            ...prev,
            pendingDialog: "none",
            duplicateExistingCount: null,
            doctorId: "",
            reservationId: null,
          }));
          setDoctorBookings(EMPTY_BOOKINGS_SLICE);
          setFormError(msg);
          setLiveAnnouncement(msg);
          setDoctorsReloadNonce((n) => n + 1);
          setPendingFocusField("doctorId");
          return;
        }

        if (err.code === "VALIDATION_ERROR") {
          const mapped = mapServerTransactionValidationErrors(
            err,
            payload.patientSource === "vezeeta",
          );
          setNewBillDraft((prev) => ({
            ...prev,
            pendingDialog: "none",
            duplicateExistingCount: null,
          }));
          setServerFieldErrors(mapped.fieldErrors);
          setFormError(mapped.formError);
          setLiveAnnouncement(
            mapped.formError ??
              Object.values(mapped.fieldErrors)[0] ??
              messages.errors.VALIDATION_ERROR,
          );
          if (mapped.firstErrorField) {
            setPendingFocusField(mapped.firstErrorField);
          }
          return;
        }

        const msg = mapApiErrorToMessage(err);
        setNewBillDraft((prev) => ({
          ...prev,
          pendingDialog: "none",
          duplicateExistingCount: null,
        }));
        setFormError(msg);
        setLiveAnnouncement(msg);
        return;
      }

      setNewBillDraft((prev) => ({
        ...prev,
        pendingDialog: "none",
        duplicateExistingCount: null,
      }));
      setFormError(messages.errors.UNKNOWN_ERROR);
      setLiveAnnouncement(messages.errors.UNKNOWN_ERROR);
    }
  };

  const confirmSaveSummary = useMemo<ConfirmSaveSummary | null>(() => {
    if (!newBillValidation.validatedFields) {
      return null;
    }
    const fields = newBillValidation.validatedFields;
    const doctorInfo = resolveDoctorDisplay(fields.doctorId);
    const linkedBooking =
      fields.reservationId !== null
        ? currentDoctorBookings.find((b) => b.id === fields.reservationId) ??
          null
        : null;

    return {
      doctorName: doctorInfo.name,
      bookingReference: linkedBooking ? linkedBooking.reference : null,
      bookingTime: linkedBooking ? linkedBooking.time : null,
      amount: fields.amount,
      patientSource: fields.patientSource,
      paymentMethod: fields.paymentMethod,
      clinicRateBp: fields.clinicRateBp,
      platformRateBp: fields.platformRateBp,
    };
  }, [
    currentDoctorBookings,
    newBillValidation.validatedFields,
    resolveDoctorDisplay,
  ]);

  const handleConfirmSave = (): void => {
    const fields = newBillValidation.validatedFields;
    if (!fields || !confirmSaveSummary) {
      return;
    }
    const payload: CreateTransactionPayload = {
      branchId,
      idempotencyKey: newBillDraft.idempotencyKey,
      doctorId: fields.doctorId,
      reservationId: fields.reservationId,
      amount: fields.amount,
      patientSource: fields.patientSource,
      clinicRateBp: fields.clinicRateBp,
      platformRateBp: fields.platformRateBp,
      paymentMethod: fields.paymentMethod,
    };
    void submitBillPayload(payload, {
      doctorName: confirmSaveSummary.doctorName,
      linkedBookingReference: confirmSaveSummary.bookingReference,
      linkedBookingTime: confirmSaveSummary.bookingTime,
    });
  };

  const handleConfirmDuplicate = (): void => {
    const fields = newBillValidation.validatedFields;
    if (!fields || !confirmSaveSummary) {
      return;
    }
    const payload: CreateTransactionPayload = {
      branchId,
      idempotencyKey: newBillDraft.idempotencyKey,
      doctorId: fields.doctorId,
      reservationId: fields.reservationId,
      amount: fields.amount,
      patientSource: fields.patientSource,
      clinicRateBp: fields.clinicRateBp,
      platformRateBp: fields.platformRateBp,
      paymentMethod: fields.paymentMethod,
      confirmDuplicate: true,
    };
    void submitBillPayload(payload, {
      doctorName: confirmSaveSummary.doctorName,
      linkedBookingReference: confirmSaveSummary.bookingReference,
      linkedBookingTime: confirmSaveSummary.bookingTime,
    });
  };

  const handleRetryLocked = (): void => {
    const locked = newBillDraft.lockedState;
    if (!locked || locked.keyReusedError) {
      return;
    }
    void submitBillPayload(locked.payload, {
      doctorName: locked.doctorName,
      linkedBookingReference: locked.linkedBookingReference,
      linkedBookingTime: locked.linkedBookingTime,
    });
  };

  // --- Void Bill Dialog Handlers ---

  const handleRequestVoid = (bill: TransactionListItem): void => {
    if (
      !isManager ||
      bill.voided ||
      isVoidingRef.current ||
      voidTarget !== null
    ) {
      return;
    }
    const doctorInfo = resolveDoctorDisplay(bill.doctorId);
    voidReturnFocusRef.current = null;
    setVoidReason("");
    setVoidReasonTouched(false);
    setVoidServerReasonError(null);
    setVoidFormError(null);
    setVoidIsAmbiguous(false);
    setVoidTarget({
      id: bill.id,
      reference: bill.reference,
      amount: bill.amount,
      doctorName: doctorInfo.name,
      paymentMethod: bill.paymentMethod,
      patientSource: bill.patientSource,
    });
  };

  const handleCancelVoidDialog = (): void => {
    if (isVoidingRef.current) {
      return;
    }
    voidReturnFocusRef.current = null;
    resetVoidDialogState();
  };

  const closeVoidDialogAndFocusHeading = (): void => {
    voidReturnFocusRef.current = billsHeadingRef.current;
    resetVoidDialogState();
  };

  const handleVoidReasonChange = (value: string): void => {
    setVoidReason(value);
    setVoidServerReasonError(null);
    setVoidFormError(null);
  };

  const handleSubmitVoid = async (): Promise<void> => {
    if (!isManager || isVoidingRef.current || voidTarget === null) {
      return;
    }
    if (!checkVoidReason(voidReason, messages.billing.voidReasonMessages).ok) {
      return;
    }

    const target = voidTarget;
    const rawReason = voidReason;

    const requestController = new AbortController();
    activeVoidControllerRef.current = requestController;
    isVoidingRef.current = true;
    setIsVoiding(true);
    setVoidServerReasonError(null);
    setVoidFormError(null);

    try {
      const result = await runScopedRequest(async (branchSignal) => {
        const unlink = linkAbortSignals(branchSignal, requestController);
        try {
          return await voidTransactionRequest(
            target.id,
            { branchId, reason: rawReason },
            requestController.signal,
          );
        } finally {
          unlink();
        }
      });

      if (activeVoidControllerRef.current === requestController) {
        activeVoidControllerRef.current = null;
      }
      isVoidingRef.current = false;
      setIsVoiding(false);

      if (!result.ok || requestController.signal.aborted) {
        resetVoidDialogState();
        return;
      }

      closeVoidDialogAndFocusHeading();
      setReloadError(null);
      setNoticeMessage(null);
      setLiveAnnouncement(
        messages.billing.voidDialog.voidedAnnouncement(result.data.reference),
      );
      setReloadNonce((n) => n + 1);
    } catch (err) {
      if (activeVoidControllerRef.current === requestController) {
        activeVoidControllerRef.current = null;
      }
      isVoidingRef.current = false;
      setIsVoiding(false);

      if (err instanceof ApiError && err.isAborted) {
        return;
      }

      if (
        err instanceof ApiError &&
        (err.status === 401 || err.code === "PASSWORD_CHANGE_REQUIRED")
      ) {
        resetVoidDialogState();
        return;
      }

      if (isAmbiguousTransactionError(err)) {
        setVoidServerReasonError(null);
        setVoidFormError(null);
        setVoidIsAmbiguous(true);
        preserveNoticeOnNextReloadRef.current = true;
        setReloadNonce((n) => n + 1);
        return;
      }

      if (err instanceof ApiError) {
        if (err.code === "ALREADY_VOIDED") {
          const msg = mapApiErrorToMessage(err);
          closeVoidDialogAndFocusHeading();
          preserveNoticeOnNextReloadRef.current = true;
          setNoticeMessage(msg);
          setLiveAnnouncement(msg);
          setReloadNonce((n) => n + 1);
          return;
        }

        if (err.code === "MANAGER_ONLY") {
          const msg = mapApiErrorToMessage(err);
          closeVoidDialogAndFocusHeading();
          preserveNoticeOnNextReloadRef.current = true;
          setNoticeMessage(msg);
          setLiveAnnouncement(msg);
          await checkSessionNow();
          if (!requestController.signal.aborted) {
            setReloadNonce((n) => n + 1);
          }
          return;
        }

        if (err.status === 403 || err.status === 404) {
          const msg = mapApiErrorToMessage(err);
          closeVoidDialogAndFocusHeading();
          preserveNoticeOnNextReloadRef.current = true;
          setNoticeMessage(msg);
          setLiveAnnouncement(msg);
          setReloadNonce((n) => n + 1);
          return;
        }

        if (err.code === "VOID_CLOCK_CONFLICT") {
          setVoidServerReasonError(null);
          setVoidIsAmbiguous(false);
          setVoidFormError(mapApiErrorToMessage(err));
          return;
        }

        if (err.code === "VALIDATION_ERROR") {
          const reasonErr = extractVoidReasonFieldError(
            err.details,
            messages.billing.voidReasonMessages,
          );
          setVoidIsAmbiguous(false);
          if (reasonErr !== null) {
            setVoidServerReasonError(reasonErr);
            setVoidFormError(null);
            voidReasonInputRef.current?.focus();
          } else {
            setVoidServerReasonError(null);
            setVoidFormError(mapApiErrorToMessage(err));
          }
          return;
        }

        setVoidServerReasonError(null);
        setVoidIsAmbiguous(false);
        setVoidFormError(mapApiErrorToMessage(err));
        return;
      }

      setVoidServerReasonError(null);
      setVoidIsAmbiguous(false);
      setVoidFormError(messages.errors.UNKNOWN_ERROR);
    }
  };

  if (!user) {
    return null;
  }

  return (
    <div className="space-y-4 text-start">
      <div>
        <h2 className="text-lg font-semibold text-slate-900">
          {messages.billing.pageTitle}
        </h2>
        <p className="mt-0.5 text-sm text-slate-600">
          {messages.billing.pageSubtitle}
        </p>
      </div>

      <div aria-live="polite" className="sr-only">
        {liveAnnouncement}
      </div>

      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,24rem)_minmax(0,1fr)]">
        <div>
          <NewBillCard
            draft={newBillDraft}
            effectiveLatestDate={effectiveLatestDate}
            viewingMode={isRangeMode ? "range" : "single"}
            viewingSingleDate={filters.singleDate}
            activeDoctors={activeDoctors}
            isLoadingDoctors={isLoadingDoctors}
            doctorsLoadError={doctorsLoadError}
            bookings={currentDoctorBookings}
            isLoadingBookings={isLoadingBookings}
            bookingsLoadError={bookingsLoadError}
            billedReservationRefs={billedReservationRefs}
            validation={newBillValidation}
            touchedFields={touchedFields}
            serverFieldErrors={serverFieldErrors}
            formError={formError}
            savedBanner={savedBanner}
            dateChangedNotice={dateChangedNotice}
            matchingBillFound={matchingBillFound}
            isSubmitting={isSubmittingBill}
            refs={{
              doctorSelect: doctorSelectRef,
              amountInput: amountInputRef,
              clinicPercentInput: clinicPercentInputRef,
              vezeetaPercentInput: vezeetaPercentInputRef,
              saveButton: saveButtonRef,
            }}
            onReturnToSingleDay={() => handleModeChange("single")}
            onFormFocus={fetchBillingLimitsIfNeeded}
            onRetryDoctors={() => setDoctorsReloadNonce((n) => n + 1)}
            onRetryBookings={() => setBookingsReloadNonce((n) => n + 1)}
            onDoctorChange={(doctorId) => {
              setSavedBanner(null);
              setFormError(null);
              clearServerFieldError("doctorId");
              clearServerFieldError("reservationId");
              setNewBillDraft((prev) => ({
                ...prev,
                doctorId,
                reservationId: null,
              }));
            }}
            onBookingChange={(reservationId) => {
              setSavedBanner(null);
              setFormError(null);
              clearServerFieldError("reservationId");
              setNewBillDraft((prev) => ({
                ...prev,
                reservationId,
              }));
            }}
            onAmountChange={(value) => {
              setSavedBanner(null);
              setFormError(null);
              clearServerFieldError("amount");
              setNewBillDraft((prev) => ({
                ...prev,
                amountInput: value,
              }));
            }}
            onPatientSourceChange={(source: PatientSource) => {
              setSavedBanner(null);
              setFormError(null);
              clearServerFieldError("patientSource");
              clearServerFieldError("vezeetaPercent");
              setNewBillDraft((prev) => ({
                ...prev,
                patientSource: source,
                vezeetaPercentInput: "0",
              }));
            }}
            onClinicPercentChange={(value) => {
              setSavedBanner(null);
              setFormError(null);
              clearServerFieldError("clinicPercent");
              clearServerFieldError("vezeetaPercent");
              setNewBillDraft((prev) => ({
                ...prev,
                clinicPercentInput: value,
              }));
            }}
            onVezeetaPercentChange={(value) => {
              setSavedBanner(null);
              setFormError(null);
              clearServerFieldError("vezeetaPercent");
              setNewBillDraft((prev) => ({
                ...prev,
                vezeetaPercentInput: value,
              }));
            }}
            onPaymentMethodChange={(method) => {
              setSavedBanner(null);
              setFormError(null);
              clearServerFieldError("paymentMethod");
              setNewBillDraft((prev) => ({
                ...prev,
                paymentMethod: method,
              }));
            }}
            onFieldBlur={(field) => {
              setTouchedFields((prev) =>
                prev[field] ? prev : { ...prev, [field]: true },
              );
            }}
            onOpenConfirmSave={() => {
              if (!newBillValidation.isValid || isSubmittingBill) {
                return;
              }
              setSavedBanner(null);
              setFormError(null);
              setNewBillDraft((prev) => ({
                ...prev,
                pendingDialog: "confirm_save",
                duplicateExistingCount: null,
              }));
            }}
            onRequestClearForm={() => {
              if (isSubmittingBill) {
                return;
              }
              if (isDraftDirty(newBillDraft)) {
                setNewBillDraft((prev) => ({
                  ...prev,
                  pendingDialog: "confirm_clear",
                }));
              } else {
                setSavedBanner(null);
                resetFormToNewBill(
                  effectiveLatestDate,
                  newBillDraft.businessDateConfirmedFromServer,
                );
              }
            }}
            onRetryLocked={handleRetryLocked}
            onRequestDiscardLocked={() => {
              if (isSubmittingBill) {
                return;
              }
              setNewBillDraft((prev) => ({
                ...prev,
                pendingDialog: "confirm_discard",
              }));
            }}
            onStartNewBillAfterKeyReuse={() => {
              setSavedBanner(null);
              resetFormToNewBill(
                effectiveLatestDate,
                newBillDraft.businessDateConfirmedFromServer,
              );
              setPendingFocusField("doctorId");
            }}
            onDismissSavedBanner={() => setSavedBanner(null)}
            onDismissDateChangedNotice={() => setDateChangedNotice(null)}
          />
        </div>

        <div className="min-w-0 space-y-4">
          <BillingControls
            userRole={user.role}
            filters={filters}
            effectiveEarliestDate={effectiveEarliestDate}
            effectiveLatestDate={effectiveLatestDate}
            rangeValidationError={rangeValidationError}
            doctorOptions={doctorOptions}
            isReloading={isReloading}
            onModeChange={handleModeChange}
            onSingleDateChange={handleSingleDateChange}
            onShiftSingleDate={handleShiftSingleDate}
            onResetToday={handleResetToday}
            onFromDateChange={handleFromDateChange}
            onToDateChange={handleToDateChange}
            onDoctorFilterChange={handleDoctorFilterChange}
            onPaymentMethodFilterChange={handlePaymentMethodFilterChange}
            onIncludeVoidedChange={handleIncludeVoidedChange}
            onRefresh={handleRefresh}
          />

          {noticeMessage !== null ? (
            <div
              ref={noticeBannerRef}
              tabIndex={-1}
              role="alert"
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950 focus:outline-none focus:ring-2 focus:ring-amber-500"
            >
              <span>{noticeMessage}</span>
              <button
                type="button"
                onClick={() => {
                  setNoticeMessage(null);
                  setLiveAnnouncement("");
                }}
                className="shrink-0 rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs font-medium text-amber-900 hover:bg-amber-100"
              >
                {messages.app.dismiss}
              </button>
            </div>
          ) : null}

          {reloadError !== null ? (
            <div
              ref={errorBannerRef}
              tabIndex={-1}
              role="alert"
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900 focus:outline-none focus:ring-2 focus:ring-rose-500"
            >
              <span>
                {messages.billing.states.loadErrorPrefix} {reloadError}
              </span>
              <button
                type="button"
                disabled={isReloading}
                onClick={handleRefresh}
                className="shrink-0 rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-xs font-medium text-rose-900 hover:bg-rose-100 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {messages.app.retry}
              </button>
            </div>
          ) : null}

          {isReloading && data.summary === null ? (
            <section className="rounded-xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-600 shadow-xs">
              <p role="status" aria-live="polite">
                {messages.billing.states.loadingBills}
              </p>
            </section>
          ) : null}

          {data.summary !== null ? (
            <>
              <BillingSummaryPanel
                summary={data.summary}
                loadedMode={data.loadedMode}
                isReloading={isReloading}
                isOutOfDate={rangeValidationError !== null}
                onClearFilters={handleClearFilters}
              />
              <BillsList
                userRole={user.role}
                transactions={data.transactions}
                summary={data.summary}
                loadedMode={data.loadedMode}
                nextBeforeId={data.nextBeforeId}
                isReloading={isReloading}
                isLoadingMore={isLoadingMore}
                loadMoreError={loadMoreError}
                showDelayedBillNote={newBillDraft.lockedState !== null}
                listHeadingRef={billsHeadingRef}
                isVoiding={isVoiding}
                onRequestVoid={isManager ? handleRequestVoid : undefined}
                resolveDoctorDisplay={resolveDoctorDisplay}
                onLoadMore={() => void handleLoadMore()}
                onRetryLoadMore={() => void handleLoadMore()}
              />
            </>
          ) : null}
        </div>
      </div>

      <NewBillDialogs
        pendingDialog={newBillDraft.pendingDialog}
        confirmSummary={confirmSaveSummary}
        duplicateExistingCount={newBillDraft.duplicateExistingCount}
        isSubmitting={isSubmittingBill}
        onCloseDialog={() => {
          if (isSubmittingBill) {
            return;
          }
          setNewBillDraft((prev) => ({
            ...prev,
            pendingDialog: "none",
            duplicateExistingCount: null,
          }));
        }}
        onConfirmSave={handleConfirmSave}
        onConfirmDuplicate={handleConfirmDuplicate}
        onConfirmClear={() => {
          setSavedBanner(null);
          resetFormToNewBill(
            effectiveLatestDate,
            newBillDraft.businessDateConfirmedFromServer,
          );
          setPendingFocusField("doctorId");
        }}
        onConfirmDiscard={() => {
          setSavedBanner(null);
          resetFormToNewBill(
            effectiveLatestDate,
            newBillDraft.businessDateConfirmedFromServer,
          );
          setPendingFocusField("doctorId");
        }}
      />

      {isManager ? (
        <VoidBillDialog
          target={voidTarget}
          reason={voidReason}
          reasonTouched={voidReasonTouched}
          serverReasonError={voidServerReasonError}
          formError={voidFormError}
          isAmbiguous={voidIsAmbiguous}
          isSubmitting={isVoiding}
          reasonInputRef={voidReasonInputRef}
          returnFocusRef={voidReturnFocusRef}
          onReasonChange={handleVoidReasonChange}
          onReasonBlur={() => setVoidReasonTouched(true)}
          onClose={handleCancelVoidDialog}
          onSubmit={() => void handleSubmitVoid()}
        />
      ) : null}
    </div>
  );
}

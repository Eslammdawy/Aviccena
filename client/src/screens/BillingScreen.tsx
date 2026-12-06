import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError } from "../api/client";
import { listDoctors } from "../api/doctors";
import { listTransactions } from "../api/transactions";
import type {
  Doctor,
  ListTransactionsParams,
  PaymentMethod,
} from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { mapApiErrorToMessage, messages } from "../i18n/messages";
import {
  MAX_BILLING_RANGE_DAYS,
  countInclusiveCalendarDays,
} from "../utils/billingFormat";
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
import type {
  BillingDataState,
  BillingDateMode,
  BillingFiltersState,
  DoctorDisplayInfo,
  DoctorFilterOption,
} from "./billing/types";

const EMPTY_DOCTORS: Doctor[] = [];
const EMPTY_SEEN_DOCTOR_NAMES: Record<number, string> = {};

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
  const { user } = useAuth();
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

  const [doctorsLoaded, setDoctorsLoaded] = useState(false);
  const [isReloading, setIsReloading] = useState(true);
  const [reloadError, setReloadError] = useState<string | null>(null);
  const [noticeMessage, setNoticeMessage] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const [liveAnnouncement, setLiveAnnouncement] = useState("");
  const [shouldFocusBanner, setShouldFocusBanner] = useState(false);

  const doctorsRequestSeqRef = useRef(0);
  const listRequestSeqRef = useRef(0);
  const activeListControllerRef = useRef<AbortController | null>(null);
  const preserveNoticeOnNextReloadRef = useRef(false);
  const errorBannerRef = useRef<HTMLDivElement | null>(null);
  const noticeBannerRef = useRef<HTMLDivElement | null>(null);
  const dataRef = useRef(data);
  dataRef.current = data;

  const isManager = user?.role === "manager";
  const effectiveLatestDate = data.dateWindow?.latestDate ?? todayCairo;
  const effectiveEarliestDate =
    !isManager ? (data.dateWindow?.earliestDate ?? null) : null;

  const isRangeMode = isManager && filters.mode === "range";
  const rangeValidationError = isRangeMode
    ? validateDateRange(filters.fromDate, filters.toDate, effectiveLatestDate)
    : null;

  useEffect(() => {
    return registerCleanup(() => {
      activeListControllerRef.current?.abort();
      activeListControllerRef.current = null;
    });
  }, [registerCleanup]);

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

  // Load branch doctors for the filter dropdown and name lookup
  useEffect(() => {
    if (!user) {
      return;
    }
    const seq = doctorsRequestSeqRef.current + 1;
    doctorsRequestSeqRef.current = seq;
    setDoctorsLoaded(false);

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
        // Leave doctors empty so summary.byDoctor / seenDoctorNames / fallback still work
        setDoctorsLoaded(false);
      }
    })();
  }, [branchId, mergeSeenDoctorNames, runScopedRequest, setDoctors, user]);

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

  const doctorsById = useMemo(
    () => new Map<number, Doctor>(doctors.map((doctor) => [doctor.id, doctor])),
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
            resolveDoctorDisplay={resolveDoctorDisplay}
            onLoadMore={() => void handleLoadMore()}
            onRetryLoadMore={() => void handleLoadMore()}
          />
        </>
      ) : null}
    </div>
  );
}

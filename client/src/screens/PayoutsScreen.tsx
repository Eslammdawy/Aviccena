import { useEffect, useMemo, useRef, useState } from "react";
import { ApiError } from "../api/client";
import { listPayouts } from "../api/payouts";
import { listTransactions } from "../api/transactions";
import { useAuth } from "../auth/AuthContext";
import { mapApiErrorToMessage, messages } from "../i18n/messages";
import { addDaysToIsoDate, getCairoTodayDate } from "../utils/cairoDate";
import {
  useWorkspaceData,
  useWorkspaceSlice,
} from "../workspace/WorkspaceDataContext";
import { PayoutsBalancesSection } from "./payouts/PayoutsBalancesSection";
import { PayoutsDateControls } from "./payouts/PayoutsDateControls";
import { PayoutsListSection } from "./payouts/PayoutsListSection";
import { PayoutsTotalsPanel } from "./payouts/PayoutsTotalsPanel";
import {
  computePayoutTotals,
  type PayoutsWorkspaceState,
} from "./payouts/types";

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

export function PayoutsScreen() {
  const { user } = useAuth();
  const { branchId, registerCleanup, runScopedRequest } = useWorkspaceData();

  const todayCairo = useMemo(() => getCairoTodayDate(), []);

  const initialState = useMemo<PayoutsWorkspaceState>(
    () => ({
      selectedDate: todayCairo,
      requestSeq: 0,
      loadedDate: null,
      balances: [],
      payouts: [],
      dateWindow: null,
      cashStatus: "idle",
      cashAmount: null,
      cashLoadedDate: null,
    }),
    [todayCairo],
  );

  const [state, setState] = useWorkspaceSlice<PayoutsWorkspaceState>(
    "payouts:state",
    initialState,
  );

  const [isReloading, setIsReloading] = useState(true);
  const [isCashReloading, setIsCashReloading] = useState(true);
  const [reloadError, setReloadError] = useState<string | null>(null);
  const [noticeMessage, setNoticeMessage] = useState<string | null>(null);
  const [liveAnnouncement, setLiveAnnouncement] = useState("");
  const [shouldFocusBanner, setShouldFocusBanner] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);

  const requestSeqRef = useRef(state.requestSeq);
  const activeControllerRef = useRef<AbortController | null>(null);
  const preserveNoticeOnNextReloadRef = useRef(false);
  const errorBannerRef = useRef<HTMLDivElement | null>(null);
  const noticeBannerRef = useRef<HTMLDivElement | null>(null);

  const stateRef = useRef(state);
  stateRef.current = state;

  const isManager = user?.role === "manager";
  const effectiveLatestDate = state.dateWindow?.latestDate ?? todayCairo;
  const effectiveEarliestDate = !isManager
    ? (state.dateWindow?.earliestDate ?? null)
    : null;

  useEffect(() => {
    requestSeqRef.current = stateRef.current.requestSeq;
    return registerCleanup(() => {
      activeControllerRef.current?.abort();
      activeControllerRef.current = null;
    });
  }, [registerCleanup]);

  useEffect(() => {
    if (!user) {
      return;
    }

    activeControllerRef.current?.abort();
    const requestController = new AbortController();
    activeControllerRef.current = requestController;

    const seq = requestSeqRef.current + 1;
    requestSeqRef.current = seq;

    const targetDate = state.selectedDate;
    const preserveNotice = preserveNoticeOnNextReloadRef.current;
    preserveNoticeOnNextReloadRef.current = false;

    const dateChangedForCash = stateRef.current.cashLoadedDate !== targetDate;

    setState((prev) => ({
      ...prev,
      requestSeq: seq,
      ...(dateChangedForCash
        ? {
            cashStatus: "loading" as const,
            cashAmount: null,
            cashLoadedDate: null,
          }
        : {}),
    }));

    setIsReloading(true);
    setIsCashReloading(true);
    setReloadError(null);
    if (!preserveNotice) {
      setNoticeMessage(null);
      setShouldFocusBanner(false);
    }

    // Fire GET /api/payouts and secondary GET /api/transactions (limit=1) in parallel under one sequence
    void (async () => {
      try {
        const result = await runScopedRequest(async (branchSignal) => {
          const unlink = linkAbortSignals(branchSignal, requestController);
          try {
            return await listPayouts(
              { branchId, date: targetDate },
              requestController.signal,
            );
          } finally {
            unlink();
          }
        });

        if (
          !result.ok ||
          seq !== requestSeqRef.current ||
          requestController.signal.aborted
        ) {
          return;
        }

        if (activeControllerRef.current === requestController) {
          activeControllerRef.current = null;
        }

        setState((prev) => ({
          ...prev,
          loadedDate: targetDate,
          balances: result.data.balances,
          payouts: result.data.payouts,
          dateWindow: result.data.dateWindow,
        }));
        setIsReloading(false);
        setReloadError(null);
        if (!preserveNotice) {
          setNoticeMessage(null);
        }
        setLiveAnnouncement(
          messages.payouts.states.loadedAnnouncement(targetDate),
        );
      } catch (err) {
        if (
          seq !== requestSeqRef.current ||
          requestController.signal.aborted ||
          (err instanceof ApiError && err.isAborted)
        ) {
          return;
        }

        // Abort companion cash request after verifying this sequence is still current
        requestController.abort();
        if (activeControllerRef.current === requestController) {
          activeControllerRef.current = null;
        }

        setIsReloading(false);
        setIsCashReloading(false);

        if (err instanceof ApiError && err.status === 401) {
          return;
        }

        setState((prev) => ({
          ...prev,
          loadedDate: null,
          balances: [],
          payouts: [],
          cashStatus: "idle",
          cashAmount: null,
          cashLoadedDate: null,
        }));

        if (err instanceof ApiError && err.code === "DATE_OUT_OF_WINDOW") {
          const msg = mapApiErrorToMessage(err);
          const currentWindow = stateRef.current.dateWindow;
          const clampedDate = clampToAllowedDate(
            targetDate,
            currentWindow?.earliestDate ?? null,
            currentWindow?.latestDate ?? todayCairo,
          );
          if (clampedDate !== targetDate) {
            preserveNoticeOnNextReloadRef.current = true;
            setState((prev) => ({
              ...prev,
              selectedDate: clampedDate,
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

    void (async () => {
      try {
        const cashResult = await runScopedRequest(async (branchSignal) => {
          const unlink = linkAbortSignals(branchSignal, requestController);
          try {
            return await listTransactions(
              { branchId, date: targetDate, limit: 1 },
              requestController.signal,
              { suppressBranchForbiddenReset: true },
            );
          } finally {
            unlink();
          }
        });

        if (
          !cashResult.ok ||
          seq !== requestSeqRef.current ||
          requestController.signal.aborted
        ) {
          return;
        }

        const cashTotal = cashResult.data.summary.byPaymentMethod.cash.totalAmount;
        setState((prev) => ({
          ...prev,
          cashStatus: "loaded",
          cashAmount: cashTotal,
          cashLoadedDate: targetDate,
        }));
        setIsCashReloading(false);
      } catch (err) {
        if (
          seq !== requestSeqRef.current ||
          requestController.signal.aborted ||
          (err instanceof ApiError && err.isAborted)
        ) {
          return;
        }

        setIsCashReloading(false);

        if (err instanceof ApiError && err.status === 401) {
          return;
        }

        setState((prev) => ({
          ...prev,
          cashStatus: "error",
          cashAmount: null,
          cashLoadedDate: null,
        }));
      }
    })();
  }, [
    branchId,
    reloadNonce,
    runScopedRequest,
    setState,
    state.selectedDate,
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

  const totals = useMemo(
    () => computePayoutTotals(state.balances),
    [state.balances],
  );

  if (!user) {
    return null;
  }

  const clearBannersForUserAction = (): void => {
    preserveNoticeOnNextReloadRef.current = false;
    setReloadError(null);
    setNoticeMessage(null);
    setLiveAnnouncement("");
  };

  const handleDateChange = (nextDate: string): void => {
    clearBannersForUserAction();
    setState((prev) => ({
      ...prev,
      selectedDate: nextDate,
    }));
  };

  const handleShiftDate = (deltaDays: number): void => {
    const nextDate = addDaysToIsoDate(state.selectedDate, deltaDays);
    if (
      effectiveEarliestDate !== null &&
      nextDate < effectiveEarliestDate
    ) {
      return;
    }
    if (nextDate > effectiveLatestDate) {
      return;
    }
    clearBannersForUserAction();
    setState((prev) => ({
      ...prev,
      selectedDate: nextDate,
    }));
  };

  const handleResetToday = (): void => {
    if (state.selectedDate === effectiveLatestDate) {
      return;
    }
    clearBannersForUserAction();
    setState((prev) => ({
      ...prev,
      selectedDate: effectiveLatestDate,
    }));
  };

  const handleRefresh = (): void => {
    clearBannersForUserAction();
    setReloadNonce((n) => n + 1);
  };

  return (
    <div className="space-y-6 text-start">
      <div className="sr-only" aria-live="polite" role="status">
        {liveAnnouncement}
      </div>

      <div>
        <h2 className="text-xl font-semibold text-slate-900">
          {messages.payouts.pageTitle}
        </h2>
        <p className="mt-1 text-sm text-slate-600">
          {messages.payouts.pageSubtitle}
        </p>
      </div>

      <PayoutsDateControls
        selectedDate={state.selectedDate}
        effectiveEarliestDate={effectiveEarliestDate}
        effectiveLatestDate={effectiveLatestDate}
        isReloading={isReloading}
        onDateChange={handleDateChange}
        onShiftDate={handleShiftDate}
        onResetToday={handleResetToday}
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
            {messages.payouts.states.loadErrorPrefix} {reloadError}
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

      {isReloading && state.loadedDate === null ? (
        <section className="rounded-xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-600 shadow-xs">
          <p role="status" aria-live="polite">
            {messages.payouts.states.loadingPayouts}
          </p>
        </section>
      ) : null}

      {state.loadedDate !== null ? (
        <>
          <PayoutsTotalsPanel
            totals={totals}
            cashStatus={state.cashStatus}
            cashAmount={state.cashAmount}
            isReloading={isReloading}
            isCashReloading={isCashReloading}
          />
          <PayoutsBalancesSection
            balances={state.balances}
            isReloading={isReloading}
          />
          <PayoutsListSection
            userRole={user.role}
            payouts={state.payouts}
            loadedDate={state.loadedDate}
            isReloading={isReloading}
          />
        </>
      ) : null}
    </div>
  );
}

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ApiError } from "../api/client";
import { getRevenueReport, type GetRevenueReportParams } from "../api/reports";
import type { AuthBranch, RevenueReportPeriod } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { useBranch } from "../branch/BranchContext";
import { mapApiErrorToMessage, messages } from "../i18n/messages";
import { getCairoTodayDate } from "../utils/cairoDate";
import {
  computePresetDateRange,
  formatReportDate,
  formatReportHeadingText,
  isCurrentMonthToDate,
  validateCustomReportRange,
  type CustomRangeValidationCode,
  type RevenueReportPreset,
} from "../utils/revenueReport";
import {
  useWorkspaceContext,
  useWorkspaceSlice,
} from "../workspace/WorkspaceDataContext";
import { RevenueBreakdownTables } from "./reports/RevenueBreakdownTables";
import { RevenueReportControls } from "./reports/RevenueReportControls";
import { RevenueSummaryCards } from "./reports/RevenueSummaryCards";
import { RevenueTimeChart } from "./reports/RevenueTimeChart";
import type {
  CachedBranchesSlice,
  LoadedRevenueReportState,
  RevenueScopeSelection,
  RevenueReportWorkspaceState,
} from "./reports/types";

const EMPTY_CACHED_BRANCHES: CachedBranchesSlice = [];

function branchesEqual(
  a: readonly AuthBranch[],
  b: readonly AuthBranch[],
): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (
      !left ||
      !right ||
      left.id !== right.id ||
      left.code !== right.code ||
      left.name !== right.name
    ) {
      return false;
    }
  }
  return true;
}

function mapCustomValidationMessage(
  code: CustomRangeValidationCode | null,
): string | null {
  if (code === null) {
    return null;
  }
  return messages.reports.revenue.validation[code];
}

function resolveScopeName(
  period: RevenueReportPeriod,
  branches: readonly AuthBranch[],
  reportBranches: readonly { branchId: number; branchName: string }[],
): string {
  if (period.scope === "all") {
    return messages.reports.revenue.allBranchesOption;
  }
  const fromList = branches.find((b) => b.id === period.branchId)?.name;
  if (fromList) {
    return fromList;
  }
  const fromReport = reportBranches.find(
    (b) => b.branchId === period.branchId,
  )?.branchName;
  return fromReport ?? String(period.branchId);
}

export function RevenueReportScreen() {
  const navigate = useNavigate();
  const { user, checkSessionNow, setWorkspaceNotice } = useAuth();
  const {
    branches,
    loadError: branchesLoadError,
    refreshBranches,
  } = useBranch();
  const { registerCleanup } = useWorkspaceContext();

  const initialTodayCairo = useMemo(() => getCairoTodayDate(), []);
  const initialState = useMemo<RevenueReportWorkspaceState>(() => {
    const initialRange = computePresetDateRange(
      "this_month",
      initialTodayCairo,
    );
    return {
      scope: { kind: "all" },
      preset: "this_month",
      customFromDate: initialRange.fromDate,
      customToDate: initialRange.toDate,
      chartViewMode: "chart",
      todayCairoAnchor: initialTodayCairo,
    };
  }, [initialTodayCairo]);

  const [state, setState] = useWorkspaceSlice<RevenueReportWorkspaceState>(
    "reports:revenueState",
    initialState,
  );
  const [cachedBranches, setCachedBranches] =
    useWorkspaceSlice<CachedBranchesSlice>(
      "reports:cachedBranches",
      EMPTY_CACHED_BRANCHES,
    );

  const [loadedState, setLoadedState] =
    useState<LoadedRevenueReportState | null>(null);
  const [isReloading, setIsReloading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [neutralNotice, setNeutralNotice] = useState<string | null>(null);
  const [liveAnnouncement, setLiveAnnouncement] = useState("");
  const [rolloverAnnouncement, setRolloverAnnouncement] = useState("");
  const [reloadNonce, setReloadNonce] = useState(0);
  const [pendingFocusHeading, setPendingFocusHeading] = useState(false);

  const requestSeqRef = useRef(0);
  const activeControllerRef = useRef<AbortController | null>(null);
  const isCleanedUpRef = useRef(false);
  const userChangedSelectionRef = useRef(false);
  const preserveNoticeOnNextReloadRef = useRef(false);
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const errorBannerRef = useRef<HTMLDivElement | null>(null);

  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => {
    isCleanedUpRef.current = false;
    return registerCleanup(() => {
      isCleanedUpRef.current = true;
      activeControllerRef.current?.abort();
      activeControllerRef.current = null;
      requestSeqRef.current += 1;
    });
  }, [registerCleanup]);

  // Keep last successfully loaded branch list in WorkspaceDataProvider
  useEffect(() => {
    if (branchesLoadError === null && branches.length > 0) {
      if (!branchesEqual(cachedBranches, branches)) {
        setCachedBranches(branches);
      }
    }
  }, [branches, branchesLoadError, cachedBranches, setCachedBranches]);

  const effectiveBranches =
    branchesLoadError === null && branches.length > 0
      ? branches
      : cachedBranches;

  const activeRange = useMemo(() => {
    if (state.preset === "custom") {
      return {
        fromDate: state.customFromDate,
        toDate: state.customToDate,
      };
    }
    return computePresetDateRange(state.preset, state.todayCairoAnchor);
  }, [
    state.customFromDate,
    state.customToDate,
    state.preset,
    state.todayCairoAnchor,
  ]);

  const customValidationCode =
    state.preset === "custom"
      ? validateCustomReportRange(
          state.customFromDate,
          state.customToDate,
          state.todayCairoAnchor,
        )
      : null;
  const customValidationMessage =
    mapCustomValidationMessage(customValidationCode);

  const checkCairoDateRollover = useCallback((): boolean => {
    const currentCairoToday = getCairoTodayDate();
    const prevAnchor = stateRef.current.todayCairoAnchor;
    if (currentCairoToday === prevAnchor) {
      return false;
    }

    const isPreset = stateRef.current.preset !== "custom";
    setState((prev) => ({
      ...prev,
      todayCairoAnchor: currentCairoToday,
    }));

    if (isPreset) {
      setRolloverAnnouncement(messages.reports.revenue.states.rolloverAnnouncement);
    }
    return true;
  }, [setState]);

  useEffect(() => {
    const onWindowFocus = (): void => {
      checkCairoDateRollover();
    };
    window.addEventListener("focus", onWindowFocus);
    return () => {
      window.removeEventListener("focus", onWindowFocus);
    };
  }, [checkCairoDateRollover]);

  // Fetch report whenever scope, preset, valid dates, or reloadNonce change
  useEffect(() => {
    if (!user || user.role !== "manager") {
      return;
    }

    if (state.preset === "custom" && customValidationCode !== null) {
      activeControllerRef.current?.abort();
      activeControllerRef.current = null;
      requestSeqRef.current += 1;
      setIsReloading(false);
      return;
    }

    activeControllerRef.current?.abort();
    const controller = new AbortController();
    activeControllerRef.current = controller;

    const seq = requestSeqRef.current + 1;
    requestSeqRef.current = seq;

    const preserveNotice = preserveNoticeOnNextReloadRef.current;
    preserveNoticeOnNextReloadRef.current = false;

    setIsReloading(true);
    setLoadError(null);
    if (!preserveNotice) {
      setNeutralNotice(null);
    }

    const requestParams: GetRevenueReportParams =
      state.scope.kind === "all"
        ? {
            scope: "all",
            fromDate: activeRange.fromDate,
            toDate: activeRange.toDate,
          }
        : {
            scope: "branch",
            branchId: state.scope.branchId,
            fromDate: activeRange.fromDate,
            toDate: activeRange.toDate,
          };

    const capturedPreset = state.preset;
    const capturedTodayAnchor = state.todayCairoAnchor;

    void (async () => {
      try {
        const report = await getRevenueReport(requestParams, controller.signal);

        if (
          isCleanedUpRef.current ||
          controller.signal.aborted ||
          seq !== requestSeqRef.current
        ) {
          return;
        }

        if (activeControllerRef.current === controller) {
          activeControllerRef.current = null;
        }

        const scopeName = resolveScopeName(
          report.period,
          effectiveBranches,
          report.byBranch,
        );

        setLoadedState({
          report,
          loadedPreset: capturedPreset,
          loadedScopeName: scopeName,
        });
        setIsReloading(false);
        setLoadError(null);

        const announcement =
          report.totals.billCount === 0
            ? messages.reports.revenue.states.emptyPeriodAnnouncement
            : messages.reports.revenue.states.reportUpdatedAnnouncement;
        setLiveAnnouncement(announcement);

        if (userChangedSelectionRef.current) {
          userChangedSelectionRef.current = false;
          setPendingFocusHeading(true);
        }

        const nextTitle = formatReportHeadingText({
          period: report.period,
          scopeName,
          loadedPreset: capturedPreset,
          todayCairo: capturedTodayAnchor,
        });
        document.title = nextTitle;
      } catch (err) {
        if (
          isCleanedUpRef.current ||
          controller.signal.aborted ||
          seq !== requestSeqRef.current ||
          (err instanceof ApiError && err.isAborted)
        ) {
          return;
        }

        if (activeControllerRef.current === controller) {
          activeControllerRef.current = null;
        }

        userChangedSelectionRef.current = false;
        setIsReloading(false);

        if (err instanceof ApiError && err.status === 401) {
          return;
        }

        // Clear figures and heading on failed load
        setLoadedState(null);
        document.title = messages.reports.revenue.defaultDocumentTitle;

        if (
          err instanceof ApiError &&
          err.status === 403 &&
          err.code === "MANAGER_ONLY"
        ) {
          const refreshedUser = await checkSessionNow();
          if (refreshedUser !== null && refreshedUser.role !== "manager") {
            setWorkspaceNotice("manager_access_removed");
            navigate("/", { replace: true });
            return;
          }
          if (isCleanedUpRef.current || seq !== requestSeqRef.current) {
            return;
          }
          setLoadError(mapApiErrorToMessage(err));
          return;
        }

        if (
          err instanceof ApiError &&
          err.status === 404 &&
          err.code === "NOT_FOUND" &&
          requestParams.scope === "branch"
        ) {
          preserveNoticeOnNextReloadRef.current = true;
          setNeutralNotice(messages.reports.revenue.deletedBranchNotice);
          setState((prev) => ({
            ...prev,
            scope: { kind: "all" },
          }));
          void refreshBranches();
          return;
        }

        const errorMsg =
          err instanceof ApiError
            ? mapApiErrorToMessage(err)
            : messages.errors.UNKNOWN_ERROR;
        setLoadError(errorMsg);
      }
    })();
  }, [
    activeRange.fromDate,
    activeRange.toDate,
    checkSessionNow,
    customValidationCode,
    navigate,
    refreshBranches,
    reloadNonce,
    setState,
    setWorkspaceNotice,
    state.preset,
    state.scope,
    state.todayCairoAnchor,
    user,
    // Keep effectiveBranches out of query trigger so branch list completion doesn't refetch report
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ]);

  // Keep loadedScopeName fresh if branch names finish loading after the report
  useEffect(() => {
    setLoadedState((prev) => {
      if (!prev) {
        return prev;
      }
      const nextName = resolveScopeName(
        prev.report.period,
        effectiveBranches,
        prev.report.byBranch,
      );
      if (nextName === prev.loadedScopeName) {
        return prev;
      }
      document.title = formatReportHeadingText({
        period: prev.report.period,
        scopeName: nextName,
        loadedPreset: prev.loadedPreset,
        todayCairo: state.todayCairoAnchor,
      });
      return {
        ...prev,
        loadedScopeName: nextName,
      };
    });
  }, [effectiveBranches, state.todayCairoAnchor]);

  // Reset document title on unmount
  useEffect(() => {
    return () => {
      document.title = messages.app.name;
    };
  }, []);

  useEffect(() => {
    if (pendingFocusHeading && loadedState !== null) {
      setPendingFocusHeading(false);
      headingRef.current?.focus();
    }
  }, [loadedState, pendingFocusHeading]);

  const handleScopeChange = (nextScope: RevenueScopeSelection): void => {
    userChangedSelectionRef.current = true;
    setRolloverAnnouncement("");
    setState((prev) => ({
      ...prev,
      scope: nextScope,
    }));
  };

  const handlePresetChange = (nextPreset: RevenueReportPreset): void => {
    userChangedSelectionRef.current = true;
    setRolloverAnnouncement("");
    const currentToday = getCairoTodayDate();
    setState((prev) => {
      if (nextPreset === "custom") {
        const currentRange =
          prev.preset === "custom"
            ? { fromDate: prev.customFromDate, toDate: prev.customToDate }
            : computePresetDateRange(prev.preset, currentToday);
        return {
          ...prev,
          preset: "custom",
          customFromDate: currentRange.fromDate,
          customToDate: currentRange.toDate,
          todayCairoAnchor: currentToday,
        };
      }
      return {
        ...prev,
        preset: nextPreset,
        todayCairoAnchor: currentToday,
      };
    });
  };

  const handleCustomFromDateChange = (nextFromDate: string): void => {
    userChangedSelectionRef.current = true;
    setRolloverAnnouncement("");
    setState((prev) => ({
      ...prev,
      preset: "custom",
      customFromDate: nextFromDate,
    }));
  };

  const handleCustomToDateChange = (nextToDate: string): void => {
    userChangedSelectionRef.current = true;
    setRolloverAnnouncement("");
    setState((prev) => ({
      ...prev,
      preset: "custom",
      customToDate: nextToDate,
    }));
  };

  const handleRefresh = (): void => {
    const rolledOver = checkCairoDateRollover();
    if (!rolledOver) {
      setReloadNonce((n) => n + 1);
    }
  };

  const handleToggleChartView = (): void => {
    setState((prev) => ({
      ...prev,
      chartViewMode: prev.chartViewMode === "chart" ? "table" : "chart",
    }));
  };

  const isSelectionMismatch = useMemo(() => {
    if (!loadedState) {
      return false;
    }
    const loadedPeriod = loadedState.report.period;
    const scopeMismatch =
      (state.scope.kind === "all" && loadedPeriod.scope !== "all") ||
      (state.scope.kind === "branch" &&
        (loadedPeriod.scope !== "branch" ||
          loadedPeriod.branchId !== state.scope.branchId));

    if (scopeMismatch) {
      return true;
    }

    if (state.preset === "custom") {
      return (
        customValidationCode !== null ||
        loadedPeriod.fromDate !== state.customFromDate ||
        loadedPeriod.toDate !== state.customToDate
      );
    }

    return (
      loadedState.loadedPreset !== state.preset ||
      loadedPeriod.fromDate !== activeRange.fromDate ||
      loadedPeriod.toDate !== activeRange.toDate
    );
  }, [
    activeRange.fromDate,
    activeRange.toDate,
    customValidationCode,
    loadedState,
    state.customFromDate,
    state.customToDate,
    state.preset,
    state.scope,
  ]);

  const isOutOfDate =
    loadedState !== null &&
    (isReloading || customValidationCode !== null || isSelectionMismatch);

  const headingDatePart = loadedState
    ? loadedState.report.period.fromDate === loadedState.report.period.toDate
      ? formatReportDate(loadedState.report.period.fromDate)
      : `${formatReportDate(loadedState.report.period.fromDate)} to ${formatReportDate(loadedState.report.period.toDate)}`
    : "";

  const showMonthToDateSuffix =
    loadedState !== null &&
    loadedState.loadedPreset === "this_month" &&
    isCurrentMonthToDate(
      loadedState.report.period.fromDate,
      loadedState.report.period.toDate,
      state.todayCairoAnchor,
    );

  return (
    <div className="space-y-4">
      <RevenueReportControls
        scope={state.scope}
        preset={state.preset}
        customFromDate={state.customFromDate}
        customToDate={state.customToDate}
        todayCairo={state.todayCairoAnchor}
        customValidationError={customValidationMessage}
        branches={effectiveBranches}
        branchesLoadError={branchesLoadError !== null}
        isReloading={isReloading}
        onScopeChange={handleScopeChange}
        onPresetChange={handlePresetChange}
        onCustomFromDateChange={handleCustomFromDateChange}
        onCustomToDateChange={handleCustomToDateChange}
        onRefresh={handleRefresh}
        onRetryBranches={() => void refreshBranches()}
      />

      {neutralNotice !== null ? (
        <div
          role="status"
          aria-live="polite"
          className="flex items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950 text-start"
        >
          <span>{neutralNotice}</span>
          <button
            type="button"
            onClick={() => setNeutralNotice(null)}
            className="shrink-0 rounded-md border border-amber-300 bg-white px-2.5 py-1 text-xs font-medium text-amber-950 hover:bg-amber-100"
          >
            {messages.app.dismiss}
          </button>
        </div>
      ) : null}

      {loadError !== null ? (
        <div
          ref={errorBannerRef}
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900 text-start"
        >
          <span>
            {messages.reports.revenue.states.loadErrorPrefix} {loadError}
          </span>
          <button
            type="button"
            onClick={handleRefresh}
            className="shrink-0 rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-xs font-medium text-rose-900 hover:bg-rose-100"
          >
            {messages.app.retry}
          </button>
        </div>
      ) : null}

      <div aria-live="polite" className="sr-only" data-testid="report-live-region">
        {liveAnnouncement}
      </div>
      <div
        aria-live="polite"
        className="sr-only"
        data-testid="report-rollover-live-region"
      >
        {rolloverAnnouncement}
      </div>

      {loadedState === null && isReloading ? (
        <section
          role="status"
          aria-live="polite"
          className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600 shadow-xs text-start"
        >
          {messages.reports.revenue.states.loading}
        </section>
      ) : null}

      {loadedState !== null ? (
        <div
          aria-busy={isReloading}
          data-testid="revenue-report-content"
          className={`space-y-4 ${isReloading ? "opacity-60" : ""}`}
        >
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-5 py-4 shadow-xs text-start">
            <div className="flex flex-wrap items-center gap-3">
              <h1
                ref={headingRef}
                tabIndex={-1}
                className="text-lg font-semibold text-slate-900 focus:outline-none"
              >
                {"Revenue, "}
                {loadedState.report.period.scope === "all" ? (
                  messages.reports.revenue.allBranchesOption
                ) : (
                  <bdi dir="auto">{loadedState.loadedScopeName}</bdi>
                )}
                {", "}
                <span dir="ltr">{headingDatePart}</span>
                {showMonthToDateSuffix ? " (month to date)" : null}
              </h1>

              {isOutOfDate ? (
                <span
                  data-testid="report-out-of-date-badge"
                  aria-describedby="report-out-of-date-desc"
                  className="inline-flex items-center gap-1.5 rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-950"
                >
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 20 20"
                    fill="currentColor"
                    className="h-3.5 w-3.5 shrink-0 text-amber-800"
                  >
                    <path
                      fillRule="evenodd"
                      d="M8.485 2.495c.673-1.167 2.357-1.167 3.03 0l6.28 10.875c.673 1.167-.17 2.625-1.516 2.625H3.72c-1.347 0-2.189-1.458-1.515-2.625L8.485 2.495zM10 6a.75.75 0 01.75.75v3.5a.75.75 0 01-1.5 0v-3.5A.75.75 0 0110 6zm0 9a1 1 0 100-2 1 1 0 000 2z"
                      clipRule="evenodd"
                    />
                  </svg>
                  <span>{messages.reports.revenue.states.outOfDateBadge}</span>
                  <span id="report-out-of-date-desc" className="sr-only">
                    {messages.reports.revenue.states.outOfDateDescription}
                  </span>
                </span>
              ) : null}
            </div>

            {isReloading ? (
              <span
                role="status"
                aria-live="polite"
                className="rounded-full border border-slate-300 bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700"
              >
                {messages.reports.revenue.states.updating}
              </span>
            ) : null}
          </div>

          <RevenueSummaryCards
            totals={loadedState.report.totals}
            period={loadedState.report.period}
            loadedPreset={loadedState.loadedPreset}
            todayCairo={state.todayCairoAnchor}
          />

          <RevenueTimeChart
            byDay={loadedState.report.byDay}
            totals={loadedState.report.totals}
            viewMode={state.chartViewMode}
            onToggleViewMode={handleToggleChartView}
          />

          <RevenueBreakdownTables report={loadedState.report} />
        </div>
      ) : null}
    </div>
  );
}

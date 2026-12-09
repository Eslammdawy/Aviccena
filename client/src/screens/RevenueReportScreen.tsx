import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useNavigate } from "react-router-dom";
import { ApiError } from "../api/client";
import { getRevenueReport, type GetRevenueReportParams } from "../api/reports";
import { useAuth } from "../auth/AuthContext";
import { useBranch } from "../branch/BranchContext";
import { mapApiErrorToMessage, messages } from "../i18n/messages";
import { getCairoTodayDate } from "../utils/cairoDate";
import {
  DEFAULT_REVENUE_REPORT_PRESET,
  REVENUE_REPORT_PRESETS,
  computePresetDateRange,
  formatReportHeadingText,
  validateCustomReportRange,
  type RevenueReportPreset,
} from "../utils/revenueReport";
import {
  useWorkspaceContext,
  useWorkspaceSlice,
} from "../workspace/WorkspaceDataContext";
import { ReportCsvExportControl } from "./reports/ReportCsvExportControl";
import { ReportHeaderCard } from "./reports/ReportHeaderCard";
import { ReportsSubNav } from "./reports/ReportsSubNav";
import { RevenueBreakdownTables } from "./reports/RevenueBreakdownTables";
import { RevenueReportControls } from "./reports/RevenueReportControls";
import { RevenueSummaryCards } from "./reports/RevenueSummaryCards";
import { RevenueTimeChart } from "./reports/RevenueTimeChart";
import { useReportCsvExport } from "./reports/useReportCsvExport";
import {
  DEFAULT_REPORT_SCOPE,
  EMPTY_CACHED_BRANCHES,
  branchesEqual,
  isReportSelectionMismatch,
  mapCustomValidationMessage,
  resolveScopeName,
} from "./reports/reportHelpers";
import {
  REPORTS_CACHED_BRANCHES_SLICE_KEY,
  REPORTS_SHARED_SCOPE_SLICE_KEY,
  REVENUE_REPORT_STATE_SLICE_KEY,
  type CachedBranchesSlice,
  type LoadedRevenueReportState,
  type ReportScopeSelection,
  type RevenueReportWorkspaceState,
} from "./reports/types";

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
      DEFAULT_REVENUE_REPORT_PRESET,
      initialTodayCairo,
    );
    return {
      preset: DEFAULT_REVENUE_REPORT_PRESET,
      customFromDate: initialRange.fromDate,
      customToDate: initialRange.toDate,
      chartViewMode: "chart",
      todayCairoAnchor: initialTodayCairo,
    };
  }, [initialTodayCairo]);

  const [scope, setScope] = useWorkspaceSlice<ReportScopeSelection>(
    REPORTS_SHARED_SCOPE_SLICE_KEY,
    DEFAULT_REPORT_SCOPE,
  );
  const [state, setState] = useWorkspaceSlice<RevenueReportWorkspaceState>(
    REVENUE_REPORT_STATE_SLICE_KEY,
    initialState,
  );
  const [cachedBranches, setCachedBranches] =
    useWorkspaceSlice<CachedBranchesSlice>(
      REPORTS_CACHED_BRANCHES_SLICE_KEY,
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
  const onReportSelectionOrRefreshRef = useRef<() => void>(() => {});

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
    if (isPreset) {
      onReportSelectionOrRefreshRef.current();
    }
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
      scope.kind === "all"
        ? {
            scope: "all",
            fromDate: activeRange.fromDate,
            toDate: activeRange.toDate,
          }
        : {
            scope: "branch",
            branchId: scope.branchId,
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
          setScope({ kind: "all" });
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
    scope,
    setScope,
    setWorkspaceNotice,
    state.preset,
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

  // Keep neutral document title when nothing is loaded
  useLayoutEffect(() => {
    if (loadedState === null) {
      document.title = messages.reports.revenue.defaultDocumentTitle;
    }
  }, [loadedState]);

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

  const isSelectionMismatch = useMemo(() => {
    if (!loadedState) {
      return false;
    }
    return isReportSelectionMismatch(
      loadedState.report.period,
      loadedState.loadedPreset,
      scope,
      state.preset,
      state.customFromDate,
      state.customToDate,
      activeRange,
      customValidationCode,
    );
  }, [
    activeRange,
    customValidationCode,
    loadedState,
    scope,
    state.customFromDate,
    state.customToDate,
    state.preset,
  ]);

  const isOutOfDate =
    loadedState !== null &&
    (isReloading || customValidationCode !== null || isSelectionMismatch);

  const handleDeletedBranch404 = useCallback((): void => {
    preserveNoticeOnNextReloadRef.current = true;
    setNeutralNotice(messages.reports.revenue.deletedBranchNotice);
    setScope({ kind: "all" });
    void refreshBranches();
  }, [refreshBranches, setScope]);

  const csvExport = useReportCsvExport({
    kind: "bills",
    loadedPeriod: loadedState?.report.period ?? null,
    isInitialLoading: loadedState === null && isReloading,
    isReloading,
    hasLoadError: loadError !== null,
    isOutOfDate,
    hasInvalidCustomRange:
      state.preset === "custom" && customValidationCode !== null,
    checkSessionNow,
    setWorkspaceNotice,
    navigate,
    registerCleanup,
    onDeletedBranch404: handleDeletedBranch404,
  });

  onReportSelectionOrRefreshRef.current = csvExport.onReportSelectionOrRefresh;

  const handleScopeChange = (nextScope: ReportScopeSelection): void => {
    const isSameScope =
      (scope.kind === "all" && nextScope.kind === "all") ||
      (scope.kind === "branch" &&
        nextScope.kind === "branch" &&
        scope.branchId === nextScope.branchId);
    if (isSameScope) {
      return;
    }
    csvExport.onReportSelectionOrRefresh();
    userChangedSelectionRef.current = true;
    setRolloverAnnouncement("");
    setScope(nextScope);
  };

  const handlePresetChange = (nextPreset: RevenueReportPreset): void => {
    if (nextPreset === state.preset) {
      return;
    }
    csvExport.onReportSelectionOrRefresh();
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
    if (state.preset === "custom" && nextFromDate === state.customFromDate) {
      return;
    }
    csvExport.onReportSelectionOrRefresh();
    userChangedSelectionRef.current = true;
    setRolloverAnnouncement("");
    setState((prev) => ({
      ...prev,
      preset: "custom",
      customFromDate: nextFromDate,
    }));
  };

  const handleCustomToDateChange = (nextToDate: string): void => {
    if (state.preset === "custom" && nextToDate === state.customToDate) {
      return;
    }
    csvExport.onReportSelectionOrRefresh();
    userChangedSelectionRef.current = true;
    setRolloverAnnouncement("");
    setState((prev) => ({
      ...prev,
      preset: "custom",
      customToDate: nextToDate,
    }));
  };

  const handleRefresh = (): void => {
    csvExport.onReportSelectionOrRefresh();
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

  return (
    <div className="space-y-4">
      <ReportsSubNav />

      <RevenueReportControls
        scope={scope}
        preset={state.preset}
        presets={REVENUE_REPORT_PRESETS}
        idPrefix="revenue"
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

      <ReportHeaderCard
        headingId="revenue-report-heading"
        neutralTitle={messages.reports.revenue.headingPrefix}
        titlePrefix={messages.reports.revenue.headingPrefix}
        period={loadedState?.report.period ?? null}
        loadedScopeName={loadedState?.loadedScopeName ?? null}
        loadedPreset={loadedState?.loadedPreset ?? null}
        todayCairo={state.todayCairoAnchor}
        isInitialLoading={loadedState === null && isReloading}
        isOutOfDate={isOutOfDate}
        isReloading={isReloading}
        headingRef={headingRef}
        initialLoadingLabel={messages.reports.revenue.states.initialLoading}
        outOfDateBadgeLabel={messages.reports.revenue.states.outOfDateBadge}
        outOfDateDescription={
          messages.reports.revenue.states.outOfDateDescription
        }
        updatingLabel={messages.reports.revenue.states.updating}
        actions={
          <ReportCsvExportControl
            kind="bills"
            idPrefix="revenue"
            hasLoadedReport={loadedState !== null}
            isPreparing={csvExport.isPreparing}
            disabledReason={csvExport.disabledReason}
            errorMessage={csvExport.errorMessage}
            statusNote={csvExport.statusNote}
            liveAnnouncement={csvExport.liveAnnouncement}
            downloadButtonRef={csvExport.downloadButtonRef}
            errorBannerRef={csvExport.errorBannerRef}
            onDownload={csvExport.startExport}
            onCancel={csvExport.cancelExport}
          />
        }
      />

      {loadedState !== null ? (
        <div
          aria-busy={isReloading}
          data-testid="revenue-report-content"
          className={`space-y-4 ${isReloading ? "opacity-60" : ""}`}
        >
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

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { NavigateFunction } from "react-router-dom";
import { ApiError } from "../../api/client";
import {
  getBillsCsv,
  getPayoutsCsv,
  type ReportQueryParams,
} from "../../api/reports";
import type { AuthenticatedUser, RevenueReportPeriod } from "../../api/types";
import type { WorkspaceNotice } from "../../auth/AuthContext";
import { mapCsvExportApiErrorToMessage, messages } from "../../i18n/messages";
import { triggerBlobDownload } from "../../utils/csvDownload";

export type CsvExportKind = "bills" | "payouts";

export interface UseReportCsvExportOptions {
  readonly kind: CsvExportKind;
  readonly loadedPeriod: RevenueReportPeriod | null;
  readonly isInitialLoading: boolean;
  readonly isReloading: boolean;
  readonly hasLoadError: boolean;
  readonly isOutOfDate: boolean;
  readonly hasInvalidCustomRange: boolean;
  readonly checkSessionNow: () => Promise<AuthenticatedUser | null>;
  readonly setWorkspaceNotice: (notice: WorkspaceNotice) => void;
  readonly navigate: NavigateFunction;
  readonly registerCleanup: (cleanupFn: () => void) => () => void;
  readonly onDeletedBranch404: () => void;
}

export interface UseReportCsvExportResult {
  readonly isPreparing: boolean;
  readonly disabledReason: string | null;
  readonly errorMessage: string | null;
  readonly statusNote: string | null;
  readonly liveAnnouncement: string;
  readonly downloadButtonRef: RefObject<HTMLButtonElement | null>;
  readonly errorBannerRef: RefObject<HTMLDivElement | null>;
  readonly startExport: () => void;
  readonly cancelExport: () => void;
  readonly onReportSelectionOrRefresh: () => void;
}

function buildLoadedExportParams(
  loadedPeriod: RevenueReportPeriod,
): ReportQueryParams {
  if (loadedPeriod.scope === "all") {
    return {
      scope: "all",
      fromDate: loadedPeriod.fromDate,
      toDate: loadedPeriod.toDate,
    };
  }
  return {
    scope: "branch",
    branchId: loadedPeriod.branchId,
    fromDate: loadedPeriod.fromDate,
    toDate: loadedPeriod.toDate,
  };
}

export function useReportCsvExport({
  kind,
  loadedPeriod,
  isInitialLoading,
  isReloading,
  hasLoadError,
  isOutOfDate,
  hasInvalidCustomRange,
  checkSessionNow,
  setWorkspaceNotice,
  navigate,
  registerCleanup,
  onDeletedBranch404,
}: UseReportCsvExportOptions): UseReportCsvExportResult {
  const [isPreparing, setIsPreparing] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [errorSeq, setErrorSeq] = useState(0);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [liveAnnouncement, setLiveAnnouncement] = useState("");
  const [pendingFocusButton, setPendingFocusButton] = useState(false);

  const exportControllerRef = useRef<AbortController | null>(null);
  const exportSeqRef = useRef(0);
  const activeDownloadCleanupRef = useRef<(() => void) | null>(null);
  const isUnmountedRef = useRef(false);

  const downloadButtonRef = useRef<HTMLButtonElement | null>(null);
  const errorBannerRef = useRef<HTMLDivElement | null>(null);

  const abortAndCleanup = useCallback((): void => {
    exportSeqRef.current += 1;
    exportControllerRef.current?.abort();
    exportControllerRef.current = null;
    activeDownloadCleanupRef.current?.();
    activeDownloadCleanupRef.current = null;
  }, []);

  useEffect(() => {
    isUnmountedRef.current = false;
    const unregister = registerCleanup(() => {
      isUnmountedRef.current = true;
      abortAndCleanup();
    });
    return () => {
      isUnmountedRef.current = true;
      abortAndCleanup();
      unregister();
    };
  }, [abortAndCleanup, registerCleanup]);

  useEffect(() => {
    if (errorMessage !== null && errorSeq > 0) {
      errorBannerRef.current?.focus();
    }
  }, [errorMessage, errorSeq]);

  useEffect(() => {
    if (pendingFocusButton && !isPreparing) {
      setPendingFocusButton(false);
      downloadButtonRef.current?.focus();
    }
  }, [isPreparing, pendingFocusButton]);

  let disabledReason: string | null = null;
  if (!isPreparing) {
    if (isInitialLoading || (loadedPeriod !== null && isReloading)) {
      disabledReason = messages.reports.csvExport.disabledLoading;
    } else if (loadedPeriod === null && hasLoadError) {
      disabledReason = messages.reports.csvExport.disabledFailed;
    } else if (loadedPeriod === null && hasInvalidCustomRange) {
      disabledReason = messages.reports.csvExport.disabledOutOfDate;
    } else if (loadedPeriod === null) {
      disabledReason = messages.reports.csvExport.disabledLoading;
    } else if (isOutOfDate) {
      disabledReason = messages.reports.csvExport.disabledOutOfDate;
    }
  }

  const startExport = useCallback((): void => {
    if (
      exportControllerRef.current !== null ||
      isPreparing ||
      loadedPeriod === null ||
      isInitialLoading ||
      isReloading ||
      isOutOfDate
    ) {
      return;
    }

    const params = buildLoadedExportParams(loadedPeriod);
    const controller = new AbortController();
    exportControllerRef.current = controller;

    const seq = exportSeqRef.current + 1;
    exportSeqRef.current = seq;

    setIsPreparing(true);
    setErrorMessage(null);
    setStatusNote(null);
    setPendingFocusButton(false);
    setLiveAnnouncement(messages.reports.csvExport.preparing);

    void (async () => {
      try {
        const result =
          kind === "bills"
            ? await getBillsCsv(params, controller.signal)
            : await getPayoutsCsv(params, controller.signal);

        if (
          isUnmountedRef.current ||
          controller.signal.aborted ||
          seq !== exportSeqRef.current
        ) {
          return;
        }

        if (exportControllerRef.current === controller) {
          exportControllerRef.current = null;
        }

        triggerBlobDownload(result.blob, result.filename, (cleanup) => {
          activeDownloadCleanupRef.current = cleanup;
        });
        activeDownloadCleanupRef.current = null;

        setIsPreparing(false);
        setErrorMessage(null);
        setStatusNote(null);
        setLiveAnnouncement(messages.reports.csvExport.downloadStarted);
      } catch (err) {
        if (
          isUnmountedRef.current ||
          controller.signal.aborted ||
          seq !== exportSeqRef.current ||
          (err instanceof ApiError && err.isAborted)
        ) {
          return;
        }

        if (exportControllerRef.current === controller) {
          exportControllerRef.current = null;
        }

        setIsPreparing(false);

        if (err instanceof ApiError && err.status === 401) {
          setErrorMessage(null);
          setStatusNote(null);
          setLiveAnnouncement("");
          return;
        }

        if (
          err instanceof ApiError &&
          err.status === 403 &&
          err.code === "MANAGER_ONLY"
        ) {
          const refreshedUser = await checkSessionNow();
          if (isUnmountedRef.current || seq !== exportSeqRef.current) {
            return;
          }
          if (refreshedUser !== null && refreshedUser.role !== "manager") {
            setWorkspaceNotice("manager_access_removed");
            navigate("/", { replace: true });
            return;
          }
          setErrorMessage(mapCsvExportApiErrorToMessage(err));
          setStatusNote(null);
          setLiveAnnouncement("");
          setErrorSeq((n) => n + 1);
          return;
        }

        if (
          err instanceof ApiError &&
          err.status === 404 &&
          err.code === "NOT_FOUND" &&
          params.scope === "branch"
        ) {
          setErrorMessage(null);
          setStatusNote(null);
          setLiveAnnouncement("");
          onDeletedBranch404();
          return;
        }

        const mappedError =
          err instanceof ApiError
            ? mapCsvExportApiErrorToMessage(err)
            : messages.reports.csvExport.errors.downloadIncomplete;

        setErrorMessage(mappedError);
        setStatusNote(null);
        setLiveAnnouncement("");
        setErrorSeq((n) => n + 1);
      }
    })();
  }, [
    checkSessionNow,
    isInitialLoading,
    isOutOfDate,
    isPreparing,
    isReloading,
    kind,
    loadedPeriod,
    navigate,
    onDeletedBranch404,
    setWorkspaceNotice,
  ]);

  const cancelExport = useCallback((): void => {
    const controller = exportControllerRef.current;
    if (!controller) {
      return;
    }

    exportSeqRef.current += 1;
    exportControllerRef.current = null;
    controller.abort();

    setIsPreparing(false);
    setErrorMessage(null);
    setStatusNote(messages.reports.csvExport.cancelled);
    setLiveAnnouncement(messages.reports.csvExport.cancelled);
    setPendingFocusButton(true);
  }, []);

  const onReportSelectionOrRefresh = useCallback((): void => {
    const controller = exportControllerRef.current;
    if (controller) {
      exportSeqRef.current += 1;
      exportControllerRef.current = null;
      controller.abort();

      setIsPreparing(false);
      setErrorMessage(null);
      setStatusNote(messages.reports.csvExport.cancelledReportChanged);
      setLiveAnnouncement(messages.reports.csvExport.cancelledReportChanged);
      return;
    }

    setErrorMessage(null);
    setStatusNote(null);
    setLiveAnnouncement("");
  }, []);

  return {
    isPreparing,
    disabledReason,
    errorMessage,
    statusNote,
    liveAnnouncement,
    downloadButtonRef,
    errorBannerRef,
    startExport,
    cancelExport,
    onReportSelectionOrRefresh,
  };
}

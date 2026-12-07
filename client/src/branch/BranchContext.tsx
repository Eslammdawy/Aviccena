import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { getBranches } from "../api/auth";
import { ApiError } from "../api/client";
import type { AuthBranch, UserRole } from "../api/types";
import { useAuth } from "../auth/AuthContext";

export type BranchNotice = "branch_access_updated" | null;

export type ScopedRequestResult<T> =
  | { ok: true; data: T }
  | { ok: false; stale: true };

export interface BranchContextValue {
  branches: readonly AuthBranch[];
  defaultBranchId: number | null;
  selectedBranchId: number | null;
  selectedBranch: AuthBranch | null;
  isLoading: boolean;
  loadError: ApiError | null;
  branchEpoch: number;
  branchChangeEpoch: number;
  branchNotice: BranchNotice;
  selectBranch: (branchId: number) => void;
  refreshBranches: () => Promise<void>;
  clearBranchNotice: () => void;
  executeBranchScopedRequest: <T>(
    branchId: number,
    requestFn: (signal: AbortSignal) => Promise<T>,
  ) => Promise<ScopedRequestResult<T>>;
}

const BranchContext = createContext<BranchContextValue | null>(null);

/**
 * Resolves the active branch id from role, allowed branches, defaultBranchId,
 * and an optional previously selected branch id:
 * - Receptionist: preselect `defaultBranchId` (when present in `branches`).
 * - Manager with `defaultBranchId !== null`: preselect `defaultBranchId`.
 * - Manager with `defaultBranchId === null` and 1 branch: preselect that branch.
 * - Manager with `defaultBranchId === null` and >1 branch: `null` (must pick).
 * - Empty branch list: `null`.
 */
export function resolveSelectedBranchId(
  role: UserRole,
  branches: readonly AuthBranch[],
  defaultBranchId: number | null,
  currentSelectedBranchId: number | null,
): number | null {
  if (branches.length === 0) {
    return null;
  }

  if (
    currentSelectedBranchId !== null &&
    branches.some((branch) => branch.id === currentSelectedBranchId)
  ) {
    return currentSelectedBranchId;
  }

  if (
    defaultBranchId !== null &&
    branches.some((branch) => branch.id === defaultBranchId)
  ) {
    return defaultBranchId;
  }

  if (role === "manager" && branches.length === 1) {
    return branches[0]?.id ?? null;
  }

  return null;
}

export function BranchProvider({ children }: { children: ReactNode }) {
  const {
    status,
    user,
    sessionEpoch,
    branchesRevision,
    registerBranchForbiddenHandler,
  } = useAuth();

  const [branches, setBranches] = useState<readonly AuthBranch[]>([]);
  const [defaultBranchId, setDefaultBranchId] = useState<number | null>(null);
  const [selectedBranchId, setSelectedBranchId] = useState<number | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [loadError, setLoadError] = useState<ApiError | null>(null);
  const [branchEpoch, setBranchEpoch] = useState(0);
  const [branchChangeEpoch, setBranchChangeEpoch] = useState(0);
  const [branchNotice, setBranchNotice] = useState<BranchNotice>(null);

  const selectedBranchIdRef = useRef<number | null>(selectedBranchId);
  const branchEpochRef = useRef<number>(branchEpoch);
  const branchChangeEpochRef = useRef<number>(branchChangeEpoch);
  const forbiddenFromBranchIdRef = useRef<number | null>(null);
  const sessionEpochRef = useRef<number>(sessionEpoch);
  const statusRef = useRef(status);

  selectedBranchIdRef.current = selectedBranchId;
  branchEpochRef.current = branchEpoch;
  branchChangeEpochRef.current = branchChangeEpoch;
  sessionEpochRef.current = sessionEpoch;
  statusRef.current = status;

  const branchRequestAbortRef = useRef<AbortController>(new AbortController());
  const fetchAbortRef = useRef<AbortController | null>(null);

  const abortBranchScopedRequests = useCallback(() => {
    branchRequestAbortRef.current.abort();
    branchRequestAbortRef.current = new AbortController();
  }, []);

  const fetchAndSyncBranches = useCallback(
    async (options: { resetSelection?: boolean; showNotice?: boolean } = {}) => {
      if (
        statusRef.current !== "authenticated" ||
        !user ||
        user.mustChangePassword
      ) {
        return;
      }

      fetchAbortRef.current?.abort();
      const controller = new AbortController();
      fetchAbortRef.current = controller;
      const capturedSessionEpoch = sessionEpochRef.current;

      setIsLoading(true);
      setLoadError(null);

      try {
        const response = await getBranches(controller.signal);
        if (
          controller.signal.aborted ||
          statusRef.current !== "authenticated" ||
          sessionEpochRef.current !== capturedSessionEpoch
        ) {
          return;
        }

        const prevSelected = selectedBranchIdRef.current;
        const candidateCurrent = options.resetSelection ? null : prevSelected;
        const nextSelected = resolveSelectedBranchId(
          user.role,
          response.branches,
          response.defaultBranchId,
          candidateCurrent,
        );

        const prevBranchRemoved =
          prevSelected !== null &&
          !response.branches.some((branch) => branch.id === prevSelected);

        const effectivePrevBranchId = options.resetSelection
          ? forbiddenFromBranchIdRef.current
          : prevSelected;
        if (options.resetSelection) {
          forbiddenFromBranchIdRef.current = null;
        }

        if (options.resetSelection || prevBranchRemoved || nextSelected !== prevSelected) {
          abortBranchScopedRequests();
          branchEpochRef.current += 1;
          setBranchEpoch(branchEpochRef.current);
        }

        if (
          prevBranchRemoved ||
          (effectivePrevBranchId !== null && nextSelected !== effectivePrevBranchId)
        ) {
          branchChangeEpochRef.current += 1;
          setBranchChangeEpoch(branchChangeEpochRef.current);
        }

        selectedBranchIdRef.current = nextSelected;
        setBranches(response.branches);
        setDefaultBranchId(response.defaultBranchId);
        setSelectedBranchId(nextSelected);
        setIsLoading(false);
        setLoadError(null);

        if (options.showNotice || prevBranchRemoved) {
          setBranchNotice("branch_access_updated");
        }
      } catch (err) {
        if (
          controller.signal.aborted ||
          (err instanceof ApiError && err.isAborted) ||
          statusRef.current !== "authenticated" ||
          sessionEpochRef.current !== capturedSessionEpoch
        ) {
          return;
        }

        setIsLoading(false);
        setLoadError(
          err instanceof ApiError
            ? err
            : new ApiError({
                status: 0,
                code: "UNKNOWN_ERROR",
                serverMessage: "Unable to load branches",
              }),
        );
      }
    },
    [abortBranchScopedRequests, user],
  );

  useEffect(() => {
    fetchAbortRef.current?.abort();
    abortBranchScopedRequests();

    if (
      status !== "authenticated" ||
      !user ||
      user.mustChangePassword
    ) {
      selectedBranchIdRef.current = null;
      branchEpochRef.current += 1;
      branchChangeEpochRef.current += 1;
      setBranches([]);
      setDefaultBranchId(null);
      setSelectedBranchId(null);
      setIsLoading(false);
      setLoadError(null);
      setBranchNotice(null);
      setBranchEpoch(branchEpochRef.current);
      setBranchChangeEpoch(branchChangeEpochRef.current);
      return;
    }

    void fetchAndSyncBranches();

    return () => {
      fetchAbortRef.current?.abort();
    };
  }, [
    abortBranchScopedRequests,
    branchesRevision,
    fetchAndSyncBranches,
    sessionEpoch,
    status,
    user?.id,
    user?.mustChangePassword,
  ]);

  useEffect(() => {
    registerBranchForbiddenHandler(() => {
      forbiddenFromBranchIdRef.current = selectedBranchIdRef.current;
      abortBranchScopedRequests();
      branchEpochRef.current += 1;
      setBranchEpoch(branchEpochRef.current);
      selectedBranchIdRef.current = null;
      setSelectedBranchId(null);
      setBranchNotice("branch_access_updated");
      void fetchAndSyncBranches({ resetSelection: true, showNotice: true });
    });

    return () => {
      registerBranchForbiddenHandler(null);
    };
  }, [
    abortBranchScopedRequests,
    fetchAndSyncBranches,
    registerBranchForbiddenHandler,
  ]);

  const selectBranch = useCallback(
    (nextBranchId: number) => {
      if (!branches.some((branch) => branch.id === nextBranchId)) {
        return;
      }
      if (selectedBranchIdRef.current === nextBranchId) {
        return;
      }

      abortBranchScopedRequests();
      branchEpochRef.current += 1;
      branchChangeEpochRef.current += 1;
      selectedBranchIdRef.current = nextBranchId;

      setBranchEpoch(branchEpochRef.current);
      setBranchChangeEpoch(branchChangeEpochRef.current);
      setSelectedBranchId(nextBranchId);
      setBranchNotice(null);
    },
    [abortBranchScopedRequests, branches],
  );

  const refreshBranches = useCallback(async () => {
    await fetchAndSyncBranches();
  }, [fetchAndSyncBranches]);

  const clearBranchNotice = useCallback(() => {
    setBranchNotice(null);
  }, []);

  const executeBranchScopedRequest = useCallback(
    async <T,>(
      branchId: number,
      requestFn: (signal: AbortSignal) => Promise<T>,
    ): Promise<ScopedRequestResult<T>> => {
      const capturedSessionEpoch = sessionEpochRef.current;
      const capturedBranchEpoch = branchEpochRef.current;
      const signal = branchRequestAbortRef.current.signal;

      const data = await requestFn(signal);

      if (
        signal.aborted ||
        statusRef.current !== "authenticated" ||
        sessionEpochRef.current !== capturedSessionEpoch ||
        branchEpochRef.current !== capturedBranchEpoch ||
        selectedBranchIdRef.current !== branchId
      ) {
        return { ok: false, stale: true };
      }

      return { ok: true, data };
    },
    [],
  );

  const selectedBranch = useMemo(
    () => branches.find((branch) => branch.id === selectedBranchId) ?? null,
    [branches, selectedBranchId],
  );

  const value = useMemo<BranchContextValue>(
    () => ({
      branches,
      defaultBranchId,
      selectedBranchId,
      selectedBranch,
      isLoading,
      loadError,
      branchEpoch,
      branchChangeEpoch,
      branchNotice,
      selectBranch,
      refreshBranches,
      clearBranchNotice,
      executeBranchScopedRequest,
    }),
    [
      branchEpoch,
      branchChangeEpoch,
      branchNotice,
      branches,
      clearBranchNotice,
      defaultBranchId,
      executeBranchScopedRequest,
      isLoading,
      loadError,
      refreshBranches,
      selectBranch,
      selectedBranch,
      selectedBranchId,
    ],
  );

  return (
    <BranchContext.Provider value={value}>{children}</BranchContext.Provider>
  );
}

export function useBranch(): BranchContextValue {
  const ctx = useContext(BranchContext);
  if (!ctx) {
    throw new Error("useBranch must be used inside BranchProvider");
  }
  return ctx;
}

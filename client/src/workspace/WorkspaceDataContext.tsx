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
import { useBranch, type ScopedRequestResult } from "../branch/BranchContext";

/**
 * In-memory workspace and patient data boundary for authenticated screens.
 *
 * Architectural rule:
 * All patient data and branch-scoped workspace state in future screens MUST
 * live exclusively inside `WorkspaceDataProvider` (never in `localStorage`,
 * `sessionStorage`, URLs/query strings, or module-level globals).
 *
 * Mount this provider keyed by `${userId}:${sessionEpoch}:${branchId}` so React
 * unmounts, aborts in-flight requests, runs cleanup callbacks, and drops all
 * in-memory state immediately whenever the user, session, or branch changes.
 */
export interface WorkspaceDataContextBaseValue {
  userId: number;
  branchId: number | null;
  getSlice: <T>(key: string, fallback: T) => T;
  setSlice: <T>(key: string, updater: T | ((prev: T) => T), fallback: T) => void;
  clearSlice: (key: string) => void;
  clearAllSlices: () => void;
  registerCleanup: (cleanupFn: () => void) => () => void;
  runScopedRequest: <T>(
    requestFn: (signal: AbortSignal) => Promise<T>,
  ) => Promise<ScopedRequestResult<T>>;
}

export interface WorkspaceDataContextValue extends WorkspaceDataContextBaseValue {
  branchId: number;
}

const WorkspaceDataContext = createContext<WorkspaceDataContextBaseValue | null>(
  null,
);

export interface WorkspaceDataProviderProps {
  userId: number;
  branchId: number | null;
  children: ReactNode;
}

export function WorkspaceDataProvider({
  userId,
  branchId,
  children,
}: WorkspaceDataProviderProps) {
  const { executeBranchScopedRequest } = useBranch();
  const [slices, setSlices] = useState<Map<string, unknown>>(() => new Map());
  const cleanupsRef = useRef<Set<() => void>>(new Set());
  const abortControllerRef = useRef<AbortController>(new AbortController());

  useEffect(() => {
    const controller = new AbortController();
    abortControllerRef.current = controller;

    return () => {
      controller.abort();
      const callbacks = Array.from(cleanupsRef.current);
      cleanupsRef.current.clear();
      for (const callback of callbacks) {
        callback();
      }
      setSlices(new Map());
    };
  }, []);

  const getSlice = useCallback(
    <T,>(key: string, fallback: T): T => {
      if (!slices.has(key)) {
        return fallback;
      }
      return slices.get(key) as T;
    },
    [slices],
  );

  const setSlice = useCallback(
    <T,>(key: string, updater: T | ((prev: T) => T), fallback: T): void => {
      setSlices((prev) => {
        const next = new Map(prev);
        const currentValue = next.has(key) ? (next.get(key) as T) : fallback;
        const resolvedValue =
          typeof updater === "function"
            ? (updater as (prevValue: T) => T)(currentValue)
            : updater;
        next.set(key, resolvedValue);
        return next;
      });
    },
    [],
  );

  const clearSlice = useCallback((key: string): void => {
    setSlices((prev) => {
      if (!prev.has(key)) {
        return prev;
      }
      const next = new Map(prev);
      next.delete(key);
      return next;
    });
  }, []);

  const clearAllSlices = useCallback((): void => {
    setSlices(new Map());
  }, []);

  const registerCleanup = useCallback((cleanupFn: () => void): (() => void) => {
    cleanupsRef.current.add(cleanupFn);
    return () => {
      cleanupsRef.current.delete(cleanupFn);
    };
  }, []);

  const runScopedRequest = useCallback(
    async <T,>(
      requestFn: (signal: AbortSignal) => Promise<T>,
    ): Promise<ScopedRequestResult<T>> => {
      const providerSignal = abortControllerRef.current.signal;
      if (providerSignal.aborted) {
        return { ok: false, stale: true };
      }

      if (branchId === null) {
        try {
          const result = await requestFn(providerSignal);
          if (providerSignal.aborted) {
            return { ok: false, stale: true };
          }
          return { ok: true, data: result };
        } catch (err) {
          if (providerSignal.aborted) {
            return { ok: false, stale: true };
          }
          throw err;
        }
      }

      return await executeBranchScopedRequest(branchId, async (branchSignal) => {
        const combinedController = new AbortController();
        const abortCombined = (): void => {
          combinedController.abort();
        };

        if (providerSignal.aborted || branchSignal.aborted) {
          combinedController.abort();
        } else {
          providerSignal.addEventListener("abort", abortCombined, { once: true });
          branchSignal.addEventListener("abort", abortCombined, { once: true });
        }

        try {
          const result = await requestFn(combinedController.signal);
          if (providerSignal.aborted) {
            throw new DOMException("Workspace reset", "AbortError");
          }
          return result;
        } finally {
          providerSignal.removeEventListener("abort", abortCombined);
          branchSignal.removeEventListener("abort", abortCombined);
        }
      });
    },
    [branchId, executeBranchScopedRequest],
  );

  const value = useMemo<WorkspaceDataContextBaseValue>(
    () => ({
      userId,
      branchId,
      getSlice,
      setSlice,
      clearSlice,
      clearAllSlices,
      registerCleanup,
      runScopedRequest,
    }),
    [
      branchId,
      clearAllSlices,
      clearSlice,
      getSlice,
      registerCleanup,
      runScopedRequest,
      setSlice,
      userId,
    ],
  );

  return (
    <WorkspaceDataContext.Provider value={value}>
      {children}
    </WorkspaceDataContext.Provider>
  );
}

export function useWorkspaceContext(): WorkspaceDataContextBaseValue {
  const ctx = useContext(WorkspaceDataContext);
  if (!ctx) {
    throw new Error(
      "useWorkspaceContext must be used inside WorkspaceDataProvider",
    );
  }
  return ctx;
}

export function useWorkspaceData(): WorkspaceDataContextValue {
  const ctx = useWorkspaceContext();
  if (ctx.branchId === null) {
    throw new Error(
      "useWorkspaceData requires a selected branch",
    );
  }
  return {
    ...ctx,
    branchId: ctx.branchId,
  };
}

export function useWorkspaceSlice<T>(
  key: string,
  initialValue: T,
): readonly [T, (updater: T | ((prev: T) => T)) => void, () => void] {
  const { getSlice, setSlice, clearSlice } = useWorkspaceContext();
  const value = getSlice(key, initialValue);

  const updateValue = useCallback(
    (updater: T | ((prev: T) => T)) => {
      setSlice(key, updater, initialValue);
    },
    [initialValue, key, setSlice],
  );

  const resetValue = useCallback(() => {
    clearSlice(key);
  }, [clearSlice, key]);

  return [value, updateValue, resetValue] as const;
}

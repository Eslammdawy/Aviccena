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
import { flushSync } from "react-dom";
import { useNavigate } from "react-router-dom";
import {
  getCurrentUser,
  loginRequest,
  logoutRequest,
} from "../api/auth";
import {
  ApiError,
  abortAllInFlightRequests,
  registerApiAuthHandlers,
} from "../api/client";
import type { AuthBranch, AuthenticatedUser } from "../api/types";
import {
  broadcastSessionEnded,
  subscribeSessionSync,
  type SessionEndedReason,
} from "./sessionSync";

export const SESSION_POLL_INTERVAL_MS = 60_000;

export type AuthStatus = "loading" | "authenticated" | "unauthenticated";
export type LoginNotice = "session_ended" | "logged_out" | null;
export type WorkspaceNotice = "password_changed" | "manager_access_removed" | null;

interface AuthState {
  status: AuthStatus;
  user: AuthenticatedUser | null;
  sessionEpoch: number;
  loginNotice: LoginNotice;
  workspaceNotice: WorkspaceNotice;
  connectionLost: boolean;
  startupError: boolean;
  bfcacheVerifying: boolean;
  branchesRevision: number;
}

export interface AuthContextValue extends AuthState {
  login: (username: string, password: string) => Promise<AuthenticatedUser>;
  logout: () => Promise<void>;
  completePasswordChange: (
    updatedUser: AuthenticatedUser,
  ) => Promise<void>;
  retryStartupCheck: () => Promise<void>;
  checkSessionNow: () => Promise<AuthenticatedUser | null>;
  clearLoginNotice: () => void;
  setWorkspaceNotice: (notice: WorkspaceNotice) => void;
  clearWorkspaceNotice: () => void;
  registerBranchForbiddenHandler: (
    handler: ((branchId?: number) => void) | null,
  ) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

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

function didAccessProfileChange(
  prevUser: AuthenticatedUser,
  nextUser: AuthenticatedUser,
): boolean {
  return (
    prevUser.id !== nextUser.id ||
    prevUser.role !== nextUser.role ||
    prevUser.defaultBranchId !== nextUser.defaultBranchId ||
    !branchesEqual(prevUser.branches, nextUser.branches)
  );
}

function didUserDetailsChange(
  prevUser: AuthenticatedUser,
  nextUser: AuthenticatedUser,
): boolean {
  return (
    didAccessProfileChange(prevUser, nextUser) ||
    prevUser.username !== nextUser.username ||
    prevUser.fullName !== nextUser.fullName ||
    prevUser.mustChangePassword !== nextUser.mustChangePassword
  );
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate();

  const [state, setState] = useState<AuthState>({
    status: "loading",
    user: null,
    sessionEpoch: 0,
    loginNotice: null,
    workspaceNotice: null,
    connectionLost: false,
    startupError: false,
    bfcacheVerifying: false,
    branchesRevision: 0,
  });

  const statusRef = useRef<AuthStatus>(state.status);
  const userRef = useRef<AuthenticatedUser | null>(state.user);
  const sessionEpochRef = useRef<number>(state.sessionEpoch);
  statusRef.current = state.status;
  userRef.current = state.user;
  sessionEpochRef.current = state.sessionEpoch;

  const sessionCheckInFlightRef = useRef<Promise<AuthenticatedUser | null> | null>(null);
  const branchForbiddenHandlerRef = useRef<((branchId?: number) => void) | null>(
    null,
  );
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const clearSessionAndRedirect = useCallback(
    (reason: SessionEndedReason, options: { broadcast: boolean }) => {
      abortAllInFlightRequests();
      sessionCheckInFlightRef.current = null;

      const wasAuthenticated = statusRef.current === "authenticated";
      const nextNotice: LoginNotice =
        reason === "logout"
          ? "logged_out"
          : wasAuthenticated
            ? "session_ended"
            : null;

      statusRef.current = "unauthenticated";
      userRef.current = null;
      sessionEpochRef.current += 1;

      const applyClearedState = (): void => {
        if (!isMountedRef.current) {
          return;
        }
        setState((prev) => ({
          status: "unauthenticated",
          user: null,
          sessionEpoch: prev.sessionEpoch + 1,
          loginNotice: nextNotice,
          workspaceNotice: null,
          connectionLost: false,
          startupError: false,
          bfcacheVerifying: false,
          branchesRevision: prev.branchesRevision,
        }));
      };

      // Clear client user and workspace state synchronously before navigating
      // so no patient/workspace UI remains rendered after session invalidation.
      try {
        flushSync(applyClearedState);
      } catch {
        applyClearedState();
      }

      if (options.broadcast && wasAuthenticated) {
        broadcastSessionEnded(reason);
      }

      navigate("/login", { replace: true });
    },
    [navigate],
  );

  const handlePasswordChangeRequired = useCallback(() => {
    setState((prev) => {
      if (prev.status !== "authenticated" || !prev.user) {
        return prev;
      }
      if (prev.user.mustChangePassword) {
        return prev;
      }
      const nextUser: AuthenticatedUser = {
        ...prev.user,
        mustChangePassword: true,
      };
      userRef.current = nextUser;
      return {
        ...prev,
        user: nextUser,
        bfcacheVerifying: false,
      };
    });
    navigate("/change-password", { replace: true });
  }, [navigate]);

  useEffect(() => {
    return registerApiAuthHandlers({
      onUnauthorized: () => {
        if (statusRef.current === "loading") {
          statusRef.current = "unauthenticated";
          userRef.current = null;
          setState((prev) => ({
            ...prev,
            status: "unauthenticated",
            user: null,
            startupError: false,
            bfcacheVerifying: false,
          }));
          return;
        }
        clearSessionAndRedirect("expired", { broadcast: true });
      },
      onPasswordChangeRequired: handlePasswordChangeRequired,
      onBranchForbidden: (branchId) => {
        branchForbiddenHandlerRef.current?.(branchId);
      },
    });
  }, [clearSessionAndRedirect, handlePasswordChangeRequired]);

  useEffect(() => {
    return subscribeSessionSync((message) => {
      if (statusRef.current === "authenticated") {
        clearSessionAndRedirect(message.reason, { broadcast: false });
      }
    });
  }, [clearSessionAndRedirect]);

  const runStartupCheck = useCallback(async (signal?: AbortSignal) => {
    setState((prev) => ({
      ...prev,
      status: "loading",
      startupError: false,
    }));

    try {
      const user = await getCurrentUser(signal);
      if (!isMountedRef.current || signal?.aborted) {
        return;
      }
      statusRef.current = "authenticated";
      userRef.current = user;
      sessionEpochRef.current += 1;
      setState((prev) => ({
        ...prev,
        status: "authenticated",
        user,
        sessionEpoch: prev.sessionEpoch + 1,
        startupError: false,
        connectionLost: false,
        bfcacheVerifying: false,
      }));
    } catch (err) {
      if (!isMountedRef.current || signal?.aborted) {
        return;
      }
      if (err instanceof ApiError && err.isAborted) {
        return;
      }
      if (err instanceof ApiError && err.status === 401) {
        statusRef.current = "unauthenticated";
        userRef.current = null;
        setState((prev) => ({
          ...prev,
          status: "unauthenticated",
          user: null,
          startupError: false,
          bfcacheVerifying: false,
        }));
        return;
      }
      setState((prev) => ({
        ...prev,
        status: "loading",
        startupError: true,
        bfcacheVerifying: false,
      }));
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void runStartupCheck(controller.signal);
    return () => {
      controller.abort();
    };
  }, [runStartupCheck]);

  const retryStartupCheck = useCallback(async () => {
    await runStartupCheck();
  }, [runStartupCheck]);

  const runSessionCheck = useCallback(async (): Promise<AuthenticatedUser | null> => {
    if (statusRef.current !== "authenticated") {
      return null;
    }

    if (sessionCheckInFlightRef.current) {
      return sessionCheckInFlightRef.current;
    }

    const checkEpoch = sessionEpochRef.current;

    const promise = (async (): Promise<AuthenticatedUser | null> => {
      try {
        const freshUser = await getCurrentUser();
        if (
          !isMountedRef.current ||
          statusRef.current !== "authenticated" ||
          sessionEpochRef.current !== checkEpoch
        ) {
          return null;
        }

        const prevUser = userRef.current;
        const accessChanged =
          prevUser !== null && didAccessProfileChange(prevUser, freshUser);
        const userChanged =
          prevUser === null || didUserDetailsChange(prevUser, freshUser);

        userRef.current = freshUser;
        setState((prev) => ({
          ...prev,
          user: userChanged ? freshUser : prev.user,
          connectionLost: false,
          bfcacheVerifying: false,
          branchesRevision: accessChanged
            ? prev.branchesRevision + 1
            : prev.branchesRevision,
        }));

        if (freshUser.mustChangePassword) {
          navigate("/change-password", { replace: true });
        }

        return freshUser;
      } catch (err) {
        if (
          !isMountedRef.current ||
          statusRef.current !== "authenticated" ||
          sessionEpochRef.current !== checkEpoch
        ) {
          return null;
        }

        if (err instanceof ApiError && err.isAborted) {
          return null;
        }

        // 401 is handled reactively in api/client.ts via onUnauthorized.
        if (err instanceof ApiError && err.status === 401) {
          return null;
        }

        if (
          err instanceof ApiError &&
          (err.isNetworkError || err.status >= 500)
        ) {
          setState((prev) => ({
            ...prev,
            connectionLost: true,
          }));
        }

        return null;
      }
    })().finally(() => {
      if (sessionCheckInFlightRef.current === promise) {
        sessionCheckInFlightRef.current = null;
      }
    });

    sessionCheckInFlightRef.current = promise;
    return promise;
  }, [navigate]);

  useEffect(() => {
    if (state.status !== "authenticated") {
      return;
    }

    const intervalId = window.setInterval(() => {
      void runSessionCheck();
    }, SESSION_POLL_INTERVAL_MS);

    const handleFocus = (): void => {
      void runSessionCheck();
    };

    const handleVisibilityChange = (): void => {
      if (document.visibilityState === "visible") {
        void runSessionCheck();
      }
    };

    const handlePageShow = (event: PageTransitionEvent): void => {
      if (!event.persisted || statusRef.current !== "authenticated") {
        return;
      }
      setState((prev) => ({
        ...prev,
        bfcacheVerifying: true,
      }));
      void (async () => {
        if (sessionCheckInFlightRef.current) {
          await sessionCheckInFlightRef.current.catch(() => undefined);
        }
        if (statusRef.current === "authenticated") {
          await runSessionCheck();
        }
      })();
    };

    window.addEventListener("focus", handleFocus);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pageshow", handlePageShow);

    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener("focus", handleFocus);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("pageshow", handlePageShow);
    };
  }, [runSessionCheck, state.status]);

  const login = useCallback(
    async (username: string, password: string): Promise<AuthenticatedUser> => {
      const user = await loginRequest({ username, password });
      statusRef.current = "authenticated";
      userRef.current = user;
      sessionEpochRef.current += 1;

      setState((prev) => ({
        ...prev,
        status: "authenticated",
        user,
        sessionEpoch: prev.sessionEpoch + 1,
        loginNotice: null,
        workspaceNotice: null,
        connectionLost: false,
        startupError: false,
        bfcacheVerifying: false,
      }));

      return user;
    },
    [],
  );

  const logout = useCallback(async (): Promise<void> => {
    try {
      await logoutRequest();
    } catch {
      // Clear local session state even if network/server logout fails.
    }
    clearSessionAndRedirect("logout", { broadcast: true });
  }, [clearSessionAndRedirect]);

  const completePasswordChange = useCallback(
    async (updatedUser: AuthenticatedUser): Promise<void> => {
      let refreshedUser = updatedUser;
      try {
        refreshedUser = await getCurrentUser();
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          return;
        }
      }

      if (statusRef.current !== "authenticated") {
        return;
      }

      userRef.current = refreshedUser;
      setState((prev) => ({
        ...prev,
        user: refreshedUser,
        workspaceNotice: "password_changed",
        connectionLost: false,
        bfcacheVerifying: false,
        branchesRevision: prev.branchesRevision + 1,
      }));
      navigate("/", { replace: true });
    },
    [navigate],
  );

  const clearLoginNotice = useCallback(() => {
    setState((prev) =>
      prev.loginNotice === null ? prev : { ...prev, loginNotice: null },
    );
  }, []);

  const setWorkspaceNotice = useCallback((notice: WorkspaceNotice) => {
    setState((prev) =>
      prev.workspaceNotice === notice
        ? prev
        : { ...prev, workspaceNotice: notice },
    );
  }, []);

  const clearWorkspaceNotice = useCallback(() => {
    setState((prev) =>
      prev.workspaceNotice === null
        ? prev
        : { ...prev, workspaceNotice: null },
    );
  }, []);

  const registerBranchForbiddenHandler = useCallback(
    (handler: ((branchId?: number) => void) | null) => {
      branchForbiddenHandlerRef.current = handler;
    },
    [],
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      ...state,
      login,
      logout,
      completePasswordChange,
      retryStartupCheck,
      checkSessionNow: runSessionCheck,
      clearLoginNotice,
      setWorkspaceNotice,
      clearWorkspaceNotice,
      registerBranchForbiddenHandler,
    }),
    [
      clearLoginNotice,
      clearWorkspaceNotice,
      completePasswordChange,
      login,
      logout,
      registerBranchForbiddenHandler,
      retryStartupCheck,
      runSessionCheck,
      setWorkspaceNotice,
      state,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used inside AuthProvider");
  }
  return ctx;
}

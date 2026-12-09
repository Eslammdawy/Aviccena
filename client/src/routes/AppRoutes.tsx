import type { ReactNode } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { AuthProvider, useAuth } from "../auth/AuthContext";
import { BranchProvider } from "../branch/BranchContext";
import { messages } from "../i18n/messages";
import { BillingScreen } from "../screens/BillingScreen";
import { ChangePasswordScreen } from "../screens/ChangePasswordScreen";
import { DoctorsScreen } from "../screens/DoctorsScreen";
import { LoginScreen } from "../screens/LoginScreen";
import { PayoutBalancesReportScreen } from "../screens/PayoutBalancesReportScreen";
import { PayoutsScreen } from "../screens/PayoutsScreen";
import { ReceptionScreen } from "../screens/ReceptionScreen";
import { RevenueReportScreen } from "../screens/RevenueReportScreen";
import { UsersScreen } from "../screens/UsersScreen";
import { WorkspaceShell } from "../screens/WorkspaceShell";

function SessionLoadingScreen({
  isVerifyingBfcache,
  startupError,
  onRetry,
}: {
  isVerifyingBfcache: boolean;
  startupError: boolean;
  onRetry: () => void;
}) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 p-6 text-slate-900">
      <section className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-sm text-start">
        <h1 className="text-lg font-semibold text-slate-900">
          {messages.app.name}
        </h1>
        {startupError ? (
          <div role="alert" className="mt-4 space-y-3">
            <p className="text-sm text-rose-700">
              {messages.errors.NETWORK_ERROR}
            </p>
            <button
              type="button"
              onClick={onRetry}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              {messages.app.retry}
            </button>
          </div>
        ) : (
          <p role="status" aria-live="polite" className="mt-3 text-sm text-slate-600">
            {isVerifyingBfcache
              ? messages.app.verifyingSession
              : messages.app.loadingSession}
          </p>
        )}
      </section>
    </main>
  );
}

function LoginRoute() {
  const { status, user } = useAuth();

  if (status === "authenticated" && user) {
    return (
      <Navigate
        to={user.mustChangePassword ? "/change-password" : "/"}
        replace
      />
    );
  }

  return <LoginScreen />;
}

function ChangePasswordRoute() {
  const { status, user } = useAuth();
  const location = useLocation();

  if (status !== "authenticated" || !user) {
    return (
      <Navigate
        to="/login"
        state={{ from: location.pathname }}
        replace
      />
    );
  }

  return <ChangePasswordScreen />;
}

function ProtectedWorkspaceRoute() {
  const { status, user } = useAuth();
  const location = useLocation();

  if (status !== "authenticated" || !user) {
    return (
      <Navigate
        to="/login"
        state={{ from: location.pathname }}
        replace
      />
    );
  }

  if (user.mustChangePassword) {
    return <Navigate to="/change-password" replace />;
  }

  return <WorkspaceShell />;
}

function ManagerOnlyRoute({ children }: { children: ReactNode }) {
  const { status, user } = useAuth();
  const location = useLocation();

  if (status !== "authenticated" || !user) {
    return (
      <Navigate
        to="/login"
        state={{ from: location.pathname }}
        replace
      />
    );
  }

  if (user.mustChangePassword) {
    return <Navigate to="/change-password" replace />;
  }

  if (user.role !== "manager") {
    return <Navigate to="/" replace />;
  }

  return <>{children}</>;
}

function CatchAllRoute() {
  const { status, user } = useAuth();

  if (status !== "authenticated" || !user) {
    return <Navigate to="/login" replace />;
  }

  if (user.mustChangePassword) {
    return <Navigate to="/change-password" replace />;
  }

  return <Navigate to="/" replace />;
}

export interface AppRoutesProps {
  workspaceHome?: ReactNode;
}

export function AppRoutes({ workspaceHome }: AppRoutesProps) {
  const { status, bfcacheVerifying, startupError, retryStartupCheck } =
    useAuth();

  if (status === "loading" || bfcacheVerifying) {
    return (
      <SessionLoadingScreen
        isVerifyingBfcache={bfcacheVerifying}
        startupError={startupError}
        onRetry={() => void retryStartupCheck()}
      />
    );
  }

  return (
    <Routes>
      <Route path="/login" element={<LoginRoute />} />
      <Route path="/change-password" element={<ChangePasswordRoute />} />
      <Route path="/" element={<ProtectedWorkspaceRoute />}>
        <Route index element={workspaceHome ?? <ReceptionScreen />} />
        <Route path="billing" element={<BillingScreen />} />
        <Route path="payouts" element={<PayoutsScreen />} />
        <Route
          path="reports"
          element={
            <ManagerOnlyRoute>
              <Navigate to="/reports/revenue" replace />
            </ManagerOnlyRoute>
          }
        />
        <Route
          path="reports/revenue"
          element={
            <ManagerOnlyRoute>
              <RevenueReportScreen />
            </ManagerOnlyRoute>
          }
        />
        <Route
          path="reports/payouts"
          element={
            <ManagerOnlyRoute>
              <PayoutBalancesReportScreen />
            </ManagerOnlyRoute>
          }
        />
        <Route
          path="reports/*"
          element={
            <ManagerOnlyRoute>
              <Navigate to="/reports/revenue" replace />
            </ManagerOnlyRoute>
          }
        />
        <Route
          path="doctors"
          element={
            <ManagerOnlyRoute>
              <DoctorsScreen />
            </ManagerOnlyRoute>
          }
        />
        <Route
          path="users"
          element={
            <ManagerOnlyRoute>
              <UsersScreen />
            </ManagerOnlyRoute>
          }
        />
      </Route>
      <Route path="*" element={<CatchAllRoute />} />
    </Routes>
  );
}

export function AppShell({ workspaceHome }: AppRoutesProps) {
  return (
    <AuthProvider>
      <BranchProvider>
        <AppRoutes workspaceHome={workspaceHome} />
      </BranchProvider>
    </AuthProvider>
  );
}

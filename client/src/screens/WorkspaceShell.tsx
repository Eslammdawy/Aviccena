import { useState, type ReactNode } from "react";
import { Link, Outlet, useMatch } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";
import { useBranch } from "../branch/BranchContext";
import { ApiHealthBadge } from "../components/ApiHealthBadge";
import { BranchSelector } from "../components/BranchSelector";
import { mapApiErrorToMessage, messages } from "../i18n/messages";
import { WorkspaceDataProvider } from "../workspace/WorkspaceDataContext";

export function WorkspaceHome() {
  const { selectedBranch } = useBranch();

  if (!selectedBranch) {
    return null;
  }

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs text-start">
      <h2 className="text-lg font-semibold text-slate-900">
        {messages.shell.workspaceTitle}
      </h2>
      <p className="mt-1 text-sm text-slate-600">
        {messages.shell.workspaceSubtitle}
      </p>
      <dl className="mt-4 grid gap-3 rounded-lg border border-slate-100 bg-slate-50 p-4 sm:grid-cols-2">
        <div>
          <dt className="text-xs font-medium text-slate-500">
            {messages.shell.activeBranchSummary}
          </dt>
          <dd className="mt-0.5 text-sm font-semibold text-slate-900">
            <bdi>{selectedBranch.name}</bdi>
          </dd>
        </div>
        <div>
          <dt className="text-xs font-medium text-slate-500">
            {messages.shell.branchCodeLabel}
          </dt>
          <dd className="mt-0.5 text-sm font-medium text-slate-800">
            <span dir="ltr">{selectedBranch.code}</span>
          </dd>
        </div>
      </dl>
    </section>
  );
}

export function WorkspaceShell({ children }: { children?: ReactNode }) {
  const {
    user,
    sessionEpoch,
    connectionLost,
    workspaceNotice,
    logout,
    checkSessionNow,
    clearWorkspaceNotice,
  } = useAuth();
  const {
    branches,
    selectedBranch,
    isLoading: branchesLoading,
    loadError: branchesLoadError,
    branchChangeEpoch,
    branchNotice,
    refreshBranches,
    clearBranchNotice,
  } = useBranch();

  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const receptionRouteMatch = useMatch({ path: "/", end: true });
  const billingRouteMatch = useMatch("/billing");
  const payoutsRouteMatch = useMatch("/payouts");
  const reportsRouteMatch = useMatch("/reports/*");
  const doctorsRouteMatch = useMatch("/doctors");
  const usersRouteMatch = useMatch("/users");

  if (!user) {
    return null;
  }

  const isManager = user.role === "manager";
  const isReportsRoute = reportsRouteMatch !== null && isManager;
  const isBranchExemptRoute =
    (usersRouteMatch !== null || reportsRouteMatch !== null) && isManager;

  const handleLogout = async (): Promise<void> => {
    if (isLoggingOut) {
      return;
    }
    setIsLoggingOut(true);
    try {
      await logout();
    } finally {
      setIsLoggingOut(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-6 py-4">
          <div className="flex flex-wrap items-center gap-4">
            {isReportsRoute ? (
              <span className="text-base font-semibold text-slate-900">
                {messages.app.name}
              </span>
            ) : (
              <h1 className="text-base font-semibold text-slate-900">
                {messages.app.name}
              </h1>
            )}
            {selectedBranch ? (
              <div className="flex items-center gap-1.5 text-sm">
                <span className="text-xs text-slate-500">
                  {messages.shell.activeBranchLabel}:
                </span>
                <span
                  data-testid="active-branch-header"
                  className="font-semibold text-teal-800"
                >
                  <bdi>{selectedBranch.name}</bdi>
                </span>
              </div>
            ) : null}
            <BranchSelector />
            <ApiHealthBadge />
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <nav
              aria-label={messages.shell.navAriaLabel}
              className="flex flex-wrap items-center gap-2"
            >
              <Link
                to="/"
                aria-current={receptionRouteMatch !== null ? "page" : undefined}
                className={
                  receptionRouteMatch !== null
                    ? "rounded-lg border-2 border-teal-700 bg-teal-50 px-3 py-1.5 text-xs font-semibold text-teal-950 underline decoration-2 underline-offset-4"
                    : "rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                }
              >
                {messages.shell.receptionNavLink}
              </Link>
              <Link
                to="/billing"
                aria-current={billingRouteMatch !== null ? "page" : undefined}
                className={
                  billingRouteMatch !== null
                    ? "rounded-lg border-2 border-teal-700 bg-teal-50 px-3 py-1.5 text-xs font-semibold text-teal-950 underline decoration-2 underline-offset-4"
                    : "rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                }
              >
                {messages.shell.billingNavLink}
              </Link>
              <Link
                to="/payouts"
                aria-current={payoutsRouteMatch !== null ? "page" : undefined}
                className={
                  payoutsRouteMatch !== null
                    ? "rounded-lg border-2 border-teal-700 bg-teal-50 px-3 py-1.5 text-xs font-semibold text-teal-950 underline decoration-2 underline-offset-4"
                    : "rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                }
              >
                {messages.shell.payoutsNavLink}
              </Link>
              {isManager ? (
                <Link
                  to="/reports/revenue"
                  aria-current={reportsRouteMatch !== null ? "page" : undefined}
                  className={
                    reportsRouteMatch !== null
                      ? "rounded-lg border-2 border-teal-700 bg-teal-50 px-3 py-1.5 text-xs font-semibold text-teal-950 underline decoration-2 underline-offset-4"
                      : "rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  }
                >
                  {messages.shell.reportsNavLink}
                </Link>
              ) : null}
              {isManager ? (
                <Link
                  to="/doctors"
                  aria-current={doctorsRouteMatch !== null ? "page" : undefined}
                  className={
                    doctorsRouteMatch !== null
                      ? "rounded-lg border-2 border-teal-700 bg-teal-50 px-3 py-1.5 text-xs font-semibold text-teal-950 underline decoration-2 underline-offset-4"
                      : "rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  }
                >
                  {messages.shell.doctorsNavLink}
                </Link>
              ) : null}
              {isManager ? (
                <Link
                  to="/users"
                  aria-current={usersRouteMatch !== null ? "page" : undefined}
                  className={
                    usersRouteMatch !== null
                      ? "rounded-lg border-2 border-teal-700 bg-teal-50 px-3 py-1.5 text-xs font-semibold text-teal-950 underline decoration-2 underline-offset-4"
                      : "rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  }
                >
                  {messages.shell.usersNavLink}
                </Link>
              ) : null}
            </nav>

            <div className="flex items-center gap-2 text-sm text-slate-700">
              <span className="text-xs text-slate-500">
                {messages.shell.signedInAs}
              </span>
              <span className="font-medium text-slate-900">
                <bdi>{user.fullName}</bdi>
              </span>
              <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
                {messages.roles[user.role]}
              </span>
            </div>

            <Link
              to="/change-password"
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              {messages.shell.changePasswordLink}
            </Link>

            <button
              type="button"
              disabled={isLoggingOut}
              onClick={() => void handleLogout()}
              className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isLoggingOut
                ? messages.shell.loggingOut
                : messages.shell.logoutButton}
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-4 px-6 py-6">
        {connectionLost ? (
          <div
            role="status"
            aria-live="polite"
            className="flex items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 text-start"
          >
            <span>{messages.notices.connectionLost}</span>
            <button
              type="button"
              onClick={() => void checkSessionNow()}
              className="shrink-0 rounded-md border border-amber-300 bg-white px-3 py-1 text-xs font-medium text-amber-900 hover:bg-amber-100"
            >
              {messages.app.retry}
            </button>
          </div>
        ) : null}

        {branchNotice === "branch_access_updated" ? (
          <div
            role="status"
            aria-live="polite"
            className="flex items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 text-start"
          >
            <span>{messages.notices.branchAccessUpdated}</span>
            <button
              type="button"
              onClick={clearBranchNotice}
              className="shrink-0 rounded-md border border-amber-300 bg-white px-2.5 py-1 text-xs font-medium text-amber-900 hover:bg-amber-100"
            >
              {messages.app.dismiss}
            </button>
          </div>
        ) : null}

        {workspaceNotice === "password_changed" ||
        workspaceNotice === "manager_access_removed" ? (
          <div
            role="status"
            aria-live="polite"
            className={
              workspaceNotice === "password_changed"
                ? "flex items-center justify-between gap-3 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900 text-start"
                : "flex items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 text-start"
            }
          >
            <span>
              {workspaceNotice === "password_changed"
                ? messages.notices.passwordChanged
                : messages.notices.managerAccessRemoved}
            </span>
            <button
              type="button"
              onClick={clearWorkspaceNotice}
              className={
                workspaceNotice === "password_changed"
                  ? "shrink-0 rounded-md border border-emerald-300 bg-white px-2.5 py-1 text-xs font-medium text-emerald-900 hover:bg-emerald-100"
                  : "shrink-0 rounded-md border border-amber-300 bg-white px-2.5 py-1 text-xs font-medium text-amber-900 hover:bg-amber-100"
              }
            >
              {messages.app.dismiss}
            </button>
          </div>
        ) : null}

        <WorkspaceDataProvider
          key={`${user.id}:${sessionEpoch}:${branchChangeEpoch}`}
          userId={user.id}
          branchId={selectedBranch?.id ?? null}
        >
          {isBranchExemptRoute ? (
            children ?? <Outlet />
          ) : branchesLoadError ? (
            <div
              role="alert"
              className="flex items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900 text-start"
            >
              <span>
                {messages.shell.branchesLoadError}{" "}
                {mapApiErrorToMessage(branchesLoadError)}
              </span>
              <button
                type="button"
                onClick={() => void refreshBranches()}
                className="shrink-0 rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-xs font-medium text-rose-900 hover:bg-rose-100"
              >
                {messages.app.retry}
              </button>
            </div>
          ) : branchesLoading && branches.length === 0 ? (
            <section className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600 shadow-xs text-start">
              {messages.shell.loadingBranches}
            </section>
          ) : branches.length === 0 ? (
            <section className="rounded-xl border border-amber-200 bg-amber-50 p-6 shadow-xs text-start">
              <h2 className="text-base font-semibold text-amber-950">
                {messages.shell.noBranchesTitle}
              </h2>
              <p className="mt-1 text-sm text-amber-900">
                {messages.shell.noBranchesMessage}
              </p>
            </section>
          ) : !selectedBranch ? (
            <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs text-start">
              <h2 className="text-base font-semibold text-slate-900">
                {messages.shell.selectBranchHeading}
              </h2>
              <p className="mt-1 text-sm text-slate-600">
                {messages.shell.selectBranchPrompt}
              </p>
            </section>
          ) : (
            children ?? <Outlet />
          )}
        </WorkspaceDataProvider>
      </main>
    </div>
  );
}

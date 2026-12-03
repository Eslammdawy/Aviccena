import { useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { changePasswordRequest } from "../api/auth";
import { ApiError } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { PasswordInput } from "../components/PasswordInput";
import { mapApiErrorToMessage, messages } from "../i18n/messages";

export function ChangePasswordScreen() {
  const { user, logout, completePasswordChange } = useAuth();
  const isForced = user?.mustChangePassword === true;

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");

  const [currentPasswordError, setCurrentPasswordError] = useState<
    string | undefined
  >();
  const [newPasswordError, setNewPasswordError] = useState<
    string | undefined
  >();
  const [confirmPasswordError, setConfirmPasswordError] = useState<
    string | undefined
  >();
  const [formError, setFormError] = useState<string | undefined>();
  const [isNetworkError, setIsNetworkError] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [resetVisibilityKey, setResetVisibilityKey] = useState(0);

  const submittingRef = useRef(false);
  const currentPasswordRef = useRef<HTMLInputElement | null>(null);
  const newPasswordRef = useRef<HTMLInputElement | null>(null);
  const confirmPasswordRef = useRef<HTMLInputElement | null>(null);

  const submitChange = async (): Promise<void> => {
    if (submittingRef.current) {
      return;
    }

    setFormError(undefined);
    setIsNetworkError(false);

    const nextCurrentError =
      currentPassword.length === 0
        ? messages.changePassword.currentPasswordRequired
        : undefined;
    const nextNewError =
      newPassword.length === 0
        ? messages.changePassword.newPasswordRequired
        : undefined;
    const nextConfirmError =
      confirmPassword.length === 0
        ? messages.changePassword.confirmPasswordRequired
        : newPassword.length > 0 && newPassword !== confirmPassword
          ? messages.changePassword.confirmPasswordMismatch
          : undefined;

    setCurrentPasswordError(nextCurrentError);
    setNewPasswordError(nextNewError);
    setConfirmPasswordError(nextConfirmError);

    if (nextCurrentError) {
      currentPasswordRef.current?.focus();
      return;
    }
    if (nextNewError) {
      newPasswordRef.current?.focus();
      return;
    }
    if (nextConfirmError) {
      confirmPasswordRef.current?.focus();
      return;
    }

    submittingRef.current = true;
    setIsSubmitting(true);

    try {
      const updatedUser = await changePasswordRequest({
        currentPassword,
        newPassword,
      });
      await completePasswordChange(updatedUser);
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 401) {
          return;
        }
        const mappedMessage = mapApiErrorToMessage(err);
        setIsNetworkError(err.isNetworkError);

        if (err.code === "INVALID_CURRENT_PASSWORD") {
          setCurrentPasswordError(mappedMessage);
          currentPasswordRef.current?.focus();
        } else if (
          err.code === "PASSWORD_REUSE_NOT_ALLOWED" ||
          err.code === "VALIDATION_ERROR"
        ) {
          setNewPasswordError(mappedMessage);
          newPasswordRef.current?.focus();
        } else {
          setFormError(mappedMessage);
          currentPasswordRef.current?.focus();
        }
      } else {
        setFormError(messages.errors.UNKNOWN_ERROR);
        setIsNetworkError(false);
        currentPasswordRef.current?.focus();
      }
    } finally {
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setResetVisibilityKey((prev) => prev + 1);
      submittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void submitChange();
  };

  const handleRetry = (): void => {
    setFormError(undefined);
    setIsNetworkError(false);
    if (
      currentPassword.length > 0 &&
      newPassword.length > 0 &&
      confirmPassword.length > 0
    ) {
      void submitChange();
      return;
    }
    currentPasswordRef.current?.focus();
  };

  const handleLogout = async (): Promise<void> => {
    if (isLoggingOut || isSubmitting) {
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
    <main className="flex min-h-screen items-center justify-center bg-slate-50 p-6 text-slate-900">
      <section className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-sm text-start">
        <header className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <p className="text-xs font-semibold tracking-wide text-teal-700 uppercase">
              {messages.app.name}
            </p>
            <h1 className="text-xl font-semibold text-slate-900">
              {isForced
                ? messages.changePassword.forcedTitle
                : messages.changePassword.voluntaryTitle}
            </h1>
            {!isForced ? (
              <p className="text-sm text-slate-600">
                {messages.changePassword.voluntarySubtitle}
              </p>
            ) : null}
          </div>
          <button
            type="button"
            disabled={isLoggingOut || isSubmitting}
            onClick={() => void handleLogout()}
            className="shrink-0 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isLoggingOut
              ? messages.shell.loggingOut
              : messages.shell.logoutButton}
          </button>
        </header>

        {isForced ? (
          <div
            role="status"
            aria-live="polite"
            className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900"
          >
            {messages.changePassword.forcedNotice}
          </div>
        ) : null}

        {formError ? (
          <div
            role="alert"
            className="mt-4 flex items-center justify-between gap-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-900"
          >
            <span>{formError}</span>
            {isNetworkError ? (
              <button
                type="button"
                onClick={handleRetry}
                className="shrink-0 rounded-md border border-rose-300 bg-white px-2.5 py-1 text-xs font-medium text-rose-800 hover:bg-rose-100"
              >
                {messages.app.retry}
              </button>
            ) : null}
          </div>
        ) : null}

        <form onSubmit={handleSubmit} noValidate className="mt-5 space-y-4">
          <PasswordInput
            id="current-password"
            name="currentPassword"
            label={messages.changePassword.currentPasswordLabel}
            value={currentPassword}
            onChange={(nextValue) => {
              setCurrentPassword(nextValue);
              if (currentPasswordError) {
                setCurrentPasswordError(undefined);
              }
            }}
            autoComplete="current-password"
            error={currentPasswordError}
            disabled={isSubmitting || isLoggingOut}
            resetVisibilityKey={resetVisibilityKey}
            inputRef={currentPasswordRef}
          />

          <div className="space-y-1.5">
            <PasswordInput
              id="new-password"
              name="newPassword"
              label={messages.changePassword.newPasswordLabel}
              value={newPassword}
              onChange={(nextValue) => {
                setNewPassword(nextValue);
                if (newPasswordError) {
                  setNewPasswordError(undefined);
                }
              }}
              autoComplete="new-password"
              error={newPasswordError}
              disabled={isSubmitting || isLoggingOut}
              resetVisibilityKey={resetVisibilityKey}
              inputRef={newPasswordRef}
              describedBy="new-password-policy-hint"
            />
            <p
              id="new-password-policy-hint"
              className="text-xs text-slate-500"
            >
              {messages.changePassword.policyHint}
            </p>
          </div>

          <PasswordInput
            id="confirm-password"
            name="confirmPassword"
            label={messages.changePassword.confirmPasswordLabel}
            value={confirmPassword}
            onChange={(nextValue) => {
              setConfirmPassword(nextValue);
              if (confirmPasswordError) {
                setConfirmPasswordError(undefined);
              }
            }}
            autoComplete="new-password"
            error={confirmPasswordError}
            disabled={isSubmitting || isLoggingOut}
            resetVisibilityKey={resetVisibilityKey}
            inputRef={confirmPasswordRef}
          />

          <div className="flex items-center gap-3 pt-1">
            <button
              type="submit"
              disabled={isSubmitting || isLoggingOut}
              className="flex-1 rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white shadow-xs transition hover:bg-teal-800 focus:outline-none focus:ring-2 focus:ring-teal-500 focus:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isSubmitting
                ? messages.changePassword.submitting
                : messages.changePassword.submit}
            </button>
            {!isForced ? (
              <Link
                to="/"
                className="rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                {messages.app.cancel}
              </Link>
            ) : null}
          </div>
        </form>
      </section>
    </main>
  );
}

import { useRef, useState, type FormEvent } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { ApiError } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { sanitizeRedirectPath } from "../auth/redirect";
import { PasswordInput } from "../components/PasswordInput";
import { mapApiErrorToMessage, messages } from "../i18n/messages";

interface LoginLocationState {
  from?: unknown;
}

export function LoginScreen() {
  const { login, loginNotice, clearLoginNotice } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();

  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [usernameError, setUsernameError] = useState<string | undefined>();
  const [passwordError, setPasswordError] = useState<string | undefined>();
  const [formError, setFormError] = useState<string | undefined>();
  const [isNetworkError, setIsNetworkError] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [resetVisibilityKey, setResetVisibilityKey] = useState(0);

  const submittingRef = useRef(false);
  const usernameRef = useRef<HTMLInputElement | null>(null);
  const passwordRef = useRef<HTMLInputElement | null>(null);

  const noticeText =
    loginNotice === "session_ended"
      ? messages.notices.sessionEnded
      : loginNotice === "logged_out"
        ? messages.notices.loggedOut
        : null;

  const submitCredentials = async (): Promise<void> => {
    if (submittingRef.current) {
      return;
    }

    clearLoginNotice();
    setFormError(undefined);
    setIsNetworkError(false);

    const nextUsernameError =
      username.trim().length === 0 ? messages.login.usernameRequired : undefined;
    const nextPasswordError =
      password.length === 0 ? messages.login.passwordRequired : undefined;

    setUsernameError(nextUsernameError);
    setPasswordError(nextPasswordError);

    if (nextUsernameError) {
      usernameRef.current?.focus();
      return;
    }
    if (nextPasswordError) {
      passwordRef.current?.focus();
      return;
    }

    submittingRef.current = true;
    setIsSubmitting(true);

    try {
      const user = await login(username, password);
      if (user.mustChangePassword) {
        navigate("/change-password", { replace: true });
      } else {
        const state = location.state as LoginLocationState | null;
        const target = sanitizeRedirectPath(state?.from);
        navigate(target, { replace: true });
      }
    } catch (err) {
      if (err instanceof ApiError) {
        setFormError(mapApiErrorToMessage(err));
        setIsNetworkError(err.isNetworkError);
      } else {
        setFormError(messages.errors.UNKNOWN_ERROR);
        setIsNetworkError(false);
      }
      usernameRef.current?.focus();
    } finally {
      setPassword("");
      setResetVisibilityKey((prev) => prev + 1);
      submittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void submitCredentials();
  };

  const handleRetry = (): void => {
    setFormError(undefined);
    setIsNetworkError(false);
    if (password.length > 0 && username.trim().length > 0) {
      void submitCredentials();
      return;
    }
    passwordRef.current?.focus();
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 p-6 text-slate-900">
      <section className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-sm text-start">
        <header className="space-y-1">
          <p className="text-xs font-semibold tracking-wide text-teal-700 uppercase">
            {messages.app.name}
          </p>
          <h1 className="text-xl font-semibold text-slate-900">
            {messages.login.title}
          </h1>
          <p className="text-sm text-slate-600">{messages.login.subtitle}</p>
        </header>

        {noticeText ? (
          <div
            role="status"
            aria-live="polite"
            className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900"
          >
            {noticeText}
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
          <div className="space-y-1.5 text-start">
            <label
              htmlFor="login-username"
              className="block text-sm font-medium text-slate-700"
            >
              {messages.login.usernameLabel}
            </label>
            <input
              ref={usernameRef}
              id="login-username"
              name="username"
              type="text"
              dir="ltr"
              autoComplete="username"
              value={username}
              disabled={isSubmitting}
              onChange={(event) => {
                setUsername(event.target.value);
                if (usernameError) {
                  setUsernameError(undefined);
                }
              }}
              aria-invalid={usernameError ? "true" : undefined}
              aria-describedby={usernameError ? "login-username-error" : undefined}
              className={`block w-full rounded-lg border bg-white px-3 py-2 text-sm text-slate-900 shadow-xs outline-none transition focus:ring-2 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500 ${
                usernameError
                  ? "border-rose-400 focus:border-rose-500 focus:ring-rose-200"
                  : "border-slate-300 focus:border-teal-600 focus:ring-teal-200"
              }`}
            />
            {usernameError ? (
              <p
                id="login-username-error"
                role="alert"
                className="text-xs font-medium text-rose-700"
              >
                {usernameError}
              </p>
            ) : null}
          </div>

          <PasswordInput
            id="login-password"
            name="password"
            label={messages.login.passwordLabel}
            value={password}
            onChange={(nextValue) => {
              setPassword(nextValue);
              if (passwordError) {
                setPasswordError(undefined);
              }
            }}
            autoComplete="current-password"
            error={passwordError}
            disabled={isSubmitting}
            resetVisibilityKey={resetVisibilityKey}
            inputRef={passwordRef}
          />

          <button
            type="submit"
            disabled={isSubmitting}
            className="w-full rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white shadow-xs transition hover:bg-teal-800 focus:outline-none focus:ring-2 focus:ring-teal-500 focus:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {isSubmitting ? messages.login.submitting : messages.login.submit}
          </button>
        </form>
      </section>
    </main>
  );
}

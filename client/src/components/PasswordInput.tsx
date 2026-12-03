import { useState, type RefObject } from "react";
import { messages } from "../i18n/messages";

export interface PasswordInputProps {
  id: string;
  name: string;
  label: string;
  value: string;
  onChange: (nextValue: string) => void;
  autoComplete: "current-password" | "new-password";
  error?: string;
  disabled?: boolean;
  resetVisibilityKey: number;
  inputRef?: RefObject<HTMLInputElement | null>;
  describedBy?: string;
}

export function PasswordInput({
  id,
  name,
  label,
  value,
  onChange,
  autoComplete,
  error,
  disabled = false,
  resetVisibilityKey,
  inputRef,
  describedBy,
}: PasswordInputProps) {
  const [visibilityState, setVisibilityState] = useState({
    key: resetVisibilityKey,
    visible: false,
  });
  const isVisible =
    visibilityState.key === resetVisibilityKey && visibilityState.visible;

  const errorId = `${id}-error`;
  const describedByIds = [describedBy, error ? errorId : undefined]
    .filter((item): item is string => Boolean(item))
    .join(" ");

  return (
    <div className="space-y-1.5 text-start">
      <label
        htmlFor={id}
        className="block text-sm font-medium text-slate-700"
      >
        {label}
      </label>
      <div className="relative">
        <input
          ref={inputRef}
          id={id}
          name={name}
          type={isVisible ? "text" : "password"}
          dir="auto"
          autoComplete={autoComplete}
          value={value}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
          aria-invalid={error ? "true" : undefined}
          aria-describedby={describedByIds || undefined}
          className={`block w-full rounded-lg border bg-white py-2 ps-3 pe-16 text-sm text-slate-900 shadow-xs outline-none transition focus:ring-2 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500 ${
            error
              ? "border-rose-400 focus:border-rose-500 focus:ring-rose-200"
              : "border-slate-300 focus:border-teal-600 focus:ring-teal-200"
          }`}
        />
        <button
          type="button"
          disabled={disabled}
          aria-pressed={isVisible}
          aria-label={
            isVisible
              ? messages.passwordInput.hidePassword
              : messages.passwordInput.showPassword
          }
          onClick={() =>
            setVisibilityState((prev) => ({
              key: resetVisibilityKey,
              visible: prev.key === resetVisibilityKey ? !prev.visible : true,
            }))
          }
          className="absolute inset-y-1 end-1.5 inline-flex items-center rounded-md px-2.5 text-xs font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-500 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {isVisible
            ? messages.passwordInput.hideLabel
            : messages.passwordInput.showLabel}
        </button>
      </div>
      {error ? (
        <p id={errorId} role="alert" className="text-xs font-medium text-rose-700">
          {error}
        </p>
      ) : null}
    </div>
  );
}

import { useEffect, useState } from "react";
import { messages } from "../i18n/messages";
import { ModalDialog } from "./ModalDialog";

export interface TemporaryPasswordDialogProps {
  username: string | null;
  temporaryPassword: string | null;
  onAcknowledge: () => void;
}

export function TemporaryPasswordDialog({
  username,
  temporaryPassword,
  onAcknowledge,
}: TemporaryPasswordDialogProps) {
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "failed">(
    "idle",
  );
  const isOpen = temporaryPassword !== null && username !== null;

  useEffect(() => {
    setCopyStatus("idle");
  }, [temporaryPassword, username]);

  const handleCopy = async (): Promise<void> => {
    if (!temporaryPassword) {
      return;
    }
    try {
      if (
        typeof navigator !== "undefined" &&
        navigator.clipboard &&
        typeof navigator.clipboard.writeText === "function"
      ) {
        await navigator.clipboard.writeText(temporaryPassword);
        setCopyStatus("copied");
        return;
      }
      setCopyStatus("failed");
    } catch {
      setCopyStatus("failed");
    }
  };

  return (
    <ModalDialog
      isOpen={isOpen}
      title={messages.users.tempPasswordModal.title}
      titleId="temp-password-dialog-title"
      onClose={onAcknowledge}
      disableBackdropClose={true}
      disableEscapeClose={true}
    >
      <div className="space-y-4">
        <p className="text-sm text-slate-600">
          {messages.users.tempPasswordModal.description}
        </p>

        <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-3">
          <div>
            <div className="text-xs font-medium text-slate-500">
              {messages.users.tempPasswordModal.usernameLabel}
            </div>
            <div dir="ltr" className="mt-0.5 text-sm font-semibold text-slate-900">
              {username ?? ""}
            </div>
          </div>

          <div>
            <div className="text-xs font-medium text-slate-500">
              {messages.users.tempPasswordModal.passwordLabel}
            </div>
            <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
              <code
                data-testid="temporary-password-value"
                dir="ltr"
                className="select-all rounded-md border border-slate-300 bg-white px-3 py-1.5 font-mono text-base font-semibold tracking-wide text-slate-900"
              >
                {temporaryPassword ?? ""}
              </code>
              <button
                type="button"
                onClick={() => void handleCopy()}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
              >
                {messages.users.tempPasswordModal.copyButton}
              </button>
            </div>
          </div>

          {copyStatus === "copied" ? (
            <p role="status" className="text-xs font-medium text-emerald-700">
              {messages.users.tempPasswordModal.copiedStatus}
            </p>
          ) : copyStatus === "failed" ? (
            <p role="status" className="text-xs font-medium text-amber-700">
              {messages.users.tempPasswordModal.copyFailedStatus}
            </p>
          ) : null}
        </div>

        <div className="flex justify-end">
          <button
            type="button"
            onClick={onAcknowledge}
            className="rounded-lg bg-teal-700 px-4 py-2 text-sm font-medium text-white hover:bg-teal-800"
          >
            {messages.users.tempPasswordModal.acknowledgeButton}
          </button>
        </div>
      </div>
    </ModalDialog>
  );
}

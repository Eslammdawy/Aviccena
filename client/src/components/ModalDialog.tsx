import {
  useEffect,
  useRef,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { messages } from "../i18n/messages";

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(", ");

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
  ).filter(
    (element) =>
      !element.hasAttribute("disabled") &&
      element.getAttribute("aria-hidden") !== "true",
  );
}

export interface ModalDialogProps {
  isOpen: boolean;
  title: ReactNode;
  titleId: string;
  onClose: () => void;
  isBusy?: boolean;
  disableBackdropClose?: boolean;
  disableEscapeClose?: boolean;
  initialFocusRef?: RefObject<HTMLElement | null>;
  returnFocusRef?: RefObject<HTMLElement | null>;
  children: ReactNode;
}

export function ModalDialog({
  isOpen,
  title,
  titleId,
  onClose,
  isBusy = false,
  disableBackdropClose = false,
  disableEscapeClose = false,
  initialFocusRef,
  returnFocusRef,
  children,
}: ModalDialogProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const previousActiveRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const onCloseRef = useRef(onClose);
  const initialFocusRefHolder = useRef(initialFocusRef);
  const returnFocusRefHolder = useRef(returnFocusRef);
  onCloseRef.current = onClose;
  initialFocusRefHolder.current = initialFocusRef;
  returnFocusRefHolder.current = returnFocusRef;

  useEffect(() => {
    if (isOpen && !wasOpenRef.current) {
      wasOpenRef.current = true;
      previousActiveRef.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;

      const dialog = dialogRef.current;
      if (dialog) {
        const preferred = initialFocusRefHolder.current?.current;
        if (
          preferred &&
          preferred.isConnected &&
          !preferred.hasAttribute("disabled") &&
          dialog.contains(preferred)
        ) {
          preferred.focus();
        } else {
          const focusable = getFocusableElements(dialog);
          const first = focusable[0] ?? dialog;
          first.focus();
        }
      }
      return;
    }

    if (!isOpen && wasOpenRef.current) {
      wasOpenRef.current = false;
      const returnTarget = returnFocusRefHolder.current?.current;
      const previous = previousActiveRef.current;
      previousActiveRef.current = null;
      if (returnTarget && returnTarget.isConnected) {
        returnTarget.focus();
      } else if (previous && previous.isConnected) {
        previous.focus();
      }
    }
  }, [isOpen]);

  useEffect(() => {
    return () => {
      if (wasOpenRef.current) {
        wasOpenRef.current = false;
        const previous = previousActiveRef.current;
        previousActiveRef.current = null;
        if (previous && previous.isConnected) {
          previous.focus();
        }
      }
    };
  }, []);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent): void => {
      const dialog = dialogRef.current;
      if (!dialog) {
        return;
      }

      if (event.key === "Escape") {
        if (!isBusy && !disableEscapeClose) {
          event.preventDefault();
          event.stopPropagation();
          onCloseRef.current();
        }
        return;
      }

      if (event.key === "Tab") {
        const focusable = getFocusableElements(dialog);
        if (focusable.length === 0) {
          event.preventDefault();
          dialog.focus();
          return;
        }

        const first = focusable[0]!;
        const last = focusable[focusable.length - 1]!;
        const active = document.activeElement;

        if (!dialog.contains(active)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
          return;
        }

        if (event.shiftKey && (active === first || active === dialog)) {
          event.preventDefault();
          last.focus();
          return;
        }

        if (!event.shiftKey && active === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [disableEscapeClose, isBusy, isOpen]);

  if (!isOpen) {
    return null;
  }

  const handleBackdropMouseDown = (event: MouseEvent<HTMLDivElement>): void => {
    if (event.target !== event.currentTarget) {
      return;
    }
    if (!isBusy && !disableBackdropClose) {
      onClose();
    }
  };

  return (
    <div
      data-testid="modal-backdrop"
      onMouseDown={handleBackdropMouseDown}
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 shadow-xl text-start focus:outline-none"
      >
        <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-3">
          <h2 id={titleId} className="text-lg font-semibold text-slate-900">
            {title}
          </h2>
          {!disableEscapeClose ? (
            <button
              type="button"
              disabled={isBusy}
              onClick={onClose}
              aria-label={messages.app.cancel}
              className="rounded-md px-2 py-1 text-sm font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              ×
            </button>
          ) : null}
        </div>
        <div className="mt-4">{children}</div>
      </div>
    </div>
  );
}

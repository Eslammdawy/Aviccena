import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import {
  ApiError,
  getServerCorrectedNowMs,
  isAmbiguousTransactionError,
} from "../api/client";
import {
  createPayoutRequest,
  listPayouts,
  reversePayoutRequest,
} from "../api/payouts";
import { getBillingLimits, listTransactions } from "../api/transactions";
import type {
  BillingLimits,
  CreatePayoutPayload,
  DoctorPayoutBalance,
  ListPayoutsResponse,
  PayoutListItem,
  PayoutMethod,
} from "../api/types";
import { useAuth } from "../auth/AuthContext";
import {
  extractPayoutOutstandingAmount,
  extractVoidReasonFieldError,
  mapPayoutApiErrorToMessage,
  messages,
} from "../i18n/messages";
import { addDaysToIsoDate, getCairoTodayDate } from "../utils/cairoDate";
import {
  hasMatchingRecentPayout,
  type PayoutMatchAttempt,
} from "../utils/payoutMatching";
import {
  mapServerPayoutValidationErrors,
  validatePayoutDraft,
} from "../utils/payoutValidation";
import { checkVoidReason } from "../utils/voidReasonValidation";
import {
  useWorkspaceData,
  useWorkspaceSlice,
} from "../workspace/WorkspaceDataContext";
import { PayDoctorDialog, type PayDialogStep } from "./payouts/PayDoctorDialog";
import { PayoutsBalancesSection } from "./payouts/PayoutsBalancesSection";
import { PayoutsDateControls } from "./payouts/PayoutsDateControls";
import { PayoutsListSection } from "./payouts/PayoutsListSection";
import { PayoutsTotalsPanel } from "./payouts/PayoutsTotalsPanel";
import {
  ReversePayoutDialog,
  type ReversePayoutTarget,
} from "./payouts/ReversePayoutDialog";
import {
  computePayoutTotals,
  type PayoutsWorkspaceState,
} from "./payouts/types";

const AMBIGUOUS_DELAYED_RELOAD_MS = 5_000;

interface PayAttemptSnapshot extends PayoutMatchAttempt {
  readonly payload: CreatePayoutPayload;
}

interface PayDialogState {
  doctorId: number;
  doctorName: string;
  forDate: string;
  currentOutstanding: number;
  idempotencyKey: string;
  step: PayDialogStep;
  amountInput: string;
  method: PayoutMethod | null;
  amountTouched: boolean;
  methodTouched: boolean;
  serverAmountError: string | null;
  serverMethodError: string | null;
  formError: string | null;
  resetNotice: string | null;
  attemptSnapshot: PayAttemptSnapshot | null;
  showMatchingResetHint: boolean;
  checkReloadError: string | null;
  pendingResetCause: "discard" | "key_reused" | null;
}

type PendingFocusTarget =
  | { readonly kind: "after_pay"; readonly doctorId: number }
  | { readonly kind: "after_reverse"; readonly payoutId: number }
  | { readonly kind: "balances_heading" }
  | { readonly kind: "list_heading" };

type ReloadPayoutsResult =
  | { readonly ok: true; readonly data: ListPayoutsResponse }
  | { readonly ok: false; readonly aborted: boolean; readonly error?: unknown };

function generateIdempotencyKey(): string {
  return crypto.randomUUID();
}

function clampToAllowedDate(
  requestedDate: string,
  earliestDate: string | null,
  latestDate: string,
): string {
  if (earliestDate !== null && requestedDate < earliestDate) {
    return earliestDate;
  }
  if (requestedDate > latestDate) {
    return latestDate;
  }
  return latestDate;
}

function linkAbortSignals(
  parentSignal: AbortSignal,
  localController: AbortController,
): () => void {
  if (parentSignal.aborted) {
    localController.abort();
    return () => {};
  }
  const onAbort = (): void => {
    localController.abort();
  };
  parentSignal.addEventListener("abort", onAbort, { once: true });
  return () => {
    parentSignal.removeEventListener("abort", onAbort);
  };
}

function isInteractiveTextControlActive(): boolean {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement)) {
    return false;
  }
  const tag = active.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  return active.isContentEditable;
}

export function PayoutsScreen() {
  const { user, checkSessionNow } = useAuth();
  const { branchId, registerCleanup, runScopedRequest } = useWorkspaceData();

  const todayCairo = useMemo(() => getCairoTodayDate(), []);

  const initialState = useMemo<PayoutsWorkspaceState>(
    () => ({
      selectedDate: todayCairo,
      requestSeq: 0,
      loadedDate: null,
      balances: [],
      payouts: [],
      dateWindow: null,
      cashStatus: "idle",
      cashAmount: null,
      cashLoadedDate: null,
    }),
    [todayCairo],
  );

  const [state, setState] = useWorkspaceSlice<PayoutsWorkspaceState>(
    "payouts:state",
    initialState,
  );
  const [limits, setLimits] = useWorkspaceSlice<BillingLimits | null>(
    "billing:limits",
    null,
  );

  const [isReloading, setIsReloading] = useState(true);
  const [isCashReloading, setIsCashReloading] = useState(true);
  const [reloadError, setReloadError] = useState<string | null>(null);
  const [noticeMessage, setNoticeMessage] = useState<string | null>(null);
  const [liveAnnouncement, setLiveAnnouncement] = useState("");
  const [shouldFocusBanner, setShouldFocusBanner] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);

  // Pay dialog state (never stored in browser storage, URLs, or globals)
  const [payDialog, setPayDialog] = useState<PayDialogState | null>(null);
  const [isPaying, setIsPaying] = useState(false);
  const [payAmountFocusTick, setPayAmountFocusTick] = useState(0);

  // Reverse dialog state (managers only; reason never logged, stored, or announced)
  const [reverseTarget, setReverseTarget] =
    useState<ReversePayoutTarget | null>(null);
  const [reverseReason, setReverseReason] = useState("");
  const [reverseReasonTouched, setReverseReasonTouched] = useState(false);
  const [reverseServerReasonError, setReverseServerReasonError] = useState<
    string | null
  >(null);
  const [reverseFormError, setReverseFormError] = useState<string | null>(null);
  const [reverseIsAmbiguous, setReverseIsAmbiguous] = useState(false);
  const [isReversing, setIsReversing] = useState(false);

  const [focusRestoreTick, setFocusRestoreTick] = useState(0);

  const screenRootRef = useRef<HTMLDivElement | null>(null);
  const requestSeqRef = useRef(state.requestSeq);
  const activeControllerRef = useRef<AbortController | null>(null);
  const activePayControllerRef = useRef<AbortController | null>(null);
  const activeReverseControllerRef = useRef<AbortController | null>(null);
  const limitsFetchingRef = useRef(false);
  const preserveNoticeOnNextReloadRef = useRef(false);
  const skipNextAutoReloadEffectRef = useRef(false);
  const isPayingRef = useRef(false);
  const isReversingRef = useRef(false);
  const isCleanedUpRef = useRef(false);
  const ambiguousReloadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const pendingFocusRestoreRef = useRef<PendingFocusTarget | null>(null);
  const userInteractedSinceScheduleRef = useRef(false);
  const prevMatchingLockedFoundRef = useRef(false);

  const errorBannerRef = useRef<HTMLDivElement | null>(null);
  const noticeBannerRef = useRef<HTMLDivElement | null>(null);
  const balancesHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const listHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const payAmountInputRef = useRef<HTMLInputElement | null>(null);
  const payReturnFocusRef = useRef<HTMLElement | null>(null);
  const reverseReasonInputRef = useRef<HTMLTextAreaElement | null>(null);
  const reverseReturnFocusRef = useRef<HTMLElement | null>(null);

  const stateRef = useRef(state);
  stateRef.current = state;
  const limitsRef = useRef(limits);
  limitsRef.current = limits;
  const payDialogRef = useRef(payDialog);
  payDialogRef.current = payDialog;

  const isManager = user?.role === "manager";
  const effectiveLatestDate = state.dateWindow?.latestDate ?? todayCairo;
  const effectiveEarliestDate = !isManager
    ? (state.dateWindow?.earliestDate ?? null)
    : null;

  const clearAmbiguousReloadTimer = useCallback(() => {
    if (ambiguousReloadTimerRef.current !== null) {
      clearTimeout(ambiguousReloadTimerRef.current);
      ambiguousReloadTimerRef.current = null;
    }
  }, []);

  const resetReverseDialogState = useCallback(() => {
    setReverseTarget(null);
    setReverseReason("");
    setReverseReasonTouched(false);
    setReverseServerReasonError(null);
    setReverseFormError(null);
    setReverseIsAmbiguous(false);
  }, []);

  const resetPayDialogState = useCallback(() => {
    clearAmbiguousReloadTimer();
    prevMatchingLockedFoundRef.current = false;
    setPayDialog(null);
  }, [clearAmbiguousReloadTimer]);

  const scheduleFocusRestore = useCallback((target: PendingFocusTarget) => {
    userInteractedSinceScheduleRef.current = false;
    pendingFocusRestoreRef.current = target;
  }, []);

  const fetchBillingLimitsIfNeeded = useCallback(() => {
    if (!user || limitsRef.current !== null || limitsFetchingRef.current) {
      return;
    }
    limitsFetchingRef.current = true;
    void (async () => {
      try {
        const result = await runScopedRequest(async (signal) => {
          return await getBillingLimits(signal);
        });
        if (!result.ok) {
          return;
        }
        if (result.data !== null) {
          setLimits(result.data);
        }
      } catch {
        // Keep form usable without client-side max check when limits fetch fails
      } finally {
        limitsFetchingRef.current = false;
      }
    })();
  }, [runScopedRequest, setLimits, user]);

  useEffect(() => {
    fetchBillingLimitsIfNeeded();
  }, [fetchBillingLimitsIfNeeded]);

  useEffect(() => {
    isCleanedUpRef.current = false;
    requestSeqRef.current = stateRef.current.requestSeq;
    return registerCleanup(() => {
      isCleanedUpRef.current = true;
      activeControllerRef.current?.abort();
      activeControllerRef.current = null;
      activePayControllerRef.current?.abort();
      activePayControllerRef.current = null;
      activeReverseControllerRef.current?.abort();
      activeReverseControllerRef.current = null;
      isPayingRef.current = false;
      isReversingRef.current = false;
      setIsPaying(false);
      setIsReversing(false);
      pendingFocusRestoreRef.current = null;
      userInteractedSinceScheduleRef.current = false;
      payReturnFocusRef.current = null;
      reverseReturnFocusRef.current = null;
      resetPayDialogState();
      resetReverseDialogState();
    });
  }, [registerCleanup, resetPayDialogState, resetReverseDialogState]);

  const reloadPayoutsAndCash = useCallback(
    async (
      targetDate: string,
      options: {
        preserveNotice?: boolean;
        suppressLoadedAnnouncement?: boolean;
        clearStaleOnError?: boolean;
      } = {},
    ): Promise<ReloadPayoutsResult> => {
      activeControllerRef.current?.abort();
      const requestController = new AbortController();
      activeControllerRef.current = requestController;

      const seq = requestSeqRef.current + 1;
      requestSeqRef.current = seq;

      const preserveNotice = options.preserveNotice ?? false;
      const suppressLoadedAnnouncement =
        options.suppressLoadedAnnouncement ?? false;
      const clearStaleOnError = options.clearStaleOnError ?? true;

      const dateChangedForCash = stateRef.current.cashLoadedDate !== targetDate;

      setState((prev) => ({
        ...prev,
        requestSeq: seq,
        ...(dateChangedForCash
          ? {
              cashStatus: "loading" as const,
              cashAmount: null,
              cashLoadedDate: null,
            }
          : {}),
      }));

      setIsReloading(true);
      setIsCashReloading(true);
      setReloadError(null);
      if (!preserveNotice) {
        setNoticeMessage(null);
        setShouldFocusBanner(false);
      }

      // Secondary cash context request runs in parallel under the same sequence
      void (async () => {
        try {
          const cashResult = await runScopedRequest(async (branchSignal) => {
            const unlink = linkAbortSignals(branchSignal, requestController);
            try {
              return await listTransactions(
                { branchId, date: targetDate, limit: 1 },
                requestController.signal,
                { suppressBranchForbiddenReset: true },
              );
            } finally {
              unlink();
            }
          });

          if (
            !cashResult.ok ||
            seq !== requestSeqRef.current ||
            requestController.signal.aborted
          ) {
            return;
          }

          const cashTotal =
            cashResult.data.summary.byPaymentMethod.cash.totalAmount;
          setState((prev) => ({
            ...prev,
            cashStatus: "loaded",
            cashAmount: cashTotal,
            cashLoadedDate: targetDate,
          }));
          setIsCashReloading(false);
        } catch (err) {
          if (
            seq !== requestSeqRef.current ||
            requestController.signal.aborted ||
            (err instanceof ApiError && err.isAborted)
          ) {
            return;
          }

          setIsCashReloading(false);

          if (err instanceof ApiError && err.status === 401) {
            return;
          }

          setState((prev) => ({
            ...prev,
            cashStatus: "error",
            cashAmount: null,
            cashLoadedDate: null,
          }));
        }
      })();

      try {
        const result = await runScopedRequest(async (branchSignal) => {
          const unlink = linkAbortSignals(branchSignal, requestController);
          try {
            return await listPayouts(
              { branchId, date: targetDate },
              requestController.signal,
            );
          } finally {
            unlink();
          }
        });

        if (
          !result.ok ||
          seq !== requestSeqRef.current ||
          requestController.signal.aborted
        ) {
          return { ok: false, aborted: true };
        }

        if (activeControllerRef.current === requestController) {
          activeControllerRef.current = null;
        }

        setState((prev) => ({
          ...prev,
          loadedDate: targetDate,
          balances: result.data.balances,
          payouts: result.data.payouts,
          dateWindow: result.data.dateWindow,
        }));
        setIsReloading(false);
        setReloadError(null);
        if (!preserveNotice) {
          setNoticeMessage(null);
        }
        if (!suppressLoadedAnnouncement) {
          setLiveAnnouncement(
            messages.payouts.states.loadedAnnouncement(targetDate),
          );
        }
        if (pendingFocusRestoreRef.current !== null) {
          setFocusRestoreTick((t) => t + 1);
        }
        return { ok: true, data: result.data };
      } catch (err) {
        if (
          seq !== requestSeqRef.current ||
          requestController.signal.aborted ||
          (err instanceof ApiError && err.isAborted)
        ) {
          return { ok: false, aborted: true, error: err };
        }

        requestController.abort();
        if (activeControllerRef.current === requestController) {
          activeControllerRef.current = null;
        }

        setIsReloading(false);
        setIsCashReloading(false);

        if (err instanceof ApiError && err.status === 401) {
          return { ok: false, aborted: true, error: err };
        }

        if (clearStaleOnError) {
          setState((prev) => ({
            ...prev,
            loadedDate: null,
            balances: [],
            payouts: [],
            cashStatus: "idle",
            cashAmount: null,
            cashLoadedDate: null,
          }));

          if (err instanceof ApiError && err.code === "DATE_OUT_OF_WINDOW") {
            const msg = mapPayoutApiErrorToMessage(err);
            const currentWindow = stateRef.current.dateWindow;
            const clampedDate = clampToAllowedDate(
              targetDate,
              currentWindow?.earliestDate ?? null,
              currentWindow?.latestDate ?? todayCairo,
            );
            if (clampedDate !== targetDate) {
              preserveNoticeOnNextReloadRef.current = true;
              setState((prev) => ({
                ...prev,
                selectedDate: clampedDate,
              }));
            }
            setNoticeMessage(msg);
            setLiveAnnouncement(msg);
            setShouldFocusBanner(true);
            return { ok: false, aborted: false, error: err };
          }

          const msg =
            err instanceof ApiError
              ? mapPayoutApiErrorToMessage(err)
              : messages.errors.UNKNOWN_ERROR;
          setNoticeMessage(null);
          setReloadError(msg);
          setLiveAnnouncement(msg);
          setShouldFocusBanner(true);
        }
        return { ok: false, aborted: false, error: err };
      }
    },
    [branchId, runScopedRequest, setState, todayCairo],
  );

  useEffect(() => {
    if (!user) {
      return;
    }

    if (skipNextAutoReloadEffectRef.current) {
      skipNextAutoReloadEffectRef.current = false;
      return;
    }

    const preserveNotice = preserveNoticeOnNextReloadRef.current;
    preserveNoticeOnNextReloadRef.current = false;

    void reloadPayoutsAndCash(state.selectedDate, {
      preserveNotice,
      suppressLoadedAnnouncement: false,
      clearStaleOnError: true,
    });
  }, [reloadNonce, reloadPayoutsAndCash, state.selectedDate, user]);

  useEffect(() => {
    if (!shouldFocusBanner) {
      return;
    }
    if (reloadError !== null) {
      setShouldFocusBanner(false);
      errorBannerRef.current?.focus();
    } else if (noticeMessage !== null) {
      setShouldFocusBanner(false);
      noticeBannerRef.current?.focus();
    }
  }, [noticeMessage, reloadError, shouldFocusBanner]);

  useEffect(() => {
    if (payAmountFocusTick === 0) {
      return;
    }
    payAmountInputRef.current?.focus();
  }, [payAmountFocusTick]);

  // Apply post-reload focus restoration after the updated DOM has rendered
  useEffect(() => {
    if (focusRestoreTick === 0 || isCleanedUpRef.current) {
      return;
    }
    const pending = pendingFocusRestoreRef.current;
    if (!pending) {
      return;
    }
    pendingFocusRestoreRef.current = null;

    if (
      userInteractedSinceScheduleRef.current ||
      isInteractiveTextControlActive() ||
      payDialogRef.current !== null ||
      reverseTarget !== null
    ) {
      return;
    }

    const root = screenRootRef.current;
    if (!root || !root.isConnected) {
      return;
    }

    if (pending.kind === "after_pay") {
      const payButton = root.querySelector<HTMLButtonElement>(
        `[data-pay-doctor-id="${pending.doctorId}"]`,
      );
      if (payButton && !payButton.disabled) {
        payButton.focus();
        return;
      }
      const row = root.querySelector<HTMLElement>(
        `[data-doctor-balance-id="${pending.doctorId}"]`,
      );
      if (row) {
        row.focus();
        return;
      }
      balancesHeadingRef.current?.focus();
      return;
    }

    if (pending.kind === "after_reverse") {
      const row = root.querySelector<HTMLElement>(
        `[data-payout-id="${pending.payoutId}"]`,
      );
      if (row) {
        row.focus();
        return;
      }
      listHeadingRef.current?.focus();
      return;
    }

    if (pending.kind === "balances_heading") {
      balancesHeadingRef.current?.focus();
      return;
    }

    if (pending.kind === "list_heading") {
      listHeadingRef.current?.focus();
    }
  }, [focusRestoreTick, reverseTarget]);

  const payValidation = useMemo(
    () =>
      payDialog !== null
        ? validatePayoutDraft({
            amountInput: payDialog.amountInput,
            method: payDialog.method,
            outstandingAmount: payDialog.currentOutstanding,
            maxTransactionAmountEgp: limits?.maxTransactionAmountEgp ?? null,
          })
        : validatePayoutDraft({
            amountInput: "",
            method: null,
            outstandingAmount: 0,
            maxTransactionAmountEgp: null,
          }),
    [limits?.maxTransactionAmountEgp, payDialog],
  );

  const matchingLockedFound = useMemo(() => {
    if (
      payDialog === null ||
      payDialog.step !== "ambiguous_locked" ||
      payDialog.attemptSnapshot === null
    ) {
      return false;
    }
    return hasMatchingRecentPayout(state.payouts, payDialog.attemptSnapshot);
  }, [payDialog, state.payouts]);

  useEffect(() => {
    if (
      matchingLockedFound &&
      !prevMatchingLockedFoundRef.current &&
      payDialog?.step === "ambiguous_locked"
    ) {
      setLiveAnnouncement(
        messages.payouts.payDialog.ambiguous.matchingFoundAnnouncement,
      );
    }
    prevMatchingLockedFoundRef.current = matchingLockedFound;
  }, [matchingLockedFound, payDialog?.step]);

  const totals = useMemo(
    () => computePayoutTotals(state.balances),
    [state.balances],
  );

  if (!user) {
    return null;
  }

  const clearBannersForUserAction = (): void => {
    preserveNoticeOnNextReloadRef.current = false;
    setReloadError(null);
    setNoticeMessage(null);
    setLiveAnnouncement("");
  };

  const handleDateChange = (nextDate: string): void => {
    clearBannersForUserAction();
    setState((prev) => ({
      ...prev,
      selectedDate: nextDate,
    }));
  };

  const handleShiftDate = (deltaDays: number): void => {
    const nextDate = addDaysToIsoDate(state.selectedDate, deltaDays);
    if (
      effectiveEarliestDate !== null &&
      nextDate < effectiveEarliestDate
    ) {
      return;
    }
    if (nextDate > effectiveLatestDate) {
      return;
    }
    clearBannersForUserAction();
    setState((prev) => ({
      ...prev,
      selectedDate: nextDate,
    }));
  };

  const handleResetToday = (): void => {
    if (state.selectedDate === effectiveLatestDate) {
      return;
    }
    clearBannersForUserAction();
    setState((prev) => ({
      ...prev,
      selectedDate: effectiveLatestDate,
    }));
  };

  const handleRefresh = (): void => {
    clearBannersForUserAction();
    setReloadNonce((n) => n + 1);
  };

  // --- Pay Doctor Handlers ---

  const handleRequestPay = (balance: DoctorPayoutBalance): void => {
    if (
      balance.outstandingAmount <= 0 ||
      isPayingRef.current ||
      payDialog !== null ||
      state.loadedDate === null
    ) {
      return;
    }
    fetchBillingLimitsIfNeeded();
    clearBannersForUserAction();
    payReturnFocusRef.current = null;
    prevMatchingLockedFoundRef.current = false;
    setPayDialog({
      doctorId: balance.doctorId,
      doctorName: balance.doctorName,
      forDate: state.loadedDate,
      currentOutstanding: balance.outstandingAmount,
      idempotencyKey: generateIdempotencyKey(),
      step: "form",
      amountInput: String(balance.outstandingAmount),
      method: null,
      amountTouched: false,
      methodTouched: false,
      serverAmountError: null,
      serverMethodError: null,
      formError: null,
      resetNotice: null,
      attemptSnapshot: null,
      showMatchingResetHint: false,
      checkReloadError: null,
      pendingResetCause: null,
    });
  };

  const handleClosePayDialog = (): void => {
    const current = payDialogRef.current;
    if (
      !current ||
      isPayingRef.current ||
      current.step === "ambiguous_locked" ||
      current.step === "confirm_discard" ||
      current.step === "checking_balance"
    ) {
      return;
    }
    payReturnFocusRef.current = null;
    resetPayDialogState();
  };

  const resetPayAfterDiscardOrKeyReuse = async (
    cause: "discard" | "key_reused",
  ): Promise<void> => {
    const current = payDialogRef.current;
    if (!current) {
      return;
    }
    clearAmbiguousReloadTimer();
    prevMatchingLockedFoundRef.current = false;

    const prevAttemptSnapshot = current.attemptSnapshot;
    const targetDoctorId = current.doctorId;
    const targetDate = current.forDate;

    setPayDialog((prev) =>
      prev
        ? {
            ...prev,
            step: "checking_balance",
            checkReloadError: null,
            pendingResetCause: cause,
          }
        : null,
    );

    const reloadResult = await reloadPayoutsAndCash(targetDate, {
      preserveNotice: true,
      suppressLoadedAnnouncement: true,
      clearStaleOnError: false,
    });

    if (isCleanedUpRef.current || !payDialogRef.current) {
      return;
    }

    if (!reloadResult.ok) {
      if (reloadResult.aborted) {
        return;
      }
      const errMsg =
        reloadResult.error instanceof ApiError
          ? mapPayoutApiErrorToMessage(reloadResult.error)
          : messages.errors.UNKNOWN_ERROR;
      setPayDialog((prev) =>
        prev
          ? {
              ...prev,
              step: "checking_balance",
              checkReloadError: errMsg,
              pendingResetCause: cause,
            }
          : null,
      );
      return;
    }

    const updatedBalance = reloadResult.data.balances.find(
      (b) => b.doctorId === targetDoctorId,
    );

    if (!updatedBalance || updatedBalance.outstandingAmount <= 0) {
      payReturnFocusRef.current = balancesHeadingRef.current;
      resetPayDialogState();
      const notice = messages.payouts.payDialog.notices.alreadyCovered;
      setNoticeMessage(notice);
      setLiveAnnouncement(notice);
      scheduleFocusRestore({ kind: "balances_heading" });
      setFocusRestoreTick((t) => t + 1);
      return;
    }

    const matched =
      prevAttemptSnapshot !== null &&
      hasMatchingRecentPayout(reloadResult.data.payouts, prevAttemptSnapshot);

    const keyReusedMsg =
      cause === "key_reused"
        ? messages.payouts.errors.IDEMPOTENCY_KEY_REUSED
        : null;

    setPayDialog((prev) =>
      prev
        ? {
            ...prev,
            currentOutstanding: updatedBalance.outstandingAmount,
            idempotencyKey: generateIdempotencyKey(),
            step: "form",
            amountInput: String(updatedBalance.outstandingAmount),
            method: null,
            amountTouched: false,
            methodTouched: false,
            serverAmountError: null,
            serverMethodError: null,
            formError: null,
            resetNotice: keyReusedMsg,
            attemptSnapshot: null,
            showMatchingResetHint: matched,
            checkReloadError: null,
            pendingResetCause: null,
          }
        : null,
    );

    if (keyReusedMsg !== null && matched) {
      setLiveAnnouncement(
        `${keyReusedMsg} ${messages.payouts.payDialog.ambiguous.matchingFoundAnnouncement}`,
      );
    } else if (keyReusedMsg !== null) {
      setLiveAnnouncement(keyReusedMsg);
    } else if (matched) {
      setLiveAnnouncement(
        messages.payouts.payDialog.ambiguous.matchingFoundAnnouncement,
      );
    }

    setPayAmountFocusTick((t) => t + 1);
  };

  const submitPayPayload = async (
    payload: CreatePayoutPayload,
    snapshot: PayAttemptSnapshot,
  ): Promise<void> => {
    if (isPayingRef.current) {
      return;
    }

    const requestController = new AbortController();
    activePayControllerRef.current = requestController;
    isPayingRef.current = true;
    setIsPaying(true);

    try {
      const result = await runScopedRequest(async (branchSignal) => {
        const unlink = linkAbortSignals(branchSignal, requestController);
        try {
          return await createPayoutRequest(payload, requestController.signal);
        } finally {
          unlink();
        }
      });

      if (activePayControllerRef.current === requestController) {
        activePayControllerRef.current = null;
      }
      isPayingRef.current = false;
      setIsPaying(false);

      if (!result.ok || requestController.signal.aborted || isCleanedUpRef.current) {
        resetPayDialogState();
        return;
      }

      payReturnFocusRef.current = balancesHeadingRef.current;
      resetPayDialogState();
      setReloadError(null);
      setNoticeMessage(null);
      setLiveAnnouncement(
        messages.payouts.payDialog.notices.recordedAnnouncement(
          result.data.reference,
        ),
      );
      scheduleFocusRestore({ kind: "after_pay", doctorId: payload.doctorId });
      void reloadPayoutsAndCash(payload.forDate, {
        preserveNotice: false,
        suppressLoadedAnnouncement: true,
        clearStaleOnError: true,
      });
    } catch (err) {
      if (activePayControllerRef.current === requestController) {
        activePayControllerRef.current = null;
      }
      isPayingRef.current = false;
      setIsPaying(false);

      if (err instanceof ApiError && err.isAborted) {
        return;
      }

      if (
        err instanceof ApiError &&
        (err.status === 401 ||
          err.code === "PASSWORD_CHANGE_REQUIRED" ||
          (err.status === 403 && err.code === "FORBIDDEN"))
      ) {
        resetPayDialogState();
        return;
      }

      if (isAmbiguousTransactionError(err)) {
        setPayDialog((prev) =>
          prev
            ? {
                ...prev,
                step: "ambiguous_locked",
                attemptSnapshot: snapshot,
                serverAmountError: null,
                serverMethodError: null,
                formError: null,
              }
            : null,
        );
        setLiveAnnouncement(
          messages.payouts.payDialog.ambiguous.lockedAnnouncement,
        );

        void reloadPayoutsAndCash(payload.forDate, {
          preserveNotice: true,
          suppressLoadedAnnouncement: true,
          clearStaleOnError: false,
        });

        clearAmbiguousReloadTimer();
        ambiguousReloadTimerRef.current = setTimeout(() => {
          ambiguousReloadTimerRef.current = null;
          const lockedDialog = payDialogRef.current;
          if (
            !isCleanedUpRef.current &&
            lockedDialog?.step === "ambiguous_locked"
          ) {
            void reloadPayoutsAndCash(lockedDialog.forDate, {
              preserveNotice: true,
              suppressLoadedAnnouncement: true,
              clearStaleOnError: false,
            });
          }
        }, AMBIGUOUS_DELAYED_RELOAD_MS);
        return;
      }

      if (err instanceof ApiError) {
        if (err.code === "IDEMPOTENCY_KEY_REUSED") {
          setPayDialog((prev) =>
            prev ? { ...prev, attemptSnapshot: snapshot } : null,
          );
          await resetPayAfterDiscardOrKeyReuse("key_reused");
          return;
        }

        if (err.code === "PAYOUT_EXCEEDS_BALANCE") {
          const helperMsg = mapPayoutApiErrorToMessage(err);
          const detailOutstanding = extractPayoutOutstandingAmount(err.details);
          isPayingRef.current = true;
          setIsPaying(true);

          const reloadResult = await reloadPayoutsAndCash(payload.forDate, {
            preserveNotice: true,
            suppressLoadedAnnouncement: true,
            clearStaleOnError: false,
          });

          isPayingRef.current = false;
          setIsPaying(false);

          if (isCleanedUpRef.current || !payDialogRef.current) {
            return;
          }

          if (reloadResult.ok) {
            const updatedBalance = reloadResult.data.balances.find(
              (b) => b.doctorId === payload.doctorId,
            );
            if (!updatedBalance || updatedBalance.outstandingAmount <= 0) {
              payReturnFocusRef.current = balancesHeadingRef.current;
              resetPayDialogState();
              const noneMsg =
                messages.errors.PAYOUT_EXCEEDS_BALANCE_NONE_OUTSTANDING;
              setNoticeMessage(noneMsg);
              setLiveAnnouncement(noneMsg);
              scheduleFocusRestore({ kind: "balances_heading" });
              setFocusRestoreTick((t) => t + 1);
              return;
            }

            setPayDialog((prev) =>
              prev
                ? {
                    ...prev,
                    step: "form",
                    currentOutstanding: updatedBalance.outstandingAmount,
                    attemptSnapshot: null,
                    serverAmountError: null,
                    serverMethodError: null,
                    formError: helperMsg,
                    resetNotice: null,
                  }
                : null,
            );
            setPayAmountFocusTick((t) => t + 1);
            return;
          }

          if (reloadResult.aborted) {
            return;
          }

          if (detailOutstanding !== null && detailOutstanding <= 0) {
            payReturnFocusRef.current = balancesHeadingRef.current;
            resetPayDialogState();
            const noneMsg =
              messages.errors.PAYOUT_EXCEEDS_BALANCE_NONE_OUTSTANDING;
            setNoticeMessage(noneMsg);
            setLiveAnnouncement(noneMsg);
            scheduleFocusRestore({ kind: "balances_heading" });
            setFocusRestoreTick((t) => t + 1);
            return;
          }

          setPayDialog((prev) =>
            prev
              ? {
                  ...prev,
                  step: "form",
                  currentOutstanding:
                    detailOutstanding !== null
                      ? detailOutstanding
                      : prev.currentOutstanding,
                  attemptSnapshot: null,
                  serverAmountError: null,
                  serverMethodError: null,
                  formError: helperMsg,
                  resetNotice: null,
                }
              : null,
          );
          setPayAmountFocusTick((t) => t + 1);
          return;
        }

        if (err.code === "DOCTOR_NOT_FOUND") {
          const msg = mapPayoutApiErrorToMessage(err);
          payReturnFocusRef.current = balancesHeadingRef.current;
          resetPayDialogState();
          preserveNoticeOnNextReloadRef.current = true;
          setNoticeMessage(msg);
          setLiveAnnouncement(msg);
          scheduleFocusRestore({ kind: "balances_heading" });
          void reloadPayoutsAndCash(payload.forDate, {
            preserveNotice: true,
            suppressLoadedAnnouncement: true,
            clearStaleOnError: true,
          });
          return;
        }

        if (err.code === "DATE_OUT_OF_WINDOW") {
          const msg = mapPayoutApiErrorToMessage(err);
          const currentWindow = stateRef.current.dateWindow;
          const clampedDate = clampToAllowedDate(
            payload.forDate,
            currentWindow?.earliestDate ?? null,
            currentWindow?.latestDate ?? todayCairo,
          );
          resetPayDialogState();
          setNoticeMessage(msg);
          setLiveAnnouncement(msg);
          setShouldFocusBanner(true);
          if (clampedDate !== stateRef.current.selectedDate) {
            preserveNoticeOnNextReloadRef.current = true;
            setState((prev) => ({
              ...prev,
              selectedDate: clampedDate,
            }));
          } else {
            void reloadPayoutsAndCash(clampedDate, {
              preserveNotice: true,
              suppressLoadedAnnouncement: true,
              clearStaleOnError: true,
            });
          }
          return;
        }

        if (err.code === "VALIDATION_ERROR") {
          const mapped = mapServerPayoutValidationErrors(err);
          setPayDialog((prev) =>
            prev
              ? {
                  ...prev,
                  step: "form",
                  attemptSnapshot: null,
                  serverAmountError: mapped.amountError,
                  serverMethodError: mapped.methodError,
                  formError: mapped.formError,
                }
              : null,
          );
          if (mapped.firstErrorField === "amount") {
            setPayAmountFocusTick((t) => t + 1);
          }
          return;
        }

        setPayDialog((prev) =>
          prev
            ? {
                ...prev,
                step: "form",
                attemptSnapshot: null,
                serverAmountError: null,
                serverMethodError: null,
                formError: mapPayoutApiErrorToMessage(err),
              }
            : null,
        );
        return;
      }

      setPayDialog((prev) =>
        prev
          ? {
              ...prev,
              step: "form",
              attemptSnapshot: null,
              serverAmountError: null,
              serverMethodError: null,
              formError: messages.errors.UNKNOWN_ERROR,
            }
          : null,
      );
    }
  };

  const handleConfirmRecordPayout = (): void => {
    const current = payDialogRef.current;
    if (
      !current ||
      current.step !== "confirm" ||
      !payValidation.isValid ||
      payValidation.parsedAmount === null ||
      current.method === null
    ) {
      return;
    }

    const payload: CreatePayoutPayload = {
      branchId,
      idempotencyKey: current.idempotencyKey,
      doctorId: current.doctorId,
      forDate: current.forDate,
      amount: payValidation.parsedAmount,
      method: current.method,
    };

    const snapshot: PayAttemptSnapshot = current.attemptSnapshot ?? {
      payload,
      doctorId: payload.doctorId,
      forDate: payload.forDate,
      amount: payload.amount,
      method: payload.method,
      preSubmitPayoutIds: new Set(stateRef.current.payouts.map((p) => p.id)),
      submittedAtServerMs: getServerCorrectedNowMs(),
    };

    setPayDialog((prev) =>
      prev ? { ...prev, attemptSnapshot: snapshot } : null,
    );

    void submitPayPayload(payload, snapshot);
  };

  const handleRetryLockedPayout = (): void => {
    const current = payDialogRef.current;
    if (
      !current ||
      current.step !== "ambiguous_locked" ||
      current.attemptSnapshot === null
    ) {
      return;
    }
    void submitPayPayload(
      current.attemptSnapshot.payload,
      current.attemptSnapshot,
    );
  };

  // --- Reverse Payout Handlers (managers only) ---

  const handleRequestReverse = (payout: PayoutListItem): void => {
    if (
      !isManager ||
      payout.reversed ||
      isReversingRef.current ||
      reverseTarget !== null
    ) {
      return;
    }
    clearBannersForUserAction();
    reverseReturnFocusRef.current = null;
    setReverseReason("");
    setReverseReasonTouched(false);
    setReverseServerReasonError(null);
    setReverseFormError(null);
    setReverseIsAmbiguous(false);
    setReverseTarget({
      id: payout.id,
      reference: payout.reference,
      doctorName: payout.doctorName,
      amount: payout.amount,
      method: payout.method,
    });
  };

  const handleCancelReverseDialog = (): void => {
    if (isReversingRef.current) {
      return;
    }
    reverseReturnFocusRef.current = null;
    resetReverseDialogState();
  };

  const closeReverseDialogAndRestoreFocus = (payoutId: number): void => {
    reverseReturnFocusRef.current = listHeadingRef.current;
    resetReverseDialogState();
    scheduleFocusRestore({ kind: "after_reverse", payoutId });
  };

  const handleReverseReasonChange = (value: string): void => {
    setReverseReason(value);
    setReverseServerReasonError(null);
    setReverseFormError(null);
  };

  const handleSubmitReverse = async (): Promise<void> => {
    if (!isManager || isReversingRef.current || reverseTarget === null) {
      return;
    }
    if (
      !checkVoidReason(reverseReason, messages.payouts.reversalReasonMessages).ok
    ) {
      return;
    }

    const target = reverseTarget;
    const rawReason = reverseReason;
    const targetDate = stateRef.current.loadedDate ?? stateRef.current.selectedDate;

    const requestController = new AbortController();
    activeReverseControllerRef.current = requestController;
    isReversingRef.current = true;
    setIsReversing(true);
    setReverseServerReasonError(null);
    setReverseFormError(null);

    try {
      const result = await runScopedRequest(async (branchSignal) => {
        const unlink = linkAbortSignals(branchSignal, requestController);
        try {
          return await reversePayoutRequest(
            target.id,
            { branchId, reason: rawReason },
            requestController.signal,
          );
        } finally {
          unlink();
        }
      });

      if (activeReverseControllerRef.current === requestController) {
        activeReverseControllerRef.current = null;
      }
      isReversingRef.current = false;
      setIsReversing(false);

      if (
        !result.ok ||
        requestController.signal.aborted ||
        isCleanedUpRef.current
      ) {
        resetReverseDialogState();
        return;
      }

      closeReverseDialogAndRestoreFocus(target.id);
      setReloadError(null);
      setNoticeMessage(null);
      setLiveAnnouncement(
        messages.payouts.reverseDialog.reversedAnnouncement(
          result.data.reference,
        ),
      );
      void reloadPayoutsAndCash(targetDate, {
        preserveNotice: false,
        suppressLoadedAnnouncement: true,
        clearStaleOnError: true,
      });
    } catch (err) {
      if (activeReverseControllerRef.current === requestController) {
        activeReverseControllerRef.current = null;
      }
      isReversingRef.current = false;
      setIsReversing(false);

      if (err instanceof ApiError && err.isAborted) {
        return;
      }

      if (
        err instanceof ApiError &&
        (err.status === 401 || err.code === "PASSWORD_CHANGE_REQUIRED")
      ) {
        resetReverseDialogState();
        return;
      }

      if (isAmbiguousTransactionError(err)) {
        setReverseServerReasonError(null);
        setReverseFormError(null);
        setReverseIsAmbiguous(true);
        void reloadPayoutsAndCash(targetDate, {
          preserveNotice: true,
          suppressLoadedAnnouncement: true,
          clearStaleOnError: false,
        });
        return;
      }

      if (err instanceof ApiError) {
        if (err.code === "PAYOUT_ALREADY_REVERSED") {
          const msg = mapPayoutApiErrorToMessage(err);
          closeReverseDialogAndRestoreFocus(target.id);
          preserveNoticeOnNextReloadRef.current = true;
          setNoticeMessage(msg);
          setLiveAnnouncement(msg);
          void reloadPayoutsAndCash(targetDate, {
            preserveNotice: true,
            suppressLoadedAnnouncement: true,
            clearStaleOnError: true,
          });
          return;
        }

        if (err.code === "MANAGER_ONLY") {
          const msg = mapPayoutApiErrorToMessage(err);
          closeReverseDialogAndRestoreFocus(target.id);
          preserveNoticeOnNextReloadRef.current = true;
          setNoticeMessage(msg);
          setLiveAnnouncement(msg);
          await checkSessionNow();
          if (!requestController.signal.aborted && !isCleanedUpRef.current) {
            void reloadPayoutsAndCash(targetDate, {
              preserveNotice: true,
              suppressLoadedAnnouncement: true,
              clearStaleOnError: true,
            });
          }
          return;
        }

        if (err.status === 403 || err.status === 404) {
          const msg = mapPayoutApiErrorToMessage(err);
          closeReverseDialogAndRestoreFocus(target.id);
          preserveNoticeOnNextReloadRef.current = true;
          setNoticeMessage(msg);
          setLiveAnnouncement(msg);
          void reloadPayoutsAndCash(targetDate, {
            preserveNotice: true,
            suppressLoadedAnnouncement: true,
            clearStaleOnError: true,
          });
          return;
        }

        if (err.code === "PAYOUT_CLOCK_CONFLICT") {
          setReverseServerReasonError(null);
          setReverseIsAmbiguous(false);
          setReverseFormError(mapPayoutApiErrorToMessage(err));
          return;
        }

        if (err.code === "VALIDATION_ERROR") {
          const reasonErr = extractVoidReasonFieldError(
            err.details,
            messages.payouts.reversalReasonMessages,
          );
          setReverseIsAmbiguous(false);
          if (reasonErr !== null) {
            setReverseServerReasonError(reasonErr);
            setReverseFormError(null);
            reverseReasonInputRef.current?.focus();
          } else {
            setReverseServerReasonError(null);
            setReverseFormError(mapPayoutApiErrorToMessage(err));
          }
          return;
        }

        setReverseServerReasonError(null);
        setReverseIsAmbiguous(false);
        setReverseFormError(mapPayoutApiErrorToMessage(err));
        return;
      }

      setReverseServerReasonError(null);
      setReverseIsAmbiguous(false);
      setReverseFormError(messages.errors.UNKNOWN_ERROR);
    }
  };

  const handleUserInteractionCapture = (): void => {
    if (
      pendingFocusRestoreRef.current !== null &&
      payDialogRef.current === null &&
      reverseTarget === null
    ) {
      userInteractedSinceScheduleRef.current = true;
    }
  };

  return (
    <div
      ref={screenRootRef}
      onPointerDownCapture={handleUserInteractionCapture}
      onKeyDownCapture={handleUserInteractionCapture}
      className="space-y-6 text-start"
    >
      <div className="sr-only" aria-live="polite" role="status">
        {liveAnnouncement}
      </div>

      <div>
        <h2 className="text-xl font-semibold text-slate-900">
          {messages.payouts.pageTitle}
        </h2>
        <p className="mt-1 text-sm text-slate-600">
          {messages.payouts.pageSubtitle}
        </p>
      </div>

      <PayoutsDateControls
        selectedDate={state.selectedDate}
        effectiveEarliestDate={effectiveEarliestDate}
        effectiveLatestDate={effectiveLatestDate}
        isReloading={isReloading}
        onDateChange={handleDateChange}
        onShiftDate={handleShiftDate}
        onResetToday={handleResetToday}
        onRefresh={handleRefresh}
      />

      {noticeMessage !== null ? (
        <div
          ref={noticeBannerRef}
          tabIndex={-1}
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950 focus:outline-none focus:ring-2 focus:ring-amber-500"
        >
          <span>{noticeMessage}</span>
          <button
            type="button"
            onClick={() => {
              setNoticeMessage(null);
              setLiveAnnouncement("");
            }}
            className="shrink-0 rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs font-medium text-amber-900 hover:bg-amber-100"
          >
            {messages.app.dismiss}
          </button>
        </div>
      ) : null}

      {reloadError !== null ? (
        <div
          ref={errorBannerRef}
          tabIndex={-1}
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900 focus:outline-none focus:ring-2 focus:ring-rose-500"
        >
          <span>
            {messages.payouts.states.loadErrorPrefix} {reloadError}
          </span>
          <button
            type="button"
            disabled={isReloading}
            onClick={handleRefresh}
            className="shrink-0 rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-xs font-medium text-rose-900 hover:bg-rose-100 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {messages.app.retry}
          </button>
        </div>
      ) : null}

      {isReloading && state.loadedDate === null ? (
        <section className="rounded-xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-600 shadow-xs">
          <p role="status" aria-live="polite">
            {messages.payouts.states.loadingPayouts}
          </p>
        </section>
      ) : null}

      {state.loadedDate !== null ? (
        <>
          <PayoutsTotalsPanel
            totals={totals}
            cashStatus={state.cashStatus}
            cashAmount={state.cashAmount}
            isReloading={isReloading}
            isCashReloading={isCashReloading}
          />
          <PayoutsBalancesSection
            balances={state.balances}
            loadedDate={state.loadedDate}
            isReloading={isReloading}
            isBusyAction={isPaying || payDialog !== null}
            headingRef={balancesHeadingRef as RefObject<HTMLHeadingElement | null>}
            onRequestPay={handleRequestPay}
          />
          <PayoutsListSection
            userRole={user.role}
            payouts={state.payouts}
            loadedDate={state.loadedDate}
            isReloading={isReloading}
            isReversing={isReversing}
            headingRef={listHeadingRef as RefObject<HTMLHeadingElement | null>}
            onRequestReverse={isManager ? handleRequestReverse : undefined}
          />
        </>
      ) : null}

      <PayDoctorDialog
        isOpen={payDialog !== null}
        doctorName={payDialog?.doctorName ?? ""}
        forDate={payDialog?.forDate ?? ""}
        currentOutstanding={payDialog?.currentOutstanding ?? 0}
        step={payDialog?.step ?? "form"}
        amountInput={payDialog?.amountInput ?? ""}
        method={payDialog?.method ?? null}
        amountTouched={payDialog?.amountTouched ?? false}
        methodTouched={payDialog?.methodTouched ?? false}
        serverAmountError={payDialog?.serverAmountError ?? null}
        serverMethodError={payDialog?.serverMethodError ?? null}
        formError={payDialog?.formError ?? null}
        resetNotice={payDialog?.resetNotice ?? null}
        showMatchingLockedHint={matchingLockedFound}
        showMatchingResetHint={payDialog?.showMatchingResetHint ?? false}
        checkReloadError={payDialog?.checkReloadError ?? null}
        isSubmitting={isPaying}
        validation={payValidation}
        amountInputRef={payAmountInputRef}
        returnFocusRef={payReturnFocusRef}
        onAmountChange={(value) => {
          setPayDialog((prev) =>
            prev
              ? {
                  ...prev,
                  amountInput: value,
                  serverAmountError: null,
                  formError: null,
                  resetNotice: null,
                  showMatchingResetHint: false,
                }
              : null,
          );
        }}
        onAmountBlur={() => {
          setPayDialog((prev) =>
            prev && !prev.amountTouched ? { ...prev, amountTouched: true } : prev,
          );
        }}
        onMethodChange={(nextMethod) => {
          setPayDialog((prev) =>
            prev
              ? {
                  ...prev,
                  method: nextMethod,
                  serverMethodError: null,
                  formError: null,
                  resetNotice: null,
                }
              : null,
          );
        }}
        onMethodBlur={() => {
          setPayDialog((prev) =>
            prev && !prev.methodTouched ? { ...prev, methodTouched: true } : prev,
          );
        }}
        onContinueToConfirm={() => {
          if (!payValidation.isValid || isPaying) {
            return;
          }
          setPayDialog((prev) =>
            prev
              ? {
                  ...prev,
                  step: "confirm",
                  formError: null,
                  resetNotice: null,
                  showMatchingResetHint: false,
                }
              : null,
          );
        }}
        onBackToForm={() => {
          if (isPaying) {
            return;
          }
          setPayDialog((prev) =>
            prev && prev.step === "confirm" ? { ...prev, step: "form" } : prev,
          );
        }}
        onConfirmRecord={handleConfirmRecordPayout}
        onRetryLocked={handleRetryLockedPayout}
        onRequestDiscard={() => {
          if (isPaying) {
            return;
          }
          setPayDialog((prev) =>
            prev && prev.step === "ambiguous_locked"
              ? { ...prev, step: "confirm_discard" }
              : prev,
          );
        }}
        onKeepLocked={() => {
          setPayDialog((prev) =>
            prev && prev.step === "confirm_discard"
              ? { ...prev, step: "ambiguous_locked" }
              : prev,
          );
        }}
        onConfirmDiscard={() => {
          void resetPayAfterDiscardOrKeyReuse("discard");
        }}
        onRetryBalanceCheck={() => {
          const cause = payDialogRef.current?.pendingResetCause ?? "discard";
          void resetPayAfterDiscardOrKeyReuse(cause);
        }}
        onClose={handleClosePayDialog}
      />

      {isManager ? (
        <ReversePayoutDialog
          target={reverseTarget}
          reason={reverseReason}
          reasonTouched={reverseReasonTouched}
          serverReasonError={reverseServerReasonError}
          formError={reverseFormError}
          isAmbiguous={reverseIsAmbiguous}
          isSubmitting={isReversing}
          reasonInputRef={reverseReasonInputRef}
          returnFocusRef={reverseReturnFocusRef}
          onReasonChange={handleReverseReasonChange}
          onReasonBlur={() => setReverseReasonTouched(true)}
          onClose={handleCancelReverseDialog}
          onSubmit={() => void handleSubmitReverse()}
        />
      ) : null}
    </div>
  );
}

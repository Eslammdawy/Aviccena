import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
} from "react";
import { useNavigate } from "react-router-dom";
import { ApiError } from "../api/client";
import { listDoctors } from "../api/doctors";
import type { Doctor } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { mapApiErrorToMessage, messages } from "../i18n/messages";
import { useWorkspaceData } from "../workspace/WorkspaceDataContext";
import type { NewBillDraftState } from "./billing/types";
import { DeactivateDoctorDialog } from "./doctors/DeactivateDoctorDialog";
import { EditDoctorDialog } from "./doctors/EditDoctorDialog";
import { ReactivateDoctorDialog } from "./doctors/ReactivateDoctorDialog";
import { AddDoctorDialog } from "./reception/AddDoctorDialog";
import type { BookingDraftState } from "./reception/types";

type SurfaceKind = "table" | "card";
type ActionKind = "edit" | "toggle";

type PendingPostReloadFocus =
  | { readonly kind: "add" }
  | {
      readonly kind: "row";
      readonly doctorId: number;
      readonly action: ActionKind;
      readonly surface: SurfaceKind;
    };

const EMPTY_DOCTORS: Doctor[] = [];
const EMPTY_SEEN_DOCTOR_NAMES: Record<number, string> = {};

function makeButtonKey(
  surface: SurfaceKind,
  doctorId: number,
  action: ActionKind,
): string {
  return `${surface}:${doctorId}:${action}`;
}

export function DoctorsScreen() {
  const navigate = useNavigate();
  const { user, checkSessionNow, setWorkspaceNotice } = useAuth();
  const {
    branchId,
    getSlice,
    setSlice,
    clearSlice,
    registerCleanup,
    runScopedRequest,
  } = useWorkspaceData();

  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [neutralNotice, setNeutralNotice] = useState<string | null>(null);
  const [liveAnnouncement, setLiveAnnouncement] = useState("");
  const [reloadNonce, setReloadNonce] = useState(0);

  const [isAddOpen, setIsAddOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<Doctor | null>(null);
  const [deactivateTarget, setDeactivateTarget] = useState<Doctor | null>(null);
  const [reactivateTarget, setReactivateTarget] = useState<Doctor | null>(null);

  const [pendingFocusTick, setPendingFocusTick] = useState(0);

  const isCleanedUpRef = useRef(false);
  const listRequestSeqRef = useRef(0);
  const activeListControllerRef = useRef<AbortController | null>(null);
  const pendingPostReloadFocusRef = useRef<PendingPostReloadFocus | null>(null);
  const activeTriggerSurfaceRef = useRef<SurfaceKind>("table");
  const getSliceRef = useRef(getSlice);
  getSliceRef.current = getSlice;
  const isManager = user?.role === "manager";

  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const addButtonRef = useRef<HTMLButtonElement | null>(null);
  const dialogReturnFocusRef = useRef<HTMLElement | null>(null);
  const rowButtonRefs = useRef<Map<string, HTMLButtonElement>>(new Map());

  const setRowButtonRef = useCallback(
    (surface: SurfaceKind, doctorId: number, action: ActionKind) =>
      (element: HTMLButtonElement | null): void => {
        const key = makeButtonKey(surface, doctorId, action);
        if (element) {
          rowButtonRefs.current.set(key, element);
        } else {
          rowButtonRefs.current.delete(key);
        }
      },
    [],
  );

  const closeAllDialogs = useCallback((): void => {
    setIsAddOpen(false);
    setEditTarget(null);
    setDeactivateTarget(null);
    setReactivateTarget(null);
  }, []);

  useEffect(() => {
    isCleanedUpRef.current = false;
    return registerCleanup(() => {
      isCleanedUpRef.current = true;
      activeListControllerRef.current?.abort();
      activeListControllerRef.current = null;
      listRequestSeqRef.current += 1;
      pendingPostReloadFocusRef.current = null;
      dialogReturnFocusRef.current = null;
      closeAllDialogs();
      setDoctors([]);
      setHasLoaded(false);
      setIsLoading(false);
      setLoadError(null);
      setNeutralNotice(null);
      setLiveAnnouncement("");
    });
  }, [closeAllDialogs, registerCleanup]);

  const syncOtherScreenCaches = useCallback(
    (
      freshDoctors: Doctor[] | null,
      options: { deactivatedDoctorId?: number } = {},
    ): void => {
      if (freshDoctors !== null) {
        setSlice<Doctor[]>("reception:doctors", freshDoctors, EMPTY_DOCTORS);
        setSlice<Doctor[]>("billing:doctors", freshDoctors, EMPTY_DOCTORS);
        const nextSeenNames: Record<number, string> = {};
        for (const doc of freshDoctors) {
          nextSeenNames[doc.id] = doc.name;
        }
        setSlice<Record<number, string>>(
          "billing:seenDoctorNames",
          nextSeenNames,
          EMPTY_SEEN_DOCTOR_NAMES,
        );
      } else {
        clearSlice("reception:doctors");
        clearSlice("billing:doctors");
        clearSlice("billing:seenDoctorNames");
      }

      clearSlice("billing:data");
      clearSlice("payouts:state");

      if (options.deactivatedDoctorId !== undefined) {
        const deactivatedIdStr = String(options.deactivatedDoctorId);
        const receptionDraft = getSliceRef.current<BookingDraftState | null>(
          "reception:bookingDraft",
          null,
        );
        if (
          receptionDraft !== null &&
          receptionDraft.doctorId === deactivatedIdStr
        ) {
          setSlice<BookingDraftState>(
            "reception:bookingDraft",
            (prev) =>
              prev.doctorId === deactivatedIdStr
                ? { ...prev, doctorId: "" }
                : prev,
            receptionDraft,
          );
        }

        const billingDraft = getSliceRef.current<NewBillDraftState | null>(
          "billing:newBillDraft",
          null,
        );
        if (
          billingDraft !== null &&
          billingDraft.doctorId === deactivatedIdStr &&
          billingDraft.reservationId === null
        ) {
          setSlice<NewBillDraftState>(
            "billing:newBillDraft",
            (prev) =>
              prev.doctorId === deactivatedIdStr &&
              prev.reservationId === null
                ? { ...prev, doctorId: "" }
                : prev,
            billingDraft,
          );
        }
      }
    },
    [clearSlice, setSlice],
  );

  const checkDemotionAndHandleManagerOnly = useCallback(
    async (
      errorForBanner: ApiError,
      options: { closeDialogs: boolean; setScreenLoadError: boolean },
    ): Promise<boolean> => {
      if (options.closeDialogs) {
        closeAllDialogs();
      }
      const refreshedUser = await checkSessionNow();
      if (isCleanedUpRef.current) {
        return true;
      }
      if (refreshedUser !== null && refreshedUser.role !== "manager") {
        setWorkspaceNotice("manager_access_removed");
        navigate("/", { replace: true });
        return true;
      }
      if (options.setScreenLoadError) {
        setDoctors([]);
        setHasLoaded(false);
        setLoadError(mapApiErrorToMessage(errorForBanner));
      }
      return false;
    },
    [checkSessionNow, closeAllDialogs, navigate, setWorkspaceNotice],
  );

  const loadDoctorsFromServer = useCallback(
    async (options: {
      preserveNotice?: boolean;
      syncCaches?: boolean;
      deactivatedDoctorId?: number;
      announcementOnSuccess?: string;
    } = {}): Promise<Doctor[] | null> => {
      if (!isManager) {
        return null;
      }

      activeListControllerRef.current?.abort();
      const controller = new AbortController();
      activeListControllerRef.current = controller;

      const seq = listRequestSeqRef.current + 1;
      listRequestSeqRef.current = seq;

      setIsLoading(true);
      setLoadError(null);
      if (!options.preserveNotice) {
        setNeutralNotice(null);
      }

      try {
        const result = await runScopedRequest(async (branchSignal) => {
          const onBranchAbort = (): void => {
            controller.abort();
          };
          if (branchSignal.aborted) {
            controller.abort();
          } else {
            branchSignal.addEventListener("abort", onBranchAbort, {
              once: true,
            });
          }

          try {
            return await listDoctors(
              {
                branchId,
                includeInactive: true,
              },
              controller.signal,
            );
          } finally {
            branchSignal.removeEventListener("abort", onBranchAbort);
          }
        });

        if (activeListControllerRef.current === controller) {
          activeListControllerRef.current = null;
        }

        if (
          !result.ok ||
          isCleanedUpRef.current ||
          controller.signal.aborted ||
          seq !== listRequestSeqRef.current
        ) {
          return null;
        }

        setDoctors(result.data);
        setHasLoaded(true);
        setIsLoading(false);
        setLoadError(null);

        if (options.syncCaches) {
          syncOtherScreenCaches(result.data, {
            deactivatedDoctorId: options.deactivatedDoctorId,
          });
        }

        if (options.announcementOnSuccess) {
          setLiveAnnouncement(options.announcementOnSuccess);
        }

        if (pendingPostReloadFocusRef.current !== null) {
          setPendingFocusTick((prev) => prev + 1);
        }

        return result.data;
      } catch (err) {
        if (activeListControllerRef.current === controller) {
          activeListControllerRef.current = null;
        }

        if (
          isCleanedUpRef.current ||
          controller.signal.aborted ||
          seq !== listRequestSeqRef.current ||
          (err instanceof ApiError && err.isAborted)
        ) {
          return null;
        }

        setIsLoading(false);

        if (err instanceof ApiError && err.status === 401) {
          return null;
        }

        if (options.syncCaches) {
          syncOtherScreenCaches(null, {
            deactivatedDoctorId: options.deactivatedDoctorId,
          });
        }

        setDoctors([]);
        setHasLoaded(false);

        if (
          err instanceof ApiError &&
          err.status === 403 &&
          err.code === "MANAGER_ONLY_OPTION"
        ) {
          await checkDemotionAndHandleManagerOnly(err, {
            closeDialogs: true,
            setScreenLoadError: true,
          });
          return null;
        }

        setLoadError(
          err instanceof ApiError
            ? mapApiErrorToMessage(err)
            : messages.errors.UNKNOWN_ERROR,
        );
        return null;
      }
    },
    [
      branchId,
      checkDemotionAndHandleManagerOnly,
      isManager,
      runScopedRequest,
      syncOtherScreenCaches,
    ],
  );

  useEffect(() => {
    void loadDoctorsFromServer();
  }, [loadDoctorsFromServer, reloadNonce]);

  useEffect(() => {
    const pending = pendingPostReloadFocusRef.current;
    if (!pending || isLoading) {
      return;
    }
    pendingPostReloadFocusRef.current = null;

    if (pending.kind === "add") {
      if (addButtonRef.current && addButtonRef.current.isConnected) {
        addButtonRef.current.focus();
      } else {
        headingRef.current?.focus();
      }
      return;
    }

    const primary = rowButtonRefs.current.get(
      makeButtonKey(pending.surface, pending.doctorId, pending.action),
    );
    const alternateSurface: SurfaceKind =
      pending.surface === "table" ? "card" : "table";
    const fallbackBtn = rowButtonRefs.current.get(
      makeButtonKey(alternateSurface, pending.doctorId, pending.action),
    );
    const targetBtn =
      primary && primary.isConnected
        ? primary
        : fallbackBtn && fallbackBtn.isConnected
          ? fallbackBtn
          : null;

    if (targetBtn) {
      targetBtn.focus();
    } else {
      headingRef.current?.focus();
    }
  }, [doctors, isLoading, pendingFocusTick]);

  const counts = useMemo(() => {
    let activeCount = 0;
    let inactiveCount = 0;
    for (const doctor of doctors) {
      if (doctor.active) {
        activeCount += 1;
      } else {
        inactiveCount += 1;
      }
    }
    return { activeCount, inactiveCount };
  }, [doctors]);

  const openAddDialog = (): void => {
    dialogReturnFocusRef.current = addButtonRef.current;
    setIsAddOpen(true);
  };

  const openEditDialog = (
    doctor: Doctor,
    surface: SurfaceKind,
    triggerElement: HTMLButtonElement,
  ): void => {
    activeTriggerSurfaceRef.current = surface;
    dialogReturnFocusRef.current = triggerElement;
    setEditTarget(doctor);
  };

  const openDeactivateDialog = (
    doctor: Doctor,
    surface: SurfaceKind,
    triggerElement: HTMLButtonElement,
  ): void => {
    activeTriggerSurfaceRef.current = surface;
    dialogReturnFocusRef.current = triggerElement;
    setDeactivateTarget(doctor);
  };

  const openReactivateDialog = (
    doctor: Doctor,
    surface: SurfaceKind,
    triggerElement: HTMLButtonElement,
  ): void => {
    activeTriggerSurfaceRef.current = surface;
    dialogReturnFocusRef.current = triggerElement;
    setReactivateTarget(doctor);
  };

  const handleDoctorCreated = (): void => {
    pendingPostReloadFocusRef.current = { kind: "add" };
    setIsAddOpen(false);
    setNeutralNotice(null);
    void loadDoctorsFromServer({
      syncCaches: true,
      announcementOnSuccess: messages.doctors.announcements.added,
    });
  };

  const handleDoctorUpdated = (updated: Doctor): void => {
    pendingPostReloadFocusRef.current = {
      kind: "row",
      doctorId: updated.id,
      action: "edit",
      surface: activeTriggerSurfaceRef.current,
    };
    setEditTarget(null);
    setNeutralNotice(null);
    void loadDoctorsFromServer({
      syncCaches: true,
      announcementOnSuccess: messages.doctors.announcements.updated,
    });
  };

  const handleDoctorDeactivated = (updated: Doctor): void => {
    pendingPostReloadFocusRef.current = {
      kind: "row",
      doctorId: updated.id,
      action: "toggle",
      surface: activeTriggerSurfaceRef.current,
    };
    setDeactivateTarget(null);
    setNeutralNotice(null);
    void loadDoctorsFromServer({
      syncCaches: true,
      deactivatedDoctorId: updated.id,
      announcementOnSuccess: messages.doctors.announcements.deactivated,
    });
  };

  const handleDoctorReactivated = (updated: Doctor): void => {
    pendingPostReloadFocusRef.current = {
      kind: "row",
      doctorId: updated.id,
      action: "toggle",
      surface: activeTriggerSurfaceRef.current,
    };
    setReactivateTarget(null);
    setNeutralNotice(null);
    void loadDoctorsFromServer({
      syncCaches: true,
      announcementOnSuccess: messages.doctors.announcements.reactivated,
    });
  };

  const handleMutationManagerOnly = useCallback(async (): Promise<void> => {
    await checkDemotionAndHandleManagerOnly(
      new ApiError({
        status: 403,
        code: "MANAGER_ONLY",
        serverMessage: "Only a manager can perform this action",
      }),
      {
        closeDialogs: true,
        setScreenLoadError: true,
      },
    );
  }, [checkDemotionAndHandleManagerOnly]);

  const handleCheckManagerOnly = useCallback(async (): Promise<boolean> => {
    return await checkDemotionAndHandleManagerOnly(
      new ApiError({
        status: 403,
        code: "MANAGER_ONLY",
        serverMessage: "Only a manager can perform this action",
      }),
      {
        closeDialogs: false,
        setScreenLoadError: false,
      },
    );
  }, [checkDemotionAndHandleManagerOnly]);

  const handleDoctorNotFound = useCallback((): void => {
    closeAllDialogs();
    setNeutralNotice(messages.doctors.notices.doctorNotFound);
    pendingPostReloadFocusRef.current = null;
    void loadDoctorsFromServer({
      preserveNotice: true,
      syncCaches: true,
    });
  }, [closeAllDialogs, loadDoctorsFromServer]);

  const handleEditNoOpClose = useCallback((): void => {
    const returnEl = dialogReturnFocusRef.current;
    setEditTarget(null);
    if (returnEl && returnEl.isConnected) {
      returnEl.focus();
    }
  }, []);

  return (
    <section className="space-y-4 text-start">
      <div className="sr-only" role="status" aria-live="polite">
        {liveAnnouncement}
      </div>

      <header className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-6 shadow-xs">
        <div>
          <h2
            ref={headingRef}
            tabIndex={-1}
            className="text-lg font-semibold text-slate-900 focus:outline-none"
          >
            {messages.doctors.pageTitle}
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            {messages.doctors.pageSubtitle}
          </p>
        </div>

        {hasLoaded && loadError === null ? (
          <button
            ref={addButtonRef}
            type="button"
            onClick={openAddDialog}
            className="rounded-lg bg-teal-700 px-4 py-2 text-sm font-medium text-white hover:bg-teal-800"
          >
            {messages.doctors.addButton}
          </button>
        ) : null}
      </header>

      {neutralNotice ? (
        <div
          role="status"
          aria-live="polite"
          className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-100 px-4 py-3 text-sm text-slate-800"
        >
          <span>{neutralNotice}</span>
          <button
            type="button"
            onClick={() => setNeutralNotice(null)}
            className="shrink-0 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            {messages.app.dismiss}
          </button>
        </div>
      ) : null}

      {loadError ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900"
        >
          <span>
            {messages.doctors.loadError} {loadError}
          </span>
          <button
            type="button"
            onClick={() => setReloadNonce((prev) => prev + 1)}
            className="shrink-0 rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-xs font-medium text-rose-900 hover:bg-rose-100"
          >
            {messages.app.retry}
          </button>
        </div>
      ) : isLoading && !hasLoaded ? (
        <div
          role="status"
          className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600 shadow-xs"
        >
          {messages.doctors.loading}
        </div>
      ) : doctors.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600 shadow-xs">
          {messages.doctors.emptyState}
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 px-1">
            <p className="text-sm font-medium text-slate-700">
              {messages.doctors.counts(counts.activeCount, counts.inactiveCount)}
            </p>
            {isLoading ? (
              <span className="text-xs text-slate-500">
                {messages.doctors.loading}
              </span>
            ) : null}
          </div>

          {/* Desktop table */}
          <div className="hidden overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-xs md:block">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <caption className="sr-only">
                {messages.doctors.tableCaption}
              </caption>
              <thead className="bg-slate-50 text-xs font-semibold text-slate-600">
                <tr>
                  <th scope="col" className="px-4 py-3 text-start">
                    {messages.doctors.columns.name}
                  </th>
                  <th scope="col" className="px-4 py-3 text-start">
                    {messages.doctors.columns.specialty}
                  </th>
                  <th scope="col" className="px-4 py-3 text-start">
                    {messages.doctors.columns.status}
                  </th>
                  <th scope="col" className="px-4 py-3 text-end">
                    {messages.doctors.columns.actions}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {doctors.map((doctor) => (
                  <tr
                    key={doctor.id}
                    data-testid={`doctor-row-${doctor.id}`}
                    className="align-middle"
                  >
                    <td className="px-4 py-3 font-medium text-slate-900">
                      <bdi dir="auto">{doctor.name}</bdi>
                    </td>
                    <td className="px-4 py-3 text-slate-700">
                      <bdi dir="auto">{doctor.specialty}</bdi>
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={
                          doctor.active
                            ? "rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-800"
                            : "rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700"
                        }
                      >
                        {doctor.active
                          ? messages.doctors.status.active
                          : messages.doctors.status.inactive}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-end">
                      <div className="flex flex-wrap justify-end gap-2">
                        <button
                          ref={setRowButtonRef("table", doctor.id, "edit")}
                          type="button"
                          onClick={(event) =>
                            openEditDialog(doctor, "table", event.currentTarget)
                          }
                          className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                        >
                          {messages.doctors.actions.edit}
                        </button>
                        {doctor.active ? (
                          <button
                            ref={setRowButtonRef("table", doctor.id, "toggle")}
                            type="button"
                            onClick={(event) =>
                              openDeactivateDialog(
                                doctor,
                                "table",
                                event.currentTarget,
                              )
                            }
                            className="rounded-md border border-rose-300 bg-white px-2.5 py-1 text-xs font-medium text-rose-700 hover:bg-rose-50"
                          >
                            {messages.doctors.actions.deactivate}
                          </button>
                        ) : (
                          <button
                            ref={setRowButtonRef("table", doctor.id, "toggle")}
                            type="button"
                            onClick={(event) =>
                              openReactivateDialog(
                                doctor,
                                "table",
                                event.currentTarget,
                              )
                            }
                            className="rounded-md border border-teal-300 bg-white px-2.5 py-1 text-xs font-medium text-teal-800 hover:bg-teal-50"
                          >
                            {messages.doctors.actions.reactivate}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Narrow screen cards */}
          <div className="space-y-3 md:hidden">
            {doctors.map((doctor) => (
              <article
                key={doctor.id}
                data-testid={`doctor-card-${doctor.id}`}
                className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-xs"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="font-semibold text-slate-900">
                      <bdi dir="auto">{doctor.name}</bdi>
                    </div>
                    <div className="mt-0.5 text-sm text-slate-600">
                      <bdi dir="auto">{doctor.specialty}</bdi>
                    </div>
                  </div>
                  <span
                    className={
                      doctor.active
                        ? "rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-800"
                        : "rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700"
                    }
                  >
                    {doctor.active
                      ? messages.doctors.status.active
                      : messages.doctors.status.inactive}
                  </span>
                </div>

                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    ref={setRowButtonRef("card", doctor.id, "edit")}
                    type="button"
                    onClick={(event) =>
                      openEditDialog(doctor, "card", event.currentTarget)
                    }
                    className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    {messages.doctors.actions.edit}
                  </button>
                  {doctor.active ? (
                    <button
                      ref={setRowButtonRef("card", doctor.id, "toggle")}
                      type="button"
                      onClick={(event) =>
                        openDeactivateDialog(
                          doctor,
                          "card",
                          event.currentTarget,
                        )
                      }
                      className="rounded-md border border-rose-300 bg-white px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-50"
                    >
                      {messages.doctors.actions.deactivate}
                    </button>
                  ) : (
                    <button
                      ref={setRowButtonRef("card", doctor.id, "toggle")}
                      type="button"
                      onClick={(event) =>
                        openReactivateDialog(
                          doctor,
                          "card",
                          event.currentTarget,
                        )
                      }
                      className="rounded-md border border-teal-300 bg-white px-3 py-1.5 text-xs font-medium text-teal-800 hover:bg-teal-50"
                    >
                      {messages.doctors.actions.reactivate}
                    </button>
                  )}
                </div>
              </article>
            ))}
          </div>
        </div>
      )}

      <AddDoctorDialog
        isOpen={isAddOpen}
        onClose={() => setIsAddOpen(false)}
        onDoctorCreated={handleDoctorCreated}
        returnFocusRef={dialogReturnFocusRef as MutableRefObject<HTMLElement | null>}
        duplicateNameHint={messages.doctors.addDuplicateHint}
      />

      <EditDoctorDialog
        doctor={editTarget}
        onClose={() => setEditTarget(null)}
        onNoOpClose={handleEditNoOpClose}
        onDoctorUpdated={handleDoctorUpdated}
        onManagerOnly={handleMutationManagerOnly}
        onDoctorNotFound={handleDoctorNotFound}
        returnFocusRef={dialogReturnFocusRef as MutableRefObject<HTMLElement | null>}
      />

      <DeactivateDoctorDialog
        doctor={deactivateTarget}
        onClose={() => setDeactivateTarget(null)}
        onDoctorDeactivated={handleDoctorDeactivated}
        onManagerOnly={handleMutationManagerOnly}
        onCheckManagerOnly={handleCheckManagerOnly}
        onDoctorNotFound={handleDoctorNotFound}
        returnFocusRef={dialogReturnFocusRef as MutableRefObject<HTMLElement | null>}
      />

      <ReactivateDoctorDialog
        doctor={reactivateTarget}
        onClose={() => setReactivateTarget(null)}
        onDoctorReactivated={handleDoctorReactivated}
        onManagerOnly={handleMutationManagerOnly}
        onDoctorNotFound={handleDoctorNotFound}
        returnFocusRef={dialogReturnFocusRef as MutableRefObject<HTMLElement | null>}
      />
    </section>
  );
}

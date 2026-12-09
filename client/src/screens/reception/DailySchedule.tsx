import type { MutableRefObject } from "react";
import type {
  Doctor,
  Reservation,
  ReservationStatus,
  UserRole,
} from "../../api/types";
import { messages } from "../../i18n/messages";
import type { HighlightState, ScheduleFiltersState } from "./types";

export interface DailyScheduleProps {
  userRole: UserRole;
  doctors: readonly Doctor[];
  reservations: readonly Reservation[];
  filters: ScheduleFiltersState;
  todayCairo: string;
  isLoading: boolean;
  loadError: string | null;
  highlight: HighlightState;
  selectedRowId: number | null;
  updatingReservationIds: ReadonlySet<number>;
  rowRefs: MutableRefObject<Map<number, HTMLLIElement>>;
  editButtonRefs: MutableRefObject<Map<number, HTMLButtonElement>>;
  onDateChange: (nextDate: string) => void;
  onShiftDate: (deltaDays: number) => void;
  onResetToday: () => void;
  onDoctorFilterChange: (doctorId: number | null) => void;
  onStatusFilterChange: (status: "all" | ReservationStatus) => void;
  onRetrySchedule: () => void;
  onSelectRow: (reservationId: number) => void;
  onDirectStatusChange: (
    reservation: Reservation,
    targetStatus: "completed" | "no_show",
  ) => void;
  onOpenEditDialog: (
    reservation: Reservation,
    doctorLabel: string,
    isDoctorInactive: boolean,
  ) => void;
  onOpenCancelDialog: (reservation: Reservation, doctorLabel: string) => void;
  onOpenCorrectionDialog: (
    reservation: Reservation,
    doctorLabel: string,
    targetStatus: "booked" | "completed" | "no_show",
  ) => void;
}

function getStatusBadgeClasses(status: ReservationStatus): string {
  switch (status) {
    case "booked":
      return "bg-sky-50 text-sky-900 border-sky-200";
    case "completed":
      return "bg-emerald-50 text-emerald-900 border-emerald-200";
    case "no_show":
      return "bg-amber-50 text-amber-900 border-amber-200";
    case "cancelled":
      return "bg-slate-100 text-slate-700 border-slate-200";
  }
}

export function DailySchedule({
  userRole,
  doctors,
  reservations,
  filters,
  todayCairo,
  isLoading,
  loadError,
  highlight,
  selectedRowId,
  updatingReservationIds,
  rowRefs,
  editButtonRefs,
  onDateChange,
  onShiftDate,
  onResetToday,
  onDoctorFilterChange,
  onStatusFilterChange,
  onRetrySchedule,
  onSelectRow,
  onDirectStatusChange,
  onOpenEditDialog,
  onOpenCancelDialog,
  onOpenCorrectionDialog,
}: DailyScheduleProps) {
  const isManager = userRole === "manager";
  const doctorsById = new Map<number, Doctor>(
    doctors.map((doctor) => [doctor.id, doctor]),
  );

  const filterDoctors = isManager
    ? doctors
    : doctors.filter((doctor) => doctor.active);

  return (
    <section
      aria-labelledby="reception-schedule-heading"
      className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs text-start"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3
          id="reception-schedule-heading"
          className="text-base font-semibold text-slate-900"
        >
          {messages.reception.scheduleSectionTitle}
        </h3>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onShiftDate(-1)}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            {messages.reception.buttons.previousDay}
          </button>

          <label htmlFor="schedule-date-picker" className="sr-only">
            {messages.reception.filters.dateLabel}
          </label>
          <input
            id="schedule-date-picker"
            type="date"
            dir="ltr"
            aria-label={messages.reception.filters.dateLabel}
            value={filters.date}
            onChange={(event) => {
              if (event.target.value) {
                onDateChange(event.target.value);
              }
            }}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-900 shadow-xs focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/20"
          />

          <button
            type="button"
            disabled={filters.date === todayCairo}
            onClick={onResetToday}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {messages.reception.buttons.today}
          </button>

          <button
            type="button"
            onClick={() => onShiftDate(1)}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            {messages.reception.buttons.nextDay}
          </button>
        </div>
      </div>

      <div className="mt-4 grid grid-cols-1 gap-3 border-b border-slate-200 pb-4 sm:grid-cols-2">
        <div>
          <label
            htmlFor="schedule-doctor-filter"
            className="block text-xs font-medium text-slate-600"
          >
            {messages.reception.filters.doctorLabel}
          </label>
          <select
            id="schedule-doctor-filter"
            dir="auto"
            value={filters.doctorId === null ? "" : String(filters.doctorId)}
            onChange={(event) => {
              const raw = event.target.value;
              onDoctorFilterChange(raw === "" ? null : Number(raw));
            }}
            className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 shadow-xs focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/20"
          >
            <option value="">{messages.reception.filters.allDoctors}</option>
            {filterDoctors.map((doctor) => (
              <option key={doctor.id} value={String(doctor.id)}>
                {doctor.active
                  ? messages.reception.doctorOptionLabel(
                      doctor.name,
                      doctor.specialty,
                    )
                  : messages.reception.inactiveDoctorOptionLabel(
                      doctor.name,
                      doctor.specialty,
                    )}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label
            htmlFor="schedule-status-filter"
            className="block text-xs font-medium text-slate-600"
          >
            {messages.reception.filters.statusLabel}
          </label>
          <select
            id="schedule-status-filter"
            value={filters.status}
            onChange={(event) => {
              onStatusFilterChange(
                event.target.value as "all" | ReservationStatus,
              );
            }}
            className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 shadow-xs focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/20"
          >
            <option value="all">{messages.reception.filters.allStatuses}</option>
            <option value="booked">{messages.reception.statuses.booked}</option>
            <option value="completed">
              {messages.reception.statuses.completed}
            </option>
            <option value="cancelled">
              {messages.reception.statuses.cancelled}
            </option>
            <option value="no_show">{messages.reception.statuses.no_show}</option>
          </select>
        </div>
      </div>

      {loadError ? (
        <div
          role="alert"
          className="mt-4 flex items-center justify-between gap-3 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900"
        >
          <span>
            {messages.reception.states.scheduleLoadError} {loadError}
          </span>
          <button
            type="button"
            onClick={onRetrySchedule}
            className="shrink-0 rounded-lg border border-rose-300 bg-white px-3 py-1 text-xs font-medium text-rose-900 hover:bg-rose-100"
          >
            {messages.app.retry}
          </button>
        </div>
      ) : null}

      {isLoading && reservations.length === 0 ? (
        <p
          role="status"
          aria-live="polite"
          className="mt-4 py-8 text-center text-sm text-slate-600"
        >
          {messages.reception.states.loadingSchedule}
        </p>
      ) : !isLoading && !loadError && reservations.length === 0 ? (
        <p className="mt-4 py-8 text-center text-sm text-slate-600">
          {messages.reception.states.emptySchedule}
        </p>
      ) : reservations.length > 0 ? (
        <div className="mt-4">
          <div className="hidden border-b border-slate-200 px-3 pb-2 text-xs font-semibold text-slate-500 md:grid md:grid-cols-[4.5rem_7.5rem_minmax(0,1.2fr)_7.5rem_minmax(0,1fr)_5rem_6.5rem_minmax(0,1.3fr)] md:items-center md:gap-3">
            <span>{messages.reception.columns.time}</span>
            <span>{messages.reception.columns.reference}</span>
            <span>{messages.reception.columns.patient}</span>
            <span>{messages.reception.columns.phone}</span>
            <span>{messages.reception.columns.doctor}</span>
            <span>{messages.reception.columns.room}</span>
            <span>{messages.reception.columns.status}</span>
            <span>{messages.reception.columns.actions}</span>
          </div>

          <ul className="space-y-3 md:divide-y md:divide-slate-200 md:space-y-0">
            {reservations.map((reservation) => {
              const matchedDoctor = doctorsById.get(reservation.doctorId);
              const doctorLabel = matchedDoctor
                ? matchedDoctor.name
                : messages.reception.inactiveDoctorFallback;
              const isDoctorInactiveForManager =
                isManager && matchedDoctor !== undefined && !matchedDoctor.active;

              const isNew =
                highlight?.kind === "new" &&
                highlight.reservationId === reservation.id;
              const isTaken =
                highlight?.kind === "taken" &&
                highlight.reservationId === reservation.id;
              const isSelected = selectedRowId === reservation.id;
              const isUpdating = updatingReservationIds.has(reservation.id);

              let rowStateClasses = "border-slate-200 bg-white";
              if (isNew) {
                rowStateClasses =
                  "border-teal-600 bg-teal-50/40 ring-2 ring-teal-600";
              } else if (isTaken) {
                rowStateClasses =
                  "border-amber-600 bg-amber-50/50 ring-2 ring-amber-600";
              } else if (isSelected) {
                rowStateClasses =
                  "border-slate-400 bg-slate-50/70 ring-1 ring-slate-400";
              }

              return (
                <li
                  key={reservation.id}
                  ref={(node) => {
                    if (node) {
                      rowRefs.current.set(reservation.id, node);
                    } else {
                      rowRefs.current.delete(reservation.id);
                    }
                  }}
                  tabIndex={-1}
                  data-reservation-id={reservation.id}
                  data-highlight={isNew ? "new" : isTaken ? "taken" : undefined}
                  onClick={() => onSelectRow(reservation.id)}
                  className={`rounded-lg border p-3 transition-colors focus:outline-none md:grid md:grid-cols-[4.5rem_7.5rem_minmax(0,1.2fr)_7.5rem_minmax(0,1fr)_5rem_6.5rem_minmax(0,1.3fr)] md:items-center md:gap-3 md:rounded-none md:border-x-0 md:border-t-0 md:px-3 md:py-3 ${rowStateClasses}`}
                >
                  <div className="flex items-center justify-between gap-2 md:block">
                    <span className="text-xs font-medium text-slate-500 md:hidden">
                      {messages.reception.columns.time}
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        dir="ltr"
                        className="text-sm font-semibold tabular-nums text-slate-900"
                      >
                        {reservation.time}
                      </span>
                      {isNew ? (
                        <span className="rounded bg-teal-700 px-1.5 py-0.5 text-[11px] font-semibold text-white">
                          {messages.reception.badges.newBooking}
                        </span>
                      ) : null}
                      {isTaken ? (
                        <span className="rounded bg-amber-700 px-1.5 py-0.5 text-[11px] font-semibold text-white">
                          {messages.reception.badges.takenSlot}
                        </span>
                      ) : null}
                    </div>
                  </div>

                  <div className="mt-1 flex items-center justify-between gap-2 md:mt-0 md:block">
                    <span className="text-xs font-medium text-slate-500 md:hidden">
                      {messages.reception.columns.reference}
                    </span>
                    <span
                      dir="ltr"
                      className="font-mono text-xs text-slate-700"
                    >
                      {reservation.reference}
                    </span>
                  </div>

                  <div className="mt-1 flex items-center justify-between gap-2 md:mt-0 md:block">
                    <span className="text-xs font-medium text-slate-500 md:hidden">
                      {messages.reception.columns.patient}
                    </span>
                    <bdi
                      dir="auto"
                      className="block truncate text-sm font-medium text-slate-900"
                    >
                      {reservation.patientName}
                    </bdi>
                  </div>

                  <div className="mt-1 flex items-center justify-between gap-2 md:mt-0 md:block">
                    <span className="text-xs font-medium text-slate-500 md:hidden">
                      {messages.reception.columns.phone}
                    </span>
                    <span dir="ltr" className="text-sm text-slate-700">
                      {reservation.phone}
                    </span>
                  </div>

                  <div className="mt-1 flex items-center justify-between gap-2 md:mt-0 md:block">
                    <span className="text-xs font-medium text-slate-500 md:hidden">
                      {messages.reception.columns.doctor}
                    </span>
                    <div className="flex flex-wrap items-center gap-1">
                      <bdi
                        dir="auto"
                        className="text-sm text-slate-800"
                      >
                        {doctorLabel}
                      </bdi>
                      {isDoctorInactiveForManager ? (
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-700">
                          {messages.reception.badges.inactiveDoctor}
                        </span>
                      ) : null}
                    </div>
                  </div>

                  <div className="mt-1 flex items-center justify-between gap-2 md:mt-0 md:block">
                    <span className="text-xs font-medium text-slate-500 md:hidden">
                      {messages.reception.columns.room}
                    </span>
                    {reservation.room ? (
                      <bdi dir="auto" className="text-sm text-slate-700">
                        {reservation.room}
                      </bdi>
                    ) : (
                      <span className="text-sm text-slate-400">
                        {messages.reception.noRoom}
                      </span>
                    )}
                  </div>

                  <div className="mt-2 flex items-center justify-between gap-2 md:mt-0 md:block">
                    <span className="text-xs font-medium text-slate-500 md:hidden">
                      {messages.reception.columns.status}
                    </span>
                    <div className="flex flex-col items-start gap-1">
                      <span
                        className={`inline-flex rounded-full border px-2 py-0.5 text-xs font-medium ${getStatusBadgeClasses(reservation.status)}`}
                      >
                        {messages.reception.statuses[reservation.status]}
                      </span>
                      {reservation.status === "cancelled" ? (
                        <span className="text-[11px] text-slate-500">
                          {messages.reception.badges.cancelledFinal}
                        </span>
                      ) : null}
                    </div>
                  </div>

                  <div
                    className="mt-3 flex flex-wrap items-center gap-1.5 md:mt-0"
                    onClick={(event) => event.stopPropagation()}
                  >
                    {reservation.status === "booked" ? (
                      <>
                        <button
                          type="button"
                          disabled={isUpdating}
                          aria-label={messages.reception.ariaActions.completeAt(
                            reservation.time,
                          )}
                          onClick={() =>
                            onDirectStatusChange(reservation, "completed")
                          }
                          className="rounded-md border border-emerald-300 bg-emerald-50 px-2 py-1 text-xs font-medium text-emerald-900 hover:bg-emerald-100 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {messages.reception.buttons.complete}
                        </button>
                        <button
                          type="button"
                          disabled={isUpdating}
                          aria-label={messages.reception.ariaActions.noShowAt(
                            reservation.time,
                          )}
                          onClick={() =>
                            onDirectStatusChange(reservation, "no_show")
                          }
                          className="rounded-md border border-amber-300 bg-amber-50 px-2 py-1 text-xs font-medium text-amber-900 hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {messages.reception.buttons.noShow}
                        </button>
                        <button
                          ref={(node) => {
                            if (node) {
                              editButtonRefs.current.set(reservation.id, node);
                            } else {
                              editButtonRefs.current.delete(reservation.id);
                            }
                          }}
                          type="button"
                          disabled={isUpdating}
                          aria-label={messages.reception.ariaActions.editAt(
                            reservation.time,
                          )}
                          onClick={() =>
                            onOpenEditDialog(
                              reservation,
                              doctorLabel,
                              isDoctorInactiveForManager,
                            )
                          }
                          className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {messages.reception.buttons.edit}
                        </button>
                        <button
                          type="button"
                          disabled={isUpdating}
                          aria-label={messages.reception.ariaActions.cancelAt(
                            reservation.time,
                          )}
                          onClick={() =>
                            onOpenCancelDialog(reservation, doctorLabel)
                          }
                          className="rounded-md border border-rose-300 bg-rose-50 px-2 py-1 text-xs font-medium text-rose-900 hover:bg-rose-100 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {messages.reception.buttons.cancel}
                        </button>
                      </>
                    ) : null}

                    {isManager && reservation.status === "completed" ? (
                      <>
                        <button
                          type="button"
                          disabled={isUpdating}
                          aria-label={messages.reception.ariaActions.reopenAt(
                            reservation.time,
                          )}
                          onClick={() =>
                            onOpenCorrectionDialog(
                              reservation,
                              doctorLabel,
                              "booked",
                            )
                          }
                          className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {messages.reception.buttons.reopen}
                        </button>
                        <button
                          type="button"
                          disabled={isUpdating}
                          aria-label={messages.reception.ariaActions.noShowAt(
                            reservation.time,
                          )}
                          onClick={() =>
                            onOpenCorrectionDialog(
                              reservation,
                              doctorLabel,
                              "no_show",
                            )
                          }
                          className="rounded-md border border-amber-300 bg-amber-50 px-2 py-1 text-xs font-medium text-amber-900 hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {messages.reception.buttons.noShow}
                        </button>
                      </>
                    ) : null}

                    {isManager && reservation.status === "no_show" ? (
                      <>
                        <button
                          type="button"
                          disabled={isUpdating}
                          aria-label={messages.reception.ariaActions.reopenAt(
                            reservation.time,
                          )}
                          onClick={() =>
                            onOpenCorrectionDialog(
                              reservation,
                              doctorLabel,
                              "booked",
                            )
                          }
                          className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {messages.reception.buttons.reopen}
                        </button>
                        <button
                          type="button"
                          disabled={isUpdating}
                          aria-label={messages.reception.ariaActions.completeAt(
                            reservation.time,
                          )}
                          onClick={() =>
                            onOpenCorrectionDialog(
                              reservation,
                              doctorLabel,
                              "completed",
                            )
                          }
                          className="rounded-md border border-emerald-300 bg-emerald-50 px-2 py-1 text-xs font-medium text-emerald-900 hover:bg-emerald-100 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {messages.reception.buttons.complete}
                        </button>
                      </>
                    ) : null}

                    {isUpdating ? (
                      <span
                        role="status"
                        className="text-xs font-medium text-slate-500"
                      >
                        {messages.reception.buttons.updatingStatus}
                      </span>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

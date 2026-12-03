import type { FormEvent, RefObject } from "react";
import type { Doctor } from "../../api/types";
import { messages } from "../../i18n/messages";
import type {
  BookingDraftState,
  BookingFieldErrors,
  BookingFieldKey,
} from "./types";

export interface BookingFormRefs {
  doctorSelect: RefObject<HTMLSelectElement | null>;
  addDoctorButton: RefObject<HTMLButtonElement | null>;
  dateInput: RefObject<HTMLInputElement | null>;
  timeInput: RefObject<HTMLInputElement | null>;
  patientNameInput: RefObject<HTMLInputElement | null>;
  phoneInput: RefObject<HTMLInputElement | null>;
  roomInput: RefObject<HTMLInputElement | null>;
}

export interface BookingFormProps {
  draft: BookingDraftState;
  activeDoctors: readonly Doctor[];
  isLoadingDoctors: boolean;
  doctorsLoadError: string | null;
  doctorNotice: string | null;
  todayCairo: string;
  fieldErrors: BookingFieldErrors;
  formError: string | null;
  isSubmitting: boolean;
  refs: BookingFormRefs;
  onFieldChange: <K extends keyof BookingDraftState>(
    field: K,
    value: BookingDraftState[K],
    clearErrorKey?: BookingFieldKey,
  ) => void;
  onOpenAddDoctor: () => void;
  onRetryDoctors: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}

export function BookingForm({
  draft,
  activeDoctors,
  isLoadingDoctors,
  doctorsLoadError,
  doctorNotice,
  todayCairo,
  fieldErrors,
  formError,
  isSubmitting,
  refs,
  onFieldChange,
  onOpenAddDoctor,
  onRetryDoctors,
  onSubmit,
}: BookingFormProps) {
  return (
    <section
      aria-labelledby="reception-booking-heading"
      className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs text-start"
    >
      <h3
        id="reception-booking-heading"
        className="text-base font-semibold text-slate-900"
      >
        {messages.reception.bookingSectionTitle}
      </h3>

      <form
        noValidate
        onSubmit={onSubmit}
        className="mt-4 space-y-4"
      >
        {formError ? (
          <div
            role="alert"
            className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-900"
          >
            {formError}
          </div>
        ) : null}

        {doctorsLoadError ? (
          <div
            role="alert"
            className="flex items-center justify-between gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-900"
          >
            <span>
              {messages.reception.states.doctorsLoadError} {doctorsLoadError}
            </span>
            <button
              type="button"
              onClick={onRetryDoctors}
              className="shrink-0 rounded border border-rose-300 bg-white px-2 py-1 font-medium text-rose-900 hover:bg-rose-100"
            >
              {messages.app.retry}
            </button>
          </div>
        ) : null}

        <div>
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor="booking-doctor"
              className="block text-sm font-medium text-slate-800"
            >
              {messages.reception.fields.doctor}
            </label>
            <button
              ref={refs.addDoctorButton}
              type="button"
              onClick={onOpenAddDoctor}
              className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              {messages.reception.buttons.addDoctor}
            </button>
          </div>
          <select
            ref={refs.doctorSelect}
            id="booking-doctor"
            dir="auto"
            value={draft.doctorId}
            disabled={isSubmitting || isLoadingDoctors}
            aria-invalid={fieldErrors.doctorId ? "true" : undefined}
            aria-describedby={
              fieldErrors.doctorId ? "booking-doctor-error" : undefined
            }
            onChange={(event) => {
              onFieldChange("doctorId", event.target.value, "doctorId");
            }}
            className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/20 disabled:bg-slate-50"
          >
            <option value="">
              {isLoadingDoctors
                ? messages.reception.states.loadingDoctors
                : messages.reception.fields.selectDoctorPlaceholder}
            </option>
            {activeDoctors.map((doctor) => (
              <option key={doctor.id} value={String(doctor.id)}>
                {messages.reception.doctorOptionLabel(
                  doctor.name,
                  doctor.specialty,
                )}
              </option>
            ))}
          </select>
          {fieldErrors.doctorId ? (
            <p
              id="booking-doctor-error"
              role="alert"
              className="mt-1 text-xs text-rose-700"
            >
              {fieldErrors.doctorId}
            </p>
          ) : null}
          {doctorNotice ? (
            <p role="status" className="mt-1 text-xs text-amber-800">
              {doctorNotice}
            </p>
          ) : null}
          {!isLoadingDoctors && !doctorsLoadError && activeDoctors.length === 0 ? (
            <p className="mt-1 text-xs text-slate-600">
              {messages.reception.states.noActiveDoctors}
            </p>
          ) : null}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label
              htmlFor="booking-date"
              className="block text-sm font-medium text-slate-800"
            >
              {messages.reception.fields.date}
            </label>
            <input
              ref={refs.dateInput}
              id="booking-date"
              type="date"
              dir="ltr"
              min={todayCairo}
              value={draft.date}
              disabled={isSubmitting}
              aria-invalid={fieldErrors.date ? "true" : undefined}
              aria-describedby={
                fieldErrors.date ? "booking-date-error" : undefined
              }
              onChange={(event) => {
                onFieldChange("date", event.target.value, "date");
              }}
              className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/20 disabled:bg-slate-50"
            />
            {fieldErrors.date ? (
              <p
                id="booking-date-error"
                role="alert"
                className="mt-1 text-xs text-rose-700"
              >
                {fieldErrors.date}
              </p>
            ) : null}
          </div>

          <div>
            <label
              htmlFor="booking-time"
              className="block text-sm font-medium text-slate-800"
            >
              {messages.reception.fields.time}
            </label>
            <input
              ref={refs.timeInput}
              id="booking-time"
              type="time"
              dir="ltr"
              value={draft.time}
              disabled={isSubmitting}
              aria-invalid={fieldErrors.time ? "true" : undefined}
              aria-describedby={
                fieldErrors.time ? "booking-time-error" : undefined
              }
              onChange={(event) => {
                onFieldChange("time", event.target.value, "time");
              }}
              className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/20 disabled:bg-slate-50"
            />
            {fieldErrors.time ? (
              <p
                id="booking-time-error"
                role="alert"
                className="mt-1 text-xs text-rose-700"
              >
                {fieldErrors.time}
              </p>
            ) : null}
          </div>
        </div>

        <div>
          <label
            htmlFor="booking-patient-name"
            className="block text-sm font-medium text-slate-800"
          >
            {messages.reception.fields.patientName}
          </label>
          <input
            ref={refs.patientNameInput}
            id="booking-patient-name"
            type="text"
            dir="auto"
            value={draft.patientName}
            disabled={isSubmitting}
            aria-invalid={fieldErrors.patientName ? "true" : undefined}
            aria-describedby={
              fieldErrors.patientName ? "booking-patient-name-error" : undefined
            }
            onChange={(event) => {
              onFieldChange("patientName", event.target.value, "patientName");
            }}
            className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/20 disabled:bg-slate-50"
          />
          {fieldErrors.patientName ? (
            <p
              id="booking-patient-name-error"
              role="alert"
              className="mt-1 text-xs text-rose-700"
            >
              {fieldErrors.patientName}
            </p>
          ) : null}
        </div>

        <div>
          <label
            htmlFor="booking-phone"
            className="block text-sm font-medium text-slate-800"
          >
            {messages.reception.fields.phone}
          </label>
          <input
            ref={refs.phoneInput}
            id="booking-phone"
            type="tel"
            dir="ltr"
            value={draft.phone}
            disabled={isSubmitting}
            aria-invalid={fieldErrors.phone ? "true" : undefined}
            aria-describedby={
              fieldErrors.phone ? "booking-phone-error" : undefined
            }
            onChange={(event) => {
              onFieldChange("phone", event.target.value, "phone");
            }}
            className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/20 disabled:bg-slate-50"
          />
          {fieldErrors.phone ? (
            <p
              id="booking-phone-error"
              role="alert"
              className="mt-1 text-xs text-rose-700"
            >
              {fieldErrors.phone}
            </p>
          ) : null}
        </div>

        <div>
          <label
            htmlFor="booking-room"
            className="block text-sm font-medium text-slate-800"
          >
            {messages.reception.fields.room}
          </label>
          <input
            ref={refs.roomInput}
            id="booking-room"
            type="text"
            dir="auto"
            value={draft.room}
            disabled={isSubmitting}
            aria-invalid={fieldErrors.room ? "true" : undefined}
            aria-describedby={fieldErrors.room ? "booking-room-error" : undefined}
            onChange={(event) => {
              onFieldChange("room", event.target.value, "room");
            }}
            className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/20 disabled:bg-slate-50"
          />
          {fieldErrors.room ? (
            <p
              id="booking-room-error"
              role="alert"
              className="mt-1 text-xs text-rose-700"
            >
              {fieldErrors.room}
            </p>
          ) : null}
        </div>

        <button
          type="submit"
          disabled={isSubmitting}
          className="w-full rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-medium text-white hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isSubmitting
            ? messages.reception.buttons.bookingInProgress
            : messages.reception.buttons.bookAppointment}
        </button>
      </form>
    </section>
  );
}

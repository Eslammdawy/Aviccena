import type { FormEvent, RefObject } from "react";
import type {
  Doctor,
  PatientSource,
  PaymentMethod,
  Reservation,
} from "../../api/types";
import { messages } from "../../i18n/messages";
import {
  formatBasisPointsPercent,
  formatEgp,
} from "../../utils/billingFormat";
import { calculateClientSplitPreview } from "../../utils/billingSplit";
import type {
  NewBillFieldErrors,
  NewBillFieldKey,
  NewBillValidationResult,
} from "../../utils/billingValidation";
import type {
  BillSavedBannerInfo,
  BillingDateMode,
  NewBillDraftState,
} from "./types";

const PATIENT_SOURCE_ORDER: readonly PatientSource[] = [
  "doctor_referral",
  "clinic",
  "vezeeta",
];

const PAYMENT_METHOD_ORDER: readonly PaymentMethod[] = [
  "cash",
  "card",
  "insurance",
  "bank_transfer",
];

export interface NewBillFormRefs {
  doctorSelect: RefObject<HTMLSelectElement | null>;
  amountInput: RefObject<HTMLInputElement | null>;
  clinicPercentInput: RefObject<HTMLInputElement | null>;
  vezeetaPercentInput: RefObject<HTMLInputElement | null>;
  saveButton: RefObject<HTMLButtonElement | null>;
}

export interface NewBillCardProps {
  draft: NewBillDraftState;
  effectiveLatestDate: string;
  viewingMode: BillingDateMode;
  viewingSingleDate: string;
  activeDoctors: readonly Doctor[];
  isLoadingDoctors: boolean;
  doctorsLoadError: string | null;
  bookings: readonly Reservation[];
  isLoadingBookings: boolean;
  bookingsLoadError: string | null;
  billedReservationRefs: ReadonlySet<string>;
  validation: NewBillValidationResult;
  touchedFields: Readonly<Partial<Record<NewBillFieldKey, boolean>>>;
  serverFieldErrors: NewBillFieldErrors;
  formError: string | null;
  savedBanner: BillSavedBannerInfo | null;
  dateChangedNotice: string | null;
  matchingBillFound: boolean;
  isSubmitting: boolean;
  refs: NewBillFormRefs;
  onReturnToSingleDay: () => void;
  onFormFocus: () => void;
  onRetryDoctors: () => void;
  onRetryBookings: () => void;
  onDoctorChange: (doctorId: string) => void;
  onBookingChange: (reservationId: number | null) => void;
  onAmountChange: (value: string) => void;
  onPatientSourceChange: (source: PatientSource) => void;
  onClinicPercentChange: (value: string) => void;
  onVezeetaPercentChange: (value: string) => void;
  onPaymentMethodChange: (method: PaymentMethod) => void;
  onFieldBlur: (field: NewBillFieldKey) => void;
  onOpenConfirmSave: () => void;
  onRequestClearForm: () => void;
  onRetryLocked: () => void;
  onRequestDiscardLocked: () => void;
  onStartNewBillAfterKeyReuse: () => void;
  onDismissSavedBanner: () => void;
  onDismissDateChangedNotice: () => void;
}

function shouldShowFieldError(
  field: NewBillFieldKey,
  rawValue: string,
  validationError: string | undefined,
  serverError: string | undefined,
  touched: boolean,
): string | undefined {
  if (serverError) {
    return serverError;
  }
  if (!validationError) {
    return undefined;
  }
  if (touched || rawValue.trim().length > 0) {
    return validationError;
  }
  return undefined;
}

export function NewBillCard({
  draft,
  effectiveLatestDate,
  viewingMode,
  viewingSingleDate,
  activeDoctors,
  isLoadingDoctors,
  doctorsLoadError,
  bookings,
  isLoadingBookings,
  bookingsLoadError,
  billedReservationRefs,
  validation,
  touchedFields,
  serverFieldErrors,
  formError,
  savedBanner,
  dateChangedNotice,
  matchingBillFound,
  isSubmitting,
  refs,
  onReturnToSingleDay,
  onFormFocus,
  onRetryDoctors,
  onRetryBookings,
  onDoctorChange,
  onBookingChange,
  onAmountChange,
  onPatientSourceChange,
  onClinicPercentChange,
  onVezeetaPercentChange,
  onPaymentMethodChange,
  onFieldBlur,
  onOpenConfirmSave,
  onRequestClearForm,
  onRetryLocked,
  onRequestDiscardLocked,
  onStartNewBillAfterKeyReuse,
  onDismissSavedBanner,
  onDismissDateChangedNotice,
}: NewBillCardProps) {
  const locked = draft.lockedState;
  const isLocked = locked !== null;
  const isOtherSingleDay =
    viewingMode === "single" && viewingSingleDate !== effectiveLatestDate;
  const isRangeMode = viewingMode === "range";

  const preview =
    validation.parsedAmount !== null &&
    draft.patientSource !== null &&
    validation.parsedClinicRateBp !== null &&
    validation.parsedPlatformRateBp !== null
      ? calculateClientSplitPreview({
          amount: validation.parsedAmount,
          patientSource: draft.patientSource,
          clinicRateBp: validation.parsedClinicRateBp,
          platformRateBp: validation.parsedPlatformRateBp,
        })
      : { valid: false as const };

  const doctorError = shouldShowFieldError(
    "doctorId",
    draft.doctorId,
    validation.fieldErrors.doctorId,
    serverFieldErrors.doctorId,
    Boolean(touchedFields.doctorId),
  );
  const amountError = shouldShowFieldError(
    "amount",
    draft.amountInput,
    validation.fieldErrors.amount,
    serverFieldErrors.amount,
    Boolean(touchedFields.amount),
  );
  const patientSourceError = shouldShowFieldError(
    "patientSource",
    draft.patientSource ?? "",
    validation.fieldErrors.patientSource,
    serverFieldErrors.patientSource,
    Boolean(touchedFields.patientSource),
  );
  const clinicPercentError = shouldShowFieldError(
    "clinicPercent",
    draft.clinicPercentInput,
    validation.fieldErrors.clinicPercent,
    serverFieldErrors.clinicPercent,
    Boolean(touchedFields.clinicPercent),
  );
  const vezeetaPercentError =
    draft.patientSource === "vezeeta"
      ? shouldShowFieldError(
          "vezeetaPercent",
          draft.vezeetaPercentInput,
          validation.fieldErrors.vezeetaPercent,
          serverFieldErrors.vezeetaPercent,
          Boolean(touchedFields.vezeetaPercent) ||
            Boolean(validation.fieldErrors.vezeetaPercent),
        )
      : undefined;
  const paymentMethodError = shouldShowFieldError(
    "paymentMethod",
    draft.paymentMethod ?? "",
    validation.fieldErrors.paymentMethod,
    serverFieldErrors.paymentMethod,
    Boolean(touchedFields.paymentMethod),
  );

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (isLocked || isSubmitting || !validation.isValid) {
      return;
    }
    onOpenConfirmSave();
  };

  const renderLockedBanner = () => {
    if (!locked) {
      return null;
    }

    if (locked.keyReusedError) {
      return (
        <div
          role="alert"
          data-testid="new-bill-locked-banner"
          className="space-y-3 rounded-lg border border-rose-200 bg-rose-50 p-3.5 text-sm text-rose-950"
        >
          <p className="font-medium">{messages.errors.IDEMPOTENCY_KEY_REUSED}</p>
          <button
            type="button"
            onClick={onStartNewBillAfterKeyReuse}
            className="rounded-lg bg-rose-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-800"
          >
            {messages.billing.newBill.buttons.startNewBill}
          </button>
        </div>
      );
    }

    return (
      <div
        role="alert"
        data-testid="new-bill-locked-banner"
        className="space-y-3 rounded-lg border border-amber-300 bg-amber-50 p-3.5 text-sm text-amber-950"
      >
        <div>
          <p className="font-semibold">
            {messages.billing.newBill.ambiguous.bannerTitle}
          </p>
          <p className="mt-1 text-xs text-amber-900">
            {messages.billing.newBill.ambiguous.bannerGuidance}
          </p>
        </div>

        {locked.startedOnEarlierDay ? (
          <p className="rounded border border-amber-300 bg-white/80 px-2.5 py-1.5 text-xs font-medium text-amber-950">
            {messages.billing.newBill.ambiguous.startedOnEarlierDayNote}
          </p>
        ) : null}

        {matchingBillFound ? (
          <p
            data-testid="matching-bill-hint"
            className="rounded border border-teal-200 bg-teal-50 px-2.5 py-1.5 text-xs font-medium text-teal-950"
          >
            {messages.billing.newBill.ambiguous.matchingBillHint}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={isSubmitting}
            onClick={onRetryLocked}
            className="rounded-lg bg-teal-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {isSubmitting
              ? messages.billing.newBill.buttons.savingBill
              : messages.billing.newBill.buttons.retry}
          </button>
          <button
            type="button"
            disabled={isSubmitting}
            onClick={onRequestDiscardLocked}
            className="rounded-lg border border-amber-400 bg-white px-3 py-1.5 text-xs font-medium text-amber-950 hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {messages.billing.newBill.buttons.discardAndStartNew}
          </button>
        </div>
      </div>
    );
  };

  return (
    <section
      aria-labelledby="new-bill-heading"
      className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs text-start"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3
          id="new-bill-heading"
          className="text-base font-semibold text-slate-900"
        >
          {messages.billing.newBill.heading}
        </h3>
        <p className="text-xs font-medium text-slate-600">
          {messages.billing.newBill.recordedForTodayPrefix}{" "}
          <span dir="ltr" className="font-semibold text-slate-900">
            {effectiveLatestDate}
          </span>
        </p>
      </div>

      {dateChangedNotice ? (
        <div
          role="status"
          className="mt-3 flex items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950"
        >
          <span>{dateChangedNotice}</span>
          <button
            type="button"
            onClick={onDismissDateChangedNotice}
            className="shrink-0 rounded border border-amber-300 bg-white px-2 py-0.5 text-xs font-medium text-amber-900 hover:bg-amber-100"
          >
            {messages.app.dismiss}
          </button>
        </div>
      ) : null}

      {isRangeMode ? (
        <div className="mt-4 space-y-3">
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">
            <p>{messages.billing.newBill.rangeModeNote}</p>
            <button
              type="button"
              onClick={onReturnToSingleDay}
              className="mt-3 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-100"
            >
              {messages.billing.newBill.returnToSingleDay}
            </button>
          </div>
          {renderLockedBanner()}
        </div>
      ) : (
        <div className="mt-4 space-y-4">
          {isOtherSingleDay ? (
            <div
              role="status"
              className="rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-950"
            >
              {messages.billing.newBill.viewingOtherDateNotice(
                viewingSingleDate,
              )}
            </div>
          ) : null}

          {savedBanner ? (
            <div
              role="status"
              data-testid="new-bill-success-banner"
              className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-950"
            >
              <div className="space-y-1">
                <p className="font-semibold">
                  {messages.billing.newBill.notices.billSavedTitle}
                </p>
                <p>
                  {messages.billing.newBill.notices.referenceLabel}:{" "}
                  <span dir="ltr" className="font-mono font-semibold">
                    {savedBanner.reference}
                  </span>
                </p>
                <p className="flex flex-wrap gap-x-3 gap-y-0.5">
                  <span>
                    {messages.billing.newBill.notices.amountLabel}:{" "}
                    <span dir="ltr" className="font-semibold">
                      {formatEgp(savedBanner.amount)}
                    </span>
                  </span>
                  <span>
                    {messages.billing.newBill.notices.clinicLabel}:{" "}
                    <span dir="ltr">{formatEgp(savedBanner.clinicAmount)}</span>
                  </span>
                  <span>
                    {messages.billing.newBill.notices.vezeetaLabel}:{" "}
                    <span dir="ltr">
                      {formatEgp(savedBanner.platformAmount)}
                    </span>
                  </span>
                  <span>
                    {messages.billing.newBill.notices.doctorLabel}:{" "}
                    <span dir="ltr">{formatEgp(savedBanner.doctorAmount)}</span>
                  </span>
                </p>
                {savedBanner.filtersChanged ? (
                  <p className="font-medium text-emerald-900">
                    {savedBanner.clearedFilters
                      ? messages.billing.newBill.notices
                          .switchedToTodayAndClearedFilters
                      : messages.billing.newBill.notices.switchedToToday}
                  </p>
                ) : null}
              </div>
              <button
                type="button"
                onClick={onDismissSavedBanner}
                className="shrink-0 rounded border border-emerald-300 bg-white px-2 py-1 text-xs font-medium text-emerald-900 hover:bg-emerald-100"
              >
                {messages.app.dismiss}
              </button>
            </div>
          ) : null}

          {renderLockedBanner()}

          {formError && !isLocked ? (
            <div
              role="alert"
              className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-900"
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

          <form
            noValidate
            onFocus={onFormFocus}
            onSubmit={handleSubmit}
            className="space-y-4"
          >
            {/* Doctor */}
            <div>
              <label
                htmlFor="new-bill-doctor"
                className="block text-sm font-medium text-slate-800"
              >
                {messages.billing.newBill.fields.doctor}
              </label>
              <select
                ref={refs.doctorSelect}
                id="new-bill-doctor"
                dir="auto"
                value={draft.doctorId}
                disabled={isLocked || isSubmitting || isLoadingDoctors}
                aria-invalid={doctorError ? "true" : undefined}
                aria-describedby={
                  doctorError ? "new-bill-doctor-error" : undefined
                }
                onChange={(event) => onDoctorChange(event.target.value)}
                onBlur={() => onFieldBlur("doctorId")}
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/20 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500"
              >
                <option value="">
                  {isLoadingDoctors
                    ? messages.reception.states.loadingDoctors
                    : messages.billing.newBill.fields.selectDoctorPlaceholder}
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
              {doctorError ? (
                <p
                  id="new-bill-doctor-error"
                  role="alert"
                  className="mt-1 text-xs text-rose-700"
                >
                  {doctorError}
                </p>
              ) : null}
              {!isLoadingDoctors &&
              !doctorsLoadError &&
              activeDoctors.length === 0 ? (
                <p className="mt-1 text-xs text-slate-600">
                  {messages.billing.newBill.fields.noActiveDoctors}
                </p>
              ) : null}
            </div>

            {/* Booking (optional) */}
            <fieldset
              disabled={isLocked || isSubmitting}
              className="rounded-lg border border-slate-200 p-3"
            >
              <legend className="px-1 text-xs font-semibold text-slate-700">
                {messages.billing.newBill.fields.bookingLegend}
              </legend>

              <div className="space-y-1.5">
                <label className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm text-slate-800 hover:bg-slate-50">
                  <input
                    type="radio"
                    name="new-bill-booking"
                    value=""
                    checked={draft.reservationId === null}
                    onChange={() => onBookingChange(null)}
                    className="h-4 w-4 border-slate-300 text-teal-700 focus:ring-2 focus:ring-teal-600"
                  />
                  <span>{messages.billing.newBill.fields.walkInOption}</span>
                </label>

                {draft.doctorId !== "" ? (
                  isLoadingBookings ? (
                    <p
                      role="status"
                      className="px-2 py-1.5 text-xs text-slate-600"
                    >
                      {messages.billing.newBill.fields.loadingBookings}
                    </p>
                  ) : bookingsLoadError ? (
                    <div
                      role="alert"
                      className="flex items-center justify-between gap-2 rounded-md border border-rose-200 bg-rose-50 px-2.5 py-2 text-xs text-rose-900"
                    >
                      <span>
                        {messages.billing.newBill.fields.bookingsLoadError}{" "}
                        {bookingsLoadError}
                      </span>
                      <button
                        type="button"
                        disabled={isLocked || isSubmitting}
                        onClick={onRetryBookings}
                        className="shrink-0 rounded border border-rose-300 bg-white px-2 py-0.5 font-medium text-rose-900 hover:bg-rose-100 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {messages.app.retry}
                      </button>
                    </div>
                  ) : bookings.length === 0 ? (
                    <p className="px-2 py-1.5 text-xs text-slate-600">
                      {messages.billing.newBill.fields.noBookingsForDoctor}
                    </p>
                  ) : (
                    <div className="max-h-56 space-y-1 overflow-y-auto pe-1">
                      {bookings.map((res) => {
                        const isBilled = billedReservationRefs.has(
                          res.reference,
                        );
                        const isNonBookedStatus =
                          res.status === "completed" ||
                          res.status === "no_show";

                        return (
                          <label
                            key={res.id}
                            className="flex cursor-pointer items-start gap-2 rounded-md border border-slate-100 px-2 py-1.5 text-xs hover:bg-slate-50"
                          >
                            <input
                              type="radio"
                              name="new-bill-booking"
                              value={String(res.id)}
                              aria-label={`${res.time} ${res.reference}`}
                              checked={draft.reservationId === res.id}
                              onChange={() => onBookingChange(res.id)}
                              className="mt-0.5 h-4 w-4 shrink-0 border-slate-300 text-teal-700 focus:ring-2 focus:ring-teal-600"
                            />
                            <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
                              <span
                                dir="ltr"
                                className="shrink-0 font-medium tabular-nums text-slate-900"
                              >
                                {res.time}
                              </span>
                              <bdi
                                dir="auto"
                                className="min-w-0 break-words font-medium text-slate-800"
                              >
                                {res.patientName}
                              </bdi>
                              <span
                                dir="ltr"
                                className="shrink-0 font-mono text-slate-600"
                              >
                                {res.reference}
                              </span>
                              {isNonBookedStatus ? (
                                <span className="shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700">
                                  {messages.reception.statuses[res.status]}
                                </span>
                              ) : null}
                              {isBilled ? (
                                <span className="shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-900">
                                  {messages.billing.newBill.fields.billedTag}
                                </span>
                              ) : null}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  )
                ) : null}
              </div>
            </fieldset>

            {/* Amount */}
            <div>
              <label
                htmlFor="new-bill-amount"
                className="block text-sm font-medium text-slate-800"
              >
                {messages.billing.newBill.fields.amount}
              </label>
              <input
                ref={refs.amountInput}
                id="new-bill-amount"
                type="text"
                inputMode="numeric"
                dir="ltr"
                value={draft.amountInput}
                disabled={isLocked || isSubmitting}
                placeholder={messages.billing.newBill.fields.amountPlaceholder}
                aria-invalid={amountError ? "true" : undefined}
                aria-describedby={
                  amountError ? "new-bill-amount-error" : undefined
                }
                onChange={(event) => onAmountChange(event.target.value)}
                onBlur={() => onFieldBlur("amount")}
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/20 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500"
              />
              {amountError ? (
                <p
                  id="new-bill-amount-error"
                  role="alert"
                  className="mt-1 text-xs text-rose-700"
                >
                  {amountError}
                </p>
              ) : null}
            </div>

            {/* Patient source */}
            <fieldset disabled={isLocked || isSubmitting}>
              <legend className="text-sm font-medium text-slate-800">
                {messages.billing.newBill.fields.patientSourceLegend}
              </legend>
              <div className="mt-1.5 grid grid-cols-1 gap-2 sm:grid-cols-3">
                {PATIENT_SOURCE_ORDER.map((source) => (
                  <label
                    key={source}
                    className="flex cursor-pointer items-center gap-2 rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50"
                  >
                    <input
                      type="radio"
                      name="new-bill-patient-source"
                      value={source}
                      checked={draft.patientSource === source}
                      onChange={() => onPatientSourceChange(source)}
                      onBlur={() => onFieldBlur("patientSource")}
                      className="h-4 w-4 border-slate-300 text-teal-700 focus:ring-2 focus:ring-teal-600"
                    />
                    <span>{messages.billing.patientSources[source]}</span>
                  </label>
                ))}
              </div>
              {patientSourceError ? (
                <p role="alert" className="mt-1 text-xs text-rose-700">
                  {patientSourceError}
                </p>
              ) : null}
            </fieldset>

            {/* Percentages */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="new-bill-clinic-percent"
                  className="block text-sm font-medium text-slate-800"
                >
                  {messages.billing.newBill.fields.clinicPercent}
                </label>
                <input
                  ref={refs.clinicPercentInput}
                  id="new-bill-clinic-percent"
                  type="text"
                  inputMode="decimal"
                  dir="ltr"
                  value={draft.clinicPercentInput}
                  disabled={isLocked || isSubmitting}
                  placeholder={
                    messages.billing.newBill.fields.clinicPercentPlaceholder
                  }
                  aria-invalid={clinicPercentError ? "true" : undefined}
                  aria-describedby={
                    clinicPercentError
                      ? "new-bill-clinic-percent-error"
                      : undefined
                  }
                  onChange={(event) => onClinicPercentChange(event.target.value)}
                  onBlur={() => onFieldBlur("clinicPercent")}
                  className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/20 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500"
                />
                {clinicPercentError ? (
                  <p
                    id="new-bill-clinic-percent-error"
                    role="alert"
                    className="mt-1 text-xs text-rose-700"
                  >
                    {clinicPercentError}
                  </p>
                ) : null}
              </div>

              {draft.patientSource === "vezeeta" ? (
                <div>
                  <label
                    htmlFor="new-bill-vezeeta-percent"
                    className="block text-sm font-medium text-slate-800"
                  >
                    {messages.billing.newBill.fields.vezeetaPercent}
                  </label>
                  <input
                    ref={refs.vezeetaPercentInput}
                    id="new-bill-vezeeta-percent"
                    type="text"
                    inputMode="decimal"
                    dir="ltr"
                    value={draft.vezeetaPercentInput}
                    disabled={isLocked || isSubmitting}
                    placeholder={
                      messages.billing.newBill.fields.vezeetaPercentPlaceholder
                    }
                    aria-invalid={vezeetaPercentError ? "true" : undefined}
                    aria-describedby={
                      vezeetaPercentError
                        ? "new-bill-vezeeta-percent-error"
                        : undefined
                    }
                    onChange={(event) =>
                      onVezeetaPercentChange(event.target.value)
                    }
                    onBlur={() => onFieldBlur("vezeetaPercent")}
                    className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/20 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500"
                  />
                  {vezeetaPercentError ? (
                    <p
                      id="new-bill-vezeeta-percent-error"
                      role="alert"
                      className="mt-1 text-xs text-rose-700"
                    >
                      {vezeetaPercentError}
                    </p>
                  ) : null}
                </div>
              ) : null}
            </div>

            {/* Payment method */}
            <fieldset disabled={isLocked || isSubmitting}>
              <legend className="text-sm font-medium text-slate-800">
                {messages.billing.newBill.fields.paymentMethodLegend}
              </legend>
              <div className="mt-1.5 grid grid-cols-2 gap-2">
                {PAYMENT_METHOD_ORDER.map((method) => (
                  <label
                    key={method}
                    className="flex cursor-pointer items-center gap-2 rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50"
                  >
                    <input
                      type="radio"
                      name="new-bill-payment-method"
                      value={method}
                      checked={draft.paymentMethod === method}
                      onChange={() => onPaymentMethodChange(method)}
                      onBlur={() => onFieldBlur("paymentMethod")}
                      className="h-4 w-4 border-slate-300 text-teal-700 focus:ring-2 focus:ring-teal-600"
                    />
                    <span>{messages.billing.paymentMethods[method]}</span>
                  </label>
                ))}
              </div>
              {paymentMethodError ? (
                <p role="alert" className="mt-1 text-xs text-rose-700">
                  {paymentMethodError}
                </p>
              ) : null}
            </fieldset>

            {/* Live split preview */}
            <div
              data-testid="new-bill-live-preview"
              className="rounded-lg border border-slate-200 bg-slate-50 p-3.5"
            >
              <p className="text-xs font-semibold text-slate-700">
                {messages.billing.newBill.preview.label}
              </p>
              <dl className="mt-2.5 grid grid-cols-2 gap-2 text-xs">
                <div>
                  <dt className="text-slate-500">
                    {messages.billing.newBill.preview.amountLabel}
                  </dt>
                  <dd
                    dir="ltr"
                    className="mt-0.5 font-semibold tabular-nums text-slate-900"
                  >
                    {validation.parsedAmount !== null
                      ? formatEgp(validation.parsedAmount)
                      : messages.billing.newBill.preview.placeholder}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-500">
                    {messages.billing.newBill.preview.clinicLabel}
                  </dt>
                  <dd
                    dir="ltr"
                    className="mt-0.5 font-semibold tabular-nums text-slate-900"
                  >
                    {preview.valid
                      ? `${formatEgp(preview.clinicAmount)} (${formatBasisPointsPercent(preview.clinicRateBp)})`
                      : messages.billing.newBill.preview.placeholder}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-500">
                    {messages.billing.newBill.preview.vezeetaLabel}
                  </dt>
                  <dd
                    dir="ltr"
                    className="mt-0.5 font-semibold tabular-nums text-slate-900"
                  >
                    {preview.valid
                      ? `${formatEgp(preview.platformAmount)} (${formatBasisPointsPercent(preview.platformRateBp)})`
                      : messages.billing.newBill.preview.placeholder}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-500">
                    {messages.billing.newBill.preview.doctorLabel}
                  </dt>
                  <dd
                    dir="ltr"
                    className="mt-0.5 font-semibold tabular-nums text-slate-900"
                  >
                    {preview.valid
                      ? `${formatEgp(preview.doctorAmount)} (${formatBasisPointsPercent(preview.doctorRateBp)})`
                      : messages.billing.newBill.preview.placeholder}
                  </dd>
                </div>
              </dl>
            </div>

            {!isLocked && validation.missingFieldLabels.length > 0 ? (
              <p className="text-xs text-slate-600">
                {messages.billing.newBill.missingFieldsPrefix}{" "}
                <span className="font-medium text-slate-800">
                  {validation.missingFieldLabels.join(", ")}
                </span>
              </p>
            ) : null}

            {!isLocked ? (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  ref={refs.saveButton}
                  type="submit"
                  disabled={!validation.isValid || isSubmitting || isLoadingDoctors}
                  className="flex-1 rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-medium text-white hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {isSubmitting
                    ? messages.billing.newBill.buttons.savingBill
                    : messages.billing.newBill.buttons.saveBill}
                </button>
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={onRequestClearForm}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {messages.billing.newBill.buttons.clearForm}
                </button>
              </div>
            ) : null}
          </form>
        </div>
      )}
    </section>
  );
}

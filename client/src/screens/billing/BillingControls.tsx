import type { PaymentMethod, UserRole } from "../../api/types";
import { messages } from "../../i18n/messages";
import type {
  BillingDateMode,
  BillingFiltersState,
  DoctorFilterOption,
} from "./types";

const PAYMENT_METHOD_ORDER: readonly PaymentMethod[] = [
  "cash",
  "card",
  "insurance",
  "bank_transfer",
];

export interface BillingControlsProps {
  userRole: UserRole;
  filters: BillingFiltersState;
  effectiveEarliestDate: string | null;
  effectiveLatestDate: string;
  rangeValidationError: string | null;
  doctorOptions: readonly DoctorFilterOption[];
  isReloading: boolean;
  onModeChange: (mode: BillingDateMode) => void;
  onSingleDateChange: (nextDate: string) => void;
  onShiftSingleDate: (deltaDays: number) => void;
  onResetToday: () => void;
  onFromDateChange: (nextFromDate: string) => void;
  onToDateChange: (nextToDate: string) => void;
  onDoctorFilterChange: (doctorId: number | null) => void;
  onPaymentMethodFilterChange: (paymentMethod: PaymentMethod | null) => void;
  onIncludeVoidedChange: (includeVoided: boolean) => void;
  onRefresh: () => void;
}

export function BillingControls({
  userRole,
  filters,
  effectiveEarliestDate,
  effectiveLatestDate,
  rangeValidationError,
  doctorOptions,
  isReloading,
  onModeChange,
  onSingleDateChange,
  onShiftSingleDate,
  onResetToday,
  onFromDateChange,
  onToDateChange,
  onDoctorFilterChange,
  onPaymentMethodFilterChange,
  onIncludeVoidedChange,
  onRefresh,
}: BillingControlsProps) {
  const isManager = userRole === "manager";
  const isRangeMode = isManager && filters.mode === "range";

  const isPrevDisabled =
    effectiveEarliestDate !== null &&
    filters.singleDate <= effectiveEarliestDate;
  const isNextDisabled = filters.singleDate >= effectiveLatestDate;
  const isTodayDisabled = filters.singleDate === effectiveLatestDate;

  return (
    <section
      aria-labelledby="billing-filters-heading"
      className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs text-start"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3
          id="billing-filters-heading"
          className="text-base font-semibold text-slate-900"
        >
          {messages.billing.filtersSectionTitle}
        </h3>

        <div className="flex flex-wrap items-center gap-2">
          {isManager ? (
            <div
              role="group"
              aria-label={messages.billing.modeLabel}
              className="inline-flex rounded-lg border border-slate-300 bg-slate-50 p-0.5"
            >
              <button
                type="button"
                aria-pressed={!isRangeMode}
                onClick={() => onModeChange("single")}
                className={
                  !isRangeMode
                    ? "rounded-md bg-white px-2.5 py-1 text-xs font-semibold text-slate-900 shadow-xs"
                    : "rounded-md px-2.5 py-1 text-xs font-medium text-slate-600 hover:text-slate-900"
                }
              >
                {messages.billing.singleDayMode}
              </button>
              <button
                type="button"
                aria-pressed={isRangeMode}
                onClick={() => onModeChange("range")}
                className={
                  isRangeMode
                    ? "rounded-md bg-white px-2.5 py-1 text-xs font-semibold text-slate-900 shadow-xs"
                    : "rounded-md px-2.5 py-1 text-xs font-medium text-slate-600 hover:text-slate-900"
                }
              >
                {messages.billing.dateRangeMode}
              </button>
            </div>
          ) : null}

          <button
            type="button"
            disabled={isReloading}
            onClick={onRefresh}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isReloading
              ? messages.billing.buttons.refreshing
              : messages.billing.buttons.refresh}
          </button>
        </div>
      </div>

      {!isRangeMode ? (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={isPrevDisabled}
            onClick={() => onShiftSingleDate(-1)}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {messages.billing.buttons.previousDay}
          </button>

          <label htmlFor="billing-date-picker" className="sr-only">
            {messages.billing.filters.dateLabel}
          </label>
          <input
            id="billing-date-picker"
            type="date"
            dir="ltr"
            aria-label={messages.billing.filters.dateLabel}
            min={effectiveEarliestDate ?? undefined}
            max={effectiveLatestDate}
            value={filters.singleDate}
            onChange={(event) => {
              if (event.target.value) {
                onSingleDateChange(event.target.value);
              }
            }}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-900 shadow-xs focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/20"
          />

          <button
            type="button"
            disabled={isTodayDisabled}
            onClick={onResetToday}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {messages.billing.buttons.today}
          </button>

          <button
            type="button"
            disabled={isNextDisabled}
            onClick={() => onShiftSingleDate(1)}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {messages.billing.buttons.nextDay}
          </button>
        </div>
      ) : (
        <div className="mt-4 space-y-2">
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <label
                htmlFor="billing-from-date-picker"
                className="block text-xs font-medium text-slate-600"
              >
                {messages.billing.filters.fromDateLabel}
              </label>
              <input
                id="billing-from-date-picker"
                type="date"
                dir="ltr"
                max={effectiveLatestDate}
                value={filters.fromDate}
                aria-invalid={rangeValidationError !== null}
                aria-describedby={
                  rangeValidationError !== null
                    ? "billing-range-validation-hint"
                    : undefined
                }
                onChange={(event) => {
                  onFromDateChange(event.target.value);
                }}
                className="mt-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-900 shadow-xs focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/20"
              />
            </div>

            <div>
              <label
                htmlFor="billing-to-date-picker"
                className="block text-xs font-medium text-slate-600"
              >
                {messages.billing.filters.toDateLabel}
              </label>
              <input
                id="billing-to-date-picker"
                type="date"
                dir="ltr"
                max={effectiveLatestDate}
                value={filters.toDate}
                aria-invalid={rangeValidationError !== null}
                aria-describedby={
                  rangeValidationError !== null
                    ? "billing-range-validation-hint"
                    : undefined
                }
                onChange={(event) => {
                  onToDateChange(event.target.value);
                }}
                className="mt-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-900 shadow-xs focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/20"
              />
            </div>
          </div>

          {rangeValidationError !== null ? (
            <p
              id="billing-range-validation-hint"
              role="alert"
              className="text-xs font-medium text-rose-700"
            >
              {rangeValidationError}
            </p>
          ) : null}
        </div>
      )}

      <div className="mt-4 grid grid-cols-1 gap-3 border-t border-slate-200 pt-4 sm:grid-cols-2 lg:grid-cols-3">
        <div>
          <label
            htmlFor="billing-doctor-filter"
            className="block text-xs font-medium text-slate-600"
          >
            {messages.billing.filters.doctorLabel}
          </label>
          <select
            id="billing-doctor-filter"
            dir="auto"
            value={filters.doctorId === null ? "" : String(filters.doctorId)}
            onChange={(event) => {
              const raw = event.target.value;
              onDoctorFilterChange(raw === "" ? null : Number(raw));
            }}
            className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 shadow-xs focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/20"
          >
            <option value="">{messages.billing.filters.allDoctors}</option>
            {doctorOptions.map((doctor) => {
              const baseLabel = doctor.specialty
                ? `${doctor.name} (${doctor.specialty})`
                : doctor.name;
              return (
                <option key={doctor.id} value={String(doctor.id)}>
                  {doctor.active
                    ? baseLabel
                    : `${baseLabel} — ${messages.billing.list.inactiveDoctorTag}`}
                </option>
              );
            })}
          </select>
        </div>

        <div>
          <label
            htmlFor="billing-payment-method-filter"
            className="block text-xs font-medium text-slate-600"
          >
            {messages.billing.filters.paymentMethodLabel}
          </label>
          <select
            id="billing-payment-method-filter"
            value={filters.paymentMethod ?? ""}
            onChange={(event) => {
              const raw = event.target.value;
              onPaymentMethodFilterChange(
                raw === "" ? null : (raw as PaymentMethod),
              );
            }}
            className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 shadow-xs focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/20"
          >
            <option value="">
              {messages.billing.filters.allPaymentMethods}
            </option>
            {PAYMENT_METHOD_ORDER.map((method) => (
              <option key={method} value={method}>
                {messages.billing.paymentMethods[method]}
              </option>
            ))}
          </select>
        </div>

        {isManager ? (
          <div className="flex items-end pb-1">
            <label className="inline-flex cursor-pointer items-center gap-2 text-sm font-medium text-slate-700">
              <input
                type="checkbox"
                checked={filters.includeVoided}
                onChange={(event) => {
                  onIncludeVoidedChange(event.target.checked);
                }}
                className="h-4 w-4 rounded border-slate-300 text-teal-700 focus:ring-teal-600"
              />
              <span>{messages.billing.filters.showVoidedLabel}</span>
            </label>
          </div>
        ) : null}
      </div>
    </section>
  );
}

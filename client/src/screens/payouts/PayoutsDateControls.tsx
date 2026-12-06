import { messages } from "../../i18n/messages";

export interface PayoutsDateControlsProps {
  selectedDate: string;
  effectiveEarliestDate: string | null;
  effectiveLatestDate: string;
  isReloading: boolean;
  onDateChange: (nextDate: string) => void;
  onShiftDate: (deltaDays: number) => void;
  onResetToday: () => void;
  onRefresh: () => void;
}

export function PayoutsDateControls({
  selectedDate,
  effectiveEarliestDate,
  effectiveLatestDate,
  isReloading,
  onDateChange,
  onShiftDate,
  onResetToday,
  onRefresh,
}: PayoutsDateControlsProps) {
  const isPrevDisabled =
    effectiveEarliestDate !== null && selectedDate <= effectiveEarliestDate;
  const isNextDisabled = selectedDate >= effectiveLatestDate;
  const isTodayDisabled = selectedDate === effectiveLatestDate;

  return (
    <section
      aria-labelledby="payouts-date-controls-heading"
      className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs text-start"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3
          id="payouts-date-controls-heading"
          className="text-base font-semibold text-slate-900"
        >
          {messages.payouts.dateSectionTitle}
        </h3>

        <button
          type="button"
          disabled={isReloading}
          onClick={onRefresh}
          className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {isReloading
            ? messages.payouts.buttons.refreshing
            : messages.payouts.buttons.refresh}
        </button>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={isPrevDisabled}
          onClick={() => onShiftDate(-1)}
          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {messages.payouts.buttons.previousDay}
        </button>

        <label htmlFor="payouts-date-picker" className="sr-only">
          {messages.payouts.filters.dateLabel}
        </label>
        <input
          id="payouts-date-picker"
          type="date"
          dir="ltr"
          aria-label={messages.payouts.filters.dateLabel}
          min={effectiveEarliestDate ?? undefined}
          max={effectiveLatestDate}
          value={selectedDate}
          onChange={(event) => {
            if (event.target.value) {
              onDateChange(event.target.value);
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
          {messages.payouts.buttons.today}
        </button>

        <button
          type="button"
          disabled={isNextDisabled}
          onClick={() => onShiftDate(1)}
          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {messages.payouts.buttons.nextDay}
        </button>
      </div>
    </section>
  );
}

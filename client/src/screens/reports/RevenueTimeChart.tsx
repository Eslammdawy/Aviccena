import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { RevenueReportDayRow, RevenueReportTotals } from "../../api/types";
import { messages } from "../../i18n/messages";
import { formatEgp } from "../../utils/billingFormat";
import {
  buildRevenueChartModel,
  formatRevenueShare,
} from "../../utils/revenueReport";
import type { RevenueChartViewMode } from "./types";

const SVG_WIDTH = 720;
const SVG_HEIGHT = 260;
const PAD_LEFT = 88;
const PAD_RIGHT = 24;
const PAD_TOP = 28;
const PAD_BOTTOM = 44;
const PLOT_WIDTH = SVG_WIDTH - PAD_LEFT - PAD_RIGHT;
const PLOT_HEIGHT = SVG_HEIGHT - PAD_TOP - PAD_BOTTOM;

export interface RevenueTimeChartProps {
  byDay: readonly RevenueReportDayRow[];
  totals: RevenueReportTotals;
  viewMode: RevenueChartViewMode;
  onToggleViewMode: () => void;
}

export function RevenueTimeChart({
  byDay,
  totals,
  viewMode,
  onToggleViewMode,
}: RevenueTimeChartProps) {
  const model = useMemo(
    () => buildRevenueChartModel(byDay, totals.totalAmount),
    [byDay, totals.totalAmount],
  );

  const [activeBarIndex, setActiveBarIndex] = useState(0);
  const [inspectedBarIndex, setInspectedBarIndex] = useState<number | null>(
    null,
  );
  const [liveReadoutText, setLiveReadoutText] = useState("");
  const barRefs = useRef<Array<SVGGElement | null>>([]);

  useEffect(() => {
    setActiveBarIndex(0);
    setInspectedBarIndex(null);
    setLiveReadoutText("");
  }, [byDay]);

  const chartHeading =
    model.grouping === "day"
      ? messages.reports.revenue.chart.byDayHeading
      : messages.reports.revenue.chart.byMonthHeading;

  const periodColHeader =
    model.grouping === "day"
      ? messages.reports.revenue.chart.dateColumn
      : messages.reports.revenue.chart.monthColumn;

  const tableCaption =
    model.grouping === "day"
      ? messages.reports.revenue.chart.tableCaptionDay
      : messages.reports.revenue.chart.tableCaptionMonth;

  const buildReadoutForIndex = (index: number): string => {
    const bucket = model.buckets[index];
    if (!bucket) {
      return "";
    }
    return messages.reports.revenue.chart.readoutLabel(
      bucket.label,
      formatEgp(bucket.totalAmount),
      bucket.billCount,
      formatRevenueShare(bucket.totalAmount, totals.totalAmount),
    );
  };

  const moveFocusToBar = (nextIndex: number): void => {
    if (model.buckets.length === 0) {
      return;
    }
    const clamped = Math.max(0, Math.min(model.buckets.length - 1, nextIndex));
    setActiveBarIndex(clamped);
    setInspectedBarIndex(clamped);
    setLiveReadoutText(buildReadoutForIndex(clamped));
    barRefs.current[clamped]?.focus();
  };

  const handleBarKeyDown = (
    event: KeyboardEvent<SVGGElement>,
    index: number,
  ): void => {
    switch (event.key) {
      case "ArrowRight":
      case "ArrowDown":
        event.preventDefault();
        moveFocusToBar(Math.min(model.buckets.length - 1, index + 1));
        break;
      case "ArrowLeft":
      case "ArrowUp":
        event.preventDefault();
        moveFocusToBar(Math.max(0, index - 1));
        break;
      case "Home":
        event.preventDefault();
        moveFocusToBar(0);
        break;
      case "End":
        event.preventDefault();
        moveFocusToBar(model.buckets.length - 1);
        break;
      case "Escape":
        event.preventDefault();
        setInspectedBarIndex(null);
        setLiveReadoutText("");
        break;
      default:
        break;
    }
  };

  const topTick = model.yTicks[model.yTicks.length - 1] ?? 2;
  const safeActiveIndex =
    model.buckets.length > 0
      ? Math.min(activeBarIndex, model.buckets.length - 1)
      : 0;
  const currentReadoutText =
    inspectedBarIndex !== null && model.buckets[inspectedBarIndex]
      ? buildReadoutForIndex(inspectedBarIndex)
      : messages.reports.revenue.chart.readoutPrompt;

  return (
    <section
      aria-labelledby="revenue-chart-heading"
      className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-xs text-start"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2
          id="revenue-chart-heading"
          className="text-base font-semibold text-slate-900"
        >
          {chartHeading}
        </h2>

        <button
          type="button"
          aria-pressed={viewMode === "table"}
          onClick={onToggleViewMode}
          className={
            viewMode === "table"
              ? "rounded-lg border-2 border-teal-700 bg-teal-50 px-3 py-1.5 text-xs font-semibold text-teal-950"
              : "rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          }
        >
          {messages.reports.revenue.chart.viewAsTableButton}
        </button>
      </div>

      <div
        id="revenue-chart-summary"
        data-testid="revenue-chart-summary"
        className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-800"
      >
        {totals.totalAmount === 0 ? (
          <span>{messages.reports.revenue.chart.noRevenueSummary}</span>
        ) : (
          <>
            <span dir="ltr" className="font-semibold">
              {messages.reports.revenue.chart.summaryTotal(
                formatEgp(totals.totalAmount),
              )}
            </span>
            {model.grouping === "month" && model.highestMonth !== null ? (
              <span dir="ltr">
                {messages.reports.revenue.chart.summaryHighestMonth(
                  model.highestMonth.label,
                  formatEgp(model.highestMonth.amount),
                )}
              </span>
            ) : null}
            {model.highestDay !== null ? (
              <span dir="ltr">
                {messages.reports.revenue.chart.summaryHighestDay(
                  model.highestDay.label,
                  formatEgp(model.highestDay.amount),
                )}
              </span>
            ) : null}
          </>
        )}
      </div>

      {viewMode === "chart" ? (
        <div className="space-y-2">
          <p id="revenue-chart-table-hint" className="sr-only">
            {messages.reports.revenue.chart.groupAriaDescription}
          </p>

          <div
            dir="ltr"
            role="group"
            aria-label={chartHeading}
            aria-describedby="revenue-chart-summary revenue-chart-table-hint"
            data-testid="revenue-chart-group"
            className="rounded-lg border border-slate-200 bg-white p-3"
          >
            <svg
              viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
              className="h-auto w-full overflow-visible"
            >
              {/* Y-axis gridlines and whole-EGP ticks */}
              {model.yTicks.map((tick) => {
                const y =
                  PAD_TOP +
                  PLOT_HEIGHT -
                  Math.round((tick / topTick) * PLOT_HEIGHT);
                return (
                  <g key={tick} data-y-tick={tick}>
                    <line
                      x1={PAD_LEFT}
                      x2={SVG_WIDTH - PAD_RIGHT}
                      y1={y}
                      y2={y}
                      stroke={tick === 0 ? "#64748b" : "#e2e8f0"}
                      strokeWidth={tick === 0 ? 1.5 : 1}
                    />
                    <text
                      x={PAD_LEFT - 8}
                      y={y + 4}
                      textAnchor="end"
                      fill="#475569"
                      fontSize="11"
                    >
                      {formatEgp(tick)}
                    </text>
                  </g>
                );
              })}

              {/* Bars */}
              {model.buckets.map((bucket, idx) => {
                const slotWidth =
                  model.buckets.length > 0
                    ? PLOT_WIDTH / model.buckets.length
                    : PLOT_WIDTH;
                const barWidth = Math.max(
                  2,
                  Math.min(36, Math.floor(slotWidth * 0.72)),
                );
                const slotX = PAD_LEFT + idx * slotWidth;
                const barX = Math.round(slotX + (slotWidth - barWidth) / 2);
                const isZero = bucket.totalAmount === 0;
                const isHighest = idx === model.highestBucketIndex;
                const isInspected = idx === inspectedBarIndex;

                const barHeight = isZero
                  ? 3
                  : Math.max(
                      4,
                      Math.round((bucket.totalAmount / topTick) * PLOT_HEIGHT),
                    );
                const barY = PAD_TOP + PLOT_HEIGHT - barHeight;
                const xAxisLabel = model.xAxisLabels.get(idx);

                return (
                  <g key={bucket.key}>
                    <g
                      ref={(el) => {
                        barRefs.current[idx] = el;
                      }}
                      role="button"
                      tabIndex={idx === safeActiveIndex ? 0 : -1}
                      aria-label={messages.reports.revenue.chart.barAriaLabel(
                        bucket.label,
                        formatEgp(bucket.totalAmount),
                        bucket.billCount,
                        isHighest,
                      )}
                      data-bar-index={idx}
                      data-bar-key={bucket.key}
                      data-highest={isHighest ? "true" : undefined}
                      onFocus={() => {
                        setActiveBarIndex(idx);
                        setInspectedBarIndex(idx);
                        setLiveReadoutText(buildReadoutForIndex(idx));
                      }}
                      onMouseEnter={() => {
                        setInspectedBarIndex(idx);
                      }}
                      onMouseLeave={() => {
                        setInspectedBarIndex((prev) =>
                          prev === idx ? null : prev,
                        );
                      }}
                      onTouchStart={() => {
                        setActiveBarIndex(idx);
                        setInspectedBarIndex(idx);
                      }}
                      onClick={() => {
                        setActiveBarIndex(idx);
                        setInspectedBarIndex(idx);
                        setLiveReadoutText(buildReadoutForIndex(idx));
                      }}
                      onKeyDown={(event) => handleBarKeyDown(event, idx)}
                      className="cursor-pointer focus:outline-none"
                    >
                      <title>
                        {messages.reports.revenue.chart.barAriaLabel(
                          bucket.label,
                          formatEgp(bucket.totalAmount),
                          bucket.billCount,
                          isHighest,
                        )}
                      </title>

                      {/* Full-height transparent hit area for reliable touch & hover */}
                      <rect
                        x={slotX}
                        y={PAD_TOP}
                        width={slotWidth}
                        height={PLOT_HEIGHT}
                        fill="transparent"
                      />

                      {isInspected ? (
                        <rect
                          x={Math.max(PAD_LEFT, barX - 3)}
                          y={PAD_TOP}
                          width={barWidth + 6}
                          height={PLOT_HEIGHT}
                          fill="#f1f5f9"
                          stroke="#0f172a"
                          strokeWidth={1}
                          strokeDasharray="3 2"
                          rx={2}
                        />
                      ) : null}

                      {isZero ? (
                        <rect
                          x={barX}
                          y={barY}
                          width={barWidth}
                          height={3}
                          fill="#94a3b8"
                          stroke="#475569"
                          strokeWidth={1}
                          strokeDasharray="2 1"
                          data-zero-marker="true"
                        />
                      ) : (
                        <rect
                          x={barX}
                          y={barY}
                          width={barWidth}
                          height={barHeight}
                          fill={isHighest ? "#115e59" : "#0f766e"}
                          stroke={isHighest ? "#0f172a" : "#115e59"}
                          strokeWidth={isHighest ? 2.5 : 1}
                          rx={2}
                        />
                      )}

                      {isHighest ? (
                        <text
                          x={barX + barWidth / 2}
                          y={Math.max(12, barY - 6)}
                          textAnchor="middle"
                          fill="#0f172a"
                          fontSize="11"
                          fontWeight="700"
                          data-highest-label="true"
                        >
                          {messages.reports.revenue.chart.highestLabel}
                        </text>
                      ) : null}
                    </g>

                    {xAxisLabel !== undefined ? (
                      <text
                        x={barX + barWidth / 2}
                        y={PAD_TOP + PLOT_HEIGHT + 20}
                        textAnchor="middle"
                        fill="#475569"
                        fontSize="11"
                        data-x-tick={idx}
                      >
                        {xAxisLabel}
                      </text>
                    ) : null}
                  </g>
                );
              })}
            </svg>
          </div>

          <p
            dir="ltr"
            data-testid="chart-readout"
            className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700"
          >
            {currentReadoutText}
          </p>

          <div
            aria-live="polite"
            data-testid="chart-live-region"
            className="sr-only"
          >
            {liveReadoutText}
          </div>
        </div>
      ) : (
        <table className="block w-full border-collapse text-start text-sm md:table">
          <caption className="sr-only">{tableCaption}</caption>
          <thead className="hidden border-b border-slate-200 text-xs font-semibold text-slate-500 md:table-header-group">
            <tr>
              <th scope="col" className="px-3 py-2 text-start">
                {periodColHeader}
              </th>
              <th scope="col" className="px-3 py-2 text-start">
                {messages.reports.revenue.tables.columns.bills}
              </th>
              <th scope="col" className="px-3 py-2 text-start">
                {messages.reports.revenue.tables.columns.total}
              </th>
              <th scope="col" className="px-3 py-2 text-start">
                {messages.reports.revenue.tables.columns.clinic}
              </th>
              <th scope="col" className="px-3 py-2 text-start">
                {messages.reports.revenue.tables.columns.vezeetaFees}
              </th>
              <th scope="col" className="px-3 py-2 text-start">
                {messages.reports.revenue.tables.columns.doctorsShares}
              </th>
            </tr>
          </thead>
          <tbody className="block space-y-2 md:table-row-group md:divide-y md:divide-slate-200 md:space-y-0">
            {model.buckets.map((bucket) => (
              <tr
                key={bucket.key}
                className="block rounded-lg border border-slate-200 bg-white p-3 md:table-row md:rounded-none md:border-x-0 md:border-t-0 md:p-0"
              >
                <th
                  scope="row"
                  className="flex items-center justify-between gap-2 pb-1 text-start font-medium text-slate-900 md:table-cell md:px-3 md:py-2"
                >
                  <span
                    aria-hidden="true"
                    className="text-xs font-medium text-slate-500 md:hidden"
                  >
                    {periodColHeader}
                  </span>
                  <span dir="ltr">{bucket.label}</span>
                </th>
                <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
                  <span
                    aria-hidden="true"
                    className="text-xs font-medium text-slate-500 md:hidden"
                  >
                    {messages.reports.revenue.tables.columns.bills}
                  </span>
                  <span dir="ltr" className="tabular-nums text-slate-800">
                    {bucket.billCount}
                  </span>
                </td>
                <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
                  <span
                    aria-hidden="true"
                    className="text-xs font-medium text-slate-500 md:hidden"
                  >
                    {messages.reports.revenue.tables.columns.total}
                  </span>
                  <span dir="ltr" className="tabular-nums text-slate-900">
                    {formatEgp(bucket.totalAmount)}
                  </span>
                </td>
                <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
                  <span
                    aria-hidden="true"
                    className="text-xs font-medium text-slate-500 md:hidden"
                  >
                    {messages.reports.revenue.tables.columns.clinic}
                  </span>
                  <span dir="ltr" className="tabular-nums text-slate-700">
                    {formatEgp(bucket.clinicAmount)}
                  </span>
                </td>
                <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
                  <span
                    aria-hidden="true"
                    className="text-xs font-medium text-slate-500 md:hidden"
                  >
                    {messages.reports.revenue.tables.columns.vezeetaFees}
                  </span>
                  <span dir="ltr" className="tabular-nums text-slate-700">
                    {formatEgp(bucket.platformAmount)}
                  </span>
                </td>
                <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
                  <span
                    aria-hidden="true"
                    className="text-xs font-medium text-slate-500 md:hidden"
                  >
                    {messages.reports.revenue.tables.columns.doctorsShares}
                  </span>
                  <span dir="ltr" className="tabular-nums text-slate-900">
                    {formatEgp(bucket.doctorAmount)}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot className="mt-2 block border-t-2 border-slate-300 bg-slate-50 font-semibold md:mt-0 md:table-footer-group">
            <tr className="block rounded-lg border border-slate-200 p-3 md:table-row md:rounded-none md:border-none md:p-0">
              <th
                scope="row"
                className="flex items-center justify-between gap-2 pb-1 text-start text-slate-900 md:table-cell md:px-3 md:py-2"
              >
                <span
                  aria-hidden="true"
                  className="text-xs font-medium text-slate-500 md:hidden"
                >
                  {periodColHeader}
                </span>
                <span>{messages.reports.revenue.tables.totalRowLabel}</span>
              </th>
              <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
                <span
                  aria-hidden="true"
                  className="text-xs font-medium text-slate-500 md:hidden"
                >
                  {messages.reports.revenue.tables.columns.bills}
                </span>
                <span dir="ltr" className="tabular-nums text-slate-900">
                  {totals.billCount}
                </span>
              </td>
              <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
                <span
                  aria-hidden="true"
                  className="text-xs font-medium text-slate-500 md:hidden"
                >
                  {messages.reports.revenue.tables.columns.total}
                </span>
                <span dir="ltr" className="tabular-nums text-slate-900">
                  {formatEgp(totals.totalAmount)}
                </span>
              </td>
              <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
                <span
                  aria-hidden="true"
                  className="text-xs font-medium text-slate-500 md:hidden"
                >
                  {messages.reports.revenue.tables.columns.clinic}
                </span>
                <span dir="ltr" className="tabular-nums text-slate-900">
                  {formatEgp(totals.clinicAmount)}
                </span>
              </td>
              <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
                <span
                  aria-hidden="true"
                  className="text-xs font-medium text-slate-500 md:hidden"
                >
                  {messages.reports.revenue.tables.columns.vezeetaFees}
                </span>
                <span dir="ltr" className="tabular-nums text-slate-900">
                  {formatEgp(totals.platformAmount)}
                </span>
              </td>
              <td className="flex items-center justify-between gap-2 py-0.5 md:table-cell md:px-3 md:py-2">
                <span
                  aria-hidden="true"
                  className="text-xs font-medium text-slate-500 md:hidden"
                >
                  {messages.reports.revenue.tables.columns.doctorsShares}
                </span>
                <span dir="ltr" className="tabular-nums text-slate-900">
                  {formatEgp(totals.doctorAmount)}
                </span>
              </td>
            </tr>
          </tfoot>
        </table>
      )}
    </section>
  );
}

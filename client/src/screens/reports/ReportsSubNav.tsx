import { Link, useMatch } from "react-router-dom";
import { messages } from "../../i18n/messages";

export function ReportsSubNav() {
  const isRevenue = useMatch({ path: "/reports/revenue", end: true }) !== null;
  const isPayouts = useMatch({ path: "/reports/payouts", end: true }) !== null;

  return (
    <nav
      aria-label={messages.reports.subNav.ariaLabel}
      className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-xs text-start"
    >
      <Link
        to="/reports/revenue"
        aria-current={isRevenue ? "page" : undefined}
        className={
          isRevenue
            ? "rounded-lg border-2 border-teal-700 bg-teal-50 px-3 py-1.5 text-xs font-semibold text-teal-950 underline decoration-2 underline-offset-4"
            : "rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
        }
      >
        {messages.reports.subNav.revenueLink}
      </Link>
      <Link
        to="/reports/payouts"
        aria-current={isPayouts ? "page" : undefined}
        className={
          isPayouts
            ? "rounded-lg border-2 border-teal-700 bg-teal-50 px-3 py-1.5 text-xs font-semibold text-teal-950 underline decoration-2 underline-offset-4"
            : "rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
        }
      >
        {messages.reports.subNav.payoutBalancesLink}
      </Link>
    </nav>
  );
}

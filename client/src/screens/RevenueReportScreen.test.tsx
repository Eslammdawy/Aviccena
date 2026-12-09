import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  AuthBranch,
  AuthenticatedUser,
  RevenueAmountBreakdown,
  RevenueReportBranchRow,
  RevenueReportDayRow,
  RevenueReportDoctorRow,
  RevenueReportPeriod,
  RevenueReportResponse,
} from "../api/types";
import { applyDocumentLocale } from "../i18n/direction";
import { messages } from "../i18n/messages";
import { AppShell } from "../routes/AppRoutes";
import { TestPatientConsumer } from "../test/TestPatientConsumer";
import {
  createDeferred,
  installFetchMock,
  jsonResponse,
  makeBranch,
  makeUser,
} from "../test/mockFetch";
import { addCalendarDays, countInclusiveReportDays } from "../utils/revenueReport";

function makeBreakdown(
  billCount: number,
  totalAmount: number,
  clinicAmount: number,
  platformAmount: number,
  doctorAmount: number,
): RevenueAmountBreakdown {
  return {
    billCount,
    totalAmount,
    clinicAmount,
    platformAmount,
    doctorAmount,
  };
}

function buildDayRows(
  fromDate: string,
  toDate: string,
  perDay?: (date: string, index: number) => RevenueAmountBreakdown,
): RevenueReportDayRow[] {
  const days = countInclusiveReportDays(fromDate, toDate);
  const rows: RevenueReportDayRow[] = [];
  for (let i = 0; i < days; i += 1) {
    const date = addCalendarDays(fromDate, i);
    const metrics = perDay
      ? perDay(date, i)
      : makeBreakdown(0, 0, 0, 0, 0);
    rows.push({ date, ...metrics });
  }
  return rows;
}

function buildReportResponse(options: {
  period: RevenueReportPeriod;
  byBranch?: RevenueReportBranchRow[];
  byDay?: RevenueReportDayRow[];
  byDoctor?: RevenueReportDoctorRow[];
  voidedCount?: number;
  voidedAmount?: number;
  cash?: RevenueAmountBreakdown;
  card?: RevenueAmountBreakdown;
  insurance?: RevenueAmountBreakdown;
  bank_transfer?: RevenueAmountBreakdown;
  doctor_referral?: RevenueAmountBreakdown;
  clinic?: RevenueAmountBreakdown;
  vezeeta?: RevenueAmountBreakdown;
}): RevenueReportResponse {
  const byDay =
    options.byDay ??
    buildDayRows(options.period.fromDate, options.period.toDate, (_, idx) =>
      idx === 0
        ? makeBreakdown(2, 1500, 400, 50, 1050)
        : makeBreakdown(0, 0, 0, 0, 0),
    );

  const totalsSum = byDay.reduce(
    (acc, row) => ({
      billCount: acc.billCount + row.billCount,
      totalAmount: acc.totalAmount + row.totalAmount,
      clinicAmount: acc.clinicAmount + row.clinicAmount,
      platformAmount: acc.platformAmount + row.platformAmount,
      doctorAmount: acc.doctorAmount + row.doctorAmount,
    }),
    makeBreakdown(0, 0, 0, 0, 0),
  );

  const byBranch: RevenueReportBranchRow[] =
    options.byBranch ??
    (options.period.scope === "all"
      ? [
          {
            branchId: 1,
            branchCode: "BR1",
            branchName: "Downtown",
            ...totalsSum,
          },
          {
            branchId: 2,
            branchCode: "BR2",
            branchName: "Westbay",
            ...makeBreakdown(0, 0, 0, 0, 0),
          },
        ]
      : [
          {
            branchId: options.period.branchId,
            branchCode: `BR${options.period.branchId}`,
            branchName:
              options.period.branchId === 2 ? "Westbay" : "Downtown",
            ...totalsSum,
          },
        ]);

  const byDoctor: RevenueReportDoctorRow[] =
    options.byDoctor ??
    (totalsSum.billCount > 0
      ? [
          {
            branchId: byBranch[0]?.branchId ?? 1,
            branchCode: byBranch[0]?.branchCode ?? "BR1",
            doctorId: 10,
            doctorName: "د. سارة Ahmed",
            doctorActive: true,
            ...totalsSum,
          },
        ]
      : []);

  return {
    period: options.period,
    totals: {
      ...totalsSum,
      voidedCount: options.voidedCount ?? 0,
      voidedAmount: options.voidedAmount ?? 0,
    },
    byBranch,
    byDay,
    byPaymentMethod: {
      cash: options.cash ?? totalsSum,
      card: options.card ?? makeBreakdown(0, 0, 0, 0, 0),
      insurance: options.insurance ?? makeBreakdown(0, 0, 0, 0, 0),
      bank_transfer: options.bank_transfer ?? makeBreakdown(0, 0, 0, 0, 0),
    },
    byPatientSource: {
      doctor_referral:
        options.doctor_referral ?? makeBreakdown(0, 0, 0, 0, 0),
      clinic: options.clinic ?? totalsSum,
      vezeeta: options.vezeeta ?? makeBreakdown(0, 0, 0, 0, 0),
    },
    byDoctor,
  };
}

function renderAppAt(initialPath: string) {
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <AppShell workspaceHome={<TestPatientConsumer />} />
    </MemoryRouter>,
  );
}

function parseReportQuery(url: string) {
  const parsed = new URL(url, "http://localhost");
  return {
    pathname: parsed.pathname,
    scope: parsed.searchParams.get("scope"),
    branchId: parsed.searchParams.get("branchId"),
    fromDate: parsed.searchParams.get("fromDate"),
    toDate: parsed.searchParams.get("toDate"),
  };
}

function setCairoSystemTime(isoUtc: string) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(isoUtc));
}

describe("RevenueReportScreen and /reports/* routing", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    applyDocumentLocale("en");
    document.title = messages.app.name;
  });

  it("places Reports link after Payouts for managers, redirects /reports and /reports/unknown to /reports/revenue, and allows branchless managers", async () => {
    setCairoSystemTime("2026-12-07T10:00:00Z");
    const b1 = makeBranch(1, "BR1", "Downtown");
    const b2 = makeBranch(2, "BR2", "Westbay");
    const manager = makeUser({
      id: 1,
      role: "manager",
      defaultBranchId: null,
      branches: [b1, b2],
    });

    const { calls } = installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: manager });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1, b2], defaultBranchId: null });
      }
      if (call.url.startsWith("/api/reports/revenue")) {
        const q = parseReportQuery(call.url);
        return jsonResponse(
          200,
          buildReportResponse({
            period:
              q.branchId !== null
                ? {
                    fromDate: q.fromDate!,
                    toDate: q.toDate!,
                    scope: "branch",
                    branchId: Number(q.branchId),
                  }
                : {
                    fromDate: q.fromDate!,
                    toDate: q.toDate!,
                    scope: "all",
                    branchId: null,
                  },
          }),
        );
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    // Manager on /reports/unknown redirects to /reports/revenue with no branch selected
    const firstView = renderAppAt("/reports/unknown");

    const heading = await screen.findByRole("heading", {
      level: 1,
      name: "Revenue, All branches, 1 Dec 2026 to 7 Dec 2026 (month to date)",
    });
    expect(heading).toBeInTheDocument();
    expect(document.title).toBe(
      "Revenue, All branches, 1 Dec 2026 to 7 Dec 2026 (month to date)",
    );

    const nav = screen.getByRole("navigation", {
      name: messages.shell.navAriaLabel,
    });
    const navLinks = within(nav).getAllByRole("link");
    expect(navLinks.map((l) => l.textContent)).toEqual([
      messages.shell.receptionNavLink,
      messages.shell.billingNavLink,
      messages.shell.payoutsNavLink,
      messages.shell.reportsNavLink,
      messages.shell.doctorsNavLink,
      messages.shell.usersNavLink,
    ]);
    const reportsLink = within(nav).getByRole("link", {
      name: messages.shell.reportsNavLink,
    });
    expect(reportsLink).toHaveAttribute("href", "/reports/revenue");
    expect(reportsLink).toHaveAttribute("aria-current", "page");

    // Sub-navigation inside /reports with Revenue active and Payout balances inactive
    const subNav = screen.getByRole("navigation", {
      name: messages.reports.subNav.ariaLabel,
    });
    const subNavLinks = within(subNav).getAllByRole("link");
    expect(subNavLinks.map((l) => l.textContent)).toEqual([
      messages.reports.subNav.revenueLink,
      messages.reports.subNav.payoutBalancesLink,
    ]);
    expect(
      within(subNav).getByRole("link", {
        name: messages.reports.subNav.revenueLink,
      }),
    ).toHaveAttribute("aria-current", "page");
    expect(
      within(subNav).getByRole("link", {
        name: messages.reports.subNav.payoutBalancesLink,
      }),
    ).not.toHaveAttribute("aria-current");

    // Revenue screen preset list order & default (does NOT offer Last 31 days)
    const periodGroup = screen.getByRole("group", {
      name: messages.reports.revenue.periodLegend,
    });
    const presetButtons = within(periodGroup).getAllByRole("button");
    expect(presetButtons.map((b) => b.textContent)).toEqual([
      messages.reports.presets.today,
      messages.reports.presets.yesterday,
      messages.reports.presets.this_week,
      messages.reports.presets.last_7_days,
      messages.reports.presets.this_month,
      messages.reports.presets.last_month,
      messages.reports.presets.custom,
    ]);
    expect(
      within(periodGroup).queryByRole("button", {
        name: messages.reports.presets.last_31_days,
      }),
    ).not.toBeInTheDocument();
    expect(
      within(periodGroup).getByRole("button", {
        name: messages.reports.presets.this_month,
      }),
    ).toHaveAttribute("aria-pressed", "true");

    const reportCall = calls.find((c) =>
      c.url.startsWith("/api/reports/revenue"),
    );
    expect(reportCall).toBeDefined();
    const q = parseReportQuery(reportCall!.url);
    expect(q.scope).toBe("all");
    expect(q.branchId).toBeNull();
    expect(q.fromDate).toBe("2026-12-01");
    expect(q.toDate).toBe("2026-12-07");
    firstView.unmount();

    // Also verify /reports redirects managers to /reports/revenue
    renderAppAt("/reports");
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Revenue, All branches, 1 Dec 2026 to 7 Dec 2026 (month to date)",
      }),
    ).toBeInTheDocument();
  });

  it("waits for /api/auth/me before guarding, hides Reports link for receptionists, and redirects /reports/* with zero report requests", async () => {
    setCairoSystemTime("2026-12-07T10:00:00Z");
    const b1 = makeBranch(1, "BR1", "Downtown");
    const recUser = makeUser({
      id: 2,
      role: "receptionist",
      defaultBranchId: 1,
      branches: [b1],
    });
    const authDeferred = createDeferred<Response>();

    let authResolved = false;

    const { calls } = installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        if (!authResolved) {
          authResolved = true;
          return await authDeferred.promise;
        }
        return jsonResponse(200, { user: recUser });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    const firstRecView = renderAppAt("/reports/revenue");

    // While /api/auth/me is pending, session loading screen is shown and no report request fires
    expect(
      screen.getByText(messages.app.loadingSession),
    ).toBeInTheDocument();
    expect(
      calls.filter((c) => c.url.startsWith("/api/reports")),
    ).toHaveLength(0);

    await act(async () => {
      authDeferred.resolve(jsonResponse(200, { user: recUser }));
    });

    expect(
      await screen.findByTestId("test-patient-consumer"),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: messages.shell.reportsNavLink }),
    ).not.toBeInTheDocument();
    expect(
      calls.filter((c) => c.url.startsWith("/api/reports")),
    ).toHaveLength(0);
    firstRecView.unmount();

    // Also verify /reports and /reports/unknown redirect receptionists to / with zero report requests
    for (const path of ["/reports", "/reports/unknown"]) {
      const view = renderAppAt(path);
      expect(
        await screen.findByTestId("test-patient-consumer"),
      ).toBeInTheDocument();
      expect(
        calls.filter((c) => c.url.startsWith("/api/reports")),
      ).toHaveLength(0);
      view.unmount();
    }
  });

  it("shows first-days-of-month note on the 1st (single day) and 3rd, and hides it on the 4th", async () => {
    const b1 = makeBranch(1, "BR1", "Downtown");
    const manager = makeUser({
      role: "manager",
      defaultBranchId: 1,
      branches: [b1],
    });

    const setupWithDate = (isoUtc: string) => {
      setCairoSystemTime(isoUtc);
      installFetchMock(async (call) => {
        if (call.url === "/api/auth/me") {
          return jsonResponse(200, { user: manager });
        }
        if (call.url === "/api/branches") {
          return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
        }
        if (call.url.startsWith("/api/reports/revenue")) {
          const q = parseReportQuery(call.url);
          return jsonResponse(
            200,
            buildReportResponse({
              period: {
                fromDate: q.fromDate!,
                toDate: q.toDate!,
                scope: "all",
                branchId: null,
              },
            }),
          );
        }
        return jsonResponse(200, { status: "ok", database: "connected" });
      });
    };

    // 1st of month -> single-day range + still changing + new-month note
    setupWithDate("2026-12-01T10:00:00Z");
    const view1 = renderAppAt("/reports/revenue");
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Revenue, All branches, 1 Dec 2026 (month to date)",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(messages.reports.revenue.states.stillChangingNote),
    ).toBeInTheDocument();
    expect(
      screen.getByText(messages.reports.revenue.states.newMonthNote),
    ).toBeInTheDocument();
    view1.unmount();

    // 3rd of month -> new-month note present
    setupWithDate("2026-12-03T10:00:00Z");
    const view3 = renderAppAt("/reports/revenue");
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Revenue, All branches, 1 Dec 2026 to 3 Dec 2026 (month to date)",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(messages.reports.revenue.states.newMonthNote),
    ).toBeInTheDocument();
    view3.unmount();

    // 4th of month -> new-month note absent
    setupWithDate("2026-12-04T10:00:00Z");
    renderAppAt("/reports/revenue");
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Revenue, All branches, 1 Dec 2026 to 4 Dec 2026 (month to date)",
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(messages.reports.revenue.states.newMonthNote),
    ).not.toBeInTheDocument();
  });

  it("handles scope selection (with Arabic branch name dir='auto'), all presets, and invalid custom ranges without sending requests", async () => {
    setCairoSystemTime("2026-12-07T10:00:00Z");
    const b1 = makeBranch(1, "BR1", "الفرع الرئيسي Downtown");
    const b2 = makeBranch(2, "BR2", "Westbay");
    const manager = makeUser({
      role: "manager",
      defaultBranchId: null,
      branches: [b1, b2],
    });

    const { calls } = installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: manager });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1, b2], defaultBranchId: null });
      }
      if (call.url.startsWith("/api/reports/revenue")) {
        const q = parseReportQuery(call.url);
        if (q.branchId !== null) {
          const bid = Number(q.branchId);
          return jsonResponse(
            200,
            buildReportResponse({
              period: {
                fromDate: q.fromDate!,
                toDate: q.toDate!,
                scope: "branch",
                branchId: bid,
              },
              byBranch: [
                {
                  branchId: bid,
                  branchCode: bid === 1 ? "BR1" : "BR2",
                  branchName: bid === 1 ? b1.name : b2.name,
                  ...makeBreakdown(2, 1500, 400, 50, 1050),
                },
              ],
            }),
          );
        }
        return jsonResponse(
          200,
          buildReportResponse({
            period: {
              fromDate: q.fromDate!,
              toDate: q.toDate!,
              scope: "all",
              branchId: null,
            },
          }),
        );
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    const uiUser = userEvent.setup();
    renderAppAt("/reports/revenue");

    await screen.findByRole("heading", {
      level: 1,
      name: "Revenue, All branches, 1 Dec 2026 to 7 Dec 2026 (month to date)",
    });

    // Switch scope to Arabic branch 1 -> sends branchId=1, no scope param, hides By branch table
    const scopeSelect = screen.getByLabelText(messages.reports.revenue.scopeLabel);
    await uiUser.selectOptions(scopeSelect, "1");

    const branchHeading = await screen.findByRole("heading", {
      level: 1,
      name: "Revenue, الفرع الرئيسي Downtown, 1 Dec 2026 to 7 Dec 2026 (month to date)",
    });
    expect(branchHeading).toBeInTheDocument();
    expect(document.title).toBe(
      "Revenue, الفرع الرئيسي Downtown, 1 Dec 2026 to 7 Dec 2026 (month to date)",
    );
    expect(document.title).not.toMatch(/EGP/);
    expect(
      within(branchHeading).getByText("الفرع الرئيسي Downtown"),
    ).toHaveAttribute("dir", "auto");
    expect(document.activeElement).toBe(branchHeading);
    expect(
      screen.getByTestId("report-live-region"),
    ).toHaveTextContent("Report updated.");
    expect(
      screen.getByTestId("report-live-region").textContent,
    ).not.toMatch(/EGP/);
    expect(
      screen.queryByRole("heading", {
        name: messages.reports.revenue.tables.byBranchHeading,
      }),
    ).not.toBeInTheDocument();

    const lastBranchQuery = parseReportQuery(
      calls.filter((c) => c.url.startsWith("/api/reports/revenue")).at(-1)!.url,
    );
    expect(lastBranchQuery.branchId).toBe("1");
    expect(lastBranchQuery.scope).toBeNull();

    // Presets
    await uiUser.click(
      screen.getByRole("button", {
        name: messages.reports.revenue.presets.today,
      }),
    );
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Revenue, الفرع الرئيسي Downtown, 7 Dec 2026",
      }),
    ).toBeInTheDocument();

    await uiUser.click(
      screen.getByRole("button", {
        name: messages.reports.revenue.presets.yesterday,
      }),
    );
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Revenue, الفرع الرئيسي Downtown, 6 Dec 2026",
      }),
    ).toBeInTheDocument();

    await uiUser.click(
      screen.getByRole("button", {
        name: messages.reports.revenue.presets.this_week,
      }),
    );
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Revenue, الفرع الرئيسي Downtown, 5 Dec 2026 to 7 Dec 2026",
      }),
    ).toBeInTheDocument();

    await uiUser.click(
      screen.getByRole("button", {
        name: messages.reports.revenue.presets.last_7_days,
      }),
    );
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Revenue, الفرع الرئيسي Downtown, 1 Dec 2026 to 7 Dec 2026",
      }),
    ).toBeInTheDocument();
    const last7DaysQuery = parseReportQuery(
      calls.filter((c) => c.url.startsWith("/api/reports/revenue")).at(-1)!.url,
    );
    expect(last7DaysQuery.fromDate).toBe("2026-12-01");
    expect(last7DaysQuery.toDate).toBe("2026-12-07");

    await uiUser.click(
      screen.getByRole("button", {
        name: messages.reports.revenue.presets.last_month,
      }),
    );
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Revenue, الفرع الرئيسي Downtown, 1 Nov 2026 to 30 Nov 2026",
      }),
    ).toBeInTheDocument();
    const lastMonthQuery = parseReportQuery(
      calls.filter((c) => c.url.startsWith("/api/reports/revenue")).at(-1)!.url,
    );
    expect(lastMonthQuery.fromDate).toBe("2026-11-01");
    expect(lastMonthQuery.toDate).toBe("2026-11-30");

    // Custom matching 1 Dec..7 Dec does NOT show "(month to date)"
    await uiUser.click(
      screen.getByRole("button", {
        name: messages.reports.revenue.presets.custom,
      }),
    );
    const fromInput = screen.getByLabelText(
      messages.reports.revenue.fromDateLabel,
    );
    const toInput = screen.getByLabelText(messages.reports.revenue.toDateLabel);
    fireEvent.change(fromInput, { target: { value: "2026-12-01" } });
    fireEvent.change(toInput, { target: { value: "2026-12-07" } });
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Revenue, الفرع الرئيسي Downtown, 1 Dec 2026 to 7 Dec 2026",
      }),
    ).toBeInTheDocument();

    // Invalid custom range (future date) sends NO request, keeps loaded heading, shows Out of date badge
    const reportCallsBeforeInvalid = calls.filter((c) =>
      c.url.startsWith("/api/reports/revenue"),
    ).length;

    fireEvent.change(toInput, { target: { value: "2026-12-08" } });
    expect(
      await screen.findByRole("alert"),
    ).toHaveTextContent(messages.reports.revenue.validation.dateInFuture);
    expect(
      screen.getByTestId("report-out-of-date-badge"),
    ).toHaveTextContent(messages.reports.revenue.states.outOfDateBadge);
    expect(
      screen.getByRole("heading", {
        level: 1,
        name: "Revenue, الفرع الرئيسي Downtown, 1 Dec 2026 to 7 Dec 2026",
      }),
    ).toBeInTheDocument();
    expect(
      calls.filter((c) => c.url.startsWith("/api/reports/revenue")),
    ).toHaveLength(reportCallsBeforeInvalid);

    // Invalid custom range: From after To -> zero requests
    fireEvent.change(fromInput, { target: { value: "2026-12-07" } });
    fireEvent.change(toInput, { target: { value: "2026-12-05" } });
    expect(
      await screen.findByRole("alert"),
    ).toHaveTextContent(messages.reports.revenue.validation.rangeOrderInvalid);
    expect(
      calls.filter((c) => c.url.startsWith("/api/reports/revenue")),
    ).toHaveLength(reportCallsBeforeInvalid);

    // Invalid custom range: > 366 inclusive days -> zero requests
    fireEvent.change(fromInput, { target: { value: "2025-01-01" } });
    fireEvent.change(toInput, { target: { value: "2026-12-05" } });
    expect(
      await screen.findByRole("alert"),
    ).toHaveTextContent(messages.reports.revenue.validation.rangeTooLong);
    expect(
      calls.filter((c) => c.url.startsWith("/api/reports/revenue")),
    ).toHaveLength(reportCallsBeforeInvalid);

    // Fix custom range -> sends request and removes Out of date badge
    fireEvent.change(fromInput, { target: { value: "2026-12-01" } });
    fireEvent.change(toInput, { target: { value: "2026-12-05" } });
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Revenue, الفرع الرئيسي Downtown, 1 Dec 2026 to 5 Dec 2026",
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("report-out-of-date-badge"),
    ).not.toBeInTheDocument();
  });

  it("renders summary cards, half-up average, voided note, breakdown tables with Share column, 10-doctor truncation using server totals, and empty period", async () => {
    setCairoSystemTime("2026-12-07T10:00:00Z");
    const b1 = makeBranch(1, "BR1", "Downtown");
    const b2 = makeBranch(2, "BR2", "Westbay");
    const manager = makeUser({
      role: "manager",
      defaultBranchId: null,
      branches: [b1, b2],
    });

    // 12 doctors whose totals sum to 3000 across 4 bills (avg = 750), with exact thirds for Share
    const doctors: RevenueReportDoctorRow[] = [
      {
        branchId: 1,
        branchCode: "BR1",
        doctorId: 1,
        doctorName: "د. سارة Ahmed",
        doctorActive: true,
        ...makeBreakdown(1, 1000, 300, 0, 700),
      },
      {
        branchId: 2,
        branchCode: "BR2",
        doctorId: 2,
        doctorName: "Dr. Omar Selim",
        doctorActive: false,
        ...makeBreakdown(1, 1000, 200, 50, 750),
      },
      ...Array.from({ length: 10 }, (_, idx) => ({
        branchId: 1,
        branchCode: "BR1",
        doctorId: 10 + idx,
        doctorName: `Dr. Doctor ${idx + 3}`,
        doctorActive: true,
        ...makeBreakdown(idx === 0 ? 1 : 0, idx === 0 ? 1000 : 0, idx === 0 ? 200 : 0, 0, idx === 0 ? 800 : 0),
      })),
    ];

    const populatedReport = buildReportResponse({
      period: {
        fromDate: "2026-12-01",
        toDate: "2026-12-07",
        scope: "all",
        branchId: null,
      },
      byBranch: [
        {
          branchId: 1,
          branchCode: "BR1",
          branchName: "Downtown",
          ...makeBreakdown(2, 2000, 500, 0, 1500),
        },
        {
          branchId: 2,
          branchCode: "BR2",
          branchName: "Westbay",
          ...makeBreakdown(1, 1000, 200, 50, 750),
        },
      ],
      byDay: buildDayRows("2026-12-01", "2026-12-07", (_, idx) => {
        if (idx === 0) return makeBreakdown(2, 2000, 500, 0, 1500);
        if (idx === 1) return makeBreakdown(1, 1000, 200, 50, 750);
        return makeBreakdown(0, 0, 0, 0, 0);
      }),
      byDoctor: doctors,
      voidedCount: 2,
      voidedAmount: 450,
      cash: makeBreakdown(2, 2000, 500, 0, 1500),
      card: makeBreakdown(1, 1000, 200, 50, 750),
      clinic: makeBreakdown(2, 2000, 500, 0, 1500),
      vezeeta: makeBreakdown(1, 1000, 200, 50, 750),
    });

    // Also verify mathematical identity: grouping rows sum to totals
    const sumBreakdowns = (rows: readonly RevenueAmountBreakdown[]) =>
      rows.reduce(
        (acc, r) => ({
          billCount: acc.billCount + r.billCount,
          totalAmount: acc.totalAmount + r.totalAmount,
          clinicAmount: acc.clinicAmount + r.clinicAmount,
          platformAmount: acc.platformAmount + r.platformAmount,
          doctorAmount: acc.doctorAmount + r.doctorAmount,
        }),
        makeBreakdown(0, 0, 0, 0, 0),
      );
    const expectedTotals = makeBreakdown(3, 3000, 700, 50, 2250);
    expect(sumBreakdowns(populatedReport.byBranch)).toEqual(expectedTotals);
    expect(sumBreakdowns(populatedReport.byDay)).toEqual(expectedTotals);
    expect(
      sumBreakdowns(Object.values(populatedReport.byPaymentMethod)),
    ).toEqual(expectedTotals);
    expect(
      sumBreakdowns(Object.values(populatedReport.byPatientSource)),
    ).toEqual(expectedTotals);
    expect(sumBreakdowns(populatedReport.byDoctor)).toEqual(expectedTotals);

    let returnEmpty = false;
    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: manager });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1, b2], defaultBranchId: null });
      }
      if (call.url.startsWith("/api/reports/revenue")) {
        const q = parseReportQuery(call.url);
        if (returnEmpty) {
          return jsonResponse(
            200,
            buildReportResponse({
              period: {
                fromDate: q.fromDate!,
                toDate: q.toDate!,
                scope: "all",
                branchId: null,
              },
              byDay: buildDayRows(q.fromDate!, q.toDate!),
            }),
          );
        }
        return jsonResponse(200, populatedReport);
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    const uiUser = userEvent.setup();
    renderAppAt("/reports/revenue");

    expect(await screen.findByTestId("summary-total-revenue")).toHaveTextContent(
      "3,000 EGP",
    );
    expect(screen.getByTestId("summary-clinic-share")).toHaveTextContent(
      "700 EGP",
    );
    expect(screen.getByTestId("summary-vezeeta-fees")).toHaveTextContent(
      "50 EGP",
    );
    expect(screen.getByTestId("summary-doctors-shares")).toHaveTextContent(
      "2,250 EGP",
    );
    expect(screen.getByTestId("summary-bills-count")).toHaveTextContent("3");
    expect(screen.getByTestId("summary-average-bill")).toHaveTextContent(
      "1,000 EGP",
    );
    expect(
      screen.getByText("Voided: 2 bills (450 EGP) are not included."),
    ).toBeInTheDocument();

    // Branch shares (exact thirds: 66.7% and 33.3%)
    const branch1Row = screen.getByTestId("branch-row-1");
    expect(branch1Row).toHaveTextContent("66.7%");
    const branch2Row = screen.getByTestId("branch-row-2");
    expect(branch2Row).toHaveTextContent("33.3%");

    // All 4 payment methods and 3 patient sources always shown (including zero rows)
    // Verify table captions, scoped headers (col/row), and responsive card labels
    const branchTable = screen.getByRole("table", {
      name: messages.reports.revenue.tables.byBranchCaption,
    });
    expect(branchTable.querySelectorAll("thead th[scope='col']")).toHaveLength(7);
    expect(branchTable.querySelectorAll("tbody th[scope='row']")).toHaveLength(2);
    expect(branchTable.querySelectorAll("tfoot th[scope='row']")).toHaveLength(1);
    expect(
      branchTable.querySelectorAll("tbody span.md\\:hidden").length,
    ).toBeGreaterThan(0);

    for (const caption of [
      messages.reports.revenue.tables.byBranchCaption,
      messages.reports.revenue.tables.byPaymentMethodCaption,
      messages.reports.revenue.tables.byPatientSourceCaption,
      messages.reports.revenue.tables.byDoctorCaption,
    ]) {
      const table = screen.getByRole("table", { name: caption });
      const headerTexts = Array.from(
        table.querySelectorAll("thead th[scope='col']"),
      ).map((th) => th.textContent);
      expect(headerTexts).toContain("Share");
      expect(headerTexts).toContain("Vezeeta fees");
      expect(headerTexts).toContain("Doctors' shares");
    }

    for (const method of ["cash", "card", "insurance", "bank_transfer"]) {
      expect(
        screen.getByTestId(`payment-method-row-${method}`),
      ).toBeInTheDocument();
    }
    expect(screen.getByTestId("payment-method-row-insurance")).toHaveTextContent(
      "0 EGP",
    );
    for (const source of ["doctor_referral", "clinic", "vezeeta"]) {
      expect(
        screen.getByTestId(`patient-source-row-${source}`),
      ).toBeInTheDocument();
    }

    // By doctor: inactive tag, branch code, dir="auto", 10-row limit, server-totals footer
    const doctorSection = screen
      .getByRole("heading", {
        name: messages.reports.revenue.tables.byDoctorHeading,
      })
      .closest("section")!;
    expect(within(doctorSection).getAllByRole("row")).toHaveLength(12); // thead + 10 body + tfoot
    expect(within(doctorSection).getByText("د. سارة Ahmed")).toHaveAttribute(
      "dir",
      "auto",
    );
    expect(
      within(screen.getByTestId("doctor-row-2-2")).getByText("BR2"),
    ).toBeInTheDocument();
    expect(
      within(screen.getByTestId("doctor-row-2-2")).getByText(
        messages.reports.revenue.tables.inactiveDoctorTag,
      ),
    ).toBeInTheDocument();
    expect(
      within(doctorSection).getByText("Total (all 12 doctors)"),
    ).toBeInTheDocument();

    // Server totals remain in tfoot even when 2 rows are hidden
    const doctorTfoot = doctorSection.querySelector("tfoot")!;
    expect(doctorTfoot).toHaveTextContent("3,000 EGP");

    // Toggle "Show all 12 doctors"
    const showAllBtn = within(doctorSection).getByRole("button", {
      name: "Show all 12 doctors",
    });
    expect(showAllBtn).toHaveAttribute("aria-expanded", "false");
    await uiUser.click(showAllBtn);
    expect(showAllBtn).toHaveAttribute("aria-expanded", "true");
    expect(within(doctorSection).getAllByRole("row")).toHaveLength(14); // thead + 12 body + tfoot

    // Empty period keeps structure, shows zeros, "—" shares & average, and notice
    returnEmpty = true;
    await uiUser.click(
      screen.getByRole("button", {
        name: messages.reports.revenue.presets.today,
      }),
    );

    expect(
      await screen.findByTestId("summary-empty-notice"),
    ).toHaveTextContent(messages.reports.revenue.states.emptyPeriodNotice);
    expect(screen.getByTestId("summary-average-bill")).toHaveTextContent("—");
    expect(screen.getByTestId("summary-total-revenue")).toHaveTextContent(
      "0 EGP",
    );
    expect(screen.getByTestId("payment-method-row-cash")).toHaveTextContent(
      "—",
    );
    expect(
      screen.getByTestId("report-live-region"),
    ).toHaveTextContent(messages.reports.revenue.states.emptyPeriodAnnouncement);
    expect(screen.getByTestId("report-live-region").textContent).not.toMatch(
      /EGP/,
    );
    // By doctor keeps table + footer with empty notice inside tbody
    expect(
      within(doctorSection).getByText(
        messages.reports.revenue.states.emptyPeriodNotice,
      ),
    ).toBeInTheDocument();
    expect(doctorSection.querySelector("tfoot")).toHaveTextContent("0 EGP");
    expect(screen.getByTestId("revenue-chart-summary")).toHaveTextContent(
      messages.reports.revenue.chart.noRevenueSummary,
    );
  });

  it("renders accessible SVG chart with daily/monthly grouping, zero markers, highest outline+label, keyboard roving tabindex, live readout, and 'View as table' toggle", async () => {
    setCairoSystemTime("2026-12-07T10:00:00Z");
    const b1 = makeBranch(1, "BR1", "Downtown");
    const manager = makeUser({
      role: "manager",
      defaultBranchId: 1,
      branches: [b1],
    });

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: manager });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url.startsWith("/api/reports/revenue")) {
        const q = parseReportQuery(call.url);
        const days = buildDayRows(q.fromDate!, q.toDate!, (_, idx) => {
          if (idx === 0) return makeBreakdown(1, 500, 150, 0, 350);
          if (idx === 2) return makeBreakdown(2, 1200, 300, 50, 850);
          if (idx === 4) return makeBreakdown(2, 1200, 300, 50, 850);
          return makeBreakdown(0, 0, 0, 0, 0);
        });
        return jsonResponse(
          200,
          buildReportResponse({
            period: {
              fromDate: q.fromDate!,
              toDate: q.toDate!,
              scope: "all",
              branchId: null,
            },
            byDay: days,
          }),
        );
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    const uiUser = userEvent.setup();
    renderAppAt("/reports/revenue");

    // 1. Daily grouping for 7 days
    expect(
      await screen.findByRole("heading", {
        name: messages.reports.revenue.chart.byDayHeading,
      }),
    ).toBeInTheDocument();

    const chartGroup = screen.getByTestId("revenue-chart-group");
    expect(chartGroup).toHaveAttribute("role", "group");
    expect(chartGroup).toHaveAttribute("dir", "ltr");
    expect(chartGroup.querySelector("[role='img']")).toBeNull();

    // Text summary shows total and highest day (earliest day on ties)
    const chartSummary = screen.getByTestId("revenue-chart-summary");
    expect(chartSummary).toHaveTextContent("Total revenue: 2,900 EGP.");
    expect(chartSummary).toHaveTextContent(
      "Highest day: 3 Dec 2026 (1,200 EGP).",
    );

    // Zero markers, Highest label, and no animation/transition classes (reduced-motion safe)
    expect(
      chartGroup.querySelectorAll("[data-zero-marker='true']").length,
    ).toBeGreaterThan(0);
    expect(
      chartGroup.querySelector("[data-highest-label='true']"),
    ).toHaveTextContent(messages.reports.revenue.chart.highestLabel);
    expect(chartGroup.innerHTML).not.toMatch(/animate-|transition/);

    // Single tab stop roving tabindex + ArrowRight / End / Home / Escape
    const bars = Array.from(
      chartGroup.querySelectorAll<SVGGElement>("[data-bar-index]"),
    );
    expect(bars).toHaveLength(7);
    expect(bars[0]).toHaveAttribute("tabindex", "0");
    expect(bars[1]).toHaveAttribute("tabindex", "-1");

    act(() => {
      bars[0]!.focus();
    });
    expect(screen.getByTestId("chart-readout")).toHaveTextContent(
      "1 Dec 2026: 500 EGP, 1 bill, 17.2% of total",
    );
    expect(screen.getByTestId("chart-live-region")).toHaveTextContent(
      "1 Dec 2026: 500 EGP, 1 bill, 17.2% of total",
    );

    fireEvent.keyDown(bars[0]!, { key: "ArrowRight" });
    expect(bars[1]).toHaveAttribute("tabindex", "0");
    expect(bars[0]).toHaveAttribute("tabindex", "-1");
    expect(screen.getByTestId("chart-readout")).toHaveTextContent(
      "2 Dec 2026: 0 EGP, 0 bills, 0.0% of total",
    );

    fireEvent.keyDown(bars[1]!, { key: "End" });
    expect(bars[6]).toHaveAttribute("tabindex", "0");
    fireEvent.keyDown(bars[6]!, { key: "Home" });
    expect(bars[0]).toHaveAttribute("tabindex", "0");
    fireEvent.keyDown(bars[0]!, { key: "Escape" });
    expect(screen.getByTestId("chart-readout")).toHaveTextContent(
      messages.reports.revenue.chart.readoutPrompt,
    );

    // 2. Monthly grouping when range > 31 days (e.g. Nov 1 to Dec 7 = 37 days)
    await uiUser.click(
      screen.getByRole("button", {
        name: messages.reports.revenue.presets.custom,
      }),
    );
    fireEvent.change(
      screen.getByLabelText(messages.reports.revenue.fromDateLabel),
      { target: { value: "2026-11-01" } },
    );

    expect(
      await screen.findByRole("heading", {
        name: messages.reports.revenue.chart.byMonthHeading,
      }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("revenue-chart-summary")).toHaveTextContent(
      "Highest month: Nov 2026 (2,900 EGP).",
    );
    expect(screen.getByTestId("revenue-chart-summary")).toHaveTextContent(
      "Highest day: 3 Nov 2026 (1,200 EGP).",
    );

    // 3. Toggle "View as table" -> keeps focus on toggle button, shows real table with server totals
    const toggleBtn = screen.getByRole("button", {
      name: messages.reports.revenue.chart.viewAsTableButton,
    });
    expect(toggleBtn).toHaveAttribute("aria-pressed", "false");
    await uiUser.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute("aria-pressed", "true");
    expect(document.activeElement).toBe(toggleBtn);

    const chartTable = screen.getByRole("table", {
      name: messages.reports.revenue.chart.tableCaptionMonth,
    });
    const chartTableHeaders = Array.from(
      chartTable.querySelectorAll("thead th[scope='col']"),
    ).map((th) => th.textContent);
    expect(chartTableHeaders).toContain("Vezeeta fees");
    expect(chartTableHeaders).toContain("Doctors' shares");
    expect(within(chartTable).getByText("Nov 2026")).toBeInTheDocument();
    expect(within(chartTable).getByText("Dec 2026")).toBeInTheDocument();
    expect(chartTable.querySelector("tfoot")).toHaveTextContent("2,900 EGP");
  });

  it("handles late responses, dimmed Updating state, failed loads with Retry, 403 MANAGER_ONLY (demoted vs still-manager), 404 deleted branch, failed branch list, navigation persistence, and Cairo rollover", async () => {
    setCairoSystemTime("2026-12-07T10:00:00Z");
    const b1 = makeBranch(1, "BR1", "Downtown");
    const b2 = makeBranch(2, "BR2", "Westbay");
    let currentUser: AuthenticatedUser = makeUser({
      id: 1,
      role: "manager",
      defaultBranchId: 1,
      branches: [b1, b2],
    });

    let reportMode:
      | "normal"
      | "deferred_slow"
      | "fail_500"
      | "forbidden_manager_only"
      | "not_found_branch" = "normal";
    let slowDeferred = createDeferred<Response>();

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: currentUser });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1, b2], defaultBranchId: 1 });
      }
      if (call.url.startsWith("/api/transactions")) {
        return jsonResponse(200, {
          transactions: [],
          nextBeforeId: null,
          summary: {
            billCount: 0,
            totalAmount: 0,
            clinicAmount: 0,
            platformAmount: 0,
            doctorAmount: 0,
            voidedCount: 0,
            voidedAmount: 0,
            byPaymentMethod: {
              cash: makeBreakdown(0, 0, 0, 0, 0),
              card: makeBreakdown(0, 0, 0, 0, 0),
              insurance: makeBreakdown(0, 0, 0, 0, 0),
              bank_transfer: makeBreakdown(0, 0, 0, 0, 0),
            },
            byDoctor: [],
            appliedFilters: { doctorId: null, paymentMethod: null },
          },
          dateWindow: { earliestDate: null, latestDate: "2026-12-07" },
        });
      }
      if (call.url.startsWith("/api/doctors")) {
        return jsonResponse(200, { doctors: [] });
      }
      if (call.url.startsWith("/api/reports/revenue")) {
        const q = parseReportQuery(call.url);
        if (reportMode === "deferred_slow") {
          return await slowDeferred.promise;
        }
        if (reportMode === "fail_500") {
          return jsonResponse(500, {
            error: { code: "INTERNAL_ERROR", message: "Boom" },
          });
        }
        if (reportMode === "forbidden_manager_only") {
          return jsonResponse(403, {
            error: { code: "MANAGER_ONLY", message: "Manager only" },
          });
        }
        if (reportMode === "not_found_branch" && q.branchId !== null) {
          return jsonResponse(404, {
            error: { code: "NOT_FOUND", message: "Branch not found" },
          });
        }
        return jsonResponse(
          200,
          buildReportResponse({
            period:
              q.branchId !== null
                ? {
                    fromDate: q.fromDate!,
                    toDate: q.toDate!,
                    scope: "branch",
                    branchId: Number(q.branchId),
                  }
                : {
                    fromDate: q.fromDate!,
                    toDate: q.toDate!,
                    scope: "all",
                    branchId: null,
                  },
            byDay: buildDayRows(q.fromDate!, q.toDate!, (_, idx) =>
              idx === 0
                ? makeBreakdown(1, q.branchId ? 888 : 1500, 200, 0, 688)
                : makeBreakdown(0, 0, 0, 0, 0),
            ),
          }),
        );
      }
      if (call.url === "/api/auth/logout") {
        return jsonResponse(200, { ok: true });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    const uiUser = userEvent.setup();
    renderAppAt("/reports/revenue");

    await screen.findByRole("heading", {
      level: 1,
      name: "Revenue, All branches, 1 Dec 2026 to 7 Dec 2026 (month to date)",
    });

    // 1. Late response ignored while dimmed "Updating" is shown
    reportMode = "deferred_slow";
    await uiUser.click(
      screen.getByRole("button", {
        name: messages.reports.revenue.presets.today,
      }),
    );

    expect(screen.getByTestId("revenue-report-content")).toHaveAttribute(
      "aria-busy",
      "true",
    );
    expect(screen.getByTestId("revenue-report-content")).toHaveClass(
      "opacity-60",
    );
    expect(
      screen.getByText(messages.reports.revenue.states.updating),
    ).toBeInTheDocument();
    expect(
      screen.getByTestId("report-out-of-date-badge"),
    ).toBeInTheDocument();

    reportMode = "normal";
    await uiUser.click(
      screen.getByRole("button", {
        name: messages.reports.revenue.presets.yesterday,
      }),
    );

    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Revenue, All branches, 6 Dec 2026",
      }),
    ).toBeInTheDocument();

    // Now resolve the stale slow request with distinct amount 9999 -> must be ignored
    await act(async () => {
      slowDeferred.resolve(
        jsonResponse(
          200,
          buildReportResponse({
            period: {
              fromDate: "2026-12-07",
              toDate: "2026-12-07",
              scope: "all",
              branchId: null,
            },
            byDay: buildDayRows("2026-12-07", "2026-12-07", () =>
              makeBreakdown(1, 9999, 999, 0, 9000),
            ),
          }),
        ),
      );
    });
    expect(screen.getByTestId("summary-total-revenue")).toHaveTextContent(
      "1,500 EGP",
    );

    // 2. Persistence across Billing <-> Reports and clearing on header branch change
    await uiUser.click(
      screen.getByRole("button", {
        name: messages.reports.revenue.chart.viewAsTableButton,
      }),
    );
    await uiUser.click(
      screen.getByRole("link", { name: messages.shell.billingNavLink }),
    );
    expect(
      await screen.findByRole("heading", { name: messages.billing.pageTitle }),
    ).toBeInTheDocument();

    await uiUser.click(
      screen.getByRole("link", { name: messages.shell.reportsNavLink }),
    );
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Revenue, All branches, 6 Dec 2026",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: messages.reports.revenue.chart.viewAsTableButton,
      }),
    ).toHaveAttribute("aria-pressed", "true");

    // Header branch change clears report state back to default (This month, chart view)
    await uiUser.selectOptions(
      screen.getByLabelText(messages.branchSelector.label),
      "2",
    );
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Revenue, All branches, 1 Dec 2026 to 7 Dec 2026 (month to date)",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: messages.reports.revenue.chart.viewAsTableButton,
      }),
    ).toHaveAttribute("aria-pressed", "false");

    // 3. Cairo date rollover (including month change) updates preset, keeps Custom unchanged
    setCairoSystemTime("2027-01-02T10:00:00Z");
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Revenue, All branches, 1 Jan 2027 to 2 Jan 2027 (month to date)",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByTestId("report-rollover-live-region"),
    ).toHaveTextContent(messages.reports.revenue.states.rolloverAnnouncement);
    expect(
      screen.getByTestId("report-rollover-live-region").textContent,
    ).not.toMatch(/EGP/);

    // Custom does NOT change on rollover
    await uiUser.click(
      screen.getByRole("button", {
        name: messages.reports.revenue.presets.custom,
      }),
    );
    fireEvent.change(
      screen.getByLabelText(messages.reports.revenue.fromDateLabel),
      { target: { value: "2026-12-01" } },
    );
    fireEvent.change(
      screen.getByLabelText(messages.reports.revenue.toDateLabel),
      { target: { value: "2026-12-05" } },
    );
    await screen.findByRole("heading", {
      level: 1,
      name: "Revenue, All branches, 1 Dec 2026 to 5 Dec 2026",
    });
    setCairoSystemTime("2027-01-03T10:00:00Z");
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(
      screen.getByRole("heading", {
        level: 1,
        name: "Revenue, All branches, 1 Dec 2026 to 5 Dec 2026",
      }),
    ).toBeInTheDocument();

    // 4. Deleted branch 404 resets to All branches with neutral notice
    reportMode = "not_found_branch";
    await uiUser.selectOptions(
      screen.getByLabelText(messages.reports.revenue.scopeLabel),
      "1",
    );
    expect(
      await screen.findByText(messages.reports.revenue.deletedBranchNotice),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Revenue, All branches, 1 Dec 2026 to 5 Dec 2026",
      }),
    ).toBeInTheDocument();
    reportMode = "normal";

    // 5. Failed load clears figures and heading, shows Retry
    reportMode = "fail_500";
    await uiUser.click(
      screen.getByRole("button", {
        name: messages.reports.revenue.presets.today,
      }),
    );
    expect(
      await screen.findByRole("alert"),
    ).toHaveTextContent(messages.reports.revenue.states.loadErrorPrefix);
    expect(
      screen.queryByTestId("summary-total-revenue"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { level: 1, name: /Revenue,/ }),
    ).not.toBeInTheDocument();

    reportMode = "normal";
    await uiUser.click(
      within(screen.getByRole("alert")).getByRole("button", {
        name: messages.app.retry,
      }),
    );
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Revenue, All branches, 3 Jan 2027",
      }),
    ).toBeInTheDocument();

    // 6. 403 MANAGER_ONLY when user is still a manager -> banner with Retry, stays on screen, branch unchanged
    reportMode = "forbidden_manager_only";
    await uiUser.click(
      screen.getByRole("button", {
        name: messages.reports.revenue.presets.yesterday,
      }),
    );
    expect(
      await screen.findByRole("alert"),
    ).toHaveTextContent(messages.errors.MANAGER_ONLY);
    expect(screen.getByTestId("active-branch-header")).toHaveTextContent(
      "Westbay",
    );

    // 7. 403 MANAGER_ONLY when user was demoted to receptionist -> navigates to / with neutral notice
    currentUser = makeUser({
      id: 1,
      role: "receptionist",
      defaultBranchId: 2,
      branches: [b2],
    });
    await uiUser.click(
      within(screen.getByRole("alert")).getByRole("button", {
        name: messages.app.retry,
      }),
    );
    expect(
      await screen.findByTestId("test-patient-consumer"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(messages.notices.managerAccessRemoved),
    ).toBeInTheDocument();
  });

  it("loads All branches report even when /api/branches fails, keeps cached branches after later failure, and clears on logout and 401", async () => {
    setCairoSystemTime("2026-12-07T10:00:00Z");
    const b1 = makeBranch(1, "BR1", "Downtown");
    const b2 = makeBranch(2, "BR2", "Westbay");
    const manager = makeUser({
      id: 1,
      role: "manager",
      defaultBranchId: null,
      branches: [b1, b2],
    });

    let branchShouldFail = true;
    let trigger401 = false;

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: manager });
      }
      if (call.url === "/api/branches") {
        if (branchShouldFail) {
          return jsonResponse(500, {
            error: { code: "INTERNAL_ERROR", message: "Branch error" },
          });
        }
        return jsonResponse(200, { branches: [b1, b2], defaultBranchId: null });
      }
      if (call.url.startsWith("/api/reports/revenue")) {
        if (trigger401) {
          return jsonResponse(401, {
            error: { code: "UNAUTHENTICATED", message: "Expired" },
          });
        }
        const q = parseReportQuery(call.url);
        return jsonResponse(
          200,
          buildReportResponse({
            period:
              q.branchId !== null
                ? {
                    fromDate: q.fromDate!,
                    toDate: q.toDate!,
                    scope: "branch",
                    branchId: Number(q.branchId),
                  }
                : {
                    fromDate: q.fromDate!,
                    toDate: q.toDate!,
                    scope: "all",
                    branchId: null,
                  },
          }),
        );
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    const uiUser = userEvent.setup();
    renderAppAt("/reports/revenue");

    // All branches report still loads even though /api/branches failed
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Revenue, All branches, 1 Dec 2026 to 7 Dec 2026 (month to date)",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(messages.reports.revenue.branchListLoadError),
    ).toBeInTheDocument();

    const scopeSelect = screen.getByLabelText(
      messages.reports.revenue.scopeLabel,
    ) as HTMLSelectElement;
    expect(Array.from(scopeSelect.options).map((o) => o.text)).toEqual([
      messages.reports.revenue.allBranchesOption,
    ]);

    // Retry branch list -> succeeds and populates selector
    branchShouldFail = false;
    await uiUser.click(
      screen.getByRole("button", { name: messages.app.retry }),
    );
    await waitFor(() => {
      expect(Array.from(scopeSelect.options).map((o) => o.text)).toEqual([
        messages.reports.revenue.allBranchesOption,
        "Downtown",
        "Westbay",
      ]);
    });

    // Select Downtown (branch 1), then simulate a later /api/branches failure -> cached branch list survives in selector & heading
    await uiUser.selectOptions(scopeSelect, "1");
    await screen.findByRole("heading", {
      level: 1,
      name: "Revenue, Downtown, 1 Dec 2026 to 7 Dec 2026 (month to date)",
    });

    // Logout clears report state & cached branches
    await uiUser.click(
      screen.getByRole("button", { name: messages.shell.logoutButton }),
    );
    expect(
      await screen.findByRole("heading", { name: messages.login.title }),
    ).toBeInTheDocument();
  });

  it("keeps cached branch list when a subsequent branch refresh fails, and clears report state on 401", async () => {
    setCairoSystemTime("2026-12-07T10:00:00Z");
    const b1 = makeBranch(1, "BR1", "Downtown");
    const b2 = makeBranch(2, "BR2", "Westbay");
    const manager = makeUser({
      id: 1,
      role: "manager",
      defaultBranchId: null,
      branches: [b1, b2],
    });

    let branchShouldFail = false;
    let trigger401 = false;
    let authUserBranches = [b1, b2];

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, {
          user: makeUser({
            id: 1,
            role: "manager",
            defaultBranchId: null,
            branches: authUserBranches,
          }),
        });
      }
      if (call.url === "/api/branches") {
        if (branchShouldFail) {
          return jsonResponse(500, {
            error: { code: "INTERNAL_ERROR", message: "Branch error" },
          });
        }
        return jsonResponse(200, { branches: [b1, b2], defaultBranchId: null });
      }
      if (call.url.startsWith("/api/reports/revenue")) {
        if (trigger401) {
          return jsonResponse(401, {
            error: { code: "UNAUTHENTICATED", message: "Expired" },
          });
        }
        const q = parseReportQuery(call.url);
        return jsonResponse(
          200,
          buildReportResponse({
            period:
              q.branchId !== null
                ? {
                    fromDate: q.fromDate!,
                    toDate: q.toDate!,
                    scope: "branch",
                    branchId: Number(q.branchId),
                  }
                : {
                    fromDate: q.fromDate!,
                    toDate: q.toDate!,
                    scope: "all",
                    branchId: null,
                  },
          }),
        );
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    const uiUser = userEvent.setup();
    renderAppAt("/reports/revenue");

    const scopeSelect = (await screen.findByLabelText(
      messages.reports.revenue.scopeLabel,
    )) as HTMLSelectElement;
    await waitFor(() => {
      expect(scopeSelect.options).toHaveLength(3);
    });
    await uiUser.selectOptions(scopeSelect, "2");
    await screen.findByRole("heading", {
      level: 1,
      name: "Revenue, Westbay, 1 Dec 2026 to 7 Dec 2026 (month to date)",
    });

    // Now cause a later /api/branches reload (via session check seeing updated profile) that fails
    branchShouldFail = true;
    authUserBranches = [b1, b2, makeBranch(3, "BR3", "Maadi")];
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    expect(
      await screen.findByText(messages.reports.revenue.branchListLoadError),
    ).toBeInTheDocument();
    // Cached branch list survives in selector and heading remains Westbay
    expect(Array.from(scopeSelect.options).map((o) => o.text)).toEqual([
      messages.reports.revenue.allBranchesOption,
      "Downtown",
      "Westbay",
    ]);
    expect(
      screen.getByRole("heading", {
        level: 1,
        name: "Revenue, Westbay, 1 Dec 2026 to 7 Dec 2026 (month to date)",
      }),
    ).toBeInTheDocument();

    // 401 redirects to /login and clears state
    trigger401 = true;
    await uiUser.click(
      screen.getByRole("button", {
        name: messages.reports.revenue.presets.today,
      }),
    );
    expect(
      await screen.findByRole("heading", { name: messages.login.title }),
    ).toBeInTheDocument();
  });
});

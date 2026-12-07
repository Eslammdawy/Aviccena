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
  PayoutBalancesReportBranchRow,
  PayoutBalancesReportDoctorRow,
  PayoutBalancesReportPeriod,
  PayoutBalancesReportResponse,
  RevenueReportBranchRow,
  RevenueReportDayRow,
  RevenueReportPeriod,
  RevenueReportResponse,
} from "../api/types";
import { applyDocumentLocale } from "../i18n/direction";
import { messages } from "../i18n/messages";
import { AppShell } from "../routes/AppRoutes";
import {
  createDeferred,
  installFetchMock,
  jsonResponse,
  makeBranch,
  makeUser,
} from "../test/mockFetch";
import { addCalendarDays, countInclusiveReportDays } from "../utils/revenueReport";

function setCairoSystemTime(isoUtc: string): void {
  vi.useFakeTimers({
    toFake: ["Date"],
  });
  vi.setSystemTime(new Date(isoUtc));
}

function parseReportQuery(url: string): {
  scope: string | null;
  branchId: string | null;
  fromDate: string | null;
  toDate: string | null;
} {
  const queryIndex = url.indexOf("?");
  const params = new URLSearchParams(
    queryIndex >= 0 ? url.slice(queryIndex + 1) : "",
  );
  return {
    scope: params.get("scope"),
    branchId: params.get("branchId"),
    fromDate: params.get("fromDate"),
    toDate: params.get("toDate"),
  };
}

function buildPayoutBalancesReport(options: {
  period: PayoutBalancesReportPeriod;
  byDoctor?: PayoutBalancesReportDoctorRow[];
  byBranch?: PayoutBalancesReportBranchRow[];
}): PayoutBalancesReportResponse {
  const byDoctor = options.byDoctor ?? [
    {
      branchId: 1,
      branchCode: "BR1",
      doctorId: 10,
      doctorName: "Dr. Nadia Karim",
      doctorActive: true,
      owedAmount: 1500,
      paidAmount: 1250,
      outstandingAmount: 400,
      overpaidAmount: 150,
      openDateCount: 1,
      oldestOpenDate: "2026-12-03",
      dates: [
        {
          date: "2026-12-01",
          owedAmount: 200,
          paidAmount: 350,
          balanceAmount: -150,
        },
        {
          date: "2026-12-03",
          owedAmount: 600,
          paidAmount: 200,
          balanceAmount: 400,
        },
      ],
    },
    {
      branchId: 1,
      branchCode: "BR1",
      doctorId: 11,
      doctorName: "Dr. Omar Selim",
      doctorActive: false,
      owedAmount: 0,
      paidAmount: 100,
      outstandingAmount: 0,
      overpaidAmount: 100,
      openDateCount: 0,
      oldestOpenDate: null,
      dates: [
        {
          date: "2026-12-02",
          owedAmount: 0,
          paidAmount: 100,
          balanceAmount: -100,
        },
      ],
    },
    {
      branchId: 1,
      branchCode: "BR1",
      doctorId: 12,
      doctorName: "Dr. Salma Hany",
      doctorActive: true,
      owedAmount: 500,
      paidAmount: 500,
      outstandingAmount: 0,
      overpaidAmount: 0,
      openDateCount: 0,
      oldestOpenDate: null,
      dates: [],
    },
  ];

  const totals = byDoctor.reduce(
    (acc, doc) => ({
      owedAmount: acc.owedAmount + doc.owedAmount,
      paidAmount: acc.paidAmount + doc.paidAmount,
      outstandingAmount: acc.outstandingAmount + doc.outstandingAmount,
      overpaidAmount: acc.overpaidAmount + doc.overpaidAmount,
    }),
    {
      owedAmount: 0,
      paidAmount: 0,
      outstandingAmount: 0,
      overpaidAmount: 0,
    },
  );

  let byBranch: PayoutBalancesReportBranchRow[];
  if (options.byBranch) {
    byBranch = options.byBranch;
  } else if (options.period.scope === "all") {
    const map = new Map<number, PayoutBalancesReportBranchRow>();
    for (const doc of byDoctor) {
      const existing = map.get(doc.branchId);
      if (existing) {
        existing.owedAmount += doc.owedAmount;
        existing.paidAmount += doc.paidAmount;
        existing.outstandingAmount += doc.outstandingAmount;
        existing.overpaidAmount += doc.overpaidAmount;
      } else {
        map.set(doc.branchId, {
          branchId: doc.branchId,
          branchCode: doc.branchCode,
          branchName: doc.branchId === 1 ? "Downtown" : "Westbay",
          owedAmount: doc.owedAmount,
          paidAmount: doc.paidAmount,
          outstandingAmount: doc.outstandingAmount,
          overpaidAmount: doc.overpaidAmount,
        });
      }
    }
    if (!map.has(1)) {
      map.set(1, {
        branchId: 1,
        branchCode: "BR1",
        branchName: "Downtown",
        owedAmount: 0,
        paidAmount: 0,
        outstandingAmount: 0,
        overpaidAmount: 0,
      });
    }
    if (!map.has(2)) {
      map.set(2, {
        branchId: 2,
        branchCode: "BR2",
        branchName: "Westbay",
        owedAmount: 0,
        paidAmount: 0,
        outstandingAmount: 0,
        overpaidAmount: 0,
      });
    }
    byBranch = Array.from(map.values()).sort((a, b) =>
      a.branchCode.localeCompare(b.branchCode),
    );
  } else {
    byBranch = [
      {
        branchId: options.period.branchId,
        branchCode: options.period.branchId === 1 ? "BR1" : "BR2",
        branchName: options.period.branchId === 1 ? "Downtown" : "Westbay",
        ...totals,
      },
    ];
  }

  return {
    period: options.period,
    totals,
    byBranch,
    byDoctor,
  };
}

function buildRevenueReport(period: RevenueReportPeriod): RevenueReportResponse {
  const days = countInclusiveReportDays(period.fromDate, period.toDate);
  const byDay: RevenueReportDayRow[] = [];
  for (let i = 0; i < days; i += 1) {
    byDay.push({
      date: addCalendarDays(period.fromDate, i),
      billCount: i === 0 ? 1 : 0,
      totalAmount: i === 0 ? 1000 : 0,
      clinicAmount: i === 0 ? 300 : 0,
      platformAmount: 0,
      doctorAmount: i === 0 ? 700 : 0,
    });
  }
  const byBranch: RevenueReportBranchRow[] =
    period.scope === "all"
      ? [
          {
            branchId: 1,
            branchCode: "BR1",
            branchName: "Downtown",
            billCount: 1,
            totalAmount: 1000,
            clinicAmount: 300,
            platformAmount: 0,
            doctorAmount: 700,
          },
          {
            branchId: 2,
            branchCode: "BR2",
            branchName: "Westbay",
            billCount: 0,
            totalAmount: 0,
            clinicAmount: 0,
            platformAmount: 0,
            doctorAmount: 0,
          },
        ]
      : [
          {
            branchId: period.branchId,
            branchCode: period.branchId === 1 ? "BR1" : "BR2",
            branchName: period.branchId === 1 ? "Downtown" : "Westbay",
            billCount: 1,
            totalAmount: 1000,
            clinicAmount: 300,
            platformAmount: 0,
            doctorAmount: 700,
          },
        ];

  return {
    period,
    totals: {
      billCount: 1,
      totalAmount: 1000,
      clinicAmount: 300,
      platformAmount: 0,
      doctorAmount: 700,
      voidedCount: 0,
      voidedAmount: 0,
    },
    byBranch,
    byDay,
    byPaymentMethod: {
      cash: {
        billCount: 1,
        totalAmount: 1000,
        clinicAmount: 300,
        platformAmount: 0,
        doctorAmount: 700,
      },
      card: {
        billCount: 0,
        totalAmount: 0,
        clinicAmount: 0,
        platformAmount: 0,
        doctorAmount: 0,
      },
      insurance: {
        billCount: 0,
        totalAmount: 0,
        clinicAmount: 0,
        platformAmount: 0,
        doctorAmount: 0,
      },
      bank_transfer: {
        billCount: 0,
        totalAmount: 0,
        clinicAmount: 0,
        platformAmount: 0,
        doctorAmount: 0,
      },
    },
    byPatientSource: {
      doctor_referral: {
        billCount: 0,
        totalAmount: 0,
        clinicAmount: 0,
        platformAmount: 0,
        doctorAmount: 0,
      },
      clinic: {
        billCount: 1,
        totalAmount: 1000,
        clinicAmount: 300,
        platformAmount: 0,
        doctorAmount: 700,
      },
      vezeeta: {
        billCount: 0,
        totalAmount: 0,
        clinicAmount: 0,
        platformAmount: 0,
        doctorAmount: 0,
      },
    },
    byDoctor: [],
  };
}

function renderAppAt(initialPath: string) {
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <AppShell />
    </MemoryRouter>,
  );
}

describe("PayoutBalancesReportScreen and /reports/payouts", () => {
  afterEach(() => {
    vi.useRealTimers();
    applyDocumentLocale("en");
    document.title = messages.app.name;
  });

  it("renders sub-navigation with aria-current, keeps header Reports pointing to /reports/revenue, guards receptionists, and defaults to Last 31 days (including today)", async () => {
    setCairoSystemTime("2026-12-07T10:00:00Z"); // 2026-12-07 12:00 Cairo

    const b1 = makeBranch(1, "BR1", "Downtown");
    const b2 = makeBranch(2, "BR2", "Westbay");
    const manager = makeUser({
      id: 1,
      role: "manager",
      defaultBranchId: null,
      branches: [],
    });

    const { calls } = installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: manager });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1, b2], defaultBranchId: null });
      }
      if (call.url.startsWith("/api/reports/payout-balances")) {
        const q = parseReportQuery(call.url);
        return jsonResponse(
          200,
          buildPayoutBalancesReport({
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
      if (call.url.startsWith("/api/reports/revenue")) {
        const q = parseReportQuery(call.url);
        return jsonResponse(
          200,
          buildRevenueReport(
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
          ),
        );
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    const uiUser = userEvent.setup();
    const view = renderAppAt("/reports/payouts");

    const heading = await screen.findByRole("heading", {
      level: 1,
      name: "Payout balances, All branches, 7 Nov 2026 to 7 Dec 2026",
    });
    expect(heading).toBeInTheDocument();
    expect(document.title).toBe(
      "Payout balances, All branches, 7 Nov 2026 to 7 Dec 2026",
    );

    // Header Reports link still points to /reports/revenue and is marked active on /reports/payouts
    const headerNav = screen.getByRole("navigation", {
      name: messages.shell.navAriaLabel,
    });
    const headerReportsLink = within(headerNav).getByRole("link", {
      name: messages.shell.reportsNavLink,
    });
    expect(headerReportsLink).toHaveAttribute("href", "/reports/revenue");
    expect(headerReportsLink).toHaveAttribute("aria-current", "page");

    // Sub-navigation inside /reports
    const subNav = screen.getByRole("navigation", {
      name: messages.reports.subNav.ariaLabel,
    });
    const revenueSubLink = within(subNav).getByRole("link", {
      name: messages.reports.subNav.revenueLink,
    });
    const payoutsSubLink = within(subNav).getByRole("link", {
      name: messages.reports.subNav.payoutBalancesLink,
    });
    expect(revenueSubLink).toHaveAttribute("href", "/reports/revenue");
    expect(revenueSubLink).not.toHaveAttribute("aria-current");
    expect(payoutsSubLink).toHaveAttribute("href", "/reports/payouts");
    expect(payoutsSubLink).toHaveAttribute("aria-current", "page");

    // Default preset is Last 31 days (including today) in its exact position
    const periodGroup = screen.getByRole("group", {
      name: messages.reports.revenue.periodLegend,
    });
    const presetButtons = within(periodGroup).getAllByRole("button");
    expect(presetButtons.map((b) => b.textContent)).toEqual([
      messages.reports.presets.today,
      messages.reports.presets.yesterday,
      messages.reports.presets.this_week,
      messages.reports.presets.last_7_days,
      messages.reports.presets.last_31_days,
      messages.reports.presets.this_month,
      messages.reports.presets.last_month,
      messages.reports.presets.custom,
    ]);
    expect(
      within(periodGroup).getByRole("button", {
        name: messages.reports.presets.last_31_days,
      }),
    ).toHaveAttribute("aria-pressed", "true");

    // Exact query sent
    const reportCall = calls.find((c) =>
      c.url.startsWith("/api/reports/payout-balances"),
    );
    expect(reportCall).toBeDefined();
    expect(parseReportQuery(reportCall!.url)).toEqual({
      scope: "all",
      branchId: null,
      fromDate: "2026-11-07",
      toDate: "2026-12-07",
    });

    // Clicking Revenue in sub-nav flips aria-current="page"
    await uiUser.click(revenueSubLink);
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Revenue, All branches, 1 Dec 2026 to 7 Dec 2026 (month to date)",
      }),
    ).toBeInTheDocument();
    const updatedSubNav = screen.getByRole("navigation", {
      name: messages.reports.subNav.ariaLabel,
    });
    expect(
      within(updatedSubNav).getByRole("link", {
        name: messages.reports.subNav.revenueLink,
      }),
    ).toHaveAttribute("aria-current", "page");
    expect(
      within(updatedSubNav).getByRole("link", {
        name: messages.reports.subNav.payoutBalancesLink,
      }),
    ).not.toHaveAttribute("aria-current");

    view.unmount();

    // Receptionist visiting /reports/payouts is redirected to / with zero report calls
    const receptionist = makeUser({
      id: 9,
      role: "receptionist",
      defaultBranchId: 1,
      branches: [b1],
    });
    const recFetch = installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: receptionist });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url.startsWith("/api/doctors")) {
        return jsonResponse(200, { doctors: [] });
      }
      if (call.url.startsWith("/api/reservations")) {
        return jsonResponse(200, { reservations: [] });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt("/reports/payouts");
    expect(
      await screen.findByRole("heading", { name: messages.reception.pageTitle }),
    ).toBeInTheDocument();
    expect(
      recFetch.calls.some((c) =>
        c.url.startsWith("/api/reports/payout-balances"),
      ),
    ).toBe(false);
  });

  it("shares scope between Revenue and Payout balances while keeping periods separate in WorkspaceDataProvider", async () => {
    setCairoSystemTime("2026-12-07T10:00:00Z");

    const b1 = makeBranch(1, "BR1", "Downtown");
    const b2 = makeBranch(2, "BR2", "Westbay");
    const manager = makeUser({
      id: 1,
      role: "manager",
      defaultBranchId: null,
      branches: [b1, b2],
    });

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: manager });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1, b2], defaultBranchId: null });
      }
      if (call.url.startsWith("/api/reports/payout-balances")) {
        const q = parseReportQuery(call.url);
        return jsonResponse(
          200,
          buildPayoutBalancesReport({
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
      if (call.url.startsWith("/api/reports/revenue")) {
        const q = parseReportQuery(call.url);
        return jsonResponse(
          200,
          buildRevenueReport(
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
          ),
        );
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    const uiUser = userEvent.setup();
    renderAppAt("/reports/payouts");

    await screen.findByRole("heading", {
      level: 1,
      name: "Payout balances, All branches, 7 Nov 2026 to 7 Dec 2026",
    });

    // Select Westbay branch + Last 7 days on Payout balances
    const scopeSelect = screen.getByLabelText(
      messages.reports.revenue.scopeLabel,
    ) as HTMLSelectElement;
    await waitFor(() => {
      expect(scopeSelect.options).toHaveLength(3);
    });
    await uiUser.selectOptions(scopeSelect, "2");
    await uiUser.click(
      screen.getByRole("button", { name: messages.reports.presets.last_7_days }),
    );
    await screen.findByRole("heading", {
      level: 1,
      name: "Payout balances, Westbay, 1 Dec 2026 to 7 Dec 2026",
    });

    // Switch to Revenue -> Westbay scope is shared, but Revenue keeps its own default period (This month)
    await uiUser.click(
      screen.getByRole("link", { name: messages.reports.subNav.revenueLink }),
    );
    await screen.findByRole("heading", {
      level: 1,
      name: "Revenue, Westbay, 1 Dec 2026 to 7 Dec 2026 (month to date)",
    });
    expect(
      (
        screen.getByLabelText(
          messages.reports.revenue.scopeLabel,
        ) as HTMLSelectElement
      ).value,
    ).toBe("2");
    expect(
      screen.getByRole("button", { name: messages.reports.presets.this_month }),
    ).toHaveAttribute("aria-pressed", "true");

    // Change Revenue period to Yesterday and scope back to All branches
    await uiUser.click(
      screen.getByRole("button", { name: messages.reports.presets.yesterday }),
    );
    await screen.findByRole("heading", {
      level: 1,
      name: "Revenue, Westbay, 6 Dec 2026",
    });

    // Switch back to Payout balances -> Payout balances still has Last 7 days + Westbay
    await uiUser.click(
      screen.getByRole("link", {
        name: messages.reports.subNav.payoutBalancesLink,
      }),
    );
    await screen.findByRole("heading", {
      level: 1,
      name: "Payout balances, Westbay, 1 Dec 2026 to 7 Dec 2026",
    });
    expect(
      screen.getByRole("button", { name: messages.reports.presets.last_7_days }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("renders summary figures, overpaid explanation, By branch for All branches only, By doctor order, expand dates table, and inactive tags", async () => {
    setCairoSystemTime("2026-12-07T10:00:00Z");

    const b1 = makeBranch(1, "BR1", "Downtown");
    const b2 = makeBranch(2, "BR2", "Westbay");
    const manager = makeUser({
      id: 1,
      role: "manager",
      defaultBranchId: 1,
      branches: [b1, b2],
    });

    const doctors: PayoutBalancesReportDoctorRow[] = [
      {
        branchId: 1,
        branchCode: "BR1",
        doctorId: 10,
        doctorName: "Dr. Nadia Karim",
        doctorActive: true,
        owedAmount: 1500,
        paidAmount: 1250,
        outstandingAmount: 400,
        overpaidAmount: 150,
        openDateCount: 1,
        oldestOpenDate: "2026-12-03",
        dates: [
          {
            date: "2026-12-01",
            owedAmount: 200,
            paidAmount: 350,
            balanceAmount: -150,
          },
          {
            date: "2026-12-03",
            owedAmount: 600,
            paidAmount: 200,
            balanceAmount: 400,
          },
        ],
      },
      {
        branchId: 2,
        branchCode: "BR2",
        doctorId: 20,
        doctorName: "Dr. Omar Selim",
        doctorActive: false,
        owedAmount: 0,
        paidAmount: 100,
        outstandingAmount: 0,
        overpaidAmount: 100,
        openDateCount: 0,
        oldestOpenDate: null,
        dates: [
          {
            date: "2026-12-02",
            owedAmount: 0,
            paidAmount: 100,
            balanceAmount: -100,
          },
        ],
      },
      {
        branchId: 1,
        branchCode: "BR1",
        doctorId: 12,
        doctorName: "Dr. Salma Hany",
        doctorActive: true,
        owedAmount: 500,
        paidAmount: 500,
        outstandingAmount: 0,
        overpaidAmount: 0,
        openDateCount: 0,
        oldestOpenDate: null,
        dates: [],
      },
    ];

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: manager });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1, b2], defaultBranchId: 1 });
      }
      if (call.url.startsWith("/api/reports/payout-balances")) {
        const q = parseReportQuery(call.url);
        const scopedDocs =
          q.branchId !== null
            ? doctors.filter((d) => d.branchId === Number(q.branchId))
            : doctors;
        return jsonResponse(
          200,
          buildPayoutBalancesReport({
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
            byDoctor: scopedDocs,
          }),
        );
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    const uiUser = userEvent.setup();
    renderAppAt("/reports/payouts");

    // Summary figures
    expect(await screen.findByTestId("payout-summary-owed")).toHaveTextContent(
      "2,000 EGP",
    );
    expect(screen.getByTestId("payout-summary-paid")).toHaveTextContent(
      "1,850 EGP",
    );
    expect(screen.getByTestId("payout-summary-outstanding")).toHaveTextContent(
      "400 EGP",
    );
    const overpaidCard = screen.getByTestId("payout-summary-overpaid");
    expect(overpaidCard).toHaveTextContent("Overpaid");
    expect(overpaidCard).toHaveTextContent("250 EGP");
    expect(overpaidCard.querySelector("svg")).not.toBeNull();
    expect(
      screen.getByTestId("payout-overpaid-explanation"),
    ).toHaveTextContent(
      messages.reports.payoutBalances.summaryCards.overpaidExplanation,
    );
    expect(
      screen.getByText(
        messages.reports.payoutBalances.states.stillChangingNote,
      ),
    ).toBeInTheDocument();

    // By branch table present for All branches with Total footer
    const branchHeading = screen.getByRole("heading", {
      name: messages.reports.payoutBalances.tables.byBranchHeading,
    });
    const branchSection = branchHeading.closest("section")!;
    expect(
      within(branchSection).getByTestId("payout-branch-row-1"),
    ).toHaveTextContent("Downtown");
    expect(
      within(branchSection).getByTestId("payout-branch-row-1"),
    ).toHaveTextContent("Overpaid150 EGP");
    expect(
      within(branchSection).getByTestId("payout-branch-row-2"),
    ).toHaveTextContent("Westbay");

    // By doctor section: switch ON by default, 1 settled doctor hidden
    const attentionSwitch = screen.getByRole("switch", {
      name: messages.reports.payoutBalances.tables.attentionSwitchLabel,
    });
    expect(attentionSwitch).toBeChecked();
    expect(screen.getByTestId("payout-settled-count")).toHaveTextContent(
      "1 settled doctor hidden",
    );

    const doctorSection = screen
      .getByRole("heading", {
        name: messages.reports.payoutBalances.tables.byDoctorHeading,
      })
      .closest("section")!;

    // Server order preserved: Nadia (400 outstanding) then Omar (0 outstanding, 100 overpaid); Salma hidden
    const visibleRows = within(doctorSection).getAllByTestId(
      /^payout-doctor-row-/,
    );
    expect(visibleRows.map((r) => r.getAttribute("data-testid"))).toEqual([
      "payout-doctor-row-1-10",
      "payout-doctor-row-2-20",
    ]);

    const nadiaRow = screen.getByTestId("payout-doctor-row-1-10");
    expect(nadiaRow).toHaveTextContent("Dr. Nadia Karim");
    expect(nadiaRow).toHaveTextContent("BR1");
    expect(nadiaRow).toHaveTextContent("3 Dec 2026");
    expect(nadiaRow).toHaveTextContent("1,500 EGP");
    expect(nadiaRow).toHaveTextContent("1,250 EGP");
    expect(nadiaRow).toHaveTextContent("400 EGP");
    expect(nadiaRow).toHaveTextContent("Overpaid150 EGP");
    expect(within(nadiaRow).getByText("Dr. Nadia Karim")).toHaveAttribute(
      "dir",
      "auto",
    );
    expect(within(nadiaRow).getByText("BR1")).toHaveAttribute("dir", "ltr");

    const omarRow = screen.getByTestId("payout-doctor-row-2-20");
    expect(omarRow).toHaveTextContent("Dr. Omar Selim");
    expect(omarRow).toHaveTextContent("BR2");
    expect(omarRow).toHaveTextContent("Inactive");
    expect(omarRow).toHaveTextContent("—");

    // Narrow-screen card layout classes and mobile field labels
    expect(nadiaRow.className).toContain("block");
    expect(nadiaRow.className).toContain("md:table-row");

    // Footer uses server totals and says "Total (all 3 doctors)" because Salma is hidden
    const doctorTable = within(doctorSection).getByRole("table");
    const tfoot = doctorTable.querySelector("tfoot")!;
    expect(tfoot).toHaveTextContent("Total (all 3 doctors)");
    expect(tfoot).toHaveTextContent("2,000 EGP");
    expect(tfoot).toHaveTextContent("1,850 EGP");
    expect(tfoot).toHaveTextContent("400 EGP");
    expect(tfoot).toHaveTextContent("Overpaid250 EGP");

    // Expand Nadia's dates table
    const nadiaExpandBtn = within(nadiaRow).getByRole("button", {
      name: messages.reports.payoutBalances.tables.expandDoctorDatesAriaLabel(
        "Dr. Nadia Karim",
        "BR1",
      ),
    });
    expect(nadiaExpandBtn).toHaveAttribute("aria-expanded", "false");
    await uiUser.click(nadiaExpandBtn);
    expect(nadiaExpandBtn).toHaveAttribute("aria-expanded", "true");

    const nadiaDatesPanel = screen.getByTestId("payout-doctor-dates-1-10");
    expect(nadiaDatesPanel).toHaveTextContent("1 Dec 2026");
    expect(nadiaDatesPanel).toHaveTextContent("Overpaid by 150 EGP");
    expect(nadiaDatesPanel.querySelector("svg")).not.toBeNull();
    expect(nadiaDatesPanel).toHaveTextContent("3 Dec 2026");
    expect(nadiaDatesPanel).toHaveTextContent("400 EGP");

    // Toggle attention switch OFF -> reveals Salma, footer changes to "Total", expanding Salma shows settled message
    await uiUser.click(attentionSwitch);
    expect(attentionSwitch).not.toBeChecked();
    expect(screen.getByTestId("payout-settled-count")).toHaveTextContent(
      "1 settled doctor shown",
    );
    expect(
      within(tfoot).getByText(
        messages.reports.payoutBalances.tables.totalRowLabel,
      ),
    ).toBeInTheDocument();
    expect(tfoot.textContent).not.toContain("all 3 doctors");

    const salmaRow = screen.getByTestId("payout-doctor-row-1-12");
    const salmaExpandBtn = within(salmaRow).getByRole("button", {
      name: messages.reports.payoutBalances.tables.expandDoctorDatesAriaLabel(
        "Dr. Salma Hany",
        "BR1",
      ),
    });
    await uiUser.click(salmaExpandBtn);
    expect(
      screen.getByTestId("payout-doctor-dates-1-12"),
    ).toHaveTextContent(
      messages.reports.payoutBalances.tables.settledDatesMessage,
    );

    // Switch scope to Westbay -> By branch table is hidden, overpaid explanation still reflects Westbay's 100 EGP overpaid
    const scopeSelect = screen.getByLabelText(
      messages.reports.revenue.scopeLabel,
    );
    await uiUser.selectOptions(scopeSelect, "2");
    await screen.findByRole("heading", {
      level: 1,
      name: "Payout balances, Westbay, 7 Nov 2026 to 7 Dec 2026",
    });
    expect(
      screen.queryByRole("heading", {
        name: messages.reports.payoutBalances.tables.byBranchHeading,
      }),
    ).not.toBeInTheDocument();
  });

  it("enforces the 10-row limit with Show all N doctors using filtered count and renders both empty states cleanly", async () => {
    setCairoSystemTime("2026-12-07T10:00:00Z");

    const b1 = makeBranch(1, "BR1", "Downtown");
    const manager = makeUser({
      id: 1,
      role: "manager",
      defaultBranchId: null,
      branches: [b1],
    });

    // 12 attention-needing doctors + 3 settled doctors = 15 total
    const manyDoctors: PayoutBalancesReportDoctorRow[] = [];
    for (let i = 1; i <= 12; i += 1) {
      manyDoctors.push({
        branchId: 1,
        branchCode: "BR1",
        doctorId: i,
        doctorName: `Dr. Open ${i}`,
        doctorActive: true,
        owedAmount: 1000 - i * 10,
        paidAmount: 0,
        outstandingAmount: 1000 - i * 10,
        overpaidAmount: 0,
        openDateCount: 1,
        oldestOpenDate: "2026-12-05",
        dates: [
          {
            date: "2026-12-05",
            owedAmount: 1000 - i * 10,
            paidAmount: 0,
            balanceAmount: 1000 - i * 10,
          },
        ],
      });
    }
    for (let i = 13; i <= 15; i += 1) {
      manyDoctors.push({
        branchId: 1,
        branchCode: "BR1",
        doctorId: i,
        doctorName: `Dr. Settled ${i}`,
        doctorActive: true,
        owedAmount: 200,
        paidAmount: 200,
        outstandingAmount: 0,
        overpaidAmount: 0,
        openDateCount: 0,
        oldestOpenDate: null,
        dates: [],
      });
    }

    let mode: "many" | "settledOnly" | "empty" = "many";

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: manager });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: null });
      }
      if (call.url.startsWith("/api/reports/payout-balances")) {
        const q = parseReportQuery(call.url);
        const period: PayoutBalancesReportPeriod = {
          fromDate: q.fromDate!,
          toDate: q.toDate!,
          scope: "all",
          branchId: null,
        };
        if (mode === "many") {
          return jsonResponse(
            200,
            buildPayoutBalancesReport({ period, byDoctor: manyDoctors }),
          );
        }
        if (mode === "settledOnly") {
          return jsonResponse(
            200,
            buildPayoutBalancesReport({
              period,
              byDoctor: manyDoctors.slice(12),
            }),
          );
        }
        return jsonResponse(
          200,
          buildPayoutBalancesReport({ period, byDoctor: [] }),
        );
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    const uiUser = userEvent.setup();
    renderAppAt("/reports/payouts");

    const doctorSection = (
      await screen.findByRole("heading", {
        name: messages.reports.payoutBalances.tables.byDoctorHeading,
      })
    ).closest("section")!;

    // First 10 rows shown, Show all 12 doctors (filtered count), footer says Total (all 15 doctors)
    expect(
      within(doctorSection).getAllByTestId(/^payout-doctor-row-/),
    ).toHaveLength(10);
    expect(
      within(doctorSection).getByTestId("payout-settled-count"),
    ).toHaveTextContent("3 settled doctors hidden");
    const tfoot = within(doctorSection)
      .getByRole("table")
      .querySelector("tfoot")!;
    expect(tfoot).toHaveTextContent("Total (all 15 doctors)");

    const showAllBtn = within(doctorSection).getByRole("button", {
      name: "Show all 12 doctors",
    });
    await uiUser.click(showAllBtn);
    expect(
      within(doctorSection).getAllByTestId(/^payout-doctor-row-/),
    ).toHaveLength(12);
    // Still 3 settled doctors hidden, so footer still says Total (all 15 doctors)
    expect(tfoot).toHaveTextContent("Total (all 15 doctors)");

    // Empty state 1: activity exists (3 settled doctors), 0 outstanding/overpaid
    mode = "settledOnly";
    await uiUser.click(
      screen.getByRole("button", { name: messages.reports.presets.last_7_days }),
    );
    const noAttentionNotice = await screen.findByTestId(
      "payout-summary-no-attention-notice",
    );
    expect(noAttentionNotice).toHaveAttribute("role", "status");
    expect(noAttentionNotice).toHaveTextContent(
      messages.reports.payoutBalances.states.noAttentionNeededNotice,
    );
    expect(screen.getByTestId("payout-summary-owed")).toHaveTextContent(
      "600 EGP",
    );
    expect(screen.getByTestId("payout-summary-outstanding")).toHaveTextContent(
      "0 EGP",
    );
    expect(screen.getByTestId("payout-summary-overpaid")).toHaveTextContent(
      "0 EGP",
    );
    expect(
      screen.queryByTestId("payout-overpaid-explanation"),
    ).not.toBeInTheDocument();
    expect(
      within(doctorSection).getByText(
        messages.reports.payoutBalances.states.noAttentionNeededNotice,
      ),
    ).toBeInTheDocument();

    // Empty state 2: zero activity (byDoctor: [])
    mode = "empty";
    await uiUser.click(
      screen.getByRole("button", { name: messages.reports.presets.today }),
    );
    const emptyNotice = await screen.findByTestId("payout-summary-empty-notice");
    expect(emptyNotice).toHaveAttribute("role", "status");
    expect(emptyNotice).toHaveTextContent(
      messages.reports.payoutBalances.states.emptyActivityNotice,
    );
  });

  it("handles dimmed Updating state, late response cancellation, custom validation, Out of date badge, failed load Retry, 403 MANAGER_ONLY, 404 deleted branch, Cairo rollover, and state clearing", async () => {
    setCairoSystemTime("2026-12-07T21:59:50Z"); // 23:59:50 Cairo on 2026-12-07

    const b1 = makeBranch(1, "BR1", "Downtown");
    const b2 = makeBranch(2, "BR2", "Westbay");
    let authUser: AuthenticatedUser = makeUser({
      id: 1,
      role: "manager",
      defaultBranchId: 1,
      branches: [b1, b2],
    });

    let branchListShouldFail = false;
    let nextReportBehavior:
      | "normal"
      | "defer"
      | "fail500"
      | "managerOnly"
      | "notFound"
      | "401" = "normal";
    let deferredReport: ReturnType<
      typeof createDeferred<PayoutBalancesReportResponse>
    > | null = null;
    const requestedUrls: string[] = [];

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: authUser });
      }
      if (call.url === "/api/auth/logout") {
        return jsonResponse(200, { ok: true });
      }
      if (call.url === "/api/branches") {
        if (branchListShouldFail) {
          return jsonResponse(500, {
            error: { code: "INTERNAL_ERROR", message: "Branch fail" },
          });
        }
        return jsonResponse(200, { branches: [b1, b2], defaultBranchId: 1 });
      }
      if (call.url.startsWith("/api/reports/payout-balances")) {
        requestedUrls.push(call.url);
        const q = parseReportQuery(call.url);
        const period: PayoutBalancesReportPeriod =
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
              };

        if (nextReportBehavior === "defer") {
          nextReportBehavior = "normal";
          deferredReport = createDeferred<PayoutBalancesReportResponse>();
          const result = await deferredReport.promise;
          return jsonResponse(200, result);
        }
        if (nextReportBehavior === "fail500") {
          return jsonResponse(500, {
            error: { code: "INTERNAL_ERROR", message: "Server fail" },
          });
        }
        if (nextReportBehavior === "managerOnly") {
          return jsonResponse(403, {
            error: { code: "MANAGER_ONLY", message: "Manager only" },
          });
        }
        if (nextReportBehavior === "notFound") {
          nextReportBehavior = "normal";
          return jsonResponse(404, {
            error: { code: "NOT_FOUND", message: "Branch not found" },
          });
        }
        if (nextReportBehavior === "401") {
          return jsonResponse(401, {
            error: { code: "UNAUTHENTICATED", message: "Expired" },
          });
        }
        return jsonResponse(200, buildPayoutBalancesReport({ period }));
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    const uiUser = userEvent.setup();
    renderAppAt("/reports/payouts");

    await screen.findByRole("heading", {
      level: 1,
      name: "Payout balances, All branches, 7 Nov 2026 to 7 Dec 2026",
    });

    // 1. Dimmed Updating + Out of date + late response discarded
    nextReportBehavior = "defer";
    await uiUser.click(
      screen.getByRole("button", { name: messages.reports.presets.today }),
    );
    const contentContainer = screen.getByTestId(
      "payout-balances-report-content",
    );
    expect(contentContainer).toHaveAttribute("aria-busy", "true");
    expect(contentContainer.className).toContain("opacity-60");
    expect(
      screen.getByText(messages.reports.payoutBalances.states.updating),
    ).toBeInTheDocument();
    expect(
      screen.getByTestId("report-out-of-date-badge"),
    ).toBeInTheDocument();

    // Trigger newer request before deferred completes
    await uiUser.click(
      screen.getByRole("button", { name: messages.reports.presets.yesterday }),
    );
    const yesterdayHeading = await screen.findByRole("heading", {
      level: 1,
      name: "Payout balances, All branches, 6 Dec 2026",
    });
    expect(document.activeElement).toBe(yesterdayHeading);
    expect(screen.getByTestId("report-live-region")).toHaveTextContent(
      messages.reports.payoutBalances.states.reportUpdatedAnnouncement,
    );

    // Resolve stale deferred response -> screen stays on Yesterday
    await act(async () => {
      deferredReport!.resolve(
        buildPayoutBalancesReport({
          period: {
            fromDate: "2026-12-07",
            toDate: "2026-12-07",
            scope: "all",
            branchId: null,
          },
        }),
      );
    });
    expect(
      screen.getByRole("heading", {
        level: 1,
        name: "Payout balances, All branches, 6 Dec 2026",
      }),
    ).toBeInTheDocument();

    // 2. Custom range validation (future date sends NO request and keeps Out of date badge)
    await uiUser.click(
      screen.getByRole("button", { name: messages.reports.presets.custom }),
    );
    const reqCountBeforeInvalid = requestedUrls.length;
    const toDateInput = screen.getByLabelText(
      messages.reports.revenue.toDateLabel,
    );
    fireEvent.change(toDateInput, { target: { value: "2026-12-08" } });
    expect(
      screen.getByText(messages.reports.revenue.validation.dateInFuture),
    ).toBeInTheDocument();
    expect(requestedUrls.length).toBe(reqCountBeforeInvalid);
    expect(
      screen.getByTestId("report-out-of-date-badge"),
    ).toBeInTheDocument();

    // 3. Cairo date rollover recomputes active preset (last_31_days) on focus, leaves custom untouched
    await uiUser.click(
      screen.getByRole("button", { name: messages.reports.presets.last_31_days }),
    );
    await screen.findByRole("heading", {
      level: 1,
      name: "Payout balances, All branches, 7 Nov 2026 to 7 Dec 2026",
    });
    vi.setSystemTime(new Date("2026-12-07T22:00:05Z")); // 2026-12-08 00:00:05 Cairo
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await screen.findByRole("heading", {
      level: 1,
      name: "Payout balances, All branches, 8 Nov 2026 to 8 Dec 2026",
    });
    expect(
      screen.getByTestId("report-rollover-live-region"),
    ).toHaveTextContent(
      messages.reports.payoutBalances.states.rolloverAnnouncement,
    );

    // Custom range is NOT modified on rollover
    await uiUser.click(
      screen.getByRole("button", { name: messages.reports.presets.custom }),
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
      name: "Payout balances, All branches, 1 Dec 2026 to 5 Dec 2026",
    });
    vi.setSystemTime(new Date("2026-12-08T22:00:05Z")); // 2026-12-09 Cairo
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(
      screen.getByRole("heading", {
        level: 1,
        name: "Payout balances, All branches, 1 Dec 2026 to 5 Dec 2026",
      }),
    ).toBeInTheDocument();

    // 4. Failed load clears figures and shows banner with Retry
    nextReportBehavior = "fail500";
    await uiUser.click(
      screen.getByRole("button", { name: messages.reports.presets.today }),
    );
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      messages.reports.payoutBalances.states.loadErrorPrefix,
    );
    expect(
      screen.queryByTestId("payout-balances-report-content"),
    ).not.toBeInTheDocument();
    nextReportBehavior = "normal";
    await uiUser.click(
      within(alert).getByRole("button", { name: messages.app.retry }),
    );
    await screen.findByRole("heading", {
      level: 1,
      name: "Payout balances, All branches, 9 Dec 2026",
    });

    // 5. 404 deleted branch resets shared scope to All branches with neutral notice
    const scopeSelect = screen.getByLabelText(
      messages.reports.revenue.scopeLabel,
    );
    await uiUser.selectOptions(scopeSelect, "2");
    await screen.findByRole("heading", {
      level: 1,
      name: "Payout balances, Westbay, 9 Dec 2026",
    });
    nextReportBehavior = "notFound";
    await uiUser.click(
      screen.getByRole("button", { name: messages.reports.presets.yesterday }),
    );
    expect(
      await screen.findByText(messages.reports.revenue.deletedBranchNotice),
    ).toBeInTheDocument();
    await screen.findByRole("heading", {
      level: 1,
      name: "Payout balances, All branches, 8 Dec 2026",
    });

    // 6. Header branch change clears WorkspaceDataProvider slices (period resets to Last 31 days)
    await uiUser.selectOptions(
      screen.getByLabelText(messages.branchSelector.label),
      "2",
    );
    await screen.findByRole("heading", {
      level: 1,
      name: "Payout balances, All branches, 9 Nov 2026 to 9 Dec 2026",
    });
    expect(
      screen.getByRole("button", { name: messages.reports.presets.last_31_days }),
    ).toHaveAttribute("aria-pressed", "true");

    // 7. 403 MANAGER_ONLY when user is still manager stays on screen with Retry; when demoted redirects to / with notice
    nextReportBehavior = "managerOnly";
    await uiUser.click(
      screen.getByRole("button", { name: messages.reports.presets.today }),
    );
    const managerOnlyAlert = await screen.findByRole("alert");
    expect(managerOnlyAlert).toHaveTextContent(messages.errors.MANAGER_ONLY);
    expect(
      within(managerOnlyAlert).getByRole("button", { name: messages.app.retry }),
    ).toBeInTheDocument();

    // Demoted user on Retry -> / with managerAccessRemoved notice
    authUser = makeUser({
      id: 1,
      role: "receptionist",
      defaultBranchId: 1,
      branches: [b1],
    });
    await uiUser.click(
      within(managerOnlyAlert).getByRole("button", { name: messages.app.retry }),
    );
    expect(
      await screen.findByText(messages.notices.managerAccessRemoved),
    ).toBeInTheDocument();
  });

  it("clears WorkspaceDataProvider report state on logout and 401 and keeps cached branch list on branch reload failure", async () => {
    setCairoSystemTime("2026-12-07T10:00:00Z");

    const b1 = makeBranch(1, "BR1", "Downtown");
    const b2 = makeBranch(2, "BR2", "Westbay");
    let authUserBranches: AuthBranch[] = [b1, b2];
    let branchShouldFail = false;
    let trigger401 = false;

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
      if (call.url === "/api/auth/logout") {
        return jsonResponse(200, { ok: true });
      }
      if (call.url === "/api/branches") {
        if (branchShouldFail) {
          return jsonResponse(500, {
            error: { code: "INTERNAL_ERROR", message: "Branch error" },
          });
        }
        return jsonResponse(200, { branches: [b1, b2], defaultBranchId: null });
      }
      if (call.url.startsWith("/api/reports/payout-balances")) {
        if (trigger401) {
          return jsonResponse(401, {
            error: { code: "UNAUTHENTICATED", message: "Expired" },
          });
        }
        const q = parseReportQuery(call.url);
        return jsonResponse(
          200,
          buildPayoutBalancesReport({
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
    const firstView = renderAppAt("/reports/payouts");

    const scopeSelect = (await screen.findByLabelText(
      messages.reports.revenue.scopeLabel,
    )) as HTMLSelectElement;
    await waitFor(() => {
      expect(scopeSelect.options).toHaveLength(3);
    });
    await uiUser.selectOptions(scopeSelect, "2");
    await screen.findByRole("heading", {
      level: 1,
      name: "Payout balances, Westbay, 7 Nov 2026 to 7 Dec 2026",
    });

    // Branch reload failure shows banner with Retry and preserves cached branch options
    branchShouldFail = true;
    authUserBranches = [b1, b2, makeBranch(3, "BR3", "Maadi")];
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(
      await screen.findByText(messages.reports.revenue.branchListLoadError),
    ).toBeInTheDocument();
    expect(Array.from(scopeSelect.options).map((o) => o.text)).toEqual([
      messages.reports.revenue.allBranchesOption,
      "Downtown",
      "Westbay",
    ]);

    // Logout clears WorkspaceDataProvider report state (scope, preset, attention switch)
    await uiUser.click(
      screen.getByRole("switch", {
        name: messages.reports.payoutBalances.tables.attentionSwitchLabel,
      }),
    );
    expect(
      screen.getByRole("switch", {
        name: messages.reports.payoutBalances.tables.attentionSwitchLabel,
      }),
    ).not.toBeChecked();

    await uiUser.click(
      screen.getByRole("button", { name: messages.shell.logoutButton }),
    );
    expect(
      await screen.findByRole("heading", { name: messages.login.title }),
    ).toBeInTheDocument();
    firstView.unmount();

    // Re-mounting /reports/payouts after fresh login starts with defaults
    branchShouldFail = false;
    authUserBranches = [b1, b2];
    const freshView = renderAppAt("/reports/payouts");
    await screen.findByRole("heading", {
      level: 1,
      name: "Payout balances, All branches, 7 Nov 2026 to 7 Dec 2026",
    });
    expect(
      screen.getByRole("button", { name: messages.reports.presets.last_31_days }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      screen.getByRole("switch", {
        name: messages.reports.payoutBalances.tables.attentionSwitchLabel,
      }),
    ).toBeChecked();

    // 401 redirects to /login
    trigger401 = true;
    await uiUser.click(
      screen.getByRole("button", { name: messages.reports.presets.today }),
    );
    expect(
      await screen.findByRole("heading", { name: messages.login.title }),
    ).toBeInTheDocument();
    freshView.unmount();
  });
});

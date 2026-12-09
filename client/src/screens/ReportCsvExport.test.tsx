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
  PayoutBalancesReportResponse,
  RevenueAmountBreakdown,
  RevenueReportDayRow,
  RevenueReportPeriod,
  RevenueReportResponse,
} from "../api/types";
import { CSV_EXPORT_TIMEOUT_MS } from "../api/reports";
import { applyDocumentLocale } from "../i18n/direction";
import { messages } from "../i18n/messages";
import { AppShell } from "../routes/AppRoutes";
import {
  createDeferred,
  installFetchMock,
  jsonResponse,
  makeBranch,
  makeUser,
  type RecordedFetchCall,
} from "../test/mockFetch";
import { addCalendarDays, countInclusiveReportDays } from "../utils/revenueReport";

function setCairoSystemTime(isoUtc: string): void {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date(isoUtc));
}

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
): RevenueReportDayRow[] {
  const days = countInclusiveReportDays(fromDate, toDate);
  const rows: RevenueReportDayRow[] = [];
  for (let i = 0; i < days; i += 1) {
    const date = addCalendarDays(fromDate, i);
    rows.push({
      date,
      ...(i === 0
        ? makeBreakdown(2, 1500, 400, 50, 1050)
        : makeBreakdown(0, 0, 0, 0, 0)),
    });
  }
  return rows;
}

function buildRevenueReport(period: RevenueReportPeriod): RevenueReportResponse {
  const byDay = buildDayRows(period.fromDate, period.toDate);
  const totalsSum = makeBreakdown(2, 1500, 400, 50, 1050);
  const byBranch =
    period.scope === "all"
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
            branchId: period.branchId,
            branchCode: `BR${period.branchId}`,
            branchName: period.branchId === 2 ? "Westbay" : "Downtown",
            ...totalsSum,
          },
        ];

  return {
    period,
    totals: {
      ...totalsSum,
      voidedCount: 1,
      voidedAmount: 200,
    },
    byBranch,
    byDay,
    byPaymentMethod: {
      cash: totalsSum,
      card: makeBreakdown(0, 0, 0, 0, 0),
      insurance: makeBreakdown(0, 0, 0, 0, 0),
      bank_transfer: makeBreakdown(0, 0, 0, 0, 0),
    },
    byPatientSource: {
      doctor_referral: makeBreakdown(0, 0, 0, 0, 0),
      clinic: totalsSum,
      vezeeta: makeBreakdown(0, 0, 0, 0, 0),
    },
    byDoctor: [
      {
        branchId: byBranch[0]?.branchId ?? 1,
        branchCode: byBranch[0]?.branchCode ?? "BR1",
        doctorId: 10,
        doctorName: "د. سارة Ahmed",
        doctorActive: true,
        ...totalsSum,
      },
    ],
  };
}

function buildPayoutBalancesReport(
  period: RevenueReportPeriod,
): PayoutBalancesReportResponse {
  const byBranch =
    period.scope === "all"
      ? [
          {
            branchId: 1,
            branchCode: "BR1",
            branchName: "Downtown",
            owedAmount: 1000,
            paidAmount: 600,
            outstandingAmount: 400,
            overpaidAmount: 0,
          },
          {
            branchId: 2,
            branchCode: "BR2",
            branchName: "Westbay",
            owedAmount: 0,
            paidAmount: 0,
            outstandingAmount: 0,
            overpaidAmount: 0,
          },
        ]
      : [
          {
            branchId: period.branchId,
            branchCode: `BR${period.branchId}`,
            branchName: period.branchId === 2 ? "Westbay" : "Downtown",
            owedAmount: 1000,
            paidAmount: 600,
            outstandingAmount: 400,
            overpaidAmount: 0,
          },
        ];

  return {
    period,
    totals: {
      owedAmount: 1000,
      paidAmount: 600,
      outstandingAmount: 400,
      overpaidAmount: 0,
    },
    byBranch,
    byDoctor: [
      {
        branchId: byBranch[0]?.branchId ?? 1,
        branchCode: byBranch[0]?.branchCode ?? "BR1",
        doctorId: 10,
        doctorName: "د. سارة Ahmed",
        doctorActive: true,
        owedAmount: 1000,
        paidAmount: 600,
        outstandingAmount: 400,
        overpaidAmount: 0,
        openDateCount: 1,
        oldestOpenDate: period.fromDate,
        dates: [
          {
            date: period.fromDate,
            owedAmount: 1000,
            paidAmount: 600,
            balanceAmount: 400,
          },
        ],
      },
    ],
  };
}

function parseReportQuery(url: string) {
  const parsed = new URL(url, "http://localhost");
  return {
    pathname: parsed.pathname,
    scope: parsed.searchParams.get("scope"),
    branchId: parsed.searchParams.get("branchId"),
    fromDate: parsed.searchParams.get("fromDate"),
    toDate: parsed.searchParams.get("toDate"),
    searchParams: parsed.searchParams,
  };
}

function csvResponse(
  body: string,
  filenameHeader: string | null = 'attachment; filename="bills_all_2026-12-01_2026-12-07.csv"',
): Response {
  const headers: Record<string, string> = {
    "content-type": "text/csv; charset=utf-8",
    "cache-control": "no-store",
  };
  if (filenameHeader !== null) {
    headers["content-disposition"] = filenameHeader;
  }
  return new Response(`\uFEFF${body}`, {
    status: 200,
    headers,
  });
}

function setupObjectUrlAndAnchorSpy() {
  const originalCreate = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
  const originalRevoke = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");

  let counter = 0;
  const createdBlobs: Blob[] = [];
  const createObjectUrlSpy = vi.fn((blob: Blob | MediaSource) => {
    counter += 1;
    if (blob instanceof Blob) {
      createdBlobs.push(blob);
    }
    return `blob:http://localhost/csv-${counter}`;
  });
  const revokeObjectUrlSpy = vi.fn();

  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    writable: true,
    value: createObjectUrlSpy,
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    configurable: true,
    writable: true,
    value: revokeObjectUrlSpy,
  });

  const clickedAnchors: Array<{
    download: string | null;
    href: string | null;
    connectedAtClick: boolean;
    hidden: boolean;
  }> = [];

  const clickSpy = vi
    .spyOn(HTMLAnchorElement.prototype, "click")
    .mockImplementation(function (this: HTMLAnchorElement) {
      clickedAnchors.push({
        download: this.getAttribute("download"),
        href: this.getAttribute("href"),
        connectedAtClick: this.isConnected,
        hidden: this.style.display === "none",
      });
    });

  const restore = (): void => {
    if (originalCreate) {
      Object.defineProperty(URL, "createObjectURL", originalCreate);
    } else {
      delete (URL as unknown as Record<string, unknown>).createObjectURL;
    }
    if (originalRevoke) {
      Object.defineProperty(URL, "revokeObjectURL", originalRevoke);
    } else {
      delete (URL as unknown as Record<string, unknown>).revokeObjectURL;
    }
  };

  return {
    createObjectUrlSpy,
    revokeObjectUrlSpy,
    clickSpy,
    clickedAnchors,
    createdBlobs,
    restore,
  };
}

function renderAppAt(initialPath: string) {
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <AppShell />
    </MemoryRouter>,
  );
}

describe("Manager report CSV download buttons (Step 5.5b)", () => {
  let restoreUrlMocks: (() => void) | null = null;

  afterEach(() => {
    restoreUrlMocks?.();
    restoreUrlMocks = null;
    vi.useRealTimers();
    vi.restoreAllMocks();
    applyDocumentLocale("en");
    document.title = messages.app.name;
    document.body.innerHTML = "";
  });

  it("places CSV download buttons only on Revenue and Payout balances screens and nowhere else", async () => {
    const branches: AuthBranch[] = [
      makeBranch(1, "BR1", "Downtown"),
      makeBranch(2, "BR2", "Westbay"),
    ];
    const manager = makeUser({
      id: 1,
      role: "manager",
      fullName: "Manager User",
      defaultBranchId: 1,
      branches,
    });
    const receptionist = makeUser({
      id: 2,
      role: "receptionist",
      fullName: "Reception User",
      defaultBranchId: 1,
      branches: [branches[0]!],
    });

    let activeUser = manager;

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: activeUser });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, {
          branches: activeUser.branches,
          defaultBranchId: activeUser.defaultBranchId,
        });
      }
      if (call.url.startsWith("/api/reports/revenue")) {
        const q = parseReportQuery(call.url);
        return jsonResponse(
          200,
          buildRevenueReport({
            scope: q.scope === "all" ? "all" : "branch",
            branchId: q.scope === "all" ? null : Number(q.branchId),
            fromDate: q.fromDate!,
            toDate: q.toDate!,
          } as RevenueReportPeriod),
        );
      }
      if (call.url.startsWith("/api/reports/payout-balances")) {
        const q = parseReportQuery(call.url);
        return jsonResponse(
          200,
          buildPayoutBalancesReport({
            scope: q.scope === "all" ? "all" : "branch",
            branchId: q.scope === "all" ? null : Number(q.branchId),
            fromDate: q.fromDate!,
            toDate: q.toDate!,
          } as RevenueReportPeriod),
        );
      }
      if (call.url.startsWith("/api/doctors")) {
        return jsonResponse(200, { doctors: [] });
      }
      if (call.url.startsWith("/api/reservations")) {
        return jsonResponse(200, { reservations: [] });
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
      if (call.url.startsWith("/api/payouts")) {
        return jsonResponse(200, {
          balances: [],
          payouts: [],
          dateWindow: { earliestDate: null, latestDate: "2026-12-07" },
        });
      }
      if (call.url === "/api/users") {
        return jsonResponse(200, { users: [] });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    // Revenue screen shows Download bills (CSV) only
    const revView = renderAppAt("/reports/revenue");
    const billsBtn = await screen.findByRole("button", {
      name: messages.reports.csvExport.billsButton,
    });
    expect(billsBtn).toBeInTheDocument();
    expect(
      screen.queryByRole("button", {
        name: messages.reports.csvExport.payoutsButton,
      }),
    ).not.toBeInTheDocument();
    revView.unmount();

    // Payout balances screen shows Download payouts (CSV) only
    const payView = renderAppAt("/reports/payouts");
    const payoutsBtn = await screen.findByRole("button", {
      name: messages.reports.csvExport.payoutsButton,
    });
    expect(payoutsBtn).toBeInTheDocument();
    expect(
      screen.queryByRole("button", {
        name: messages.reports.csvExport.billsButton,
      }),
    ).not.toBeInTheDocument();
    payView.unmount();

    // Non-report routes never show either button (manager & receptionist)
    for (const [user, path, expectedHeading] of [
      [manager, "/", messages.reception.pageTitle],
      [manager, "/billing", messages.billing.pageTitle],
      [manager, "/payouts", messages.payouts.pageTitle],
      [manager, "/users", messages.users.pageTitle],
      [receptionist, "/", messages.reception.pageTitle],
      [receptionist, "/billing", messages.billing.pageTitle],
      [receptionist, "/payouts", messages.payouts.pageTitle],
    ] as const) {
      activeUser = user;
      const view = renderAppAt(path);
      await screen.findByRole("heading", { name: expectedHeading });
      expect(
        screen.queryByRole("button", {
          name: messages.reports.csvExport.billsButton,
        }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", {
          name: messages.reports.csvExport.payoutsButton,
        }),
      ).not.toBeInTheDocument();
      view.unmount();
    }
  });

  it("keeps ReportHeaderCard always mounted with single stable h1, neutral unloaded heading/title, disabled reasons, notes visibility, and controls availability on both screens", async () => {
    setCairoSystemTime("2026-12-07T10:00:00Z");

    const branches = [makeBranch(1, "BR1", "Downtown")];
    const manager = makeUser({
      id: 1,
      role: "manager",
      defaultBranchId: null,
      branches,
    });

    for (const screenCase of [
      {
        route: "/reports/revenue",
        endpointPrefix: "/api/reports/revenue",
        neutralTitle: "Revenue",
        headingId: "revenue-report-heading",
        buttonLabel: messages.reports.csvExport.billsButton,
        expectedNote: `${messages.reports.csvExport.billsNote} ${messages.reports.csvExport.financialDataNote}`,
        loadedHeadingName:
          "Revenue, All branches, 1 Dec 2026 to 7 Dec 2026 (month to date)",
        summaryTestId: "summary-total-revenue",
        presetToClick: messages.reports.presets.today,
        secondHeadingName: "Revenue, All branches, 7 Dec 2026",
        buildResponse: (p: RevenueReportPeriod) => buildRevenueReport(p),
      },
      {
        route: "/reports/payouts",
        endpointPrefix: "/api/reports/payout-balances",
        neutralTitle: "Payout balances",
        headingId: "payout-balances-report-heading",
        buttonLabel: messages.reports.csvExport.payoutsButton,
        expectedNote: `${messages.reports.csvExport.payoutsNote} ${messages.reports.csvExport.financialDataNote}`,
        loadedHeadingName:
          "Payout balances, All branches, 7 Nov 2026 to 7 Dec 2026",
        summaryTestId: "payout-summary-owed",
        presetToClick: messages.reports.presets.today,
        secondHeadingName: "Payout balances, All branches, 7 Dec 2026",
        buildResponse: (p: RevenueReportPeriod) => buildPayoutBalancesReport(p),
      },
    ] as const) {
      let reportDeferred = createDeferred<Response>();
      let reportMode: "deferred" | "fail_500" | "normal" = "deferred";

      installFetchMock(async (call) => {
        if (call.url === "/api/auth/me") {
          return jsonResponse(200, { user: manager });
        }
        if (call.url === "/api/branches") {
          return jsonResponse(200, { branches, defaultBranchId: null });
        }
        if (call.url.startsWith(screenCase.endpointPrefix)) {
          if (reportMode === "deferred") {
            return reportDeferred.promise;
          }
          if (reportMode === "fail_500") {
            return jsonResponse(500, {
              error: { code: "INTERNAL_ERROR", message: "Server down" },
            });
          }
          const q = parseReportQuery(call.url);
          return jsonResponse(
            200,
            screenCase.buildResponse({
              scope: q.scope === "all" ? "all" : "branch",
              branchId: q.scope === "all" ? null : Number(q.branchId),
              fromDate: q.fromDate!,
              toDate: q.toDate!,
            } as RevenueReportPeriod),
          );
        }
        return jsonResponse(200, { status: "ok", database: "connected" });
      });

      const uiUser = userEvent.setup();
      const view = renderAppAt(screenCase.route);

      // 1. Initial load: single h1 with neutral heading, Loading... status, neutral document.title,
      //    no summary cards/tables, controls available, CSV button disabled with reason, no notes.
      const initialH1 = await screen.findByRole("heading", {
        level: 1,
        name: screenCase.neutralTitle,
      });
      expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
      expect(initialH1).toHaveAttribute("id", screenCase.headingId);
      expect(initialH1).toHaveTextContent(screenCase.neutralTitle);
      expect(initialH1.textContent).not.toContain("All branches");
      expect(initialH1.textContent).not.toContain("2026");
      await waitFor(() => expect(document.title).toBe(screenCase.neutralTitle));
      expect(screen.queryByTestId("report-out-of-date-badge")).not.toBeInTheDocument();
      expect(screen.queryByTestId(screenCase.summaryTestId)).not.toBeInTheDocument();
      expect(screen.getByText("Loading…")).toHaveAttribute("role", "status");
      expect(
        screen.getByLabelText(messages.reports.revenue.scopeLabel),
      ).toBeEnabled();

      const downloadBtn = screen.getByRole("button", {
        name: screenCase.buttonLabel,
      });
      expect(downloadBtn).toBeDisabled();
      expect(downloadBtn).toHaveAccessibleDescription(
        messages.reports.csvExport.disabledLoading,
      );
      expect(screen.queryByTestId("csv-export-notes")).not.toBeInTheDocument();

      // 2. Complete initial load: same h1 DOM node & id, loaded heading, loaded title, button enabled, notes visible
      await act(async () => {
        reportDeferred.resolve(
          jsonResponse(
            200,
            screenCase.buildResponse({
              scope: "all",
              branchId: null,
              fromDate:
                screenCase.route === "/reports/revenue"
                  ? "2026-12-01"
                  : "2026-11-07",
              toDate: "2026-12-07",
            }),
          ),
        );
      });

      const loadedH1 = await screen.findByRole("heading", {
        level: 1,
        name: screenCase.loadedHeadingName,
      });
      expect(loadedH1).toBe(initialH1);
      expect(loadedH1).toHaveAttribute("id", screenCase.headingId);
      expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
      expect(document.title).toBe(screenCase.loadedHeadingName);
      expect(document.title).not.toMatch(/EGP/);
      expect(screen.getByTestId(screenCase.summaryTestId)).toBeInTheDocument();
      expect(downloadBtn).toBeEnabled();
      expect(screen.getByTestId("csv-export-notes")).toHaveTextContent(
        screenCase.expectedNote,
      );

      // 3. Reloading while out of date -> button disabled with disabledLoading, then h1 focused on load
      reportMode = "deferred";
      reportDeferred = createDeferred<Response>();
      await uiUser.click(
        screen.getByRole("button", { name: screenCase.presetToClick }),
      );
      expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
      expect(document.title).toBe(screenCase.loadedHeadingName);
      expect(screen.getByTestId("csv-export-notes")).toHaveTextContent(
        screenCase.expectedNote,
      );
      expect(downloadBtn).toBeDisabled();
      expect(downloadBtn).toHaveAccessibleDescription(
        messages.reports.csvExport.disabledLoading,
      );
      expect(screen.getByTestId("report-out-of-date-badge")).toBeInTheDocument();

      await act(async () => {
        reportDeferred.resolve(
          jsonResponse(
            200,
            screenCase.buildResponse({
              scope: "all",
              branchId: null,
              fromDate: "2026-12-07",
              toDate: "2026-12-07",
            }),
          ),
        );
      });

      await screen.findByRole("heading", {
        level: 1,
        name: screenCase.secondHeadingName,
      });
      expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
      expect(document.title).toBe(screenCase.secondHeadingName);
      expect(document.activeElement).toBe(initialH1);
      expect(downloadBtn).toBeEnabled();

      // 4. Invalid custom range -> disabled with disabledOutOfDate, no export fires
      reportMode = "normal";
      await uiUser.click(
        screen.getByRole("button", { name: messages.reports.presets.custom }),
      );
      fireEvent.change(
        screen.getByLabelText(messages.reports.revenue.toDateLabel),
        { target: { value: "2026-12-20" } },
      );
      expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
      expect(document.title).toBe(screenCase.secondHeadingName);
      expect(screen.getByTestId("csv-export-notes")).toHaveTextContent(
        screenCase.expectedNote,
      );
      expect(downloadBtn).toBeDisabled();
      expect(downloadBtn).toHaveAccessibleDescription(
        messages.reports.csvExport.disabledOutOfDate,
      );

      // 5. Failed load -> neutral heading, same h1 id, neutral document.title,
      //    no summary cards/tables, no notes, disabledFailed reason, controls still usable
      reportMode = "fail_500";
      await uiUser.click(
        screen.getByRole("button", {
          name: messages.reports.presets.yesterday,
        }),
      );
      await screen.findByRole("alert");
      expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
      expect(initialH1).toHaveAttribute("id", screenCase.headingId);
      expect(initialH1).toHaveTextContent(screenCase.neutralTitle);
      expect(initialH1.textContent).not.toContain("2026");
      expect(initialH1.textContent).not.toContain("All branches");
      expect(document.title).toBe(screenCase.neutralTitle);
      expect(screen.queryByTestId(screenCase.summaryTestId)).not.toBeInTheDocument();
      expect(screen.queryByTestId("csv-export-notes")).not.toBeInTheDocument();
      expect(downloadBtn).toBeDisabled();
      expect(downloadBtn).toHaveAccessibleDescription(
        messages.reports.csvExport.disabledFailed,
      );

      // Controls stay available after failure and recover cleanly
      reportMode = "normal";
      await uiUser.click(
        screen.getByRole("button", { name: screenCase.presetToClick }),
      );
      await screen.findByRole("heading", {
        level: 1,
        name: screenCase.secondHeadingName,
      });
      expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
      expect(document.title).toBe(screenCase.secondHeadingName);
      expect(screen.getByTestId("csv-export-notes")).toHaveTextContent(
        screenCase.expectedNote,
      );
      expect(downloadBtn).toBeEnabled();

      view.unmount();
      expect(document.title).toBe(messages.app.name);
    }
  });

  it("downloads bills and payouts CSV using loaded period/scope, revokes object URL, removes anchor, handles unsafe/missing filenames, and leaves storage/URL/console clean", async () => {
    setCairoSystemTime("2026-12-07T10:00:00Z");
    const spies = setupObjectUrlAndAnchorSpy();
    restoreUrlMocks = spies.restore;

    const consoleLogSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const consoleWarnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const storageSetItemSpy =
      typeof Storage !== "undefined"
        ? vi.spyOn(Storage.prototype, "setItem")
        : null;

    const branches = [
      makeBranch(1, "BR1", "Downtown"),
      makeBranch(2, "BR2", "Westbay"),
    ];
    const manager = makeUser({
      id: 1,
      role: "manager",
      defaultBranchId: 2,
      branches,
    });

    const csvCalls: RecordedFetchCall[] = [];
    let csvMode: "valid_all" | "valid_branch" | "unsafe_header" | "missing_header" =
      "valid_all";

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: manager });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches, defaultBranchId: 2 });
      }
      if (call.url.startsWith("/api/reports/revenue")) {
        const q = parseReportQuery(call.url);
        return jsonResponse(
          200,
          buildRevenueReport({
            scope: q.scope === "all" ? "all" : "branch",
            branchId: q.scope === "all" ? null : Number(q.branchId),
            fromDate: q.fromDate!,
            toDate: q.toDate!,
          } as RevenueReportPeriod),
        );
      }
      if (call.url.startsWith("/api/reports/payout-balances")) {
        const q = parseReportQuery(call.url);
        return jsonResponse(
          200,
          buildPayoutBalancesReport({
            scope: q.scope === "all" ? "all" : "branch",
            branchId: q.scope === "all" ? null : Number(q.branchId),
            fromDate: q.fromDate!,
            toDate: q.toDate!,
          } as RevenueReportPeriod),
        );
      }
      if (
        call.url.startsWith("/api/reports/bills.csv") ||
        call.url.startsWith("/api/reports/payouts.csv")
      ) {
        csvCalls.push(call);
        if (csvMode === "valid_all") {
          return csvResponse(
            "Reference\r\nBR1-INV-2026-0001\r\n",
            'attachment; filename="bills_all_2026-12-01_2026-12-07.csv"',
          );
        }
        if (csvMode === "valid_branch") {
          return csvResponse(
            "Reference\r\nBR1-INV-2026-0001\r\n",
            'attachment; filename="bills_BR1_2026-12-07_2026-12-07.csv"',
          );
        }
        if (csvMode === "unsafe_header") {
          return csvResponse(
            "Reference\r\n",
            'attachment; filename="../bad path.csv"',
          );
        }
        return csvResponse("Reference\r\n", null);
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    const uiUser = userEvent.setup();
    const revView = renderAppAt("/reports/revenue");

    const billsBtn = await screen.findByRole("button", {
      name: messages.reports.csvExport.billsButton,
    });
    await waitFor(() => expect(billsBtn).toBeEnabled());

    // Even though header BranchSelector defaulted to branch 2, report loaded scope=all -> CSV uses scope=all
    expect(screen.getByTestId("active-branch-header")).toHaveTextContent(
      "Westbay",
    );

    billsBtn.focus();
    await uiUser.click(billsBtn);

    await waitFor(() => expect(spies.clickedAnchors).toHaveLength(1));
    expect(csvCalls).toHaveLength(1);
    const q1 = parseReportQuery(csvCalls[0]!.url);
    expect(q1.pathname).toBe("/api/reports/bills.csv");
    expect(q1.scope).toBe("all");
    expect(q1.branchId).toBeNull();
    expect(q1.fromDate).toBe("2026-12-01");
    expect(q1.toDate).toBe("2026-12-07");

    expect(spies.clickedAnchors[0]).toEqual({
      download: "bills_all_2026-12-01_2026-12-07.csv",
      href: "blob:http://localhost/csv-1",
      connectedAtClick: true,
      hidden: true,
    });
    expect(spies.createObjectUrlSpy).toHaveBeenCalledTimes(1);
    expect(spies.revokeObjectUrlSpy).toHaveBeenCalledTimes(1);
    expect(spies.revokeObjectUrlSpy).toHaveBeenCalledWith(
      "blob:http://localhost/csv-1",
    );
    expect(
      document.body.querySelectorAll("a[download], a[href^='blob:']"),
    ).toHaveLength(0);

    const liveRegion = screen.getByTestId("csv-export-live-region");
    expect(liveRegion).toHaveTextContent(
      messages.reports.csvExport.downloadStarted,
    );
    expect(liveRegion.textContent).not.toMatch(/EGP|\.csv|Downtown|Ahmed/i);
    // Focus does not move on success
    expect(document.activeElement).toBe(billsBtn);

    // Switch report scope to branch 1 and Today -> sends branchId=1 (and no scope=)
    await uiUser.selectOptions(
      screen.getByLabelText(messages.reports.revenue.scopeLabel),
      "1",
    );
    await uiUser.click(
      screen.getByRole("button", { name: messages.reports.presets.today }),
    );
    await screen.findByRole("heading", {
      level: 1,
      name: "Revenue, Downtown, 7 Dec 2026",
    });

    csvMode = "valid_branch";
    await uiUser.click(billsBtn);
    await waitFor(() => expect(spies.clickedAnchors).toHaveLength(2));
    const q2 = parseReportQuery(csvCalls[1]!.url);
    expect(q2.scope).toBeNull();
    expect(q2.branchId).toBe("1");
    expect(q2.fromDate).toBe("2026-12-07");
    expect(q2.toDate).toBe("2026-12-07");
    expect(spies.clickedAnchors[1]?.download).toBe(
      "bills_BR1_2026-12-07_2026-12-07.csv",
    );

    // Unsafe header -> generic fallback "bills.csv"
    csvMode = "unsafe_header";
    await uiUser.click(billsBtn);
    await waitFor(() => expect(spies.clickedAnchors).toHaveLength(3));
    expect(spies.clickedAnchors[2]?.download).toBe("bills.csv");

    // Missing header -> generic fallback "bills.csv"
    csvMode = "missing_header";
    await uiUser.click(billsBtn);
    await waitFor(() => expect(spies.clickedAnchors).toHaveLength(4));
    expect(spies.clickedAnchors[3]?.download).toBe("bills.csv");

    revView.unmount();

    // Payouts screen fallback "payouts.csv" when header missing
    const payView = renderAppAt("/reports/payouts");
    const payoutsBtn = await screen.findByRole("button", {
      name: messages.reports.csvExport.payoutsButton,
    });
    await waitFor(() => expect(payoutsBtn).toBeEnabled());
    await uiUser.click(payoutsBtn);
    await waitFor(() => expect(spies.clickedAnchors).toHaveLength(5));
    const q5 = parseReportQuery(csvCalls[4]!.url);
    expect(q5.pathname).toBe("/api/reports/payouts.csv");
    expect(q5.scope).toBe("all");
    expect(q5.branchId).toBeNull();
    expect(spies.clickedAnchors[4]?.download).toBe("payouts.csv");
    payView.unmount();

    // Nothing in storage, URL, or console
    if (storageSetItemSpy) {
      expect(storageSetItemSpy).not.toHaveBeenCalled();
    }
    if (window.localStorage) {
      expect(window.localStorage.length).toBe(0);
    }
    if (window.sessionStorage) {
      expect(window.sessionStorage.length).toBe(0);
    }
    expect(window.location.search).toBe("");
    expect(consoleLogSpy).not.toHaveBeenCalled();
    expect(consoleWarnSpy).not.toHaveBeenCalled();
    expect(consoleErrorSpy).not.toHaveBeenCalled();
  });

  it("never triggers a download when transfer fails midway and shows incomplete-download error", async () => {
    setCairoSystemTime("2026-12-07T10:00:00Z");
    const spies = setupObjectUrlAndAnchorSpy();
    restoreUrlMocks = spies.restore;

    const branches = [makeBranch(1, "BR1", "Downtown")];
    const manager = makeUser({
      id: 1,
      role: "manager",
      defaultBranchId: null,
      branches,
    });

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: manager });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches, defaultBranchId: null });
      }
      if (call.url.startsWith("/api/reports/revenue")) {
        return jsonResponse(
          200,
          buildRevenueReport({
            scope: "all",
            branchId: null,
            fromDate: "2026-12-01",
            toDate: "2026-12-07",
          }),
        );
      }
      if (call.url.startsWith("/api/reports/bills.csv")) {
        return {
          ok: true,
          status: 200,
          statusText: "OK",
          headers: new Headers({
            "content-type": "text/csv; charset=utf-8",
            "content-disposition": 'attachment; filename="bills_all.csv"',
          }),
          blob: vi.fn().mockRejectedValue(new TypeError("Socket destroyed")),
        } as unknown as Response;
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    const uiUser = userEvent.setup();
    renderAppAt("/reports/revenue");

    const billsBtn = await screen.findByRole("button", {
      name: messages.reports.csvExport.billsButton,
    });
    await waitFor(() => expect(billsBtn).toBeEnabled());
    await uiUser.click(billsBtn);

    const banner = await screen.findByTestId("csv-export-error-banner");
    expect(banner).toHaveAttribute("role", "alert");
    expect(banner).toHaveTextContent(
      messages.reports.csvExport.errors.downloadIncomplete,
    );
    expect(document.activeElement).toBe(banner);
    expect(spies.createObjectUrlSpy).not.toHaveBeenCalled();
    expect(spies.clickedAnchors).toHaveLength(0);
  });

  it("shows Preparing file..., blocks double clicks, supports Cancel (returning focus) and aborts on scope, preset, custom date, Refresh, branch change, navigation, logout, and 401 without aborting on plain re-render or no-op focus", async () => {
    setCairoSystemTime("2026-12-07T10:00:00Z");
    const spies = setupObjectUrlAndAnchorSpy();
    restoreUrlMocks = spies.restore;

    const branches = [
      makeBranch(1, "BR1", "Downtown"),
      makeBranch(2, "BR2", "Westbay"),
    ];
    const manager = makeUser({
      id: 1,
      role: "manager",
      defaultBranchId: 1,
      branches,
    });

    let pendingExportDeferred = createDeferred<Response>();
    let capturedExportSignal: AbortSignal | undefined;
    let exportFetchCount = 0;
    let authMeCount = 0;

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        authMeCount += 1;
        return jsonResponse(200, { user: manager });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches, defaultBranchId: 1 });
      }
      if (call.url === "/api/auth/logout") {
        return jsonResponse(200, { ok: true });
      }
      if (call.url.startsWith("/api/reports/revenue")) {
        const q = parseReportQuery(call.url);
        return jsonResponse(
          200,
          buildRevenueReport({
            scope: q.scope === "all" ? "all" : "branch",
            branchId: q.scope === "all" ? null : Number(q.branchId),
            fromDate: q.fromDate!,
            toDate: q.toDate!,
          } as RevenueReportPeriod),
        );
      }
      if (call.url.startsWith("/api/reports/payout-balances")) {
        const q = parseReportQuery(call.url);
        return jsonResponse(
          200,
          buildPayoutBalancesReport({
            scope: q.scope === "all" ? "all" : "branch",
            branchId: q.scope === "all" ? null : Number(q.branchId),
            fromDate: q.fromDate!,
            toDate: q.toDate!,
          } as RevenueReportPeriod),
        );
      }
      if (call.url.startsWith("/api/reports/bills.csv")) {
        exportFetchCount += 1;
        capturedExportSignal = call.signal;
        return pendingExportDeferred.promise;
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
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    const uiUser = userEvent.setup();
    renderAppAt("/reports/revenue");

    const billsBtn = await screen.findByRole("button", {
      name: messages.reports.csvExport.billsButton,
    });
    await waitFor(() => expect(billsBtn).toBeEnabled());

    // 1. Start export -> Preparing file..., disabled button blocks double click, no-op focus doesn't abort
    await uiUser.click(billsBtn);
    expect(exportFetchCount).toBe(1);
    expect(billsBtn).toBeDisabled();
    expect(screen.getByTestId("csv-export-preparing")).toHaveTextContent(
      messages.reports.csvExport.preparing,
    );
    expect(screen.getByTestId("csv-export-live-region")).toHaveTextContent(
      messages.reports.csvExport.preparing,
    );
    await uiUser.click(billsBtn);
    expect(exportFetchCount).toBe(1);

    // No-op focus (same Cairo date) does not abort export
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(capturedExportSignal?.aborted).toBe(false);
    expect(screen.getByTestId("csv-export-preparing")).toBeInTheDocument();

    // Plain re-render (e.g. toggling chart/table view) and re-clicking already-active preset do not abort export
    await uiUser.click(
      screen.getByRole("button", {
        name: messages.reports.revenue.chart.viewAsTableButton,
      }),
    );
    await uiUser.click(
      screen.getByRole("button", {
        name: messages.reports.presets.this_month,
      }),
    );
    expect(capturedExportSignal?.aborted).toBe(false);
    expect(screen.getByTestId("csv-export-preparing")).toBeInTheDocument();

    // 2. Manual Cancel -> aborts, returns focus to Download button, shows Export cancelled. (no banner, no Retry)
    const firstDeferred = pendingExportDeferred;
    await uiUser.click(screen.getByRole("button", { name: messages.app.cancel }));
    expect(capturedExportSignal?.aborted).toBe(true);
    expect(screen.queryByTestId("csv-export-preparing")).not.toBeInTheDocument();
    const cancelStatusNote = screen.getByTestId("csv-export-status-note");
    expect(cancelStatusNote).toHaveTextContent(
      messages.reports.csvExport.cancelled,
    );
    expect(cancelStatusNote).not.toHaveAttribute("role", "alert");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: messages.app.retry }),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("csv-export-live-region")).toHaveTextContent(
      messages.reports.csvExport.cancelled,
    );
    expect(
      screen.queryByTestId("csv-export-error-banner"),
    ).not.toBeInTheDocument();
    expect(document.activeElement).toBe(billsBtn);
    expect(billsBtn).toBeEnabled();

    // Late resolution of aborted export never triggers download
    await act(async () => {
      firstDeferred.resolve(csvResponse("Reference\r\n"));
    });
    expect(spies.createObjectUrlSpy).not.toHaveBeenCalled();
    expect(spies.clickedAnchors).toHaveLength(0);
    expect(screen.getByTestId("csv-export-live-region")).toHaveTextContent(
      messages.reports.csvExport.cancelled,
    );

    // 3. Report change aborts: Scope change, Preset change, Custom date change, Refresh
    const startPendingExport = async () => {
      pendingExportDeferred = createDeferred<Response>();
      await waitFor(() => expect(billsBtn).toBeEnabled());
      await uiUser.click(billsBtn);
      expect(screen.getByTestId("csv-export-preparing")).toBeInTheDocument();
      return {
        signal: capturedExportSignal!,
        deferred: pendingExportDeferred,
      };
    };

    const assertCancelledReportChangedNonErrorNote = (): void => {
      const note = screen.getByTestId("csv-export-status-note");
      expect(note).toHaveTextContent(
        messages.reports.csvExport.cancelledReportChanged,
      );
      expect(note).not.toHaveAttribute("role", "alert");
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(
        screen.queryByTestId("csv-export-error-banner"),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: messages.app.retry }),
      ).not.toBeInTheDocument();
      expect(screen.getByTestId("csv-export-live-region")).toHaveTextContent(
        messages.reports.csvExport.cancelledReportChanged,
      );
    };

    // 3a. Scope change (plus late response after report-change abort never downloads)
    const scopeRun = await startPendingExport();
    await uiUser.selectOptions(
      screen.getByLabelText(messages.reports.revenue.scopeLabel),
      "1",
    );
    expect(scopeRun.signal.aborted).toBe(true);
    assertCancelledReportChangedNonErrorNote();
    await act(async () => {
      scopeRun.deferred.resolve(csvResponse("Reference\r\n"));
    });
    expect(spies.createObjectUrlSpy).not.toHaveBeenCalled();
    expect(spies.clickedAnchors).toHaveLength(0);

    // 3b. Preset change
    const presetRun = await startPendingExport();
    await uiUser.click(
      screen.getByRole("button", { name: messages.reports.presets.yesterday }),
    );
    expect(presetRun.signal.aborted).toBe(true);
    assertCancelledReportChangedNonErrorNote();

    // 3c. Custom date change (no focus move from date input to status note or Download button)
    await uiUser.click(
      screen.getByRole("button", { name: messages.reports.presets.custom }),
    );
    const customRun = await startPendingExport();
    const fromDateInput = screen.getByLabelText(
      messages.reports.revenue.fromDateLabel,
    );
    fromDateInput.focus();
    fireEvent.change(fromDateInput, { target: { value: "2026-12-05" } });
    expect(customRun.signal.aborted).toBe(true);
    assertCancelledReportChangedNonErrorNote();
    expect(document.activeElement).toBe(fromDateInput);

    // 3d. Refresh click (focus stays on Refresh button, no focus move)
    const refreshRun = await startPendingExport();
    const refreshBtn = screen.getByRole("button", {
      name: messages.reports.revenue.refreshButton,
    });
    await uiUser.click(refreshBtn);
    expect(refreshRun.signal.aborted).toBe(true);
    assertCancelledReportChangedNonErrorNote();
    expect(document.activeElement).toBe(refreshBtn);

    // 4. Header branch change aborts and clears everything (shows no cancelled note)
    const branchRun = await startPendingExport();
    await uiUser.selectOptions(
      screen.getByLabelText(messages.branchSelector.label),
      "2",
    );
    expect(branchRun.signal.aborted).toBe(true);
    await waitFor(() =>
      expect(
        screen.getByRole("button", {
          name: messages.reports.csvExport.billsButton,
        }),
      ).toBeEnabled(),
    );
    expect(
      screen.queryByTestId("csv-export-status-note"),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("csv-export-live-region")).toHaveTextContent("");

    // 5. Navigation to another screen aborts
    const currentBillsBtn = screen.getByRole("button", {
      name: messages.reports.csvExport.billsButton,
    });
    pendingExportDeferred = createDeferred<Response>();
    await uiUser.click(currentBillsBtn);
    const navSignal = capturedExportSignal!;
    await uiUser.click(
      screen.getByRole("link", { name: messages.shell.billingNavLink }),
    );
    expect(navSignal.aborted).toBe(true);
    await screen.findByRole("heading", { name: messages.billing.pageTitle });

    // Return to reports/revenue and verify logout aborts
    await uiUser.click(
      screen.getByRole("link", { name: messages.shell.reportsNavLink }),
    );
    const btnBeforeLogout = await screen.findByRole("button", {
      name: messages.reports.csvExport.billsButton,
    });
    await waitFor(() => expect(btnBeforeLogout).toBeEnabled());
    pendingExportDeferred = createDeferred<Response>();
    await uiUser.click(btnBeforeLogout);
    const logoutSignal = capturedExportSignal!;
    await uiUser.click(
      screen.getByRole("button", { name: messages.shell.logoutButton }),
    );
    expect(logoutSignal.aborted).toBe(true);
    await screen.findByRole("heading", { name: messages.login.title });

    expect(spies.createObjectUrlSpy).not.toHaveBeenCalled();
    expect(authMeCount).toBeGreaterThanOrEqual(1);
  });

  it("aborts export on 401 and redirects to login", async () => {
    setCairoSystemTime("2026-12-07T10:00:00Z");
    const spies = setupObjectUrlAndAnchorSpy();
    restoreUrlMocks = spies.restore;

    const branches = [makeBranch(1, "BR1", "Downtown")];
    const manager = makeUser({
      id: 1,
      role: "manager",
      defaultBranchId: null,
      branches,
    });

    let exportSignal: AbortSignal | undefined;

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: manager });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches, defaultBranchId: null });
      }
      if (call.url.startsWith("/api/reports/revenue")) {
        return jsonResponse(
          200,
          buildRevenueReport({
            scope: "all",
            branchId: null,
            fromDate: "2026-12-01",
            toDate: "2026-12-07",
          }),
        );
      }
      if (call.url.startsWith("/api/reports/bills.csv")) {
        exportSignal = call.signal;
        return jsonResponse(401, {
          error: { code: "UNAUTHENTICATED", message: "Session expired" },
        });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    const uiUser = userEvent.setup();
    renderAppAt("/reports/revenue");

    const billsBtn = await screen.findByRole("button", {
      name: messages.reports.csvExport.billsButton,
    });
    await waitFor(() => expect(billsBtn).toBeEnabled());
    await uiUser.click(billsBtn);

    await screen.findByRole("heading", { name: messages.login.title });
    expect(exportSignal?.aborted).toBe(true);
    expect(spies.createObjectUrlSpy).not.toHaveBeenCalled();
  });

  it("maps every export error without server details, moves focus to banner with Retry as next tab stop, clears stale error on selection change, handles MANAGER_ONLY re-check, and handles 404 deleted branch without Retry", async () => {
    setCairoSystemTime("2026-12-07T10:00:00Z");
    const spies = setupObjectUrlAndAnchorSpy();
    restoreUrlMocks = spies.restore;

    const branches = [
      makeBranch(1, "BR1", "Downtown"),
      makeBranch(2, "BR2", "Westbay"),
    ];
    let currentUser = makeUser({
      id: 1,
      role: "manager",
      defaultBranchId: null,
      branches,
    });

    let csvBehavior:
      | "too_large"
      | "busy"
      | "export_timeout"
      | "network_error"
      | "client_timeout"
      | "manager_only"
      | "not_found"
      | "ok" = "too_large";

    let authMeCalls = 0;
    let branchesCalls = 0;

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        authMeCalls += 1;
        return jsonResponse(200, { user: currentUser });
      }
      if (call.url === "/api/branches") {
        branchesCalls += 1;
        return jsonResponse(200, {
          branches: currentUser.branches,
          defaultBranchId: currentUser.defaultBranchId,
        });
      }
      if (call.url.startsWith("/api/reports/revenue")) {
        const q = parseReportQuery(call.url);
        return jsonResponse(
          200,
          buildRevenueReport({
            scope: q.scope === "all" ? "all" : "branch",
            branchId: q.scope === "all" ? null : Number(q.branchId),
            fromDate: q.fromDate!,
            toDate: q.toDate!,
          } as RevenueReportPeriod),
        );
      }
      if (call.url.startsWith("/api/reports/bills.csv")) {
        switch (csvBehavior) {
          case "too_large":
            return jsonResponse(409, {
              error: {
                code: "EXPORT_TOO_LARGE",
                message: "Exceeds 100000 rows",
                details: { maxRows: 100_000 },
              },
            });
          case "busy":
            return jsonResponse(
              429,
              {
                error: { code: "EXPORT_BUSY", message: "Try in 5s" },
              },
              { "retry-after": "5" },
            );
          case "export_timeout":
            return jsonResponse(503, {
              error: { code: "EXPORT_TIMEOUT", message: "Timed out after 60s" },
            });
          case "network_error":
            throw new TypeError("Failed to fetch");
          case "client_timeout":
            return new Promise((_resolve, reject) => {
              call.signal?.addEventListener(
                "abort",
                () => {
                  reject(new DOMException("Aborted", "AbortError"));
                },
                { once: true },
              );
            });
          case "manager_only":
            return jsonResponse(403, {
              error: { code: "MANAGER_ONLY", message: "Manager required" },
            });
          case "not_found":
            return jsonResponse(404, {
              error: { code: "NOT_FOUND", message: "Branch not found" },
            });
          case "ok":
            return csvResponse(
              "Reference\r\n",
              'attachment; filename="bills_all_2026-12-01_2026-12-07.csv"',
            );
        }
      }
      if (call.url.startsWith("/api/doctors")) {
        return jsonResponse(200, { doctors: [] });
      }
      if (call.url.startsWith("/api/reservations")) {
        return jsonResponse(200, { reservations: [] });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    const uiUser = userEvent.setup();
    renderAppAt("/reports/revenue");

    const billsBtn = await screen.findByRole("button", {
      name: messages.reports.csvExport.billsButton,
    });
    await waitFor(() => expect(billsBtn).toBeEnabled());

    // 1. Check EXPORT_TOO_LARGE, EXPORT_BUSY, EXPORT_TIMEOUT, network error, client 90s timeout
    for (const [mode, expectedText] of [
      ["too_large", "This period has too many rows. Choose a shorter period."],
      ["busy", "Another export is running. Try again in a few seconds."],
      [
        "export_timeout",
        "The export took too long. Choose a shorter period and try again.",
      ],
      [
        "network_error",
        "The download did not finish. The file may be incomplete, so try again.",
      ],
    ] as const) {
      csvBehavior = mode;
      await uiUser.click(billsBtn);
      const banner = await screen.findByTestId("csv-export-error-banner");
      expect(banner).toHaveAttribute("role", "alert");
      expect(banner).toHaveAttribute("tabIndex", "-1");
      expect(banner).toHaveTextContent(expectedText);
      expect(banner.textContent).not.toMatch(/\d/);
      expect(document.activeElement).toBe(banner);

      const retryBtn = within(banner).getByRole("button", {
        name: messages.app.retry,
      });
      await uiUser.tab();
      expect(document.activeElement).toBe(retryBtn);
    }

    // Retry from banner succeeds
    csvBehavior = "ok";
    await uiUser.click(
      within(screen.getByTestId("csv-export-error-banner")).getByRole(
        "button",
        { name: messages.app.retry },
      ),
    );
    await waitFor(() => expect(spies.clickedAnchors).toHaveLength(1));
    expect(
      screen.queryByTestId("csv-export-error-banner"),
    ).not.toBeInTheDocument();

    // Client 90s timeout maps to downloadIncomplete
    csvBehavior = "client_timeout";
    await uiUser.click(billsBtn);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CSV_EXPORT_TIMEOUT_MS);
    });
    const timeoutBanner = await screen.findByTestId("csv-export-error-banner");
    expect(timeoutBanner).toHaveTextContent(
      messages.reports.csvExport.errors.downloadIncomplete,
    );
    expect(document.activeElement).toBe(timeoutBanner);

    // Changing selection clears the stale export error
    await uiUser.click(
      screen.getByRole("button", { name: messages.reports.presets.today }),
    );
    expect(
      screen.queryByTestId("csv-export-error-banner"),
    ).not.toBeInTheDocument();

    // 2. 404 NOT_FOUND on branch export -> neutral deletedBranchNotice (not export banner, no Retry),
    //    scope switches to All branches, branches refresh, report reloads, notice persists
    await uiUser.selectOptions(
      screen.getByLabelText(messages.reports.revenue.scopeLabel),
      "1",
    );
    await screen.findByRole("heading", {
      level: 1,
      name: "Revenue, Downtown, 7 Dec 2026",
    });

    const branchesCallsBefore404 = branchesCalls;
    csvBehavior = "not_found";
    await uiUser.click(billsBtn);

    const deletedNotice = await screen.findByText(
      messages.reports.revenue.deletedBranchNotice,
    );
    expect(deletedNotice.closest("[role='status']")).toHaveAttribute(
      "aria-live",
      "polite",
    );
    expect(
      screen.queryByTestId("csv-export-error-banner"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: messages.app.retry }),
    ).not.toBeInTheDocument();
    expect(branchesCalls).toBeGreaterThan(branchesCallsBefore404);
    expect(
      screen.getByLabelText(messages.reports.revenue.scopeLabel),
    ).toHaveValue("all");
    await screen.findByRole("heading", {
      level: 1,
      name: "Revenue, All branches, 7 Dec 2026",
    });
    expect(
      screen.queryByTestId("csv-export-status-note"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("csv-export-error-banner"),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(messages.reports.revenue.deletedBranchNotice),
    ).toBeInTheDocument();

    // 3. MANAGER_ONLY when user is still manager -> re-checks /api/auth/me, shows MANAGER_ONLY in export banner
    const authCallsBeforeStillManager = authMeCalls;
    csvBehavior = "manager_only";
    await uiUser.click(billsBtn);
    const managerOnlyBanner = await screen.findByTestId(
      "csv-export-error-banner",
    );
    expect(authMeCalls).toBe(authCallsBeforeStillManager + 1);
    expect(managerOnlyBanner).toHaveTextContent(messages.errors.MANAGER_ONLY);
    expect(document.activeElement).toBe(managerOnlyBanner);

    // 4. MANAGER_ONLY when user was demoted to receptionist -> navigates to / with neutral notice
    currentUser = makeUser({
      id: 1,
      role: "receptionist",
      defaultBranchId: 1,
      branches: [branches[0]!],
    });
    await uiUser.click(
      within(managerOnlyBanner).getByRole("button", {
        name: messages.app.retry,
      }),
    );
    expect(
      await screen.findByText(messages.notices.managerAccessRemoved),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("heading", { name: messages.reception.pageTitle }),
    ).toBeInTheDocument();
  });

  it("renders CSV export controls, notes, preparing state, cancelled note, and error banner cleanly in RTL", async () => {
    setCairoSystemTime("2026-12-07T10:00:00Z");
    applyDocumentLocale("ar");
    expect(document.documentElement.dir).toBe("rtl");

    const spies = setupObjectUrlAndAnchorSpy();
    restoreUrlMocks = spies.restore;

    const branches = [makeBranch(1, "BR1", "الفرع الرئيسي Downtown")];
    const manager = makeUser({
      id: 1,
      role: "manager",
      defaultBranchId: null,
      branches,
    });

    let exportDeferred = createDeferred<Response>();
    let exportMode: "deferred" | "busy" = "deferred";

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: manager });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches, defaultBranchId: null });
      }
      if (call.url.startsWith("/api/reports/payout-balances")) {
        return jsonResponse(
          200,
          buildPayoutBalancesReport({
            scope: "all",
            branchId: null,
            fromDate: "2026-11-07",
            toDate: "2026-12-07",
          }),
        );
      }
      if (call.url.startsWith("/api/reports/payouts.csv")) {
        if (exportMode === "deferred") {
          return exportDeferred.promise;
        }
        return jsonResponse(429, {
          error: { code: "EXPORT_BUSY", message: "Busy" },
        });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    const uiUser = userEvent.setup();
    renderAppAt("/reports/payouts");

    const payoutsBtn = await screen.findByRole("button", {
      name: messages.reports.csvExport.payoutsButton,
    });
    await waitFor(() => expect(payoutsBtn).toBeEnabled());
    expect(screen.getByTestId("csv-export-notes")).toHaveTextContent(
      `${messages.reports.csvExport.payoutsNote} ${messages.reports.csvExport.financialDataNote}`,
    );

    // Preparing & Cancel in RTL
    await uiUser.click(payoutsBtn);
    expect(screen.getByTestId("csv-export-preparing")).toHaveTextContent(
      messages.reports.csvExport.preparing,
    );
    await uiUser.click(screen.getByRole("button", { name: messages.app.cancel }));
    expect(screen.getByTestId("csv-export-status-note")).toHaveTextContent(
      messages.reports.csvExport.cancelled,
    );

    // Error banner in RTL
    exportMode = "busy";
    await uiUser.click(payoutsBtn);
    const banner = await screen.findByTestId("csv-export-error-banner");
    expect(banner).toHaveTextContent(messages.errors.EXPORT_BUSY);
    expect(
      within(banner).getByRole("button", { name: messages.app.retry }),
    ).toBeInTheDocument();
  });

  it("clears a previous export error banner when clicking Refresh on both report screens", async () => {
    setCairoSystemTime("2026-12-07T10:00:00Z");

    const branches = [makeBranch(1, "BR1", "Downtown")];
    const manager = makeUser({
      id: 1,
      role: "manager",
      defaultBranchId: null,
      branches,
    });

    for (const screenCase of [
      {
        route: "/reports/revenue",
        reportPrefix: "/api/reports/revenue",
        csvPrefix: "/api/reports/bills.csv",
        buttonLabel: messages.reports.csvExport.billsButton,
        fromDate: "2026-12-01",
        toDate: "2026-12-07",
        buildResponse: (p: RevenueReportPeriod) => buildRevenueReport(p),
      },
      {
        route: "/reports/payouts",
        reportPrefix: "/api/reports/payout-balances",
        csvPrefix: "/api/reports/payouts.csv",
        buttonLabel: messages.reports.csvExport.payoutsButton,
        fromDate: "2026-11-07",
        toDate: "2026-12-07",
        buildResponse: (p: RevenueReportPeriod) => buildPayoutBalancesReport(p),
      },
    ] as const) {
      let reportFetchCount = 0;
      let deferNextReport = false;
      let refreshDeferred = createDeferred<Response>();

      installFetchMock(async (call) => {
        if (call.url === "/api/auth/me") {
          return jsonResponse(200, { user: manager });
        }
        if (call.url === "/api/branches") {
          return jsonResponse(200, { branches, defaultBranchId: null });
        }
        if (call.url.startsWith(screenCase.reportPrefix)) {
          reportFetchCount += 1;
          if (deferNextReport) {
            return refreshDeferred.promise;
          }
          const q = parseReportQuery(call.url);
          return jsonResponse(
            200,
            screenCase.buildResponse({
              scope: q.scope === "all" ? "all" : "branch",
              branchId: q.scope === "all" ? null : Number(q.branchId),
              fromDate: q.fromDate!,
              toDate: q.toDate!,
            } as RevenueReportPeriod),
          );
        }
        if (call.url.startsWith(screenCase.csvPrefix)) {
          return jsonResponse(
            429,
            { error: { code: "EXPORT_BUSY", message: "Try in 5s" } },
            { "retry-after": "5" },
          );
        }
        return jsonResponse(200, { status: "ok", database: "connected" });
      });

      const uiUser = userEvent.setup();
      const view = renderAppAt(screenCase.route);

      const downloadBtn = await screen.findByRole("button", {
        name: screenCase.buttonLabel,
      });
      await waitFor(() => expect(downloadBtn).toBeEnabled());
      const fetchesAfterInitialLoad = reportFetchCount;

      // Trigger an export failure so the error banner is visible and focused
      await uiUser.click(downloadBtn);
      const banner = await screen.findByTestId("csv-export-error-banner");
      expect(banner).toHaveAttribute("role", "alert");
      expect(banner).toHaveTextContent(messages.errors.EXPORT_BUSY);
      expect(document.activeElement).toBe(banner);

      // Defer the reload triggered by clicking Refresh so we can assert immediate clearing
      deferNextReport = true;
      refreshDeferred = createDeferred<Response>();

      await uiUser.click(
        screen.getByRole("button", {
          name: messages.reports.revenue.refreshButton,
        }),
      );

      expect(
        screen.queryByTestId("csv-export-error-banner"),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByTestId("csv-export-status-note"),
      ).not.toBeInTheDocument();
      expect(screen.getByTestId("csv-export-live-region")).toHaveTextContent(
        "",
      );
      expect(reportFetchCount).toBe(fetchesAfterInitialLoad + 1);
      expect(downloadBtn).toBeDisabled();

      // Complete the Refresh reload and confirm banner/note stay cleared
      await act(async () => {
        refreshDeferred.resolve(
          jsonResponse(
            200,
            screenCase.buildResponse({
              scope: "all",
              branchId: null,
              fromDate: screenCase.fromDate,
              toDate: screenCase.toDate,
            }),
          ),
        );
      });

      await waitFor(() => expect(downloadBtn).toBeEnabled());
      expect(
        screen.queryByTestId("csv-export-error-banner"),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByTestId("csv-export-status-note"),
      ).not.toBeInTheDocument();

      view.unmount();
    }
  });
});

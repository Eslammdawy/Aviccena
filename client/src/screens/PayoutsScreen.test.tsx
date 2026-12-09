import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import type {
  DoctorPayoutBalance,
  ListPayoutsResponse,
  ListTransactionsResponse,
  ManagerPayoutListItem,
  ReceptionistPayoutListItem,
  TransactionsSummary,
} from "../api/types";
import { messages } from "../i18n/messages";
import { AppShell } from "../routes/AppRoutes";
import {
  createDeferred,
  installFetchMock,
  jsonResponse,
  makeBranch,
  makeUser,
} from "../test/mockFetch";
import { addDaysToIsoDate, getCairoTodayDate } from "../utils/cairoDate";

function makeBalance(
  overrides: Partial<DoctorPayoutBalance> = {},
): DoctorPayoutBalance {
  return {
    doctorId: 1,
    doctorName: "Dr. Ahmed Hassan",
    active: true,
    owedAmount: 1000,
    paidAmount: 400,
    outstandingAmount: 600,
    ...overrides,
  };
}

function makeManagerPayout(
  overrides: Partial<ManagerPayoutListItem> = {},
): ManagerPayoutListItem {
  const today = getCairoTodayDate();
  return {
    id: 10,
    reference: "BR1-PAY-2026-0001",
    doctorId: 1,
    doctorName: "Dr. Ahmed Hassan",
    doctorActive: true,
    forDate: today,
    amount: 400,
    method: "cash",
    createdAt: `${today}T11:30:00+02:00`,
    reversed: false,
    reversedAt: null,
    reversalReason: null,
    ...overrides,
  };
}

function makeReceptionistPayout(
  overrides: Partial<ReceptionistPayoutListItem> = {},
): ReceptionistPayoutListItem {
  const { reversalReason: _rr, ...rest } = makeManagerPayout(overrides);
  return rest;
}

function makePayoutsResponse(
  overrides: Partial<ListPayoutsResponse> = {},
): ListPayoutsResponse {
  const today = getCairoTodayDate();
  return {
    balances: [makeBalance()],
    payouts: [makeReceptionistPayout()],
    dateWindow: {
      earliestDate: addDaysToIsoDate(today, -7),
      latestDate: today,
    },
    ...overrides,
  };
}

function makeTransactionsSummary(
  cashTotalAmount = 1200,
): TransactionsSummary {
  return {
    billCount: 1,
    totalAmount: cashTotalAmount,
    clinicAmount: 200,
    platformAmount: 0,
    doctorAmount: cashTotalAmount - 200,
    voidedCount: 0,
    voidedAmount: 0,
    byPaymentMethod: {
      cash: {
        billCount: 1,
        totalAmount: cashTotalAmount,
        clinicAmount: 200,
        platformAmount: 0,
        doctorAmount: cashTotalAmount - 200,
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
    byDoctor: [],
    appliedFilters: {
      doctorId: null,
      paymentMethod: null,
    },
  };
}

function makeTransactionsResponse(
  cashTotalAmount = 1200,
): ListTransactionsResponse {
  const today = getCairoTodayDate();
  return {
    transactions: [],
    nextBeforeId: null,
    summary: makeTransactionsSummary(cashTotalAmount),
    dateWindow: {
      earliestDate: addDaysToIsoDate(today, -7),
      latestDate: today,
    },
  };
}

function renderAppAt(initialEntries: string[]) {
  return render(
    <MemoryRouter initialEntries={initialEntries}>
      <AppShell />
    </MemoryRouter>,
  );
}

describe("Doctor payouts screen (/payouts)", () => {
  it("renders Payouts link after Billing for both roles with aria-current and labelled nav, and navigates cleanly", async () => {
    const user = userEvent.setup();
    const today = getCairoTodayDate();
    const b1 = makeBranch(1, "BR1", "Downtown");

    // 1. Receptionist
    const recUser = makeUser({
      id: 2,
      role: "receptionist",
      defaultBranchId: 1,
      branches: [b1],
    });
    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: recUser });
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
      if (call.url.startsWith("/api/payouts")) {
        return jsonResponse(200, makePayoutsResponse());
      }
      if (call.url.startsWith("/api/transactions")) {
        return jsonResponse(200, makeTransactionsResponse());
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    const recView = renderAppAt(["/"]);
    const recNav = await screen.findByRole("navigation", {
      name: messages.shell.navAriaLabel,
    });
    const recLinks = within(recNav).getAllByRole("link");
    expect(recLinks.map((l) => l.textContent)).toEqual([
      messages.shell.receptionNavLink,
      messages.shell.billingNavLink,
      messages.shell.payoutsNavLink,
    ]);

    const recPayoutsLink = within(recNav).getByRole("link", {
      name: messages.shell.payoutsNavLink,
    });
    expect(recPayoutsLink).not.toHaveAttribute("aria-current");

    await user.click(recPayoutsLink);
    expect(
      await screen.findByRole("heading", { name: messages.payouts.pageTitle }),
    ).toBeInTheDocument();
    expect(recPayoutsLink).toHaveAttribute("aria-current", "page");
    expect(
      within(recNav).getByRole("link", {
        name: messages.shell.billingNavLink,
      }),
    ).not.toHaveAttribute("aria-current");
    recView.unmount();

    // 2. Manager
    const mgrUser = makeUser({
      id: 1,
      role: "manager",
      defaultBranchId: 1,
      branches: [b1],
    });
    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: mgrUser });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url.startsWith("/api/payouts")) {
        return jsonResponse(
          200,
          makePayoutsResponse({
            dateWindow: { earliestDate: null, latestDate: today },
          }),
        );
      }
      if (call.url.startsWith("/api/transactions")) {
        return jsonResponse(200, makeTransactionsResponse());
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/payouts"]);
    const mgrNav = await screen.findByRole("navigation", {
      name: messages.shell.navAriaLabel,
    });
    const mgrLinks = within(mgrNav).getAllByRole("link");
    expect(mgrLinks.map((l) => l.textContent)).toEqual([
      messages.shell.receptionNavLink,
      messages.shell.billingNavLink,
      messages.shell.payoutsNavLink,
      messages.shell.reportsNavLink,
      messages.shell.doctorsNavLink,
      messages.shell.usersNavLink,
    ]);
    expect(
      within(mgrNav).getByRole("link", {
        name: messages.shell.payoutsNavLink,
      }),
    ).toHaveAttribute("aria-current", "page");
    expect(
      await screen.findByRole("heading", { name: messages.payouts.pageTitle }),
    ).toBeInTheDocument();
  });

  it("fetches no payout or transaction data without a selected branch", async () => {
    const b1 = makeBranch(1, "BR1", "Downtown");
    const b2 = makeBranch(2, "MAI", "Maadi");
    const mgrNoDefault = makeUser({
      id: 1,
      role: "manager",
      defaultBranchId: null,
      branches: [b1, b2],
    });

    const { calls } = installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: mgrNoDefault });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, {
          branches: [b1, b2],
          defaultBranchId: null,
        });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/payouts"]);
    expect(
      await screen.findByRole("heading", {
        name: messages.shell.selectBranchHeading,
      }),
    ).toBeInTheDocument();

    expect(calls.some((c) => c.url.startsWith("/api/payouts"))).toBe(false);
    expect(calls.some((c) => c.url.startsWith("/api/transactions"))).toBe(
      false,
    );
    expect(calls.some((c) => c.url.startsWith("/api/doctors"))).toBe(false);
  });

  it("enforces date limits from dateWindow for receptionists and managers and clamps 403 DATE_OUT_OF_WINDOW without resetting branch", async () => {
    const user = userEvent.setup();
    const today = getCairoTodayDate();
    const earliest = addDaysToIsoDate(today, -3);
    const b1 = makeBranch(1, "BR1", "Downtown");
    const b2 = makeBranch(2, "MAI", "Maadi");

    const recUser = makeUser({
      id: 2,
      role: "receptionist",
      defaultBranchId: 1,
      branches: [b1, b2],
    });

    const { calls } = installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: recUser });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, {
          branches: [b1, b2],
          defaultBranchId: 1,
        });
      }
      if (call.url.startsWith("/api/payouts")) {
        const parsed = new URL(call.url, "http://localhost");
        const dateParam = parsed.searchParams.get("date");
        if (dateParam && dateParam < earliest) {
          return jsonResponse(403, {
            error: {
              code: "DATE_OUT_OF_WINDOW",
              message: "Outside history window",
            },
          });
        }
        return jsonResponse(
          200,
          makePayoutsResponse({
            dateWindow: { earliestDate: earliest, latestDate: today },
          }),
        );
      }
      if (call.url.startsWith("/api/transactions")) {
        return jsonResponse(200, makeTransactionsResponse());
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    const recView = renderAppAt(["/payouts"]);
    await screen.findByRole("heading", { name: messages.payouts.totals.heading });

    const prevBtn = screen.getByRole("button", {
      name: messages.payouts.buttons.previousDay,
    });
    const nextBtn = screen.getByRole("button", {
      name: messages.payouts.buttons.nextDay,
    });
    const todayBtn = screen.getByRole("button", {
      name: messages.payouts.buttons.today,
    });
    const dateInput = screen.getByLabelText(
      messages.payouts.filters.dateLabel,
    ) as HTMLInputElement;

    expect(dateInput).toHaveAttribute("min", earliest);
    expect(dateInput).toHaveAttribute("max", today);
    expect(nextBtn).toBeDisabled();
    expect(todayBtn).toBeDisabled();
    expect(prevBtn).not.toBeDisabled();

    // Jump to earliest allowed date -> Previous day becomes disabled
    fireEvent.change(dateInput, { target: { value: earliest } });
    await waitFor(() => {
      expect(prevBtn).toBeDisabled();
    });
    expect(nextBtn).not.toBeDisabled();
    expect(todayBtn).not.toBeDisabled();

    // Manually enter an out-of-window date -> 403 DATE_OUT_OF_WINDOW clamps back to earliest, shows neutral banner, keeps branch
    const tooOld = addDaysToIsoDate(earliest, -5);
    fireEvent.change(dateInput, { target: { value: tooOld } });
    expect(
      await screen.findByText(messages.errors.DATE_OUT_OF_WINDOW),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(dateInput.value).toBe(earliest);
    });
    expect(screen.getByTestId("active-branch-header")).toHaveTextContent(
      "Downtown",
    );
    expect(
      calls.filter((c) => c.url.startsWith("/api/payouts")).at(-1)?.url,
    ).toContain(`date=${earliest}`);

    await user.click(todayBtn);
    await waitFor(() => {
      expect(dateInput.value).toBe(today);
    });
    recView.unmount();

    // Manager has no min date limit (earliestDate: null) and can pick older dates
    const mgrUser = makeUser({
      id: 1,
      role: "manager",
      defaultBranchId: 1,
      branches: [b1],
    });
    const oldDate = addDaysToIsoDate(today, -60);
    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: mgrUser });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url.startsWith("/api/payouts")) {
        return jsonResponse(
          200,
          makePayoutsResponse({
            dateWindow: { earliestDate: null, latestDate: today },
          }),
        );
      }
      if (call.url.startsWith("/api/transactions")) {
        return jsonResponse(200, makeTransactionsResponse());
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/payouts"]);
    await screen.findByRole("heading", { name: messages.payouts.totals.heading });
    const mgrDateInput = screen.getByLabelText(
      messages.payouts.filters.dateLabel,
    ) as HTMLInputElement;
    expect(mgrDateInput).not.toHaveAttribute("min");
    expect(mgrDateInput).toHaveAttribute("max", today);
    fireEvent.change(mgrDateInput, { target: { value: oldDate } });
    await waitFor(() => {
      expect(mgrDateInput.value).toBe(oldDate);
    });
  });

  it("computes totals accurately (negative balance counts as 0 in outstanding and shows separate overpaid total), and renders all balance states and inactive tags", async () => {
    const today = getCairoTodayDate();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const mgrUser = makeUser({
      id: 1,
      role: "manager",
      defaultBranchId: 1,
      branches: [b1],
    });

    const balances: DoctorPayoutBalance[] = [
      makeBalance({
        doctorId: 1,
        doctorName: "Dr. Mona Inactive",
        active: false,
        owedAmount: 1000,
        paidAmount: 400,
        outstandingAmount: 600,
      }),
      makeBalance({
        doctorId: 2,
        doctorName: "Dr. Omar Settled",
        active: true,
        owedAmount: 500,
        paidAmount: 500,
        outstandingAmount: 0,
      }),
      makeBalance({
        doctorId: 3,
        doctorName: "د. سارة Overpaid",
        active: true,
        owedAmount: 200,
        paidAmount: 550,
        outstandingAmount: -350,
      }),
    ];

    const { calls } = installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: mgrUser });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url.startsWith("/api/payouts")) {
        return jsonResponse(
          200,
          makePayoutsResponse({
            balances,
            payouts: [],
            dateWindow: { earliestDate: null, latestDate: today },
          }),
        );
      }
      if (call.url.startsWith("/api/transactions")) {
        return jsonResponse(200, makeTransactionsResponse(1500));
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/payouts"]);
    const totalsSection = (
      await screen.findByRole("heading", {
        name: messages.payouts.totals.heading,
      })
    ).closest("section")!;

    // Doctors' shares = 1000 + 500 + 200 = 1,700 EGP
    // Paid = 400 + 500 + 550 = 1,450 EGP
    // Outstanding = 600 + 0 + 0 = 600 EGP (NOT 250 EGP!)
    // Overpaid = 350 EGP
    const dts = within(totalsSection).getAllByRole("term");
    const dds = within(totalsSection).getAllByRole("definition");
    expect(dts.map((el) => el.textContent)).toEqual([
      messages.payouts.totals.doctorsSharesLabel,
      messages.payouts.totals.paidLabel,
      messages.payouts.totals.outstandingLabel,
      messages.payouts.totals.overpaidLabel,
    ]);
    expect(dds.map((el) => el.textContent)).toEqual([
      "1,700 EGP",
      "1,450 EGP",
      "600 EGP",
      "350 EGP",
    ]);

    // Overpaid label has an SVG icon (not color alone)
    const overpaidTerm = dts[3]!;
    expect(overpaidTerm.querySelector("svg")).not.toBeNull();

    // Cash context shown below totals with exact note
    const cashBox = screen.getByTestId("payouts-cash-context");
    expect(cashBox).toHaveTextContent(
      messages.payouts.totals.cashReceivedLabel,
    );
    expect(cashBox).toHaveTextContent("1,500 EGP");
    expect(cashBox).toHaveTextContent(messages.payouts.totals.cashReceivedNote);

    // Balances table caption, scoped headers, server order preserved
    const balancesSection = screen
      .getByRole("heading", { name: messages.payouts.balances.heading })
      .closest("section")!;
    const table = within(balancesSection).getByRole("table");
    expect(table.querySelector("caption")).toHaveTextContent(
      messages.payouts.balances.caption,
    );
    const colHeaders = table.querySelectorAll("thead th[scope='col']");
    expect(colHeaders).toHaveLength(5);

    const rows = Array.from(table.querySelectorAll("tbody tr"));
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveAttribute("data-doctor-balance-id", "1");
    expect(rows[1]).toHaveAttribute("data-doctor-balance-id", "2");
    expect(rows[2]).toHaveAttribute("data-doctor-balance-id", "3");

    // Row 1: Inactive doctor + 600 EGP outstanding
    const row1Header = rows[0]!.querySelector("th[scope='row']")!;
    const row1Bdi = row1Header.querySelector("bdi")!;
    expect(row1Bdi).toHaveTextContent("Dr. Mona Inactive");
    expect(row1Bdi).toHaveAttribute("dir", "auto");
    expect(
      within(rows[0] as HTMLElement).getByText(
        messages.payouts.balances.inactiveDoctorTag,
      ),
    ).toBeInTheDocument();
    expect(rows[0]).toHaveTextContent("600 EGP");

    // Row 2: Settled
    expect(
      within(rows[1] as HTMLElement).getByText(
        messages.payouts.balances.settledLabel,
      ),
    ).toBeInTheDocument();

    // Row 3: Overpaid by 350 EGP with icon + explanation
    expect(rows[2]!).toHaveTextContent("Overpaid by 350 EGP");
    expect(rows[2]!).toHaveTextContent(
      messages.payouts.balances.overpaidExplanation,
    );
    expect(rows[2]!.querySelector("svg")).not.toBeNull();

    // Zero GET /api/doctors calls
    expect(calls.some((c) => c.url.startsWith("/api/doctors"))).toBe(false);
    // Receptionist never sees Reverse buttons, while Pay buttons reflect balance states
    expect(
      screen.queryByRole("button", { name: /reverse/i }),
    ).not.toBeInTheDocument();
    expect(
      within(rows[0] as HTMLElement).getByRole("button", { name: /pay/i }),
    ).toBeEnabled();
    expect(
      within(rows[1] as HTMLElement).getByRole("button", { name: /pay/i }),
    ).toBeDisabled();
    expect(
      within(rows[2] as HTMLElement).getByRole("button", { name: /pay/i }),
    ).toBeDisabled();
  });

  it("omits the Overpaid total card when no doctor is overpaid", async () => {
    const today = getCairoTodayDate();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const recUser = makeUser({
      id: 2,
      role: "receptionist",
      defaultBranchId: 1,
      branches: [b1],
    });

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: recUser });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url.startsWith("/api/payouts")) {
        return jsonResponse(
          200,
          makePayoutsResponse({
            balances: [makeBalance()],
            payouts: [],
            dateWindow: { earliestDate: addDaysToIsoDate(today, -7), latestDate: today },
          }),
        );
      }
      if (call.url.startsWith("/api/transactions")) {
        return jsonResponse(200, makeTransactionsResponse(0));
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/payouts"]);
    await screen.findByRole("heading", { name: messages.payouts.totals.heading });
    expect(
      screen.queryByText(messages.payouts.totals.overpaidLabel),
    ).not.toBeInTheDocument();

    // 0 EGP cash context is still shown when its request succeeds
    const cashBox = screen.getByTestId("payouts-cash-context");
    expect(cashBox).toHaveTextContent("0 EGP");
  });

  it("renders payouts list for manager vs receptionist: doctorName + Inactive tag without /api/doctors, reversal reason for managers only, and Cairo time formatting across offsets/browser TZ", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-06T10:00:00Z"));
    const getHoursSpy = vi
      .spyOn(Date.prototype, "getHours")
      .mockReturnValue(3);
    const getTimezoneOffsetSpy = vi
      .spyOn(Date.prototype, "getTimezoneOffset")
      .mockReturnValue(480); // UTC-8

    try {
      const targetDate = "2026-07-15"; // Summer DST (+03:00)
      const nextDate = "2026-07-16";
      const b1 = makeBranch(1, "BR1", "Downtown");

      const mgrPayouts: ManagerPayoutListItem[] = [
        // Same-day recorded (+03:00), later-day reversed (+02:00)
        makeManagerPayout({
          id: 22,
          reference: "BR1-PAY-2026-0002",
          doctorId: 99,
          doctorName: "د. طارق VoidedAll",
          doctorActive: false,
          forDate: targetDate,
          amount: 750,
          method: "bank_transfer",
          createdAt: `${targetDate}T16:40:00+03:00`,
          reversed: true,
          reversedAt: `2026-12-01T09:05:00+02:00`,
          reversalReason: "تم الإلغاء Wrong transfer",
        }),
        // Later-day recorded, same-day reversed
        makeManagerPayout({
          id: 21,
          reference: "BR1-PAY-2026-0001",
          doctorId: 1,
          doctorName: "Dr. Ahmed Hassan",
          doctorActive: true,
          forDate: targetDate,
          amount: 500,
          method: "cash",
          createdAt: `${nextDate}T08:15:00+03:00`,
          reversed: true,
          reversedAt: `${targetDate}T21:10:00+03:00`,
          reversalReason: "Duplicate payout",
        }),
      ];

      // 1. Manager view (with balances empty so doctor 99 is NOT in balances)
      const mgrUser = makeUser({
        id: 1,
        role: "manager",
        defaultBranchId: 1,
        branches: [b1],
      });
      const { calls: mgrCalls } = installFetchMock(async (call) => {
        if (call.url === "/api/auth/me") {
          return jsonResponse(200, { user: mgrUser });
        }
        if (call.url === "/api/branches") {
          return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
        }
        if (call.url.startsWith("/api/payouts")) {
          return jsonResponse(
            200,
            makePayoutsResponse({
              balances: [],
              payouts: mgrPayouts,
              dateWindow: { earliestDate: null, latestDate: getCairoTodayDate() },
            }),
          );
        }
        if (call.url.startsWith("/api/transactions")) {
          return jsonResponse(200, makeTransactionsResponse(0));
        }
        return jsonResponse(200, { status: "ok", database: "connected" });
      });

      const mgrView = renderAppAt(["/payouts"]);
      await screen.findByRole("heading", {
        name: messages.payouts.list.heading,
      });

      const dateInput = screen.getByLabelText(
        messages.payouts.filters.dateLabel,
      );
      fireEvent.change(dateInput, { target: { value: targetDate } });

      // Balances empty while Payouts list remains visible
      const balancesSection = screen
        .getByRole("heading", { name: messages.payouts.balances.heading })
        .closest("section")!;
      expect(
        await within(balancesSection).findByText(
          messages.payouts.states.emptyBalances,
        ),
      ).toBeInTheDocument();
      const listSection = screen
        .getByRole("heading", { name: messages.payouts.list.heading })
        .closest("section")!;
      const listTable = within(listSection).getByRole("table");
      expect(listTable.querySelector("caption")).toHaveTextContent(
        messages.payouts.list.caption,
      );

      const rows = Array.from(listTable.querySelectorAll("tbody tr"));
      expect(rows).toHaveLength(2);
      expect(rows[0]).toHaveAttribute("data-payout-id", "22");
      expect(rows[1]).toHaveAttribute("data-payout-id", "21");

      // Row 0: reference ltr, doctorName auto + Inactive tag, Bank transfer, Recorded HH:MM, Reversed YYYY-MM-DD HH:MM, reversalReason auto
      const ref0 = within(rows[0] as HTMLElement).getByText(
        "BR1-PAY-2026-0002",
      );
      expect(ref0).toHaveAttribute("dir", "ltr");
      const doc0 = within(rows[0] as HTMLElement).getByText(
        "د. طارق VoidedAll",
      );
      expect(doc0).toHaveAttribute("dir", "auto");
      expect(
        within(rows[0] as HTMLElement).getByText(
          messages.payouts.list.inactiveDoctorTag,
        ),
      ).toBeInTheDocument();
      expect(rows[0]).toHaveTextContent("750 EGP");
      expect(rows[0]).toHaveTextContent(
        messages.payouts.list.methods.bank_transfer,
      );

      const times0 = Array.from(rows[0]!.querySelectorAll("time"));
      expect(times0).toHaveLength(2);
      expect(times0[0]).toHaveTextContent("16:40");
      expect(times0[0]).toHaveAttribute(
        "datetime",
        `${targetDate}T16:40:00+03:00`,
      );
      expect(times0[0]).toHaveAttribute("dir", "ltr");
      expect(times0[1]).toHaveTextContent("2026-12-01 09:05");
      expect(times0[1]).toHaveAttribute(
        "datetime",
        "2026-12-01T09:05:00+02:00",
      );
      expect(times0[1]).toHaveAttribute("dir", "ltr");
      expect(rows[0]).toHaveTextContent("Recorded 16:40");
      expect(rows[0]).toHaveTextContent("Reversed 2026-12-01 09:05");

      const reason0 = within(rows[0] as HTMLElement).getByText(
        "تم الإلغاء Wrong transfer",
      );
      expect(reason0).toHaveAttribute("dir", "auto");

      // Narrow-screen card labels present inside row
      expect(
        within(rows[0] as HTMLElement).getByText(
          messages.payouts.list.columns.reference,
          { selector: "span" },
        ),
      ).toBeInTheDocument();

      // Row 1: Recorded later day, Reversed same day, Cash
      expect(rows[1]).toHaveTextContent(messages.payouts.list.methods.cash);
      expect(rows[1]).toHaveTextContent(`Recorded ${nextDate} 08:15`);
      expect(rows[1]).toHaveTextContent("Reversed 21:10");

      expect(mgrCalls.some((c) => c.url.startsWith("/api/doctors"))).toBe(
        false,
      );
      mgrView.unmount();

      // 2. Receptionist view: sees doctorName + Inactive tag + Reversed tag + time, NEVER reversal reason
      const recUser = makeUser({
        id: 2,
        role: "receptionist",
        defaultBranchId: 1,
        branches: [b1],
      });
      const recPayouts = mgrPayouts.map(({ reversalReason: _r, ...rest }) => rest);
      installFetchMock(async (call) => {
        if (call.url === "/api/auth/me") {
          return jsonResponse(200, { user: recUser });
        }
        if (call.url === "/api/branches") {
          return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
        }
        if (call.url.startsWith("/api/payouts")) {
          return jsonResponse(
            200,
            makePayoutsResponse({
              balances: [],
              payouts: recPayouts,
              dateWindow: {
                earliestDate: addDaysToIsoDate(getCairoTodayDate(), -7),
                latestDate: getCairoTodayDate(),
              },
            }),
          );
        }
        if (call.url.startsWith("/api/transactions")) {
          return jsonResponse(200, makeTransactionsResponse(0));
        }
        return jsonResponse(200, { status: "ok", database: "connected" });
      });

      renderAppAt(["/payouts"]);
      expect(
        await screen.findByText("د. طارق VoidedAll"),
      ).toBeInTheDocument();
      expect(
        screen.getByText(messages.payouts.list.inactiveDoctorTag),
      ).toBeInTheDocument();
      expect(
        screen.getAllByText(messages.payouts.list.reversedTag, {
          selector: "span.rounded-full",
        }),
      ).toHaveLength(2);
      expect(
        screen.queryByText(
          new RegExp(messages.payouts.list.reversalReasonLabel),
        ),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByText("تم الإلغاء Wrong transfer"),
      ).not.toBeInTheDocument();
      expect(getHoursSpy).not.toHaveBeenCalled();
      expect(getTimezoneOffsetSpy).not.toHaveBeenCalled();
    } finally {
      getHoursSpy.mockRestore();
      getTimezoneOffsetSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it("handles all empty states and live-region announcement without amounts", async () => {
    const user = userEvent.setup();
    const today = getCairoTodayDate();
    const yesterday = addDaysToIsoDate(today, -1);
    const b1 = makeBranch(1, "BR1", "Downtown");
    const recUser = makeUser({
      id: 2,
      role: "receptionist",
      defaultBranchId: 1,
      branches: [b1],
    });

    // 1. Both empty
    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: recUser });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url.startsWith("/api/payouts")) {
        return jsonResponse(
          200,
          makePayoutsResponse({
            balances: [],
            payouts: [],
          }),
        );
      }
      if (call.url.startsWith("/api/transactions")) {
        return jsonResponse(200, makeTransactionsResponse(500));
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    const emptyView = renderAppAt(["/payouts"]);
    const totalsSection = (
      await screen.findByRole("heading", {
        name: messages.payouts.totals.heading,
      })
    ).closest("section")!;
    expect(within(totalsSection).getAllByText("0 EGP")).toHaveLength(3);
    const emptyBalancesSection = screen
      .getByRole("heading", { name: messages.payouts.balances.heading })
      .closest("section")!;
    const emptyPayoutsSection = screen
      .getByRole("heading", { name: messages.payouts.list.heading })
      .closest("section")!;
    expect(
      within(emptyBalancesSection).getByText(
        messages.payouts.states.emptyBalances,
      ),
    ).toBeInTheDocument();
    expect(
      within(emptyPayoutsSection).getByText(
        messages.payouts.states.emptyPayouts,
      ),
    ).toBeInTheDocument();
    expect(screen.getByTestId("payouts-cash-context")).toHaveTextContent(
      "500 EGP",
    );

    // Live region announcement contains date and NO amounts
    const liveStatus = screen.getByText(
      messages.payouts.states.loadedAnnouncement(today),
    );
    expect(liveStatus).toHaveAttribute("aria-live", "polite");
    expect(liveStatus.textContent).not.toContain("EGP");
    expect(liveStatus.textContent).not.toContain("500");
    emptyView.unmount();

    // 2. Payouts empty while balances present + date change live-region announcement without amounts
    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: recUser });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url.startsWith("/api/payouts")) {
        return jsonResponse(
          200,
          makePayoutsResponse({
            balances: [makeBalance()],
            payouts: [],
          }),
        );
      }
      if (call.url.startsWith("/api/transactions")) {
        return jsonResponse(200, makeTransactionsResponse(500));
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/payouts"]);
    expect(
      (await screen.findAllByText("Dr. Ahmed Hassan")).length,
    ).toBeGreaterThan(0);
    const balancesHeadingSection = screen
      .getByRole("heading", { name: messages.payouts.balances.heading })
      .closest("section")!;
    const payoutsEmptySection = screen
      .getByRole("heading", { name: messages.payouts.list.heading })
      .closest("section")!;
    expect(
      within(balancesHeadingSection).getByText("Dr. Ahmed Hassan"),
    ).toBeInTheDocument();
    expect(
      within(payoutsEmptySection).getByText(
        messages.payouts.states.emptyPayouts,
      ),
    ).toBeInTheDocument();

    // Change date -> polite live-region announces the new date with no amounts
    await user.click(
      screen.getByRole("button", { name: messages.payouts.buttons.previousDay }),
    );
    const dateChangeAnnouncement = await screen.findByText(
      messages.payouts.states.loadedAnnouncement(yesterday),
    );
    expect(dateChangeAnnouncement).toHaveAttribute("aria-live", "polite");
    expect(dateChangeAnnouncement.textContent).not.toContain("EGP");
    for (const amountToken of ["1,000", "1000", "600", "400", "500"]) {
      expect(dateChangeAnnouncement.textContent).not.toContain(amountToken);
    }
  });

  it("starts payouts and limit=1 transactions in parallel, renders payouts before cash arrives, clears old cash on date change, ignores stale responses, and dims with Updating", async () => {
    const user = userEvent.setup();
    const today = getCairoTodayDate();
    const yesterday = addDaysToIsoDate(today, -1);
    const b1 = makeBranch(1, "BR1", "Downtown");
    const recUser = makeUser({
      id: 2,
      role: "receptionist",
      defaultBranchId: 1,
      branches: [b1],
    });

    const firstPayoutsDef = createDeferred<Response>();
    const firstTxDef = createDeferred<Response>();
    const secondPayoutsDef = createDeferred<Response>();
    const secondTxDef = createDeferred<Response>();
    const thirdPayoutsDef = createDeferred<Response>();
    const thirdTxDef = createDeferred<Response>();

    let payoutsCallIndex = 0;
    let txCallIndex = 0;

    const { calls } = installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: recUser });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url.startsWith("/api/payouts")) {
        payoutsCallIndex += 1;
        if (payoutsCallIndex === 1) return firstPayoutsDef.promise;
        if (payoutsCallIndex === 2) return secondPayoutsDef.promise;
        return thirdPayoutsDef.promise;
      }
      if (call.url.startsWith("/api/transactions")) {
        txCallIndex += 1;
        if (txCallIndex === 1) return firstTxDef.promise;
        if (txCallIndex === 2) return secondTxDef.promise;
        return thirdTxDef.promise;
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/payouts"]);

    // Wait for initial load state: both requests started together, NO totals row yet
    expect(
      await screen.findByText(messages.payouts.states.loadingPayouts),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(calls.filter((c) => c.url.startsWith("/api/payouts"))).toHaveLength(1);
      expect(calls.filter((c) => c.url.startsWith("/api/transactions"))).toHaveLength(1);
    });
    expect(
      calls.find((c) => c.url.startsWith("/api/transactions"))?.url,
    ).toContain("limit=1");
    expect(
      screen.queryByRole("heading", { name: messages.payouts.totals.heading }),
    ).not.toBeInTheDocument();

    // Payouts resolves BEFORE transactions -> totals/balances/payouts render immediately, cash shows placeholder
    firstPayoutsDef.resolve(
      jsonResponse(
        200,
        makePayoutsResponse({
          balances: [makeBalance({ doctorName: "Dr. Today", owedAmount: 900, paidAmount: 0, outstandingAmount: 900 })],
          payouts: [],
        }),
      ),
    );
    expect(await screen.findByText("Dr. Today")).toBeInTheDocument();
    const cashBoxInitial = screen.getByTestId("payouts-cash-context");
    expect(cashBoxInitial).toHaveAttribute("aria-busy", "true");
    expect(cashBoxInitial.className).toContain("opacity-60");
    expect(cashBoxInitial).toHaveTextContent(
      messages.payouts.totals.cashLoadingPlaceholder,
    );

    // Cash resolves for today
    firstTxDef.resolve(jsonResponse(200, makeTransactionsResponse(2400)));
    await waitFor(() => {
      expect(cashBoxInitial).toHaveTextContent("2,400 EGP");
    });
    expect(cashBoxInitial).toHaveAttribute("aria-busy", "false");

    // Change date to yesterday (2nd sequence) -> old cash figure is IMMEDIATELY cleared, previous totals/balances dimmed with Updating
    const prevBtn = screen.getByRole("button", {
      name: messages.payouts.buttons.previousDay,
    });
    await user.click(prevBtn);

    const updatingBadge = await screen.findByText(
      messages.payouts.states.updating,
    );
    expect(updatingBadge).toBeInTheDocument();
    const totalsSection = updatingBadge.closest("section")!;
    expect(totalsSection).toHaveAttribute("aria-busy", "true");
    expect(totalsSection.className).toContain("opacity-60");
    const cashDuringSwitch = screen.getByTestId("payouts-cash-context");
    expect(cashDuringSwitch).toHaveAttribute("aria-busy", "true");
    expect(cashDuringSwitch.className).toContain("opacity-60");
    expect(cashDuringSwitch).not.toHaveTextContent("2,400 EGP");

    // Before 2nd sequence resolves, switch back to today (3rd sequence)
    const todayBtn = screen.getByRole("button", {
      name: messages.payouts.buttons.today,
    });
    await user.click(todayBtn);

    await waitFor(() => {
      expect(calls.filter((c) => c.url.startsWith("/api/payouts"))).toHaveLength(3);
      expect(calls.filter((c) => c.url.startsWith("/api/transactions"))).toHaveLength(3);
    });

    // Resolve 3rd sequence first
    thirdPayoutsDef.resolve(
      jsonResponse(
        200,
        makePayoutsResponse({
          balances: [makeBalance({ doctorName: "Dr. Newest", owedAmount: 3000, paidAmount: 0, outstandingAmount: 3000 })],
          payouts: [],
        }),
      ),
    );
    thirdTxDef.resolve(jsonResponse(200, makeTransactionsResponse(3100)));

    expect(await screen.findByText("Dr. Newest")).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByTestId("payouts-cash-context")).toHaveTextContent(
        "3,100 EGP",
      );
    });

    // Now resolve STALE 2nd sequence late for both requests -> must be completely ignored!
    secondPayoutsDef.resolve(
      jsonResponse(
        200,
        makePayoutsResponse({
          balances: [makeBalance({ doctorName: "Dr. Stale Yesterday", owedAmount: 111, paidAmount: 0, outstandingAmount: 111 })],
          payouts: [],
        }),
      ),
    );
    secondTxDef.resolve(jsonResponse(200, makeTransactionsResponse(9999)));

    await Promise.resolve();
    await Promise.resolve();
    expect(screen.queryByText("Dr. Stale Yesterday")).not.toBeInTheDocument();
    expect(screen.getByText("Dr. Newest")).toBeInTheDocument();
    expect(screen.getByTestId("payouts-cash-context")).toHaveTextContent(
      "3,100 EGP",
    );
    expect(screen.getByTestId("payouts-cash-context")).not.toHaveTextContent(
      "9,999 EGP",
    );
    expect(yesterday).not.toBe(today);
  });

  it("silently omits cash figure on transactions failure (including 403 DATE_OUT_OF_WINDOW) without banners or date/branch reset", async () => {
    const today = getCairoTodayDate();
    const pastDate = addDaysToIsoDate(today, -2);
    const b1 = makeBranch(1, "BR1", "Downtown");
    const recUser = makeUser({
      id: 2,
      role: "receptionist",
      defaultBranchId: 1,
      branches: [b1],
    });

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: recUser });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url.startsWith("/api/payouts")) {
        return jsonResponse(
          200,
          makePayoutsResponse({
            balances: [makeBalance()],
            payouts: [makeReceptionistPayout()],
          }),
        );
      }
      if (call.url.startsWith("/api/transactions")) {
        const parsed = new URL(call.url, "http://localhost");
        if (parsed.searchParams.get("date") === pastDate) {
          return jsonResponse(403, {
            error: {
              code: "DATE_OUT_OF_WINDOW",
              message: "Outside window on tx",
            },
          });
        }
        return jsonResponse(200, makeTransactionsResponse(900));
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/payouts"]);
    expect(
      (await screen.findAllByText("Dr. Ahmed Hassan")).length,
    ).toBeGreaterThan(0);
    expect(screen.getByTestId("payouts-cash-context")).toHaveTextContent(
      "900 EGP",
    );

    // Switch to pastDate where transactions returns 403 DATE_OUT_OF_WINDOW -> cash omitted, no banner, date stays pastDate
    const dateInput = screen.getByLabelText(
      messages.payouts.filters.dateLabel,
    ) as HTMLInputElement;
    fireEvent.change(dateInput, { target: { value: pastDate } });
    expect(
      await screen.findByText(messages.payouts.states.loadedAnnouncement(pastDate)),
    ).toBeInTheDocument();

    await waitFor(() => {
      expect(
        screen.queryByTestId("payouts-cash-context"),
      ).not.toBeInTheDocument();
    });

    expect(
      screen.queryByText(messages.payouts.totals.cashReceivedLabel),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(messages.errors.DATE_OUT_OF_WINDOW),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(dateInput.value).toBe(pastDate);
    expect(screen.getByTestId("active-branch-header")).toHaveTextContent(
      "Downtown",
    );
  });

  it("clears data and shows Retry banner when payouts request fails, and Retry repeats both requests", async () => {
    const user = userEvent.setup();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const recUser = makeUser({
      id: 2,
      role: "receptionist",
      defaultBranchId: 1,
      branches: [b1],
    });

    let attempt = 0;
    const { calls } = installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: recUser });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url.startsWith("/api/payouts")) {
        attempt += 1;
        if (attempt === 2) {
          return jsonResponse(500, {
            error: { code: "INTERNAL_ERROR", message: "Server down" },
          });
        }
        return jsonResponse(
          200,
          makePayoutsResponse({
            balances: [makeBalance({ doctorName: "Dr. Reloaded" })],
            payouts: [makeReceptionistPayout()],
          }),
        );
      }
      if (call.url.startsWith("/api/transactions")) {
        return jsonResponse(200, makeTransactionsResponse(800));
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/payouts"]);
    expect(await screen.findByText("Dr. Reloaded")).toBeInTheDocument();

    // Refresh triggers 2nd attempt which fails -> clears totals, balances, payouts, and shows Retry banner
    await user.click(
      screen.getByRole("button", { name: messages.payouts.buttons.refresh }),
    );
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(messages.payouts.states.loadErrorPrefix);
    expect(screen.queryByText("Dr. Reloaded")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: messages.payouts.totals.heading }),
    ).not.toBeInTheDocument();

    const payoutsBeforeRetry = calls.filter((c) =>
      c.url.startsWith("/api/payouts"),
    ).length;
    const txBeforeRetry = calls.filter((c) =>
      c.url.startsWith("/api/transactions"),
    ).length;

    await user.click(within(alert).getByRole("button", { name: messages.app.retry }));
    expect(await screen.findByText("Dr. Reloaded")).toBeInTheDocument();
    expect(screen.getByTestId("payouts-cash-context")).toHaveTextContent(
      "800 EGP",
    );
    expect(
      calls.filter((c) => c.url.startsWith("/api/payouts")).length,
    ).toBe(payoutsBeforeRetry + 1);
    expect(
      calls.filter((c) => c.url.startsWith("/api/transactions")).length,
    ).toBe(txBeforeRetry + 1);
  });

  it("clears state on branch change and redirects to /login on 401 from payouts or transactions", async () => {
    const user = userEvent.setup();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const b2 = makeBranch(2, "MAI", "Maadi");
    const mgrUser = makeUser({
      id: 1,
      role: "manager",
      defaultBranchId: 1,
      branches: [b1, b2],
    });

    let failWith401 = false;
    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: mgrUser });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1, b2], defaultBranchId: 1 });
      }
      if (call.url.startsWith("/api/payouts")) {
        const parsed = new URL(call.url, "http://localhost");
        const branchId = parsed.searchParams.get("branchId");
        if (branchId === "2") {
          return jsonResponse(
            200,
            makePayoutsResponse({
              balances: [makeBalance({ doctorName: "Dr. Maadi", owedAmount: 777, paidAmount: 0, outstandingAmount: 777 })],
              payouts: [],
            }),
          );
        }
        return jsonResponse(
          200,
          makePayoutsResponse({
            balances: [makeBalance({ doctorName: "Dr. Downtown", owedAmount: 555, paidAmount: 0, outstandingAmount: 555 })],
            payouts: [],
          }),
        );
      }
      if (call.url.startsWith("/api/transactions")) {
        if (failWith401) {
          return jsonResponse(401, {
            error: { code: "UNAUTHENTICATED", message: "Expired" },
          });
        }
        const parsed = new URL(call.url, "http://localhost");
        const branchId = parsed.searchParams.get("branchId");
        return jsonResponse(
          200,
          makeTransactionsResponse(branchId === "2" ? 2222 : 1111),
        );
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/payouts"]);
    expect(await screen.findByText("Dr. Downtown")).toBeInTheDocument();
    expect(screen.getByTestId("payouts-cash-context")).toHaveTextContent(
      "1,111 EGP",
    );

    // Switch branch -> old Downtown data cleared, Maadi data loaded
    const branchSelect = screen.getByLabelText(messages.branchSelector.label);
    await user.selectOptions(branchSelect, "2");
    expect(await screen.findByText("Dr. Maadi")).toBeInTheDocument();
    expect(screen.queryByText("Dr. Downtown")).not.toBeInTheDocument();
    expect(screen.getByTestId("payouts-cash-context")).toHaveTextContent(
      "2,222 EGP",
    );

    // Trigger refresh where transactions returns 401 -> goes to /login
    failWith401 = true;
    await user.click(
      screen.getByRole("button", { name: messages.payouts.buttons.refresh }),
    );
    expect(
      await screen.findByRole("heading", { name: messages.login.title }),
    ).toBeInTheDocument();
  });
});

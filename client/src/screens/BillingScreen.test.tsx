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
  Doctor,
  ListTransactionsResponse,
  ManagerTransactionListItem,
  ReceptionistTransactionListItem,
  TransactionsSummary,
} from "../api/types";
import { messages } from "../i18n/messages";
import { AppShell } from "../routes/AppRoutes";
import { addDaysToIsoDate, getCairoTodayDate } from "../utils/cairoDate";
import {
  createDeferred,
  installFetchMock,
  jsonResponse,
  makeBranch,
  makeUser,
} from "../test/mockFetch";

function makeDoctor(overrides: Partial<Doctor> = {}): Doctor {
  return {
    id: 1,
    name: "Dr. Ahmed Hassan",
    specialty: "Cardiology",
    active: true,
    ...overrides,
  };
}

function makeSummary(
  overrides: Partial<TransactionsSummary> = {},
): TransactionsSummary {
  return {
    billCount: 2,
    totalAmount: 1500,
    clinicAmount: 450,
    platformAmount: 150,
    doctorAmount: 900,
    voidedCount: 0,
    voidedAmount: 0,
    byPaymentMethod: {
      cash: {
        billCount: 1,
        totalAmount: 1000,
        clinicAmount: 300,
        platformAmount: 0,
        doctorAmount: 700,
      },
      card: {
        billCount: 1,
        totalAmount: 500,
        clinicAmount: 150,
        platformAmount: 150,
        doctorAmount: 200,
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
    byDoctor: [
      {
        doctorId: 1,
        doctorName: "Dr. Ahmed Hassan",
        billCount: 2,
        totalAmount: 1500,
        doctorAmount: 900,
        doctorAmountByMethod: {
          cash: 700,
          card: 200,
          insurance: 0,
          bank_transfer: 0,
        },
      },
    ],
    appliedFilters: {
      doctorId: null,
      paymentMethod: null,
    },
    ...overrides,
  };
}

function makeBill(
  overrides: Partial<ManagerTransactionListItem> = {},
): ManagerTransactionListItem {
  return {
    id: 101,
    reference: "BR1-INV-2026-0001",
    branchId: 1,
    doctorId: 1,
    reservationId: 12,
    reservationReference: "BR1-2026-0012",
    businessDate: getCairoTodayDate(),
    amount: 1000,
    clinicAmount: 300,
    platformAmount: 0,
    doctorAmount: 700,
    clinicRateBp: 3000,
    platformRateBp: 0,
    doctorRateBp: 7000,
    patientSource: "clinic",
    paymentMethod: "cash",
    createdAt: `${getCairoTodayDate()}T14:30:00+02:00`,
    voided: false,
    voidedAt: null,
    voidReason: null,
    ...overrides,
  };
}

function makeReceptionistBill(
  overrides: Partial<ReceptionistTransactionListItem> = {},
): ReceptionistTransactionListItem {
  const { voidReason: _vr, ...rest } = makeBill(overrides);
  return rest;
}

function makeListResponse(
  overrides: Partial<ListTransactionsResponse> = {},
): ListTransactionsResponse {
  const today = getCairoTodayDate();
  return {
    transactions: [makeReceptionistBill()],
    nextBeforeId: null,
    summary: makeSummary(),
    dateWindow: {
      earliestDate: addDaysToIsoDate(today, -7),
      latestDate: today,
    },
    ...overrides,
  };
}

function renderAppAt(initialEntries: string[] = ["/billing"]) {
  return render(
    <MemoryRouter initialEntries={initialEntries}>
      <AppShell />
    </MemoryRouter>,
  );
}

describe("BillingScreen and header navigation", () => {
  it("renders labelled header nav with Reception and Billing for all roles, Users for managers only, and sets aria-current", async () => {
    const user = userEvent.setup();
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
      if (call.url.startsWith("/api/doctors")) {
        return jsonResponse(200, { doctors: [makeDoctor()] });
      }
      if (call.url.startsWith("/api/reservations")) {
        return jsonResponse(200, { reservations: [] });
      }
      if (call.url.startsWith("/api/transactions")) {
        return jsonResponse(200, makeListResponse());
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    const recView = renderAppAt(["/"]);
    const recNav = await screen.findByRole("navigation", {
      name: messages.shell.navAriaLabel,
    });
    const recReceptionLink = within(recNav).getByRole("link", {
      name: messages.shell.receptionNavLink,
    });
    const recBillingLink = within(recNav).getByRole("link", {
      name: messages.shell.billingNavLink,
    });
    expect(
      within(recNav).queryByRole("link", { name: messages.shell.usersNavLink }),
    ).not.toBeInTheDocument();
    expect(recReceptionLink).toHaveAttribute("aria-current", "page");
    expect(recBillingLink).not.toHaveAttribute("aria-current");

    await user.click(recBillingLink);
    expect(
      await screen.findByRole("heading", { name: messages.billing.pageTitle }),
    ).toBeInTheDocument();
    expect(recBillingLink).toHaveAttribute("aria-current", "page");
    expect(recReceptionLink).not.toHaveAttribute("aria-current");
    expect(
      screen.queryByRole("group", { name: messages.billing.modeLabel }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByLabelText(messages.billing.filters.showVoidedLabel),
    ).not.toBeInTheDocument();
    recView.unmount();

    // Manager sees Reception, Billing, Users and aria-current on /users and /billing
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
      if (call.url === "/api/users") {
        return jsonResponse(200, { users: [] });
      }
      if (call.url.startsWith("/api/doctors")) {
        return jsonResponse(200, { doctors: [makeDoctor()] });
      }
      if (call.url.startsWith("/api/transactions")) {
        return jsonResponse(
          200,
          makeListResponse({
            dateWindow: { earliestDate: null, latestDate: today },
          }),
        );
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/billing"]);
    const mgrNav = await screen.findByRole("navigation", {
      name: messages.shell.navAriaLabel,
    });
    const mgrBillingLink = within(mgrNav).getByRole("link", {
      name: messages.shell.billingNavLink,
    });
    const mgrUsersLink = within(mgrNav).getByRole("link", {
      name: messages.shell.usersNavLink,
    });
    expect(mgrBillingLink).toHaveAttribute("aria-current", "page");
    expect(mgrUsersLink).not.toHaveAttribute("aria-current");

    await user.click(mgrUsersLink);
    expect(
      await screen.findByRole("heading", { name: messages.users.pageTitle }),
    ).toBeInTheDocument();
    expect(mgrUsersLink).toHaveAttribute("aria-current", "page");
    expect(mgrBillingLink).not.toHaveAttribute("aria-current");
  });

  it("loads no billing or doctor data until a branch is selected and enforces password-change gate", async () => {
    const user = userEvent.setup();
    const b1 = makeBranch(1, "BR1", "Downtown");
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
      if (call.url.startsWith("/api/doctors")) {
        return jsonResponse(200, { doctors: [makeDoctor()] });
      }
      if (call.url.startsWith("/api/transactions")) {
        return jsonResponse(
          200,
          makeListResponse({
            dateWindow: { earliestDate: null, latestDate: getCairoTodayDate() },
          }),
        );
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    const view1 = renderAppAt(["/billing"]);
    expect(
      await screen.findByRole("heading", {
        name: messages.shell.selectBranchHeading,
      }),
    ).toBeInTheDocument();
    expect(
      calls.filter((c) => c.url.startsWith("/api/transactions")),
    ).toHaveLength(0);
    expect(calls.filter((c) => c.url.startsWith("/api/doctors"))).toHaveLength(
      0,
    );

    await user.selectOptions(
      screen.getByLabelText(messages.branchSelector.label),
      "2",
    );

    await waitFor(() => {
      const txCalls = calls.filter((c) => c.url.startsWith("/api/transactions"));
      expect(txCalls).toHaveLength(1);
      expect(txCalls[0]?.url).toContain("branchId=2");
      expect(txCalls[0]?.url).not.toContain("limit=");
    });
    view1.unmount();

    // Password-change gate redirects /billing to /change-password
    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, {
          user: makeUser({ mustChangePassword: true }),
        });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/billing"]);
    expect(
      await screen.findByRole("heading", {
        name: messages.changePassword.forcedTitle,
      }),
    ).toBeInTheDocument();
  });

  it("enforces receptionist dateWindow limits on Previous/Next/Today/picker and omits includeInactive", async () => {
    const user = userEvent.setup();
    const today = getCairoTodayDate();
    const earliest = addDaysToIsoDate(today, -2);
    const b1 = makeBranch(1, "BR1", "Downtown");
    const recUser = makeUser({
      role: "receptionist",
      defaultBranchId: 1,
      branches: [b1],
    });

    const { calls } = installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: recUser });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url.startsWith("/api/doctors")) {
        return jsonResponse(200, { doctors: [makeDoctor()] });
      }
      if (call.url.startsWith("/api/transactions")) {
        return jsonResponse(
          200,
          makeListResponse({
            dateWindow: { earliestDate: earliest, latestDate: today },
          }),
        );
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/billing"]);

    const dateInput = (await screen.findByLabelText(
      messages.billing.filters.dateLabel,
    )) as HTMLInputElement;
    await waitFor(() => {
      expect(dateInput).toHaveAttribute("min", earliest);
      expect(dateInput).toHaveAttribute("max", today);
    });

    const doctorCalls = calls.filter((c) => c.url.startsWith("/api/doctors"));
    expect(doctorCalls[0]?.url).toBe("/api/doctors?branchId=1");

    const prevBtn = screen.getByRole("button", {
      name: messages.billing.buttons.previousDay,
    });
    const nextBtn = screen.getByRole("button", {
      name: messages.billing.buttons.nextDay,
    });
    const todayBtn = screen.getByRole("button", {
      name: messages.billing.buttons.today,
    });

    // At today: Next and Today are disabled
    expect(nextBtn).toBeDisabled();
    expect(todayBtn).toBeDisabled();
    expect(prevBtn).not.toBeDisabled();

    // Step back twice to reach earliestDate
    await user.click(prevBtn);
    await waitFor(() => {
      expect(dateInput.value).toBe(addDaysToIsoDate(today, -1));
    });
    expect(nextBtn).not.toBeDisabled();
    expect(todayBtn).not.toBeDisabled();

    await user.click(prevBtn);
    await waitFor(() => {
      expect(dateInput.value).toBe(earliest);
    });
    expect(prevBtn).toBeDisabled();

    // Today returns to latestDate
    await user.click(todayBtn);
    await waitFor(() => {
      expect(dateInput.value).toBe(today);
    });
  });

  it("supports manager range mode: prefill, restore single day, auto-reload, 31-day/future/order validation, and range labels", async () => {
    const user = userEvent.setup();
    const today = getCairoTodayDate();
    const prevSingleDay = addDaysToIsoDate(today, -5);
    const validFrom = addDaysToIsoDate(today, -30); // 31 inclusive days when toDate=today
    const over31From = addDaysToIsoDate(today, -31); // 32 inclusive days
    const futureDate = addDaysToIsoDate(today, 1);

    const b1 = makeBranch(1, "BR1", "Downtown");
    const manager = makeUser({
      role: "manager",
      defaultBranchId: 1,
      branches: [b1],
    });

    const { calls } = installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: manager });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url.startsWith("/api/doctors")) {
        return jsonResponse(200, { doctors: [makeDoctor()] });
      }
      if (call.url.startsWith("/api/transactions")) {
        return jsonResponse(
          200,
          makeListResponse({
            transactions: [
              makeBill({
                createdAt: `${validFrom}T09:15:00+03:00`,
              }),
            ],
            dateWindow: { earliestDate: null, latestDate: today },
          }),
        );
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/billing"]);
    const singleInput = (await screen.findByLabelText(
      messages.billing.filters.dateLabel,
    )) as HTMLInputElement;
    expect(singleInput).not.toHaveAttribute("min");
    expect(singleInput).toHaveAttribute("max", today);

    // Move manager to prevSingleDay
    fireEvent.change(singleInput, { target: { value: prevSingleDay } });
    await waitFor(() => {
      const lastUrl = calls
        .filter((c) => c.url.startsWith("/api/transactions"))
        .at(-1)?.url;
      expect(lastUrl).toContain(`date=${prevSingleDay}`);
      expect(lastUrl).not.toContain("fromDate=");
      expect(lastUrl).not.toContain("toDate=");
    });

    // Switch to Date range -> prefills fromDate & toDate to prevSingleDay, sends fromDate & toDate (never date)
    await user.click(
      screen.getByRole("button", { name: messages.billing.dateRangeMode }),
    );
    const fromInput = (await screen.findByLabelText(
      messages.billing.filters.fromDateLabel,
    )) as HTMLInputElement;
    const toInput = screen.getByLabelText(
      messages.billing.filters.toDateLabel,
    ) as HTMLInputElement;
    expect(fromInput.value).toBe(prevSingleDay);
    expect(toInput.value).toBe(prevSingleDay);

    await waitFor(() => {
      const lastUrl = calls
        .filter((c) => c.url.startsWith("/api/transactions"))
        .at(-1)?.url;
      expect(lastUrl).toContain(`fromDate=${prevSingleDay}`);
      expect(lastUrl).toContain(`toDate=${prevSingleDay}`);
      expect(lastUrl).not.toContain("&date=");
    });

    // Range mode headings and labels (no "owed" anywhere)
    expect(
      await screen.findByRole("heading", {
        name: messages.billing.summary.headingRange,
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", {
        name: messages.billing.summary.byDoctorHeadingRange,
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(messages.billing.summary.doctorsSharesRange),
    ).toBeInTheDocument();
    expect(
      screen.getByText(messages.billing.summary.cashReceivedRange),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/more than the cash received/i),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/\bowed\b/i)).not.toBeInTheDocument();
    // Range mode includes YYYY-MM-DD in time cell
    expect(screen.getByText(`${validFrom} 09:15`)).toBeInTheDocument();

    // Valid 31-day range auto-reloads
    fireEvent.change(toInput, { target: { value: today } });
    fireEvent.change(fromInput, { target: { value: validFrom } });
    await waitFor(() => {
      const lastUrl = calls
        .filter((c) => c.url.startsWith("/api/transactions"))
        .at(-1)?.url;
      expect(lastUrl).toContain(`fromDate=${validFrom}&toDate=${today}`);
    });

    const countBeforeInvalid = calls.filter((c) =>
      c.url.startsWith("/api/transactions"),
    ).length;

    // Invalid > 31 days: sends no request, shows hint, keeps figures visible marked Out of date
    fireEvent.change(fromInput, { target: { value: over31From } });
    expect(
      await screen.findByText(messages.billing.validation.rangeTooLong),
    ).toBeInTheDocument();
    expect(
      screen.getByText(messages.billing.states.outOfDate),
    ).toBeInTheDocument();
    expect(
      calls.filter((c) => c.url.startsWith("/api/transactions")).length,
    ).toBe(countBeforeInvalid);

    // Invalid order: fromDate > toDate (toDate is today, set fromDate to futureDate so it doesn't pass through a valid [today, today] range)
    fireEvent.change(fromInput, { target: { value: futureDate } });
    expect(
      await screen.findByText(messages.billing.validation.rangeOrderInvalid),
    ).toBeInTheDocument();
    expect(
      calls.filter((c) => c.url.startsWith("/api/transactions")).length,
    ).toBe(countBeforeInvalid);

    // Restore valid range, then test invalid toDate > latestDate
    fireEvent.change(fromInput, { target: { value: validFrom } });
    await waitFor(() => {
      expect(
        calls.filter((c) => c.url.startsWith("/api/transactions")).length,
      ).toBe(countBeforeInvalid + 1);
    });
    const countAfterRestore = calls.filter((c) =>
      c.url.startsWith("/api/transactions"),
    ).length;

    fireEvent.change(toInput, { target: { value: futureDate } });
    expect(
      await screen.findByText(messages.billing.validation.dateInFuture),
    ).toBeInTheDocument();
    expect(
      calls.filter((c) => c.url.startsWith("/api/transactions")).length,
    ).toBe(countAfterRestore);

    // Switch back to Single day -> restores prevSingleDay (NOT toDate!)
    await user.click(
      screen.getByRole("button", { name: messages.billing.singleDayMode }),
    );
    const restoredInput = (await screen.findByLabelText(
      messages.billing.filters.dateLabel,
    )) as HTMLInputElement;
    expect(restoredInput.value).toBe(prevSingleDay);
    await waitFor(() => {
      const lastUrl = calls
        .filter((c) => c.url.startsWith("/api/transactions"))
        .at(-1)?.url;
      expect(lastUrl).toContain(`date=${prevSingleDay}`);
      expect(lastUrl).not.toContain("fromDate=");
      expect(lastUrl).not.toContain("toDate=");
    });
  });

  it("renders summary tables, voided note, cash comparison, filtered labels, and empty-byDoctor voided message with zero 'owed' wording", async () => {
    const user = userEvent.setup();
    const today = getCairoTodayDate();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const recUser = makeUser({
      role: "receptionist",
      defaultBranchId: 1,
      branches: [b1],
    });

    let scenario: "cash_shortfall" | "filtered" | "all_voided" = "cash_shortfall";

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: recUser });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url.startsWith("/api/doctors")) {
        return jsonResponse(200, {
          doctors: [
            makeDoctor({ id: 1, name: "Dr. Ahmed" }),
            makeDoctor({ id: 2, name: "Dr. Mona", specialty: "Pediatrics" }),
          ],
        });
      }
      if (call.url.startsWith("/api/transactions")) {
        if (scenario === "cash_shortfall") {
          // doctorAmount (1,100) > cash received (400) by 700 EGP, with 1 voided bill
          return jsonResponse(
            200,
            makeListResponse({
              summary: makeSummary({
                billCount: 3,
                totalAmount: 1600,
                clinicAmount: 400,
                platformAmount: 100,
                doctorAmount: 1100,
                voidedCount: 1,
                voidedAmount: 300,
                byPaymentMethod: {
                  cash: {
                    billCount: 1,
                    totalAmount: 400,
                    clinicAmount: 100,
                    platformAmount: 0,
                    doctorAmount: 300,
                  },
                  card: {
                    billCount: 2,
                    totalAmount: 1200,
                    clinicAmount: 300,
                    platformAmount: 100,
                    doctorAmount: 800,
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
                byDoctor: [
                  {
                    doctorId: 1,
                    doctorName: "Dr. Ahmed",
                    billCount: 2,
                    totalAmount: 1000,
                    doctorAmount: 700,
                    doctorAmountByMethod: {
                      cash: 300,
                      card: 400,
                      insurance: 0,
                      bank_transfer: 0,
                    },
                  },
                  {
                    doctorId: 2,
                    doctorName: "Dr. Mona",
                    billCount: 1,
                    totalAmount: 600,
                    doctorAmount: 400,
                    doctorAmountByMethod: {
                      cash: 0,
                      card: 400,
                      insurance: 0,
                      bank_transfer: 0,
                    },
                  },
                ],
                appliedFilters: { doctorId: null, paymentMethod: null },
              }),
            }),
          );
        }

        if (scenario === "filtered") {
          return jsonResponse(
            200,
            makeListResponse({
              summary: makeSummary({
                billCount: 2,
                totalAmount: 1200,
                clinicAmount: 300,
                platformAmount: 100,
                doctorAmount: 800,
                voidedCount: 0,
                voidedAmount: 0,
                byPaymentMethod: {
                  cash: {
                    billCount: 0,
                    totalAmount: 0,
                    clinicAmount: 0,
                    platformAmount: 0,
                    doctorAmount: 0,
                  },
                  card: {
                    billCount: 2,
                    totalAmount: 1200,
                    clinicAmount: 300,
                    platformAmount: 100,
                    doctorAmount: 800,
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
                byDoctor: [
                  {
                    doctorId: 1,
                    doctorName: "Dr. Ahmed",
                    billCount: 1,
                    totalAmount: 600,
                    doctorAmount: 400,
                    doctorAmountByMethod: {
                      cash: 0,
                      card: 400,
                      insurance: 0,
                      bank_transfer: 0,
                    },
                  },
                  {
                    doctorId: 2,
                    doctorName: "Dr. Mona",
                    billCount: 1,
                    totalAmount: 600,
                    doctorAmount: 400,
                    doctorAmountByMethod: {
                      cash: 0,
                      card: 400,
                      insurance: 0,
                      bank_transfer: 0,
                    },
                  },
                ],
                appliedFilters: { doctorId: null, paymentMethod: "card" },
              }),
            }),
          );
        }

        return jsonResponse(
          200,
          makeListResponse({
            transactions: [],
            summary: makeSummary({
              billCount: 0,
              totalAmount: 0,
              clinicAmount: 0,
              platformAmount: 0,
              doctorAmount: 0,
              voidedCount: 2,
              voidedAmount: 750,
              byPaymentMethod: {
                cash: { billCount: 0, totalAmount: 0, clinicAmount: 0, platformAmount: 0, doctorAmount: 0 },
                card: { billCount: 0, totalAmount: 0, clinicAmount: 0, platformAmount: 0, doctorAmount: 0 },
                insurance: { billCount: 0, totalAmount: 0, clinicAmount: 0, platformAmount: 0, doctorAmount: 0 },
                bank_transfer: { billCount: 0, totalAmount: 0, clinicAmount: 0, platformAmount: 0, doctorAmount: 0 },
              },
              byDoctor: [],
              appliedFilters: { doctorId: 1, paymentMethod: null },
            }),
            dateWindow: {
              earliestDate: addDaysToIsoDate(today, -7),
              latestDate: today,
            },
          }),
        );
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    const recView = renderAppAt(["/billing"]);

    // 1. Unfiltered single day with cash shortfall & voided note
    expect(
      await screen.findAllByText(messages.billing.summary.doctorsSharesSingleDay),
    ).toHaveLength(2);
    expect(
      screen.getByText(messages.billing.summary.cashReceivedSingleDay),
    ).toBeInTheDocument();
    expect(
      screen.getByText(messages.billing.summary.doctorsExceedCash("700 EGP")),
    ).toBeInTheDocument();
    expect(
      screen.getByText(messages.billing.summary.voidedNote(1, "300 EGP")),
    ).toBeInTheDocument();
    expect(screen.queryByText(/\bowed\b/i)).not.toBeInTheDocument();

    // Payment method table: all 4 methods, total row, exact 6 columns
    const methodTable = screen.getByRole("table", {
      name: messages.billing.summary.paymentMethodCaption,
    });
    const methodHeaders = within(methodTable)
      .getAllByRole("columnheader")
      .map((el) => el.textContent);
    expect(methodHeaders).toEqual([
      messages.billing.summary.paymentMethodColumns.method,
      messages.billing.summary.paymentMethodColumns.bills,
      messages.billing.summary.paymentMethodColumns.total,
      messages.billing.summary.paymentMethodColumns.clinic,
      messages.billing.summary.paymentMethodColumns.vezeeta,
      messages.billing.summary.paymentMethodColumns.doctors,
    ]);
    for (const label of [
      messages.billing.paymentMethods.cash,
      messages.billing.paymentMethods.card,
      messages.billing.paymentMethods.insurance,
      messages.billing.paymentMethods.bank_transfer,
      messages.billing.summary.totalRowLabel,
    ]) {
      expect(
        within(methodTable).getByRole("rowheader", { name: label }),
      ).toBeInTheDocument();
    }

    // Per-doctor table columns & doctor names
    const doctorTable = screen.getByRole("table", {
      name: messages.billing.summary.byDoctorCaptionSingleDay,
    });
    const doctorHeaders = within(doctorTable)
      .getAllByRole("columnheader")
      .map((el) => el.textContent);
    expect(doctorHeaders).toEqual([
      messages.billing.summary.byDoctorColumns.doctor,
      messages.billing.summary.byDoctorColumns.bills,
      messages.billing.summary.byDoctorColumns.total,
      messages.billing.summary.byDoctorColumns.doctorShare,
      messages.billing.summary.byDoctorColumns.cash,
      messages.billing.summary.byDoctorColumns.card,
      messages.billing.summary.byDoctorColumns.insurance,
      messages.billing.summary.byDoctorColumns.bankTransfer,
    ]);
    expect(
      within(doctorTable).getByRole("rowheader", { name: "Dr. Ahmed" }),
    ).toBeInTheDocument();
    expect(
      within(doctorTable).getByRole("rowheader", { name: "Dr. Mona" }),
    ).toBeInTheDocument();

    // 2. Filtered view: labels switch, shortfall notice hidden, filtered label on totals AND every doctor row, voided note hidden when count=0
    scenario = "filtered";
    await user.selectOptions(
      screen.getByLabelText(messages.billing.filters.paymentMethodLabel),
      "card",
    );

    expect(
      await screen.findByText(messages.billing.summary.doctorsShareFiltered),
    ).toBeInTheDocument();
    expect(
      screen.getByText(messages.billing.summary.cashReceivedFiltered),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/more than the cash received/i),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/Voided:/)).not.toBeInTheDocument();
    expect(screen.queryByText(/\bowed\b/i)).not.toBeInTheDocument();

    // Filtered label appears next to totals, comparison, and BOTH doctor rows (4 occurrences)
    expect(
      screen.getAllByText(messages.billing.summary.filteredViewLabel),
    ).toHaveLength(4);

    // 3. Empty byDoctor with voidedCount > 0 shows "Bills exist but were voided." (not "no bills")
    scenario = "all_voided";
    await user.selectOptions(
      screen.getByLabelText(messages.billing.filters.doctorLabel),
      "1",
    );
    const voidedMessages = await screen.findAllByText(
      messages.billing.states.emptyByDoctorVoided,
    );
    expect(voidedMessages.length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText(/no bills/i)).not.toBeInTheDocument();
    recView.unmount();

    // 4. Manager also sees the voided note when voidedCount > 0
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
      if (call.url.startsWith("/api/doctors")) {
        return jsonResponse(200, { doctors: [makeDoctor()] });
      }
      if (call.url.startsWith("/api/transactions")) {
        return jsonResponse(
          200,
          makeListResponse({
            summary: makeSummary({
              voidedCount: 2,
              voidedAmount: 500,
            }),
            dateWindow: { earliestDate: null, latestDate: today },
          }),
        );
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/billing"]);
    expect(
      await screen.findByText(messages.billing.summary.voidedNote(2, "500 EGP")),
    ).toBeInTheDocument();
  });

  it("resolves doctor names across all 4 steps, keeps selected inactive doctor in dropdown, renders shares/Vezeeta/footnote, and hides voidReason from receptionists", async () => {
    const user = userEvent.setup();
    const today = getCairoTodayDate();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const recUser = makeUser({
      role: "receptionist",
      defaultBranchId: 1,
      branches: [b1],
    });

    let step: "initial" | "filtered_out" = "initial";

    const { calls } = installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: recUser });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url.startsWith("/api/doctors")) {
        // Only active doctor 1 is returned to receptionist
        return jsonResponse(200, {
          doctors: [makeDoctor({ id: 1, name: "Dr. Active", active: true })],
        });
      }
      if (call.url.startsWith("/api/transactions")) {
        if (step === "initial") {
          return jsonResponse(
            200,
            makeListResponse({
              transactions: [
                // Doctor 1 from doctors list (Vezeeta bill)
                makeBill({
                  id: 1,
                  reference: "BR1-INV-2026-0001",
                  doctorId: 1,
                  amount: 1000,
                  clinicAmount: 300,
                  platformAmount: 150,
                  doctorAmount: 550,
                  clinicRateBp: 3000,
                  platformRateBp: 1500,
                  doctorRateBp: 5500,
                  patientSource: "vezeeta",
                  paymentMethod: "card",
                  voided: true,
                  voidedAt: `${today}T16:00:00+02:00`,
                  voidReason: "SECRET_VOID_REASON_MUST_NOT_SHOW",
                }),
                // Doctor 2 inactive: only in summary.byDoctor
                makeBill({
                  id: 2,
                  reference: "BR1-INV-2026-0002",
                  doctorId: 2,
                  reservationId: null,
                  reservationReference: null,
                  amount: 400,
                  clinicAmount: 120,
                  platformAmount: 0,
                  doctorAmount: 280,
                  clinicRateBp: 3000,
                  platformRateBp: 0,
                  doctorRateBp: 7000,
                  patientSource: "clinic",
                  paymentMethod: "cash",
                }),
                // Doctor 3 inactive & never in summary.byDoctor -> fallback "Inactive doctor"
                makeBill({
                  id: 3,
                  reference: "BR1-INV-2026-0003",
                  doctorId: 3,
                  reservationId: null,
                  reservationReference: null,
                  amount: 200,
                  clinicAmount: 60,
                  platformAmount: 0,
                  doctorAmount: 140,
                  clinicRateBp: 3000,
                  platformRateBp: 0,
                  doctorRateBp: 7000,
                  patientSource: "doctor_referral",
                  paymentMethod: "insurance",
                }),
              ],
              summary: makeSummary({
                byDoctor: [
                  {
                    doctorId: 1,
                    doctorName: "Dr. Active",
                    billCount: 1,
                    totalAmount: 1000,
                    doctorAmount: 550,
                    doctorAmountByMethod: {
                      cash: 0,
                      card: 550,
                      insurance: 0,
                      bank_transfer: 0,
                    },
                  },
                  {
                    doctorId: 2,
                    doctorName: "Dr. Inactive From Summary",
                    billCount: 1,
                    totalAmount: 500,
                    doctorAmount: 350,
                    doctorAmountByMethod: {
                      cash: 350,
                      card: 0,
                      insurance: 0,
                      bank_transfer: 0,
                    },
                  },
                ],
              }),
            }),
          );
        }

        // After filtering to card, Doctor 2 is no longer in summary.byDoctor -> resolved from session seen names!
        return jsonResponse(
          200,
          makeListResponse({
            transactions: [
              makeBill({
                id: 4,
                reference: "BR1-INV-2026-0004",
                doctorId: 2,
                amount: 400,
                clinicAmount: 120,
                platformAmount: 0,
                doctorAmount: 280,
                clinicRateBp: 3000,
                platformRateBp: 0,
                doctorRateBp: 7000,
                patientSource: "clinic",
                paymentMethod: "card",
              }),
            ],
            summary: makeSummary({
              byDoctor: [],
              appliedFilters: { doctorId: 2, paymentMethod: "card" },
            }),
          }),
        );
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    const recView = renderAppAt(["/billing"]);

    const billsTable = await screen.findByRole("table", {
      name: messages.billing.list.caption,
    });

    // 1. Doctors list name, 2. summary.byDoctor name (with Inactive tag), 4. Fallback "Inactive doctor"
    expect(within(billsTable).getByText("Dr. Active")).toBeInTheDocument();
    expect(
      within(billsTable).getByText("Dr. Inactive From Summary"),
    ).toBeInTheDocument();
    expect(
      within(billsTable).getByText(messages.billing.list.inactiveDoctorFallback),
    ).toBeInTheDocument();
    expect(
      within(billsTable).getAllByText(messages.billing.list.inactiveDoctorTag)
        .length,
    ).toBeGreaterThanOrEqual(2);

    // Non-Vezeeta bills show "—" in Vezeeta column, Vezeeta bill shows 150 EGP + 15%
    const vezeetaBillRow = billsTable.querySelector('[data-bill-id="1"]') as HTMLElement;
    expect(within(vezeetaBillRow).getByText("150 EGP")).toBeInTheDocument();
    expect(within(vezeetaBillRow).getByText("15%")).toBeInTheDocument();
    expect(
      screen.getByText(messages.billing.list.roundingFootnote),
    ).toBeInTheDocument();

    // Receptionist NEVER sees voidReason or voidedAt even if injected
    expect(
      screen.queryByText("SECRET_VOID_REASON_MUST_NOT_SHOW"),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("16:00")).not.toBeInTheDocument();

    // 3. Previously seen name persists in branch session when summary.byDoctor drops it
    step = "filtered_out";
    await user.selectOptions(
      screen.getByLabelText(messages.billing.filters.paymentMethodLabel),
      "card",
    );
    expect(
      await within(
        screen.getByRole("table", { name: messages.billing.list.caption }),
      ).findByText("Dr. Inactive From Summary"),
    ).toBeInTheDocument();

    // No extra doctor lookup routes called
    expect(calls.filter((c) => c.url.startsWith("/api/doctors"))).toHaveLength(
      1,
    );
    recView.unmount();

    // Manager DOES see voidedAt and voidReason (dir="auto") and selected inactive doctor stays in dropdown
    const mgrUser = makeUser({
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
      if (call.url.startsWith("/api/doctors")) {
        return jsonResponse(200, {
          doctors: [
            makeDoctor({ id: 1, name: "Dr. Active", active: true }),
            makeDoctor({ id: 2, name: "Dr. Retired", active: false }),
          ],
        });
      }
      if (call.url.startsWith("/api/transactions")) {
        return jsonResponse(
          200,
          makeListResponse({
            transactions: [
              makeBill({
                id: 9,
                voided: true,
                voidedAt: `${today}T16:05:00+02:00`,
                voidReason: "Duplicate entry",
              }),
            ],
            dateWindow: { earliestDate: null, latestDate: today },
          }),
        );
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/billing"]);
    const doctorFilter = await screen.findByLabelText(
      messages.billing.filters.doctorLabel,
    );
    expect(
      await within(doctorFilter).findByRole("option", {
        name: /Dr\. Retired.*Inactive/,
      }),
    ).toBeInTheDocument();

    await user.click(
      screen.getByLabelText(messages.billing.filters.showVoidedLabel),
    );
    const reasonEl = await screen.findByText("Duplicate entry");
    expect(reasonEl).toHaveAttribute("dir", "auto");
    expect(screen.getByText("16:05")).toHaveAttribute("dir", "ltr");
  });

  it("handles Load more deduplication, summary invariance, load-more failure retry, Refresh, cancellation, and reload error recovery", async () => {
    const user = userEvent.setup();
    const today = getCairoTodayDate();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const manager = makeUser({
      role: "manager",
      defaultBranchId: 1,
      branches: [b1],
    });

    const page1Summary = makeSummary({
      billCount: 2,
      totalAmount: 1500,
      doctorAmount: 900,
    });
    const page2DifferentSummary = makeSummary({
      billCount: 99,
      totalAmount: 99999,
      doctorAmount: 55555,
    });

    let loadMoreMode: "fail_then_succeed" | "ok" = "fail_then_succeed";
    let loadMoreCalls = 0;
    let reloadShouldFail = false;
    let refreshDeferred: ReturnType<typeof createDeferred<Response>> | null = null;
    let cancelledSignal: AbortSignal | undefined;
    let slowFirstRequestDeferred: ReturnType<typeof createDeferred<Response>> | null =
      null;

    const { calls } = installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: manager });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url.startsWith("/api/doctors")) {
        return jsonResponse(200, { doctors: [makeDoctor()] });
      }
      if (call.url.startsWith("/api/transactions")) {
        if (slowFirstRequestDeferred && !call.url.includes("paymentMethod=card")) {
          cancelledSignal = call.signal;
          return await slowFirstRequestDeferred.promise;
        }
        if (refreshDeferred) {
          return await refreshDeferred.promise;
        }
        if (reloadShouldFail) {
          return jsonResponse(500, {
            error: { code: "INTERNAL_ERROR", message: "DB failed" },
          });
        }
        if (call.url.includes("beforeId=10")) {
          loadMoreCalls += 1;
          if (loadMoreMode === "fail_then_succeed" && loadMoreCalls === 1) {
            return jsonResponse(500, {
              error: { code: "INTERNAL_ERROR", message: "Page failed" },
            });
          }
          return jsonResponse(
            200,
            makeListResponse({
              transactions: [
                // Duplicate id 10 must be deduplicated, id 9 appended
                makeBill({ id: 10, reference: "BR1-INV-2026-0010" }),
                makeBill({ id: 9, reference: "BR1-INV-2026-0009" }),
              ],
              nextBeforeId: null,
              summary: page2DifferentSummary,
              dateWindow: { earliestDate: null, latestDate: today },
            }),
          );
        }
        return jsonResponse(
          200,
          makeListResponse({
            transactions: [makeBill({ id: 10, reference: "BR1-INV-2026-0010" })],
            nextBeforeId: 10,
            summary: page1Summary,
            dateWindow: { earliestDate: null, latestDate: today },
          }),
        );
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/billing"]);

    expect(await screen.findByText("BR1-INV-2026-0010")).toBeInTheDocument();
    const loadMoreBtn = screen.getByRole("button", {
      name: messages.billing.buttons.loadMore,
    });

    // 1. Load more fails -> bills and summary kept, inline Retry repeats same beforeId=10
    await user.click(loadMoreBtn);
    expect(
      await screen.findByText(
        `${messages.billing.states.loadMoreErrorPrefix} ${messages.errors.INTERNAL_ERROR}`,
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("BR1-INV-2026-0010")).toBeInTheDocument();
    expect(screen.getAllByText("1,500 EGP").length).toBeGreaterThanOrEqual(1);

    const retryLoadMoreBtn = screen.getByRole("button", {
      name: messages.app.retry,
    });
    await user.click(retryLoadMoreBtn);

    // 2. Appended without duplicate, summary unchanged, Load more hidden (nextBeforeId=null)
    expect(await screen.findByText("BR1-INV-2026-0009")).toBeInTheDocument();
    expect(screen.getAllByText("BR1-INV-2026-0010")).toHaveLength(1);
    expect(screen.queryByText("99,999 EGP")).not.toBeInTheDocument();
    expect(screen.getAllByText("1,500 EGP").length).toBeGreaterThanOrEqual(1);
    expect(
      screen.queryByRole("button", { name: messages.billing.buttons.loadMore }),
    ).not.toBeInTheDocument();
    expect(
      calls.filter((c) => c.url.includes("beforeId=10")),
    ).toHaveLength(2);

    // 3. Refresh shows dimmed "Updating" state and resets paging
    refreshDeferred = createDeferred<Response>();
    await user.click(
      screen.getByRole("button", { name: messages.billing.buttons.refresh }),
    );
    const updatingBadge = screen.getByText(messages.billing.states.updating);
    expect(updatingBadge).toBeInTheDocument();
    const summarySection = updatingBadge.closest("section")!;
    const billsSection = screen
      .getByRole("heading", { name: messages.billing.list.heading })
      .closest("section")!;
    expect(summarySection).toHaveAttribute("aria-busy", "true");
    expect(summarySection.className).toContain("opacity-60");
    expect(billsSection.className).toContain("opacity-60");

    refreshDeferred.resolve(
      jsonResponse(
        200,
        makeListResponse({
          transactions: [makeBill({ id: 10, reference: "BR1-INV-2026-0010" })],
          nextBeforeId: 10,
          summary: page1Summary,
          dateWindow: { earliestDate: null, latestDate: today },
        }),
      ),
    );
    refreshDeferred = null;
    await waitFor(() => {
      expect(
        screen.queryByText(messages.billing.states.updating),
      ).not.toBeInTheDocument();
    });
    expect(summarySection).toHaveAttribute("aria-busy", "false");
    expect(summarySection.className).not.toContain("opacity-60");
    expect(billsSection.className).not.toContain("opacity-60");
    expect(
      calls.filter((c) => c.url.startsWith("/api/transactions")).at(-1)?.url,
    ).not.toContain("beforeId=");

    // 4. Reload error clears bills and summary, moves focus to alert banner, announces in polite region, Retry repeats request
    reloadShouldFail = true;
    await user.click(
      screen.getByRole("button", { name: messages.billing.buttons.refresh }),
    );
    const alertBanner = await screen.findByRole("alert");
    expect(alertBanner).toHaveTextContent(messages.errors.INTERNAL_ERROR);
    await waitFor(() => {
      expect(document.activeElement).toBe(alertBanner);
    });
    expect(screen.queryByText("BR1-INV-2026-0010")).not.toBeInTheDocument();
    expect(screen.queryByText("1,500 EGP")).not.toBeInTheDocument();

    // Retry succeeds
    reloadShouldFail = false;
    await user.click(
      within(alertBanner).getByRole("button", { name: messages.app.retry }),
    );
    expect(await screen.findByText("BR1-INV-2026-0010")).toBeInTheDocument();

    // 5. Newer filter request cancels older request and ignores late response
    slowFirstRequestDeferred = createDeferred<Response>();
    await user.click(
      screen.getByRole("button", { name: messages.billing.buttons.refresh }),
    );
    await user.selectOptions(
      screen.getByLabelText(messages.billing.filters.paymentMethodLabel),
      "card",
    );
    expect(cancelledSignal?.aborted).toBe(true);
    slowFirstRequestDeferred.resolve(
      jsonResponse(
        200,
        makeListResponse({
          transactions: [makeBill({ id: 999, reference: "STALE-BILL-999" })],
          summary: page2DifferentSummary,
          dateWindow: { earliestDate: null, latestDate: today },
        }),
      ),
    );
    await waitFor(() => {
      expect(screen.queryByText("STALE-BILL-999")).not.toBeInTheDocument();
    });
    expect(screen.queryByText("99,999 EGP")).not.toBeInTheDocument();
  });

  it("handles DATE_OUT_OF_WINDOW without resetting branch, clears stale data on branch switch/401, and triggers branch reset only on FORBIDDEN", async () => {
    const user = userEvent.setup();
    const today = getCairoTodayDate();
    const earliest = addDaysToIsoDate(today, -7);
    const tooOld = addDaysToIsoDate(today, -10);
    const b1 = makeBranch(1, "BR1", "Downtown");
    const b2 = makeBranch(2, "BR2", "Westbay");
    const recUser = makeUser({
      role: "receptionist",
      defaultBranchId: 1,
      branches: [b1, b2],
    });

    let branchFetchCount = 0;
    let trigger401OnBranch2 = false;

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: recUser });
      }
      if (call.url === "/api/branches") {
        branchFetchCount += 1;
        return jsonResponse(200, { branches: [b1, b2], defaultBranchId: 1 });
      }
      if (call.url.startsWith("/api/doctors")) {
        return jsonResponse(200, { doctors: [makeDoctor()] });
      }
      if (call.url.startsWith("/api/transactions")) {
        if (call.url.includes("branchId=2") && trigger401OnBranch2) {
          return jsonResponse(401, {
            error: { code: "UNAUTHENTICATED", message: "Session expired" },
          });
        }
        if (call.url.includes(`date=${tooOld}`)) {
          return jsonResponse(403, {
            error: {
              code: "DATE_OUT_OF_WINDOW",
              message: "Date is outside the allowed history window",
            },
          });
        }
        if (call.url.includes("branchId=2")) {
          return jsonResponse(
            200,
            makeListResponse({
              transactions: [
                makeReceptionistBill({
                  id: 201,
                  branchId: 2,
                  reference: "BR2-INV-2026-0001",
                }),
              ],
              dateWindow: { earliestDate: earliest, latestDate: today },
            }),
          );
        }
        return jsonResponse(
          200,
          makeListResponse({
            transactions: [
              makeReceptionistBill({
                id: 101,
                branchId: 1,
                reference: "BR1-INV-2026-0001",
              }),
            ],
            dateWindow: { earliestDate: earliest, latestDate: today },
          }),
        );
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/billing"]);
    expect(await screen.findByText("BR1-INV-2026-0001")).toBeInTheDocument();

    // 1. Out-of-window date -> neutral message, moves back to earliestDate, branch NOT reset
    const dateInput = screen.getByLabelText(
      messages.billing.filters.dateLabel,
    ) as HTMLInputElement;
    fireEvent.change(dateInput, { target: { value: tooOld } });

    const outOfWindowAlert = await screen.findByRole("alert");
    expect(outOfWindowAlert).toHaveTextContent(
      messages.errors.DATE_OUT_OF_WINDOW,
    );
    await waitFor(() => {
      expect(dateInput.value).toBe(earliest);
    });
    expect(branchFetchCount).toBe(1);
    expect(
      screen.queryByText(messages.notices.branchAccessUpdated),
    ).not.toBeInTheDocument();

    // 2. Switching branch clears previous branch bills and loads branch 2
    await user.selectOptions(
      screen.getByLabelText(messages.branchSelector.label),
      "2",
    );
    expect(await screen.findByText("BR2-INV-2026-0001")).toBeInTheDocument();
    expect(screen.queryByText("BR1-INV-2026-0001")).not.toBeInTheDocument();

    // 3. 401 on refresh clears everything and redirects to /login
    trigger401OnBranch2 = true;
    await user.click(
      screen.getByRole("button", { name: messages.billing.buttons.refresh }),
    );
    expect(
      await screen.findByRole("heading", { name: messages.login.title }),
    ).toBeInTheDocument();
    expect(screen.queryByText("BR2-INV-2026-0001")).not.toBeInTheDocument();
  });

  it("resets manager range mode to single-day on branch change, renders card layout classes for narrow screens, and resets branch only on 403 FORBIDDEN", async () => {
    const user = userEvent.setup();
    const today = getCairoTodayDate();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const b2 = makeBranch(2, "BR2", "Westbay");
    const manager = makeUser({
      role: "manager",
      defaultBranchId: 1,
      branches: [b1, b2],
    });

    let branchFetchCount = 0;
    let triggerForbiddenOnRefresh = false;

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: manager });
      }
      if (call.url === "/api/branches") {
        branchFetchCount += 1;
        return jsonResponse(200, { branches: [b1, b2], defaultBranchId: 1 });
      }
      if (call.url.startsWith("/api/doctors")) {
        return jsonResponse(200, { doctors: [makeDoctor()] });
      }
      if (call.url.startsWith("/api/transactions")) {
        if (triggerForbiddenOnRefresh) {
          triggerForbiddenOnRefresh = false;
          return jsonResponse(403, {
            error: { code: "FORBIDDEN", message: "Access denied" },
          });
        }
        return jsonResponse(
          200,
          makeListResponse({
            transactions: [makeBill({ id: 77, reference: "BR1-INV-2026-0077" })],
            dateWindow: { earliestDate: null, latestDate: today },
          }),
        );
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/billing"]);
    const billRef = await screen.findByText("BR1-INV-2026-0077");
    const billRow = billRef.closest("tr")!;
    expect(billRow.className).toContain("block");
    expect(billRow.className).toContain("md:table-row");
    expect(billRow.className).toContain("rounded-lg");
    expect(billRow.querySelectorAll(".md\\:hidden").length).toBeGreaterThan(0);

    // Manager enters range mode
    await user.click(
      screen.getByRole("button", { name: messages.billing.dateRangeMode }),
    );
    expect(
      await screen.findByLabelText(messages.billing.filters.fromDateLabel),
    ).toBeInTheDocument();

    // Switching branch resets back to single-day mode
    await user.selectOptions(
      screen.getByLabelText(messages.branchSelector.label),
      "2",
    );
    expect(
      await screen.findByLabelText(messages.billing.filters.dateLabel),
    ).toBeInTheDocument();
    expect(
      screen.queryByLabelText(messages.billing.filters.fromDateLabel),
    ).not.toBeInTheDocument();

    // 403 FORBIDDEN on transactions triggers branch reset even with generic message
    triggerForbiddenOnRefresh = true;
    await user.click(
      screen.getByRole("button", { name: messages.billing.buttons.refresh }),
    );
    await waitFor(() => {
      expect(branchFetchCount).toBe(2);
    });
    expect(
      await screen.findByText(messages.notices.branchAccessUpdated),
    ).toBeInTheDocument();
  });
});

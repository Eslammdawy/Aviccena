import fs from "node:fs";
import path from "node:path";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { applyDocumentLocale } from "./direction";
import { messages } from "./messages";
import { AppShell } from "../routes/AppRoutes";
import { TestPatientConsumer } from "../test/TestPatientConsumer";
import { installFetchMock, jsonResponse, makeBranch, makeUser } from "../test/mockFetch";
import { getCairoTodayDate } from "../utils/cairoDate";

const CLIENT_SRC_DIR = path.resolve(import.meta.dirname, "..");

function collectProductionSourceFiles(dir: string): string[] {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files: string[] = [];

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "test") {
        continue;
      }
      files.push(...collectProductionSourceFiles(fullPath));
      continue;
    }

    if (
      (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) &&
      !entry.name.includes(".test.")
    ) {
      files.push(fullPath);
    }
  }

  return files;
}

describe("RTL readiness, mixed Arabic/English display, and static client safety rules", () => {
  it("renders Login, Change Password, and Workspace Shell cleanly in dir='rtl' including mixed Arabic/English patient text", async () => {
    applyDocumentLocale("ar");
    expect(document.documentElement.dir).toBe("rtl");
    expect(document.documentElement.lang).toBe("ar");

    // 1. Login in RTL
    installFetchMock(async () =>
      jsonResponse(401, {
        error: { code: "UNAUTHENTICATED", message: "Auth required" },
      }),
    );
    const loginView = render(
      <MemoryRouter initialEntries={["/login"]}>
        <AppShell />
      </MemoryRouter>,
    );
    expect(
      await screen.findByRole("heading", { name: messages.login.title }),
    ).toBeInTheDocument();
    expect(
      screen.getByLabelText(messages.login.usernameLabel),
    ).toHaveAttribute("dir", "ltr");
    loginView.unmount();

    // 2. Change password in RTL
    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, {
          user: makeUser({ mustChangePassword: true }),
        });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });
    const cpView = render(
      <MemoryRouter initialEntries={["/change-password"]}>
        <AppShell />
      </MemoryRouter>,
    );
    expect(
      await screen.findByRole("heading", {
        name: messages.changePassword.forcedTitle,
      }),
    ).toBeInTheDocument();
    cpView.unmount();

    // 3. Workspace shell + BranchSelector + mixed Arabic/English patient name in RTL
    const b1 = makeBranch(1, "BR1", "الفرع الرئيسي Downtown");
    const b2 = makeBranch(2, "BR2", "Westbay");
    const manager = makeUser({
      role: "manager",
      fullName: "د. سارة Ahmed",
      defaultBranchId: 1,
      branches: [b1, b2],
    });
    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: manager });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1, b2], defaultBranchId: 1 });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppShell workspaceHome={<TestPatientConsumer />} />
      </MemoryRouter>,
    );

    const mixedName = await screen.findByTestId("mixed-patient-name");
    expect(mixedName.tagName.toLowerCase()).toBe("bdi");
    expect(mixedName).toHaveTextContent("أحمد Mohamed");
    expect(screen.getByTestId("patient-phone")).toHaveAttribute("dir", "ltr");
    expect(screen.getByLabelText(messages.branchSelector.label)).toBeInTheDocument();
  });

  it("renders UsersScreen cleanly in dir='rtl'", async () => {
    applyDocumentLocale("ar");
    expect(document.documentElement.dir).toBe("rtl");

    const b1 = makeBranch(1, "BR1", "الفرع الرئيسي Downtown");
    const manager = makeUser({
      id: 1,
      role: "manager",
      username: "mgr1",
      fullName: "د. سارة Ahmed",
      defaultBranchId: null,
      branches: [b1],
    });
    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: manager });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: null });
      }
      if (call.url === "/api/users") {
        return jsonResponse(200, {
          users: [
            {
              id: 1,
              username: "mgr1",
              fullName: "د. سارة Ahmed",
              role: "manager",
              defaultBranchId: null,
              active: true,
              mustChangePassword: false,
              branches: [],
              createdAt: "2026-12-01T10:00:00+02:00",
              updatedAt: "2026-12-01T10:00:00+02:00",
            },
          ],
        });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    render(
      <MemoryRouter initialEntries={["/users"]}>
        <AppShell />
      </MemoryRouter>,
    );

    expect(
      await screen.findByRole("heading", { name: messages.users.pageTitle }),
    ).toBeInTheDocument();
  });

  it("renders ReceptionScreen cleanly in dir='rtl' with dir='auto' names and dir='ltr' phones and references", async () => {
    applyDocumentLocale("ar");
    expect(document.documentElement.dir).toBe("rtl");
    const today = getCairoTodayDate();

    const b1 = makeBranch(1, "BR1", "الفرع الرئيسي Downtown");
    const recUser = makeUser({
      id: 5,
      role: "receptionist",
      fullName: "سارة Ali",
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
        return jsonResponse(200, {
          doctors: [
            {
              id: 1,
              name: "د. سارة Ahmed",
              specialty: "Cardiology قلب",
              active: true,
            },
          ],
        });
      }
      if (call.url.startsWith("/api/reservations")) {
        return jsonResponse(200, {
          reservations: [
            {
              id: 12,
              reference: "BR1-2026-0012",
              doctorId: 1,
              patientName: "محمد Kareem",
              phone: "01012345678",
              date: today,
              time: "14:30",
              room: "Room أ",
              status: "booked",
            },
          ],
        });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppShell />
      </MemoryRouter>,
    );

    expect(
      await screen.findByRole("heading", { name: messages.reception.pageTitle }),
    ).toBeInTheDocument();

    const patientName = await screen.findByText("محمد Kareem");
    expect(patientName).toHaveAttribute("dir", "auto");
    expect(screen.getByText("د. سارة Ahmed")).toHaveAttribute("dir", "auto");
    expect(screen.getByText("01012345678")).toHaveAttribute("dir", "ltr");
    expect(screen.getByText("BR1-2026-0012")).toHaveAttribute("dir", "ltr");
    expect(
      screen.getByLabelText(messages.reception.fields.patientName),
    ).toHaveAttribute("dir", "auto");
    expect(
      screen.getByLabelText(messages.reception.fields.phone),
    ).toHaveAttribute("dir", "ltr");
  });

  it("renders BillingScreen cleanly in dir='rtl' with dir='auto' names and void reasons and dir='ltr' amounts and times", async () => {
    applyDocumentLocale("ar");
    expect(document.documentElement.dir).toBe("rtl");
    const today = getCairoTodayDate();

    const b1 = makeBranch(1, "BR1", "الفرع الرئيسي Downtown");
    const manager = makeUser({
      id: 1,
      role: "manager",
      fullName: "د. سارة Ahmed",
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
      if (call.url.startsWith("/api/doctors")) {
        return jsonResponse(200, {
          doctors: [
            {
              id: 1,
              name: "د. سارة Ahmed",
              specialty: "Cardiology قلب",
              active: true,
            },
          ],
        });
      }
      if (call.url.startsWith("/api/transactions")) {
        return jsonResponse(200, {
          transactions: [
            {
              id: 50,
              reference: "BR1-INV-2026-0050",
              branchId: 1,
              doctorId: 1,
              reservationId: null,
              reservationReference: null,
              businessDate: today,
              amount: 1250,
              clinicAmount: 375,
              platformAmount: 0,
              doctorAmount: 875,
              clinicRateBp: 3000,
              platformRateBp: 0,
              doctorRateBp: 7000,
              patientSource: "clinic",
              paymentMethod: "cash",
              createdAt: `${today}T14:25:00+02:00`,
              voided: true,
              voidedAt: `${today}T15:10:00+02:00`,
              voidReason: "خطأ في المبلغ Wrong amount",
            },
          ],
          nextBeforeId: null,
          summary: {
            billCount: 0,
            totalAmount: 0,
            clinicAmount: 0,
            platformAmount: 0,
            doctorAmount: 0,
            voidedCount: 1,
            voidedAmount: 1250,
            byPaymentMethod: {
              cash: { billCount: 0, totalAmount: 0, clinicAmount: 0, platformAmount: 0, doctorAmount: 0 },
              card: { billCount: 0, totalAmount: 0, clinicAmount: 0, platformAmount: 0, doctorAmount: 0 },
              insurance: { billCount: 0, totalAmount: 0, clinicAmount: 0, platformAmount: 0, doctorAmount: 0 },
              bank_transfer: { billCount: 0, totalAmount: 0, clinicAmount: 0, platformAmount: 0, doctorAmount: 0 },
            },
            byDoctor: [],
            appliedFilters: { doctorId: null, paymentMethod: null },
          },
          dateWindow: {
            earliestDate: null,
            latestDate: today,
          },
        });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    render(
      <MemoryRouter initialEntries={["/billing"]}>
        <AppShell />
      </MemoryRouter>,
    );

    expect(
      await screen.findByRole("heading", { name: messages.billing.pageTitle }),
    ).toBeInTheDocument();

    const billRefEl = await screen.findByText("BR1-INV-2026-0050");
    expect(billRefEl).toHaveAttribute("dir", "ltr");

    const billsTable = billRefEl.closest("table")!;
    const doctorEl = billsTable.querySelector("bdi")!;
    expect(doctorEl).toHaveTextContent("د. سارة Ahmed");
    expect(doctorEl).toHaveAttribute("dir", "auto");
    expect(screen.getByText("خطأ في المبلغ Wrong amount")).toHaveAttribute(
      "dir",
      "auto",
    );
    expect(billsTable.textContent).toContain("1,250 EGP");
    expect(screen.getByText("14:25")).toHaveAttribute("dir", "ltr");
    expect(screen.getByText("15:10")).toHaveAttribute("dir", "ltr");

    // New bill card renders cleanly in RTL with dir="ltr" numeric inputs
    const newBillSection = screen.getByRole("region", {
      name: messages.billing.newBill.heading,
    });
    expect(
      newBillSection.querySelector("#new-bill-amount"),
    ).toHaveAttribute("dir", "ltr");
    expect(
      newBillSection.querySelector("#new-bill-clinic-percent"),
    ).toHaveAttribute("dir", "ltr");
  });

  it("renders PayoutsScreen cleanly in dir='rtl' with dir='auto' doctor names and reversal reasons and dir='ltr' references, amounts, and times", async () => {
    applyDocumentLocale("ar");
    expect(document.documentElement.dir).toBe("rtl");
    const today = getCairoTodayDate();

    const b1 = makeBranch(1, "BR1", "الفرع الرئيسي Downtown");
    const manager = makeUser({
      id: 1,
      role: "manager",
      fullName: "د. سارة Ahmed",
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
      if (call.url.startsWith("/api/payouts")) {
        return jsonResponse(200, {
          balances: [
            {
              doctorId: 1,
              doctorName: "د. سارة Ahmed",
              active: true,
              owedAmount: 1000,
              paidAmount: 400,
              outstandingAmount: 600,
            },
          ],
          payouts: [
            {
              id: 50,
              reference: "BR1-PAY-2026-0050",
              doctorId: 1,
              doctorName: "د. سارة Ahmed",
              doctorActive: true,
              forDate: today,
              amount: 400,
              method: "cash",
              createdAt: `${today}T14:25:00+02:00`,
              reversed: true,
              reversedAt: `${today}T15:10:00+02:00`,
              reversalReason: "خطأ في الصرف Wrong payout",
            },
          ],
          dateWindow: {
            earliestDate: null,
            latestDate: today,
          },
        });
      }
      if (call.url.startsWith("/api/transactions")) {
        return jsonResponse(200, {
          transactions: [],
          nextBeforeId: null,
          summary: {
            billCount: 1,
            totalAmount: 1200,
            clinicAmount: 200,
            platformAmount: 0,
            doctorAmount: 1000,
            voidedCount: 0,
            voidedAmount: 0,
            byPaymentMethod: {
              cash: { billCount: 1, totalAmount: 1200, clinicAmount: 200, platformAmount: 0, doctorAmount: 1000 },
              card: { billCount: 0, totalAmount: 0, clinicAmount: 0, platformAmount: 0, doctorAmount: 0 },
              insurance: { billCount: 0, totalAmount: 0, clinicAmount: 0, platformAmount: 0, doctorAmount: 0 },
              bank_transfer: { billCount: 0, totalAmount: 0, clinicAmount: 0, platformAmount: 0, doctorAmount: 0 },
            },
            byDoctor: [],
            appliedFilters: { doctorId: null, paymentMethod: null },
          },
          dateWindow: {
            earliestDate: null,
            latestDate: today,
          },
        });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    render(
      <MemoryRouter initialEntries={["/payouts"]}>
        <AppShell />
      </MemoryRouter>,
    );

    expect(
      await screen.findByRole("heading", { name: messages.payouts.pageTitle }),
    ).toBeInTheDocument();

    const refEl = await screen.findByText("BR1-PAY-2026-0050");
    expect(refEl).toHaveAttribute("dir", "ltr");

    const payoutsTable = refEl.closest("table")!;
    const doctorEl = payoutsTable.querySelector("bdi")!;
    expect(doctorEl).toHaveTextContent("د. سارة Ahmed");
    expect(doctorEl).toHaveAttribute("dir", "auto");
    expect(screen.getByText("خطأ في الصرف Wrong payout")).toHaveAttribute(
      "dir",
      "auto",
    );
    expect(payoutsTable.textContent).toContain("400 EGP");
    const times = payoutsTable.querySelectorAll("time");
    expect(times.length).toBeGreaterThanOrEqual(2);
    for (const timeEl of times) {
      expect(timeEl).toHaveAttribute("dir", "ltr");
    }

    // Pay dialog renders cleanly in RTL with dir="auto" doctor and dir="ltr" amount input
    const uiUser = userEvent.setup();
    const payBtn = screen.getByRole("button", {
      name: messages.payouts.balances.payButtonAriaLabel(
        "د. سارة Ahmed",
        today,
      ),
    });
    await uiUser.click(payBtn);
    const payDialog = await screen.findByRole("dialog");
    expect(within(payDialog).getByText("د. سارة Ahmed")).toHaveAttribute(
      "dir",
      "auto",
    );
    expect(
      within(payDialog).getByLabelText(messages.payouts.payDialog.amountLabel),
    ).toHaveAttribute("dir", "ltr");
    await uiUser.click(
      within(payDialog).getByText(messages.payouts.payDialog.cancelButton),
    );
  });

  it("renders ReversePayoutDialog cleanly in dir='rtl' with dir='auto' doctor and reason field", async () => {
    applyDocumentLocale("ar");
    expect(document.documentElement.dir).toBe("rtl");
    const today = getCairoTodayDate();

    const b1 = makeBranch(1, "BR1", "الفرع الرئيسي Downtown");
    const manager = makeUser({
      id: 1,
      role: "manager",
      fullName: "د. سارة Ahmed",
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
      if (call.url.startsWith("/api/payouts")) {
        return jsonResponse(200, {
          balances: [],
          payouts: [
            {
              id: 51,
              reference: "BR1-PAY-2026-0051",
              doctorId: 1,
              doctorName: "د. سارة Ahmed",
              doctorActive: true,
              forDate: today,
              amount: 400,
              method: "cash",
              createdAt: `${today}T14:25:00+02:00`,
              reversed: false,
              reversedAt: null,
              reversalReason: null,
            },
          ],
          dateWindow: {
            earliestDate: null,
            latestDate: today,
          },
        });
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
              cash: { billCount: 0, totalAmount: 0, clinicAmount: 0, platformAmount: 0, doctorAmount: 0 },
              card: { billCount: 0, totalAmount: 0, clinicAmount: 0, platformAmount: 0, doctorAmount: 0 },
              insurance: { billCount: 0, totalAmount: 0, clinicAmount: 0, platformAmount: 0, doctorAmount: 0 },
              bank_transfer: { billCount: 0, totalAmount: 0, clinicAmount: 0, platformAmount: 0, doctorAmount: 0 },
            },
            byDoctor: [],
            appliedFilters: { doctorId: null, paymentMethod: null },
          },
          dateWindow: {
            earliestDate: null,
            latestDate: today,
          },
        });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    const uiUser = userEvent.setup();
    render(
      <MemoryRouter initialEntries={["/payouts"]}>
        <AppShell />
      </MemoryRouter>,
    );

    const reverseBtn = await screen.findByRole("button", {
      name: messages.payouts.list.reverseButtonAriaLabel("BR1-PAY-2026-0051"),
    });
    await uiUser.click(reverseBtn);
    const reverseDialog = await screen.findByRole("dialog");
    expect(within(reverseDialog).getByText("د. سارة Ahmed")).toHaveAttribute(
      "dir",
      "auto",
    );
    expect(within(reverseDialog).getByText("BR1-PAY-2026-0051")).toHaveAttribute(
      "dir",
      "ltr",
    );
    expect(
      within(reverseDialog).getByLabelText(
        messages.payouts.reverseDialog.reasonLabel,
      ),
    ).toHaveAttribute("dir", "auto");
  });

  it("renders RevenueReportScreen cleanly in dir='rtl' with dir='auto' Arabic names and dir='ltr' numbers, dates, and chart", async () => {
    applyDocumentLocale("ar");
    expect(document.documentElement.dir).toBe("rtl");
    const today = getCairoTodayDate();

    const b1 = makeBranch(1, "BR1", "الفرع الرئيسي Downtown");
    const manager = makeUser({
      id: 1,
      role: "manager",
      fullName: "د. سارة Ahmed",
      defaultBranchId: null,
      branches: [b1],
    });

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: manager });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: null });
      }
      if (call.url.startsWith("/api/reports/revenue")) {
        return jsonResponse(200, {
          period: {
            fromDate: today,
            toDate: today,
            scope: "all",
            branchId: null,
          },
          totals: {
            billCount: 1,
            totalAmount: 1500,
            clinicAmount: 450,
            platformAmount: 0,
            doctorAmount: 1050,
            voidedCount: 0,
            voidedAmount: 0,
          },
          byBranch: [
            {
              branchId: 1,
              branchCode: "BR1",
              branchName: "الفرع الرئيسي Downtown",
              billCount: 1,
              totalAmount: 1500,
              clinicAmount: 450,
              platformAmount: 0,
              doctorAmount: 1050,
            },
          ],
          byDay: [
            {
              date: today,
              billCount: 1,
              totalAmount: 1500,
              clinicAmount: 450,
              platformAmount: 0,
              doctorAmount: 1050,
            },
          ],
          byPaymentMethod: {
            cash: { billCount: 1, totalAmount: 1500, clinicAmount: 450, platformAmount: 0, doctorAmount: 1050 },
            card: { billCount: 0, totalAmount: 0, clinicAmount: 0, platformAmount: 0, doctorAmount: 0 },
            insurance: { billCount: 0, totalAmount: 0, clinicAmount: 0, platformAmount: 0, doctorAmount: 0 },
            bank_transfer: { billCount: 0, totalAmount: 0, clinicAmount: 0, platformAmount: 0, doctorAmount: 0 },
          },
          byPatientSource: {
            doctor_referral: { billCount: 0, totalAmount: 0, clinicAmount: 0, platformAmount: 0, doctorAmount: 0 },
            clinic: { billCount: 1, totalAmount: 1500, clinicAmount: 450, platformAmount: 0, doctorAmount: 1050 },
            vezeeta: { billCount: 0, totalAmount: 0, clinicAmount: 0, platformAmount: 0, doctorAmount: 0 },
          },
          byDoctor: [
            {
              branchId: 1,
              branchCode: "BR1",
              doctorId: 10,
              doctorName: "د. سارة Ahmed",
              doctorActive: true,
              billCount: 1,
              totalAmount: 1500,
              clinicAmount: 450,
              platformAmount: 0,
              doctorAmount: 1050,
            },
          ],
        });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    render(
      <MemoryRouter initialEntries={["/reports/revenue"]}>
        <AppShell />
      </MemoryRouter>,
    );

    expect(
      await screen.findByTestId("summary-total-revenue"),
    ).toHaveAttribute("dir", "ltr");
    expect(
      screen.getByRole("button", { name: messages.reports.csvExport.billsButton }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("csv-export-notes")).toHaveTextContent(
      `${messages.reports.csvExport.billsNote} ${messages.reports.csvExport.financialDataNote}`,
    );
    expect(screen.getByTestId("revenue-chart-group")).toHaveAttribute(
      "dir",
      "ltr",
    );
    const branchRow = screen.getByTestId("branch-row-1");
    expect(within(branchRow).getByText("الفرع الرئيسي Downtown")).toHaveAttribute(
      "dir",
      "auto",
    );
    const doctorRow = screen.getByTestId("doctor-row-1-10");
    expect(within(doctorRow).getByText("د. سارة Ahmed")).toHaveAttribute(
      "dir",
      "auto",
    );
  });

  it("renders PayoutBalancesReportScreen cleanly in dir='rtl' with dir='auto' Arabic names and dir='ltr' numbers and dates", async () => {
    applyDocumentLocale("ar");
    expect(document.documentElement.dir).toBe("rtl");
    const today = getCairoTodayDate();

    const b1 = makeBranch(1, "BR1", "الفرع الرئيسي Downtown");
    const manager = makeUser({
      id: 1,
      role: "manager",
      fullName: "د. سارة Ahmed",
      defaultBranchId: null,
      branches: [b1],
    });

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: manager });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: null });
      }
      if (call.url.startsWith("/api/reports/payout-balances")) {
        return jsonResponse(200, {
          period: {
            fromDate: today,
            toDate: today,
            scope: "all",
            branchId: null,
          },
          totals: {
            owedAmount: 1000,
            paidAmount: 750,
            outstandingAmount: 400,
            overpaidAmount: 150,
          },
          byBranch: [
            {
              branchId: 1,
              branchCode: "BR1",
              branchName: "الفرع الرئيسي Downtown",
              owedAmount: 1000,
              paidAmount: 750,
              outstandingAmount: 400,
              overpaidAmount: 150,
            },
          ],
          byDoctor: [
            {
              branchId: 1,
              branchCode: "BR1",
              doctorId: 10,
              doctorName: "د. سارة Ahmed",
              doctorActive: true,
              owedAmount: 1000,
              paidAmount: 750,
              outstandingAmount: 400,
              overpaidAmount: 150,
              openDateCount: 1,
              oldestOpenDate: today,
              dates: [
                {
                  date: today,
                  owedAmount: 1000,
                  paidAmount: 600,
                  balanceAmount: 400,
                },
              ],
            },
          ],
        });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    const uiUser = userEvent.setup();
    render(
      <MemoryRouter initialEntries={["/reports/payouts"]}>
        <AppShell />
      </MemoryRouter>,
    );

    expect(
      await screen.findByTestId("payout-summary-owed"),
    ).toHaveAttribute("dir", "ltr");
    expect(
      screen.getByRole("button", { name: messages.reports.csvExport.payoutsButton }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("csv-export-notes")).toHaveTextContent(
      `${messages.reports.csvExport.payoutsNote} ${messages.reports.csvExport.financialDataNote}`,
    );
    const branchRow = screen.getByTestId("payout-branch-row-1");
    expect(
      within(branchRow).getByText("الفرع الرئيسي Downtown"),
    ).toHaveAttribute("dir", "auto");

    const doctorRow = screen.getByTestId("payout-doctor-row-1-10");
    expect(within(doctorRow).getByText("د. سارة Ahmed")).toHaveAttribute(
      "dir",
      "auto",
    );
    expect(within(doctorRow).getByText("BR1")).toHaveAttribute("dir", "ltr");

    await uiUser.click(
      within(doctorRow).getByRole("button", {
        name: messages.reports.payoutBalances.tables.expandDoctorDatesAriaLabel(
          "د. سارة Ahmed",
          "BR1",
        ),
      }),
    );
    expect(
      await screen.findByTestId("payout-doctor-dates-1-10"),
    ).toBeInTheDocument();
  });

  it("contains zero forbidden physical-direction Tailwind classes, test imports, or browser storage calls in production client code", () => {
    const prodFiles = collectProductionSourceFiles(CLIENT_SRC_DIR);
    expect(prodFiles.length).toBeGreaterThan(5);

    const physicalClassRegex =
      /(?:^|[\s"'`:])(?:(?:ml|mr|pl|pr|left|right|border-l|border-r|rounded-l|rounded-r)-[\w[\]/.-]+|text-(?:left|right)\b)/;

    for (const filePath of prodFiles) {
      const content = fs.readFileSync(filePath, "utf8");
      const lines = content.split(/\r?\n/);

      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i] ?? "";
        if (
          physicalClassRegex.test(line) &&
          !line.includes("// physical-direction:")
        ) {
          throw new Error(
            `Forbidden physical-direction utility in ${path.relative(CLIENT_SRC_DIR, filePath)}:${i + 1}: ${line}`,
          );
        }
      }

      const codeWithoutComments = content
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/\/\/.*$/gm, "");

      expect(codeWithoutComments).not.toMatch(
        /TestPatientConsumer|src\/test|\.\.\/test/,
      );
      expect(codeWithoutComments).not.toMatch(
        /\b(?:localStorage|sessionStorage)\b/,
      );
    }
  });
});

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
import { VOID_TRANSACTION_TIMEOUT_MS } from "../api/transactions";
import type {
  Doctor,
  ListTransactionsResponse,
  ManagerTransactionListItem,
  ReceptionistTransactionListItem,
  Reservation,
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

function makeDoctor(overrides: Partial<Doctor> = {}): Doctor {
  return {
    id: 1,
    name: "Dr. Ahmed Hassan",
    specialty: "Cardiology",
    active: true,
    ...overrides,
  };
}

function makeReservation(overrides: Partial<Reservation> = {}): Reservation {
  return {
    id: 12,
    reference: "BR1-2026-0012",
    doctorId: 1,
    patientName: "Confidential Patient Mona",
    phone: "01099887766",
    date: getCairoTodayDate(),
    time: "10:00",
    room: "Room 2",
    status: "booked",
    ...overrides,
  };
}

function makeSummary(
  overrides: Partial<TransactionsSummary> = {},
): TransactionsSummary {
  return {
    billCount: 1,
    totalAmount: 1000,
    clinicAmount: 300,
    platformAmount: 0,
    doctorAmount: 700,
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
    byDoctor: [
      {
        doctorId: 1,
        doctorName: "Dr. Ahmed Hassan",
        billCount: 1,
        totalAmount: 1000,
        doctorAmount: 700,
        doctorAmountByMethod: {
          cash: 700,
          card: 0,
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

function makeManagerBill(
  overrides: Partial<ManagerTransactionListItem> = {},
): ManagerTransactionListItem {
  const today = getCairoTodayDate();
  return {
    id: 101,
    reference: "BR1-INV-2026-0001",
    branchId: 1,
    doctorId: 1,
    reservationId: 12,
    reservationReference: "BR1-2026-0012",
    businessDate: today,
    amount: 1000,
    clinicAmount: 300,
    platformAmount: 0,
    doctorAmount: 700,
    clinicRateBp: 3000,
    platformRateBp: 0,
    doctorRateBp: 7000,
    patientSource: "clinic",
    paymentMethod: "cash",
    createdAt: `${today}T14:30:00+02:00`,
    voided: false,
    voidedAt: null,
    voidReason: null,
    ...overrides,
  };
}

function makeReceptionistBill(
  overrides: Partial<ReceptionistTransactionListItem> = {},
): ReceptionistTransactionListItem {
  const { voidReason: _vr, ...rest } = makeManagerBill(overrides);
  return rest;
}

function makeListResponse(
  overrides: Partial<ListTransactionsResponse> = {},
): ListTransactionsResponse {
  const today = getCairoTodayDate();
  return {
    transactions: [makeManagerBill()],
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

describe("Billing screen Void bill dialog (Step 4.4c)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows the Void button only to managers for non-voided bills (in both single-day and range modes) and never to receptionists", async () => {
    const user = userEvent.setup();
    const today = getCairoTodayDate();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const receptionist = makeUser({
      id: 2,
      role: "receptionist",
      defaultBranchId: 1,
      branches: [b1],
    });

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: receptionist });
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
        return jsonResponse(
          200,
          makeListResponse({
            transactions: [makeReceptionistBill({ id: 101 })],
          }),
        );
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    const recView = renderAppAt(["/billing"]);
    expect(await screen.findByText("BR1-INV-2026-0001")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /void/i }),
    ).not.toBeInTheDocument();
    recView.unmount();

    const manager = makeUser({
      id: 1,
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
      if (call.url.startsWith("/api/doctors")) {
        return jsonResponse(200, { doctors: [makeDoctor()] });
      }
      if (call.url.startsWith("/api/reservations")) {
        return jsonResponse(200, { reservations: [] });
      }
      if (call.url.startsWith("/api/transactions")) {
        return jsonResponse(
          200,
          makeListResponse({
            transactions: [
              makeManagerBill({
                id: 101,
                reference: "BR1-INV-2026-0001",
                voided: false,
              }),
              makeManagerBill({
                id: 102,
                reference: "BR1-INV-2026-0002",
                voided: true,
                voidedAt: `${today}T15:00:00+02:00`,
                voidReason: "Duplicate charge",
              }),
            ],
            dateWindow: { earliestDate: null, latestDate: today },
          }),
        );
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/billing"]);
    expect(await screen.findByText("BR1-INV-2026-0001")).toBeInTheDocument();

    expect(
      screen.getByRole("button", {
        name: messages.billing.list.voidButtonAriaLabel("BR1-INV-2026-0001"),
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", {
        name: messages.billing.list.voidButtonAriaLabel("BR1-INV-2026-0002"),
      }),
    ).not.toBeInTheDocument();

    // Switch to Date range mode -> Void button still shown for non-voided bills
    await user.click(
      screen.getByRole("button", { name: messages.billing.dateRangeMode }),
    );
    expect(
      await screen.findByRole("button", {
        name: messages.billing.list.voidButtonAriaLabel("BR1-INV-2026-0001"),
      }),
    ).toBeInTheDocument();
  });

  it("opens the ModalDialog with bill details and never patient data, focuses the reason field, blocks Enter newlines, and handles Escape/Back/busy lock", async () => {
    const user = userEvent.setup();
    const today = getCairoTodayDate();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const manager = makeUser({
      id: 1,
      role: "manager",
      defaultBranchId: 1,
      branches: [b1],
    });
    const pendingVoid = createDeferred<Response>();
    let voidCalls = 0;

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: manager });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url.startsWith("/api/doctors")) {
        return jsonResponse(200, { doctors: [makeDoctor()] });
      }
      if (call.url.startsWith("/api/reservations")) {
        // Loaded on the screen for the New bill booking dropdown: must NEVER appear in the void dialog
        return jsonResponse(200, { reservations: [makeReservation()] });
      }
      if (call.url.startsWith("/api/transactions/101/void")) {
        voidCalls += 1;
        return await pendingVoid.promise;
      }
      if (call.url.startsWith("/api/transactions")) {
        return jsonResponse(
          200,
          makeListResponse({
            transactions: [
              makeManagerBill({
                id: 101,
                reference: "BR1-INV-2026-0001",
                amount: 1250,
                patientSource: "vezeeta",
                paymentMethod: "card",
              }),
            ],
            dateWindow: { earliestDate: null, latestDate: today },
          }),
        );
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/billing"]);
    const voidButton = await screen.findByRole("button", {
      name: messages.billing.list.voidButtonAriaLabel("BR1-INV-2026-0001"),
    });

    // Trigger reservations load in New bill form so patient PII is present in BillingScreen memory
    await user.selectOptions(
      screen.getByLabelText(messages.billing.newBill.fields.doctor),
      "1",
    );
    expect(
      await screen.findByText(/Confidential Patient Mona/),
    ).toBeInTheDocument();

    // Open Void dialog
    await user.click(voidButton);
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(
      within(dialog).getByRole("heading", {
        name: messages.billing.voidDialog.title,
      }),
    ).toBeInTheDocument();

    // Contents: reference, amount, doctor, payment method, source, irreversible note, hint, count, buttons; NO patient data
    const details = within(dialog).getByTestId("void-bill-details");
    expect(details).toHaveTextContent("BR1-INV-2026-0001");
    expect(details).toHaveTextContent("1,250 EGP");
    expect(details).toHaveTextContent("Dr. Ahmed Hassan");
    expect(details).toHaveTextContent(messages.billing.paymentMethods.card);
    expect(details).toHaveTextContent(messages.billing.patientSources.vezeeta);
    expect(dialog).toHaveTextContent(messages.billing.voidDialog.irreversibleNote);
    expect(dialog).toHaveTextContent(messages.billing.voidDialog.reasonHint);
    expect(dialog).not.toHaveTextContent("Confidential Patient Mona");
    expect(dialog).not.toHaveTextContent("01099887766");
    expect(dialog).not.toHaveTextContent("BR1-2026-0012");

    const reasonInput = within(dialog).getByLabelText(
      messages.billing.voidDialog.reasonLabel,
    ) as HTMLTextAreaElement;
    expect(reasonInput).toHaveAttribute("dir", "auto");
    expect(reasonInput).toHaveFocus();
    expect(within(dialog).getByTestId("void-reason-count")).toHaveTextContent(
      "0 / 200",
    );

    const backButton = within(dialog).getByRole("button", {
      name: messages.billing.voidDialog.backButton,
    });
    const submitButton = within(dialog).getByRole("button", {
      name: messages.billing.voidDialog.confirmButton,
    });
    expect(submitButton).toBeDisabled();

    // Escape closes and returns focus to the Void button
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(voidButton).toHaveFocus();

    // Reopen, test Back closes and returns focus to Void button
    await user.click(voidButton);
    const dialog2 = await screen.findByRole("dialog");
    expect(
      within(dialog2).getByLabelText(messages.billing.voidDialog.reasonLabel),
    ).toHaveFocus();
    await user.click(
      within(dialog2).getByRole("button", {
        name: messages.billing.voidDialog.backButton,
      }),
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(voidButton).toHaveFocus();

    // Reopen, enter valid reason, Enter inserts no newline and does not submit
    await user.click(voidButton);
    const dialog3 = await screen.findByRole("dialog");
    const reason3 = within(dialog3).getByLabelText(
      messages.billing.voidDialog.reasonLabel,
    ) as HTMLTextAreaElement;
    await user.type(reason3, "Wrong amount{Enter}entered");
    expect(reason3.value).toBe("Wrong amountentered");
    expect(voidCalls).toBe(0);

    // Submit -> while in flight: Voiding…, buttons disabled, readOnly, Escape/Back/backdrop cannot close, double-click locked
    const submit3 = within(dialog3).getByRole("button", {
      name: messages.billing.voidDialog.confirmButton,
    });
    expect(submit3).toBeEnabled();
    await user.click(submit3);
    expect(voidCalls).toBe(1);

    const busySubmit = within(dialog3).getByRole("button", {
      name: messages.billing.voidDialog.submittingButton,
    });
    expect(busySubmit).toBeDisabled();
    expect(
      within(dialog3).getByRole("button", {
        name: messages.billing.voidDialog.backButton,
      }),
    ).toBeDisabled();
    expect(reason3).toHaveAttribute("readonly");
    expect(voidButton).toBeDisabled();

    // Attempt second submit via form submit & Escape & Back & backdrop click while busy
    fireEvent.submit(reason3.closest("form")!);
    fireEvent.click(busySubmit);
    await user.keyboard("{Escape}");
    fireEvent.mouseDown(screen.getByTestId("modal-backdrop"));
    expect(voidCalls).toBe(1);
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    // Resolve request to clean up
    pendingVoid.resolve(
      jsonResponse(200, {
        transaction: {
          id: 101,
          reference: "BR1-INV-2026-0001",
          voidedAt: `${today}T16:00:00+02:00`,
        },
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
  });

  it("enforces all client reason rules, live counter, error timing, and disables row Void buttons while reloading or loading more", async () => {
    const user = userEvent.setup();
    const today = getCairoTodayDate();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const manager = makeUser({
      id: 1,
      role: "manager",
      defaultBranchId: 1,
      branches: [b1],
    });
    const pendingLoadMore = createDeferred<Response>();

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: manager });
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
      if (call.url.includes("beforeId=101")) {
        return await pendingLoadMore.promise;
      }
      if (call.url.startsWith("/api/transactions")) {
        return jsonResponse(
          200,
          makeListResponse({
            transactions: [makeManagerBill({ id: 101 })],
            nextBeforeId: 101,
            dateWindow: { earliestDate: null, latestDate: today },
          }),
        );
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/billing"]);
    const voidButton = await screen.findByRole("button", {
      name: messages.billing.list.voidButtonAriaLabel("BR1-INV-2026-0001"),
    });

    // While Load more is in flight, row Void buttons are disabled
    await user.click(
      screen.getByRole("button", { name: messages.billing.buttons.loadMore }),
    );
    expect(voidButton).toBeDisabled();
    pendingLoadMore.resolve(
      jsonResponse(
        200,
        makeListResponse({
          transactions: [],
          nextBeforeId: null,
          dateWindow: { earliestDate: null, latestDate: today },
        }),
      ),
    );
    await waitFor(() => {
      expect(voidButton).toBeEnabled();
    });

    // Open dialog to test every client rule
    await user.click(voidButton);
    const dialog = await screen.findByRole("dialog");
    const reasonInput = within(dialog).getByLabelText(
      messages.billing.voidDialog.reasonLabel,
    ) as HTMLTextAreaElement;
    const countEl = within(dialog).getByTestId("void-reason-count");
    const submitButton = within(dialog).getByRole("button", {
      name: messages.billing.voidDialog.confirmButton,
    });
    const v = messages.billing.voidDialog.validation;

    // 1. Too short while typing (not blurred yet) -> error hidden, button disabled
    fireEvent.change(reasonInput, { target: { value: "ab" } });
    expect(countEl).toHaveTextContent("2 / 200");
    expect(within(dialog).queryByText(v.length)).not.toBeInTheDocument();
    expect(submitButton).toBeDisabled();

    // Blur -> too-short error shown, linked via aria-describedby, NOT inside live region
    fireEvent.blur(reasonInput);
    const shortErr = within(dialog).getByText(v.length);
    expect(reasonInput).toHaveAttribute("aria-invalid", "true");
    expect(reasonInput.getAttribute("aria-describedby")).toContain(shortErr.id);
    expect(shortErr.closest("[aria-live], [role='alert']")).toBeNull();

    // 2. Normalized counter: extra spaces collapsed & astral emoji counted as 1 code point
    fireEvent.change(reasonInput, { target: { value: "  ab\u00A0\u00A0😀  " } });
    expect(countEl).toHaveTextContent("4 / 200");
    expect(submitButton).toBeDisabled();

    // 3. Over 200 code points -> immediate error, red counter, button disabled
    fireEvent.change(reasonInput, { target: { value: "a".repeat(201) } });
    expect(countEl).toHaveTextContent("201 / 200");
    expect(countEl.className).toContain("text-rose-700");
    expect(within(dialog).getByText(v.length)).toBeInTheDocument();
    expect(submitButton).toBeDisabled();

    // 4. No Arabic or Latin letter at 5+ chars -> immediate error, button disabled
    fireEvent.change(reasonInput, { target: { value: "12345" } });
    expect(within(dialog).getByText(v.noLetter)).toBeInTheDocument();
    expect(submitButton).toBeDisabled();
    fireEvent.change(reasonInput, { target: { value: "-----" } });
    expect(within(dialog).getByText(v.noLetter)).toBeInTheDocument();
    expect(submitButton).toBeDisabled();

    // 5. Run of 8+ digits (ASCII, Arabic-Indic, mixed) -> immediate error, button disabled
    for (const phoneText of [
      "Call 01012345",
      "اتصال ٠١٠١٢٣٤٥",
      "Mixed 1234٥٦٧٨",
    ]) {
      fireEvent.change(reasonInput, { target: { value: phoneText } });
      expect(within(dialog).getByText(v.digitRun)).toBeInTheDocument();
      expect(submitButton).toBeDisabled();
    }

    // 6. Forbidden characters -> immediate error, raw text never silently modified, button disabled
    const forbiddenCases: Array<[string, string]> = [
      ["Wrong\namount", v.controlChars],
      ["Wrong\tamount", v.controlChars],
      ["Wrong\u2028amount", v.controlChars],
      ["Wrong\u202Eamount", v.bidiChars],
      ["Wrong\u200Bamount", v.zeroWidth],
    ];
    for (const [badValue, expectedMsg] of forbiddenCases) {
      fireEvent.change(reasonInput, { target: { value: badValue } });
      expect(reasonInput.value).toBe(badValue);
      expect(within(dialog).getByText(expectedMsg)).toBeInTheDocument();
      expect(submitButton).toBeDisabled();
    }

    // 7. Valid Arabic/English reason -> valid, no error, button enabled
    fireEvent.change(reasonInput, {
      target: { value: "خطأ في المبلغ — تم تسجيل ٣٥٠" },
    });
    expect(reasonInput).toHaveAttribute("aria-invalid", "false");
    expect(submitButton).toBeEnabled();
  });

  it("handles success flow with Show voided off and on, reloads list/summary, focuses list heading, and announces only reference", async () => {
    const user = userEvent.setup();
    const today = getCairoTodayDate();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const manager = makeUser({
      id: 1,
      role: "manager",
      defaultBranchId: 1,
      branches: [b1],
    });

    let bill101Voided = false;
    let bill102Voided = false;
    let lastVoidBody: unknown = null;

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: manager });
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
      if (call.url === "/api/transactions/101/void" && call.method === "POST") {
        lastVoidBody = call.bodyText ? JSON.parse(call.bodyText) : null;
        bill101Voided = true;
        return jsonResponse(200, {
          transaction: {
            id: 101,
            reference: "BR1-INV-2026-0001",
            voidedAt: `${today}T16:10:00+02:00`,
          },
        });
      }
      if (call.url === "/api/transactions/102/void" && call.method === "POST") {
        lastVoidBody = call.bodyText ? JSON.parse(call.bodyText) : null;
        bill102Voided = true;
        return jsonResponse(200, {
          transaction: {
            id: 102,
            reference: "BR1-INV-2026-0002",
            voidedAt: `${today}T16:15:00+02:00`,
          },
        });
      }
      if (call.url.startsWith("/api/transactions")) {
        const includeVoided = call.url.includes("includeVoided=true");
        const all = [
          makeManagerBill({
            id: 101,
            reference: "BR1-INV-2026-0001",
            amount: 1000,
            voided: bill101Voided,
            voidedAt: bill101Voided ? `${today}T16:10:00+02:00` : null,
            voidReason: bill101Voided ? "  Duplicate   entry  " : null,
          }),
          makeManagerBill({
            id: 102,
            reference: "BR1-INV-2026-0002",
            amount: 500,
            voided: bill102Voided,
            voidedAt: bill102Voided ? `${today}T16:15:00+02:00` : null,
            voidReason: bill102Voided ? "Entered wrong doctor" : null,
          }),
        ];
        const visible = includeVoided ? all : all.filter((b) => !b.voided);
        const activeCount = all.filter((b) => !b.voided).length;
        const activeAmount = all
          .filter((b) => !b.voided)
          .reduce((acc, b) => acc + b.amount, 0);
        const voidedList = all.filter((b) => b.voided);

        return jsonResponse(
          200,
          makeListResponse({
            transactions: visible,
            summary: makeSummary({
              billCount: activeCount,
              totalAmount: activeAmount,
              voidedCount: voidedList.length,
              voidedAmount: voidedList.reduce((acc, b) => acc + b.amount, 0),
            }),
            dateWindow: { earliestDate: null, latestDate: today },
          }),
        );
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/billing"]);
    expect(await screen.findByText("BR1-INV-2026-0001")).toBeInTheDocument();
    expect(screen.getByText("BR1-INV-2026-0002")).toBeInTheDocument();

    // 1. Void bill 101 with Show voided OFF
    await user.click(
      screen.getByRole("button", {
        name: messages.billing.list.voidButtonAriaLabel("BR1-INV-2026-0001"),
      }),
    );
    const dialog1 = await screen.findByRole("dialog");
    fireEvent.change(
      within(dialog1).getByLabelText(messages.billing.voidDialog.reasonLabel),
      { target: { value: "  Duplicate   entry  " } },
    );
    await user.click(
      within(dialog1).getByRole("button", {
        name: messages.billing.voidDialog.confirmButton,
      }),
    );

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    // Raw reason sent to server
    expect(lastVoidBody).toEqual({
      branchId: 1,
      reason: "  Duplicate   entry  ",
    });

    // Bill disappears from list when Show voided is off; heading focused; live region has reference only
    await waitFor(() => {
      expect(screen.queryByText("BR1-INV-2026-0001")).not.toBeInTheDocument();
    });
    expect(document.getElementById("billing-list-heading")).toHaveFocus();
    const politeRegion = await screen.findByText("Bill BR1-INV-2026-0001 voided.");
    expect(politeRegion).toHaveAttribute("aria-live", "polite");
    expect(politeRegion.textContent).toBe("Bill BR1-INV-2026-0001 voided.");
    expect(politeRegion.textContent).not.toContain("Duplicate");
    expect(politeRegion.textContent).not.toContain("1000");
    expect(politeRegion.textContent).not.toContain("1,000");

    // 2. Turn Show voided ON and void bill 102 -> stays visible with Voided tag + reason and no Void button
    await user.click(
      screen.getByLabelText(messages.billing.filters.showVoidedLabel),
    );
    expect(await screen.findByText("BR1-INV-2026-0001")).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", {
        name: messages.billing.list.voidButtonAriaLabel("BR1-INV-2026-0002"),
      }),
    );
    const dialog2 = await screen.findByRole("dialog");
    fireEvent.change(
      within(dialog2).getByLabelText(messages.billing.voidDialog.reasonLabel),
      { target: { value: "Entered wrong doctor" } },
    );
    await user.click(
      within(dialog2).getByRole("button", {
        name: messages.billing.voidDialog.confirmButton,
      }),
    );

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    const bill102Row = (
      await screen.findByText("BR1-INV-2026-0002")
    ).closest("tr")!;
    await waitFor(() => {
      expect(
        within(bill102Row).getByText(messages.billing.list.voidedTag),
      ).toBeInTheDocument();
    });
    expect(within(bill102Row).getByText("Entered wrong doctor")).toBeInTheDocument();
    expect(
      within(bill102Row).queryByRole("button", {
        name: messages.billing.list.voidButtonAriaLabel("BR1-INV-2026-0002"),
      }),
    ).not.toBeInTheDocument();
  });

  it("handles ALREADY_VOIDED, VOID_CLOCK_CONFLICT, VALIDATION_ERROR (reason and non-reason), 403 FORBIDDEN, 404 NOT_FOUND, 429 RATE_LIMITED, and 401 UNAUTHENTICATED", async () => {
    const user = userEvent.setup();
    const today = getCairoTodayDate();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const manager = makeUser({
      id: 1,
      role: "manager",
      defaultBranchId: 1,
      branches: [b1],
    });

    type VoidOutcome =
      | "already_voided"
      | "clock_conflict"
      | "validation_reason"
      | "validation_other"
      | "forbidden"
      | "not_found"
      | "rate_limited"
      | "unauthorized";

    let outcome: VoidOutcome = "clock_conflict";
    let listFetchCount = 0;
    let branchFetchCount = 0;

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: manager });
      }
      if (call.url === "/api/branches") {
        branchFetchCount += 1;
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url.startsWith("/api/doctors")) {
        return jsonResponse(200, { doctors: [makeDoctor()] });
      }
      if (call.url.startsWith("/api/reservations")) {
        return jsonResponse(200, { reservations: [] });
      }
      if (call.url === "/api/transactions/101/void" && call.method === "POST") {
        switch (outcome) {
          case "clock_conflict":
            return jsonResponse(409, {
              error: {
                code: "VOID_CLOCK_CONFLICT",
                message: "raw clock error",
              },
            });
          case "validation_reason":
            return jsonResponse(400, {
              error: {
                code: "VALIDATION_ERROR",
                message: "Request validation failed",
                details: {
                  formErrors: [],
                  fieldErrors: {
                    reason: ["Describe the reason in words, without phone numbers"],
                  },
                },
              },
            });
          case "validation_other":
            return jsonResponse(400, {
              error: {
                code: "VALIDATION_ERROR",
                message: "Request validation failed",
                details: {
                  formErrors: [],
                  fieldErrors: { branchId: ["Required"] },
                },
              },
            });
          case "rate_limited":
            return jsonResponse(
              429,
              {
                error: { code: "RATE_LIMITED", message: "Too many attempts" },
              },
              { "retry-after": "30" },
            );
          case "already_voided":
            return jsonResponse(409, {
              error: { code: "ALREADY_VOIDED", message: "Already voided" },
            });
          case "forbidden":
            return jsonResponse(403, {
              error: { code: "FORBIDDEN", message: "Denied" },
            });
          case "not_found":
            return jsonResponse(404, {
              error: { code: "NOT_FOUND", message: "Missing" },
            });
          case "unauthorized":
            return jsonResponse(401, {
              error: { code: "UNAUTHENTICATED", message: "Expired" },
            });
        }
      }
      if (call.url.startsWith("/api/transactions")) {
        listFetchCount += 1;
        return jsonResponse(
          200,
          makeListResponse({
            transactions: [makeManagerBill({ id: 101 })],
            dateWindow: { earliestDate: null, latestDate: today },
          }),
        );
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/billing"]);
    const getVoidBtn = () =>
      screen.getByRole("button", {
        name: messages.billing.list.voidButtonAriaLabel("BR1-INV-2026-0001"),
      });
    await waitFor(() => expect(getVoidBtn()).toBeInTheDocument());
    const initialListCount = listFetchCount;

    // 1. VOID_CLOCK_CONFLICT -> dialog stays open, reason kept, no reload
    await user.click(getVoidBtn());
    let dialog = await screen.findByRole("dialog");
    let reasonInput = within(dialog).getByLabelText(
      messages.billing.voidDialog.reasonLabel,
    ) as HTMLTextAreaElement;
    fireEvent.change(reasonInput, { target: { value: "Wrong amount entered" } });
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.billing.voidDialog.confirmButton,
      }),
    );
    expect(
      await within(dialog).findByText(messages.errors.VOID_CLOCK_CONFLICT),
    ).toBeInTheDocument();
    expect(reasonInput.value).toBe("Wrong amount entered");
    expect(listFetchCount).toBe(initialListCount);

    // 2. VALIDATION_ERROR on reason -> shows beside field, keeps reason, clears on edit
    outcome = "validation_reason";
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.billing.voidDialog.confirmButton,
      }),
    );
    expect(
      await within(dialog).findByText(
        messages.billing.voidDialog.validation.digitRun,
      ),
    ).toBeInTheDocument();
    expect(reasonInput).toHaveAttribute("aria-invalid", "true");
    expect(reasonInput.value).toBe("Wrong amount entered");
    fireEvent.change(reasonInput, {
      target: { value: "Wrong amount entered twice" },
    });
    expect(
      within(dialog).queryByText(messages.billing.voidDialog.validation.digitRun),
    ).not.toBeInTheDocument();

    // 3. VALIDATION_ERROR on non-reason field -> shows dialog form error, keeps reason
    outcome = "validation_other";
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.billing.voidDialog.confirmButton,
      }),
    );
    expect(
      await within(dialog).findByText(messages.errors.VALIDATION_ERROR),
    ).toBeInTheDocument();
    expect(reasonInput.value).toBe("Wrong amount entered twice");

    // 4. 429 RATE_LIMITED -> shows mapped dialog error, keeps reason
    outcome = "rate_limited";
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.billing.voidDialog.confirmButton,
      }),
    );
    expect(
      await within(dialog).findByText(messages.errors.rateLimitedWithRetry(30)),
    ).toBeInTheDocument();
    expect(reasonInput.value).toBe("Wrong amount entered twice");

    // 5. ALREADY_VOIDED -> closes dialog, neutral amber notice, reloads list, focuses heading
    outcome = "already_voided";
    const beforeAlreadyVoidedReloads = listFetchCount;
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.billing.voidDialog.confirmButton,
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      messages.errors.ALREADY_VOIDED,
    );
    expect(listFetchCount).toBeGreaterThan(beforeAlreadyVoidedReloads);
    expect(document.getElementById("billing-list-heading")).toHaveFocus();

    // 6. 404 NOT_FOUND -> closes dialog, neutral notice, reloads list, focuses heading
    await user.click(getVoidBtn());
    dialog = await screen.findByRole("dialog");
    reasonInput = within(dialog).getByLabelText(
      messages.billing.voidDialog.reasonLabel,
    ) as HTMLTextAreaElement;
    fireEvent.change(reasonInput, { target: { value: "Duplicate bill entry" } });
    outcome = "not_found";
    const beforeNotFoundReloads = listFetchCount;
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.billing.voidDialog.confirmButton,
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      messages.errors.NOT_FOUND,
    );
    expect(listFetchCount).toBeGreaterThan(beforeNotFoundReloads);
    expect(document.getElementById("billing-list-heading")).toHaveFocus();

    // 7. 403 FORBIDDEN -> closes dialog, neutral notice, reloads list, triggers branch refresh
    await user.click(getVoidBtn());
    dialog = await screen.findByRole("dialog");
    reasonInput = within(dialog).getByLabelText(
      messages.billing.voidDialog.reasonLabel,
    ) as HTMLTextAreaElement;
    fireEvent.change(reasonInput, { target: { value: "Duplicate bill entry" } });
    outcome = "forbidden";
    const branchesBeforeForbidden = branchFetchCount;
    const beforeForbiddenReloads = listFetchCount;
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.billing.voidDialog.confirmButton,
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      messages.errors.FORBIDDEN,
    );
    expect(listFetchCount).toBeGreaterThan(beforeForbiddenReloads);
    await waitFor(() => {
      expect(branchFetchCount).toBeGreaterThan(branchesBeforeForbidden);
    });

    // 8. 401 UNAUTHENTICATED -> normal redirect to /login
    await user.click(getVoidBtn());
    dialog = await screen.findByRole("dialog");
    reasonInput = within(dialog).getByLabelText(
      messages.billing.voidDialog.reasonLabel,
    ) as HTMLTextAreaElement;
    fireEvent.change(reasonInput, { target: { value: "Duplicate bill entry" } });
    outcome = "unauthorized";
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.billing.voidDialog.confirmButton,
      }),
    );
    expect(
      await screen.findByRole("heading", { name: messages.login.title }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("handles 403 MANAGER_ONLY on void by closing dialog, showing neutral message, refreshing GET /api/auth/me to hide manager controls, reloading bills, keeping reason private, and preserving selected branch", async () => {
    const user = userEvent.setup();
    const today = getCairoTodayDate();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const b2 = makeBranch(2, "BR2", "Westbay");
    const manager = makeUser({
      id: 1,
      role: "manager",
      defaultBranchId: 1,
      branches: [b1, b2],
    });
    const demotedRec = makeUser({
      id: 1,
      role: "receptionist",
      defaultBranchId: 1,
      branches: [b1, b2],
    });

    let currentUser = manager;
    let meFetchCount = 0;
    let listFetchBranch2Count = 0;
    const secretVoidReason = "Secret manager only void reason";

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        meFetchCount += 1;
        return jsonResponse(200, { user: currentUser });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1, b2], defaultBranchId: 1 });
      }
      if (call.url.startsWith("/api/doctors")) {
        return jsonResponse(200, { doctors: [makeDoctor()] });
      }
      if (call.url.startsWith("/api/reservations")) {
        return jsonResponse(200, { reservations: [] });
      }
      if (call.url === "/api/transactions/202/void" && call.method === "POST") {
        return jsonResponse(403, {
          error: { code: "MANAGER_ONLY", message: "Only a manager can perform this action" },
        });
      }
      if (call.url.startsWith("/api/transactions")) {
        const isBranch2 = call.url.includes("branchId=2");
        if (isBranch2) {
          listFetchBranch2Count += 1;
        }
        return jsonResponse(
          200,
          makeListResponse({
            transactions: [
              makeManagerBill({
                id: isBranch2 ? 202 : 101,
                branchId: isBranch2 ? 2 : 1,
                reference: isBranch2 ? "BR2-INV-2026-0001" : "BR1-INV-2026-0001",
              }),
            ],
            dateWindow: { earliestDate: null, latestDate: today },
          }),
        );
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/billing"]);

    // Switch to Branch 2 so any accidental branch reset back to defaultBranchId (1) or null is immediately caught
    const branchSelect = (await screen.findByLabelText(
      messages.branchSelector.label,
    )) as HTMLSelectElement;
    await user.selectOptions(branchSelect, "2");
    expect(branchSelect.value).toBe("2");

    const voidBtn = await screen.findByRole("button", {
      name: messages.billing.list.voidButtonAriaLabel("BR2-INV-2026-0001"),
    });

    await user.click(voidBtn);
    const dialog = await screen.findByRole("dialog");
    const reasonInput = within(dialog).getByLabelText(
      messages.billing.voidDialog.reasonLabel,
    ) as HTMLTextAreaElement;
    fireEvent.change(reasonInput, { target: { value: secretVoidReason } });

    currentUser = demotedRec;
    const meBefore = meFetchCount;
    const branch2ReloadsBefore = listFetchBranch2Count;
    const consoleErrorSpy = vi.spyOn(console, "error");
    const consoleWarnSpy = vi.spyOn(console, "warn");
    const consoleLogSpy = vi.spyOn(console, "log");

    await user.click(
      within(dialog).getByRole("button", {
        name: messages.billing.voidDialog.confirmButton,
      }),
    );

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      messages.errors.MANAGER_ONLY,
    );
    expect(meFetchCount).toBeGreaterThan(meBefore);
    await waitFor(() => {
      expect(listFetchBranch2Count).toBeGreaterThan(branch2ReloadsBefore);
    });
    await waitFor(() => {
      expect(
        screen.queryByRole("button", {
          name: messages.billing.list.voidButtonAriaLabel("BR2-INV-2026-0001"),
        }),
      ).not.toBeInTheDocument();
    });

    // Selected branch remains 2 and branch-access-updated notice is NOT shown
    expect(branchSelect.value).toBe("2");
    expect(
      screen.queryByText(messages.notices.branchAccessUpdated),
    ).not.toBeInTheDocument();

    // Secret reason never appears in DOM, announcements, or console
    expect(document.body.textContent ?? "").not.toContain(secretVoidReason);
    for (const spy of [consoleErrorSpy, consoleWarnSpy, consoleLogSpy]) {
      for (const callArgs of spy.mock.calls) {
        expect(callArgs.join(" ")).not.toContain(secretVoidReason);
      }
      spy.mockRestore();
    }
  });

  it("handles ambiguous failures (network error, 5xx, and 30s timeout), reloads in background without closing, and supports Retry -> ALREADY_VOIDED and Retry -> 200", async () => {
    const user = userEvent.setup();
    const today = getCairoTodayDate();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const manager = makeUser({
      id: 1,
      role: "manager",
      defaultBranchId: 1,
      branches: [b1],
    });

    type AmbiguousMode = "network" | "server_500" | "already_voided" | "ok";
    let mode: AmbiguousMode = "network";
    let listFetchCount = 0;

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: manager });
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
      if (call.url === "/api/transactions/101/void" && call.method === "POST") {
        if (mode === "network") {
          throw new TypeError("Failed to fetch");
        }
        if (mode === "server_500") {
          return jsonResponse(500, {
            error: { code: "INTERNAL_ERROR", message: "Boom" },
          });
        }
        if (mode === "already_voided") {
          return jsonResponse(409, {
            error: { code: "ALREADY_VOIDED", message: "Already voided" },
          });
        }
        return jsonResponse(200, {
          transaction: {
            id: 101,
            reference: "BR1-INV-2026-0001",
            voidedAt: `${today}T16:20:00+02:00`,
          },
        });
      }
      if (call.url.startsWith("/api/transactions")) {
        listFetchCount += 1;
        return jsonResponse(
          200,
          makeListResponse({
            transactions: [makeManagerBill({ id: 101 })],
            dateWindow: { earliestDate: null, latestDate: today },
          }),
        );
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/billing"]);
    const voidBtn = await screen.findByRole("button", {
      name: messages.billing.list.voidButtonAriaLabel("BR1-INV-2026-0001"),
    });
    const countBefore = listFetchCount;

    // 1. Network error -> keeps dialog open, editable reason kept, Retry + note, background reload does NOT close dialog
    await user.click(voidBtn);
    let dialog = await screen.findByRole("dialog");
    let reasonInput = within(dialog).getByLabelText(
      messages.billing.voidDialog.reasonLabel,
    ) as HTMLTextAreaElement;
    fireEvent.change(reasonInput, { target: { value: "Wrong amount charged" } });
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.billing.voidDialog.confirmButton,
      }),
    );

    const ambigBox = await within(dialog).findByTestId("void-ambiguous");
    expect(ambigBox).toHaveTextContent(messages.billing.voidDialog.ambiguousTitle);
    expect(ambigBox).toHaveTextContent(messages.billing.voidDialog.ambiguousNote);
    await waitFor(() => {
      expect(listFetchCount).toBeGreaterThan(countBefore);
    });
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(reasonInput.value).toBe("Wrong amount charged");
    expect(reasonInput).not.toHaveAttribute("readonly");
    expect(
      within(dialog).getByRole("button", {
        name: messages.billing.voidDialog.backButton,
      }),
    ).toBeEnabled();

    // 2. 500 Retry -> still ambiguous; Retry -> ALREADY_VOIDED closes with neutral notice
    mode = "server_500";
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.billing.voidDialog.retryButton,
      }),
    );
    expect(await within(dialog).findByTestId("void-ambiguous")).toBeInTheDocument();
    mode = "already_voided";
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.billing.voidDialog.retryButton,
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      messages.errors.ALREADY_VOIDED,
    );

    // 3. Ambiguous Retry -> 200 closes and announces voided reference
    await user.click(
      screen.getByRole("button", {
        name: messages.billing.list.voidButtonAriaLabel("BR1-INV-2026-0001"),
      }),
    );
    dialog = await screen.findByRole("dialog");
    reasonInput = within(dialog).getByLabelText(
      messages.billing.voidDialog.reasonLabel,
    ) as HTMLTextAreaElement;
    fireEvent.change(reasonInput, { target: { value: "Wrong amount charged" } });
    mode = "network";
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.billing.voidDialog.confirmButton,
      }),
    );
    expect(await within(dialog).findByTestId("void-ambiguous")).toBeInTheDocument();

    mode = "ok";
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.billing.voidDialog.retryButton,
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    const voidedAnnouncement = await screen.findByText(
      "Bill BR1-INV-2026-0001 voided.",
    );
    expect(voidedAnnouncement).toHaveAttribute("aria-live", "polite");
  });

  it("triggers the ambiguous state when the 30-second void request timeout fires", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date("2026-12-06T10:00:00Z"));
    const today = getCairoTodayDate();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const manager = makeUser({
      id: 1,
      role: "manager",
      defaultBranchId: 1,
      branches: [b1],
    });

    installFetchMock((call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: manager });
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
      if (call.url === "/api/transactions/101/void" && call.method === "POST") {
        return new Promise<Response>((_resolve, reject) => {
          call.signal?.addEventListener(
            "abort",
            () =>
              reject(new DOMException("The operation was aborted.", "AbortError")),
            { once: true },
          );
        });
      }
      if (call.url.startsWith("/api/transactions")) {
        return jsonResponse(
          200,
          makeListResponse({
            transactions: [makeManagerBill({ id: 101 })],
            dateWindow: { earliestDate: null, latestDate: today },
          }),
        );
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/billing"]);
    const voidBtn = await screen.findByRole("button", {
      name: messages.billing.list.voidButtonAriaLabel("BR1-INV-2026-0001"),
    });
    fireEvent.click(voidBtn);

    const dialog = await screen.findByRole("dialog");
    const reasonInput = within(dialog).getByLabelText(
      messages.billing.voidDialog.reasonLabel,
    );
    fireEvent.change(reasonInput, { target: { value: "Timed out void reason" } });
    fireEvent.click(
      within(dialog).getByRole("button", {
        name: messages.billing.voidDialog.confirmButton,
      }),
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(VOID_TRANSACTION_TIMEOUT_MS + 50);
    });

    const ambigBox = await within(dialog).findByTestId("void-ambiguous");
    expect(ambigBox).toHaveTextContent(messages.billing.voidDialog.ambiguousTitle);
  });

  it("never leaks the void reason to logs, URLs, browser storage, live regions, or console, and clears state on close, branch switch, logout, and 401", async () => {
    const user = userEvent.setup();
    const today = getCairoTodayDate();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const b2 = makeBranch(2, "BR2", "Westbay");
    const manager = makeUser({
      id: 1,
      role: "manager",
      defaultBranchId: 1,
      branches: [b1, b2],
    });

    const SECRET_REASON = "SENTINEL_SECRET_VOID_REASON_XYZ";
    let authenticated = true;
    let trigger401OnVoid = false;
    let clockConflictOnce = true;

    const consoleSpies = [
      vi.spyOn(console, "log").mockImplementation(() => {}),
      vi.spyOn(console, "info").mockImplementation(() => {}),
      vi.spyOn(console, "warn").mockImplementation(() => {}),
      vi.spyOn(console, "error").mockImplementation(() => {}),
      vi.spyOn(console, "debug").mockImplementation(() => {}),
    ];
    const storageSetItemSpy = vi.spyOn(Storage.prototype, "setItem");

    const { calls } = installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return authenticated
          ? jsonResponse(200, { user: manager })
          : jsonResponse(401, {
              error: { code: "UNAUTHENTICATED", message: "Auth required" },
            });
      }
      if (call.url === "/api/auth/logout" && call.method === "POST") {
        authenticated = false;
        return jsonResponse(200, { ok: true });
      }
      if (call.url === "/api/auth/login" && call.method === "POST") {
        authenticated = true;
        return jsonResponse(200, { user: manager });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1, b2], defaultBranchId: 1 });
      }
      if (call.url.startsWith("/api/doctors")) {
        return jsonResponse(200, { doctors: [makeDoctor()] });
      }
      if (call.url.startsWith("/api/reservations")) {
        return jsonResponse(200, { reservations: [] });
      }
      if (call.url === "/api/transactions/101/void" && call.method === "POST") {
        if (trigger401OnVoid) {
          authenticated = false;
          return jsonResponse(401, {
            error: { code: "UNAUTHENTICATED", message: "Expired" },
          });
        }
        if (clockConflictOnce) {
          clockConflictOnce = false;
          return jsonResponse(409, {
            error: { code: "VOID_CLOCK_CONFLICT", message: "Clock conflict" },
          });
        }
        return jsonResponse(200, {
          transaction: {
            id: 101,
            reference: "BR1-INV-2026-0001",
            voidedAt: `${today}T16:30:00+02:00`,
          },
        });
      }
      if (call.url.startsWith("/api/transactions")) {
        return jsonResponse(
          200,
          makeListResponse({
            transactions: [makeManagerBill({ id: 101 })],
            dateWindow: { earliestDate: null, latestDate: today },
          }),
        );
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    const assertNoReasonLeak = () => {
      for (const call of calls) {
        expect(call.url).not.toContain(SECRET_REASON);
      }
      expect(window.location.href).not.toContain(SECRET_REASON);
      expect(storageSetItemSpy).not.toHaveBeenCalled();
      if (window.localStorage) {
        expect(window.localStorage.length).toBe(0);
      }
      if (window.sessionStorage) {
        expect(window.sessionStorage.length).toBe(0);
      }
      for (const spy of consoleSpies) {
        for (const args of spy.mock.calls) {
          expect(JSON.stringify(args)).not.toContain(SECRET_REASON);
        }
      }
      document
        .querySelectorAll("[aria-live], [role='alert'], [role='status']")
        .forEach((el) => {
          expect(el.textContent).not.toContain(SECRET_REASON);
        });
    };

    renderAppAt(["/billing"]);
    const getVoidBtn = () =>
      screen.getByRole("button", {
        name: messages.billing.list.voidButtonAriaLabel("BR1-INV-2026-0001"),
      });
    await waitFor(() => expect(getVoidBtn()).toBeInTheDocument());

    // 1. Type secret reason, hit clock conflict, then succeed -> no leak anywhere, reopening starts empty
    await user.click(getVoidBtn());
    let dialog = await screen.findByRole("dialog");
    fireEvent.change(
      within(dialog).getByLabelText(messages.billing.voidDialog.reasonLabel),
      { target: { value: SECRET_REASON } },
    );
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.billing.voidDialog.confirmButton,
      }),
    );
    expect(
      await within(dialog).findByText(messages.errors.VOID_CLOCK_CONFLICT),
    ).toBeInTheDocument();
    assertNoReasonLeak();

    await user.click(
      within(dialog).getByRole("button", {
        name: messages.billing.voidDialog.confirmButton,
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    assertNoReasonLeak();

    // 2. Enter text, close with Back -> reopening starts empty
    await user.click(getVoidBtn());
    dialog = await screen.findByRole("dialog");
    fireEvent.change(
      within(dialog).getByLabelText(messages.billing.voidDialog.reasonLabel),
      { target: { value: "Leftover text before back" } },
    );
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.billing.voidDialog.backButton,
      }),
    );
    await user.click(getVoidBtn());
    dialog = await screen.findByRole("dialog");
    expect(
      (
        within(dialog).getByLabelText(
          messages.billing.voidDialog.reasonLabel,
        ) as HTMLTextAreaElement
      ).value,
    ).toBe("");

    // 3. Branch change while dialog is open with text -> closes and clears state
    fireEvent.change(
      within(dialog).getByLabelText(messages.billing.voidDialog.reasonLabel),
      { target: { value: SECRET_REASON } },
    );
    await user.selectOptions(
      screen.getByLabelText(messages.branchSelector.label),
      "2",
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    await waitFor(() => expect(getVoidBtn()).toBeInTheDocument());
    await user.click(getVoidBtn());
    dialog = await screen.findByRole("dialog");
    expect(
      (
        within(dialog).getByLabelText(
          messages.billing.voidDialog.reasonLabel,
        ) as HTMLTextAreaElement
      ).value,
    ).toBe("");
    assertNoReasonLeak();

    // 4. Logout while dialog has text -> sign back in -> empty state
    fireEvent.change(
      within(dialog).getByLabelText(messages.billing.voidDialog.reasonLabel),
      { target: { value: SECRET_REASON } },
    );
    await user.click(
      screen.getByRole("button", { name: messages.shell.logoutButton }),
    );
    expect(
      await screen.findByRole("heading", { name: messages.login.title }),
    ).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(messages.login.usernameLabel), {
      target: { value: "mgr1" },
    });
    fireEvent.change(screen.getByLabelText(messages.login.passwordLabel), {
      target: { value: "StrongPassword123!" },
    });
    await user.click(
      screen.getByRole("button", { name: messages.login.submit }),
    );
    const billingLink = await screen.findByRole("link", {
      name: messages.shell.billingNavLink,
    });
    if (
      !screen.queryByRole("heading", { name: messages.billing.pageTitle })
    ) {
      await user.click(billingLink);
    }
    await waitFor(() => expect(getVoidBtn()).toBeInTheDocument());
    await user.click(getVoidBtn());
    dialog = await screen.findByRole("dialog");
    expect(
      (
        within(dialog).getByLabelText(
          messages.billing.voidDialog.reasonLabel,
        ) as HTMLTextAreaElement
      ).value,
    ).toBe("");
    assertNoReasonLeak();

    // 5. 401 while submitting -> sign back in -> empty state
    fireEvent.change(
      within(dialog).getByLabelText(messages.billing.voidDialog.reasonLabel),
      { target: { value: SECRET_REASON } },
    );
    trigger401OnVoid = true;
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.billing.voidDialog.confirmButton,
      }),
    );
    expect(
      await screen.findByRole("heading", { name: messages.login.title }),
    ).toBeInTheDocument();

    trigger401OnVoid = false;
    fireEvent.change(screen.getByLabelText(messages.login.usernameLabel), {
      target: { value: "mgr1" },
    });
    fireEvent.change(screen.getByLabelText(messages.login.passwordLabel), {
      target: { value: "StrongPassword123!" },
    });
    await user.click(
      screen.getByRole("button", { name: messages.login.submit }),
    );
    const billingLinkAfter401 = await screen.findByRole("link", {
      name: messages.shell.billingNavLink,
    });
    if (
      !screen.queryByRole("heading", { name: messages.billing.pageTitle })
    ) {
      await user.click(billingLinkAfter401);
    }
    await waitFor(() => expect(getVoidBtn()).toBeInTheDocument());
    await user.click(getVoidBtn());
    dialog = await screen.findByRole("dialog");
    expect(
      (
        within(dialog).getByLabelText(
          messages.billing.voidDialog.reasonLabel,
        ) as HTMLTextAreaElement
      ).value,
    ).toBe("");
    assertNoReasonLeak();
  });
});

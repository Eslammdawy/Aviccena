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
  CreateTransactionPayload,
  Doctor,
  ListTransactionsResponse,
  Reservation,
  Transaction,
  TransactionListItem,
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
    patientName: "Mona Ali",
    phone: "01012345678",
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
    billCount: 0,
    totalAmount: 0,
    clinicAmount: 0,
    platformAmount: 0,
    doctorAmount: 0,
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
    ...overrides,
  };
}

function makeListResponse(
  overrides: Partial<ListTransactionsResponse> = {},
): ListTransactionsResponse {
  const today = getCairoTodayDate();
  return {
    transactions: [],
    nextBeforeId: null,
    summary: makeSummary(),
    dateWindow: {
      earliestDate: addDaysToIsoDate(today, -7),
      latestDate: today,
    },
    ...overrides,
  };
}

function makeCreatedTransaction(
  overrides: Partial<Transaction> = {},
): Transaction {
  const today = getCairoTodayDate();
  return {
    id: 501,
    reference: "BR1-INV-2026-0501",
    branchId: 1,
    doctorId: 1,
    reservationId: null,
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
    createdAt: `${today}T12:00:00+02:00`,
    reservationStatus: null,
    reservationDate: null,
    ...overrides,
  };
}

function toListItem(tx: Transaction, reservationReference: string | null = null): TransactionListItem {
  return {
    id: tx.id,
    reference: tx.reference,
    branchId: tx.branchId,
    doctorId: tx.doctorId,
    reservationId: tx.reservationId,
    reservationReference,
    businessDate: tx.businessDate,
    amount: tx.amount,
    clinicAmount: tx.clinicAmount,
    platformAmount: tx.platformAmount,
    doctorAmount: tx.doctorAmount,
    clinicRateBp: tx.clinicRateBp,
    platformRateBp: tx.platformRateBp,
    doctorRateBp: tx.doctorRateBp,
    patientSource: tx.patientSource,
    paymentMethod: tx.paymentMethod,
    createdAt: tx.createdAt,
    voided: false,
    voidedAt: null,
  };
}

function getNewBillSection(): HTMLElement {
  return screen.getByRole("region", { name: messages.billing.newBill.heading });
}

async function waitForNewBillReady(): Promise<HTMLElement> {
  const card = await waitFor(() => getNewBillSection());
  await within(card).findByRole("option", {
    name: messages.billing.newBill.fields.selectDoctorPlaceholder,
  });
  return card;
}

describe("BillingScreen New Bill Form (Step 4.4b)", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("renders responsive layout, today note, past-day notice, and manager range-mode replacement", async () => {
    const user = userEvent.setup();
    const today = getCairoTodayDate();
    const yesterday = addDaysToIsoDate(today, -1);
    const b1 = makeBranch(1, "BR1", "Downtown");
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
      if (call.url === "/api/billing/limits") {
        return jsonResponse(200, { limits: { maxTransactionAmountEgp: 100_000 } });
      }
      if (call.url.startsWith("/api/doctors")) {
        return jsonResponse(200, {
          doctors: [
            makeDoctor({ id: 1, name: "Dr. Active", active: true }),
            makeDoctor({ id: 2, name: "Dr. Inactive", active: false }),
          ],
        });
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

    render(
      <MemoryRouter initialEntries={["/billing"]}>
        <AppShell />
      </MemoryRouter>,
    );

    const card = await waitForNewBillReady();
    expect(card).toHaveTextContent(
      `${messages.billing.newBill.recordedForTodayPrefix} ${today}`,
    );

    // Responsive wide & narrow layout: grid-cols-1 + lg:grid-cols-[...], NewBillCard first in DOM
    const gridWrapper = card.parentElement?.parentElement;
    expect(gridWrapper).toHaveClass("grid", "grid-cols-1");
    expect(gridWrapper?.className).toContain("lg:grid-cols-");
    expect(gridWrapper?.firstElementChild).toContainElement(card);

    // Doctor dropdown includes only active doctors
    const doctorSelect = within(card).getByLabelText(
      messages.billing.newBill.fields.doctor,
    );
    expect(within(doctorSelect).getByText(/Dr\. Active/)).toBeInTheDocument();
    expect(within(doctorSelect).queryByText(/Dr\. Inactive/)).not.toBeInTheDocument();

    // Viewing past day shows other-day notice
    await user.click(
      screen.getByRole("button", { name: messages.billing.buttons.previousDay }),
    );
    expect(
      await within(card).findByText(
        messages.billing.newBill.viewingOtherDateNotice(yesterday),
      ),
    ).toBeInTheDocument();

    // Manager switching to range mode replaces form with note & return button
    await user.click(
      screen.getByRole("button", { name: messages.billing.dateRangeMode }),
    );
    expect(
      within(card).getByText(messages.billing.newBill.rangeModeNote),
    ).toBeInTheDocument();
    expect(
      within(card).queryByLabelText(messages.billing.newBill.fields.amount),
    ).not.toBeInTheDocument();

    // Clicking "Return to single-day mode" restores the form
    await user.click(
      within(card).getByRole("button", {
        name: messages.billing.newBill.returnToSingleDay,
      }),
    );
    expect(
      within(card).getByLabelText(messages.billing.newBill.fields.amount),
    ).toBeInTheDocument();
  });

  it("validates fields (Arabic digits, decimals, fetched limit, percentages, Vezeeta reset & combined > 100) and keeps typed text", async () => {
    const user = userEvent.setup();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const rec = makeUser({
      id: 2,
      role: "receptionist",
      defaultBranchId: 1,
      branches: [b1],
    });

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: rec });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url === "/api/billing/limits") {
        return jsonResponse(200, { limits: { maxTransactionAmountEgp: 5000 } });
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

    render(
      <MemoryRouter initialEntries={["/billing"]}>
        <AppShell />
      </MemoryRouter>,
    );

    const card = await waitForNewBillReady();
    const saveButton = within(card).getByRole("button", {
      name: messages.billing.newBill.buttons.saveBill,
    });
    expect(saveButton).toBeDisabled();

    // Neither patient source nor payment method is pre-selected
    for (const radio of within(card).getAllByRole("radio")) {
      const input = radio as HTMLInputElement;
      if (
        input.name === "new-bill-patient-source" ||
        input.name === "new-bill-payment-method"
      ) {
        expect(input.checked).toBe(false);
      }
    }
    expect(
      within(card).getByText(messages.billing.newBill.missingFieldsPrefix, {
        exact: false,
      }),
    ).toBeInTheDocument();

    const amountInput = within(card).getByLabelText(
      messages.billing.newBill.fields.amount,
    ) as HTMLInputElement;
    expect(amountInput).toHaveAttribute("dir", "ltr");
    expect(amountInput).toHaveAttribute("inputmode", "numeric");

    for (const badAmount of ["1,250", "EGP 500", "-5", "12.5", "1e3", "٠", "0", "5001"]) {
      await user.clear(amountInput);
      await user.type(amountInput, badAmount);
      expect(amountInput.value).toBe(badAmount);
      expect(saveButton).toBeDisabled();
      expect(within(card).getAllByRole("alert").length).toBeGreaterThan(0);
    }

    // Valid Arabic-Indic amount stays unchanged in input while preview renders Western digits
    await user.clear(amountInput);
    await user.type(amountInput, "١٠٠٠");
    expect(amountInput.value).toBe("١٠٠٠");

    const preview = within(card).getByTestId("new-bill-live-preview");
    expect(preview).toHaveTextContent(
      messages.billing.newBill.preview.label,
    );
    expect(preview).toHaveTextContent("1,000 EGP");

    // Select doctor, source=vezeeta, payment=cash
    await user.selectOptions(
      within(card).getByLabelText(messages.billing.newBill.fields.doctor),
      "1",
    );
    await user.click(
      within(card).getByRole("radio", {
        name: messages.billing.patientSources.vezeeta,
      }),
    );

    const vezeetaInput = within(card).getByLabelText(
      messages.billing.newBill.fields.vezeetaPercent,
    ) as HTMLInputElement;
    expect(vezeetaInput.value).toBe("0");

    const clinicInput = within(card).getByLabelText(
      messages.billing.newBill.fields.clinicPercent,
    ) as HTMLInputElement;

    for (const badPct of ["30,5", "33.333", "101", "-1", "1e1"]) {
      await user.clear(clinicInput);
      await user.type(clinicInput, badPct);
      expect(clinicInput.value).toBe(badPct);
      expect(saveButton).toBeDisabled();
    }

    // Valid Arabic percentage with Arabic decimal separator ٫
    await user.clear(clinicInput);
    await user.type(clinicInput, "٣٣٫٣٣");
    expect(clinicInput.value).toBe("٣٣٫٣٣");

    // Extended Arabic-Indic digits and rejected strings on Vezeeta fee % as well
    for (const badPct of ["30,5", "33.333", "101", "-1", "1e1"]) {
      await user.clear(vezeetaInput);
      await user.type(vezeetaInput, badPct);
      expect(vezeetaInput.value).toBe(badPct);
      expect(saveButton).toBeDisabled();
    }
    await user.clear(vezeetaInput);
    await user.type(vezeetaInput, "۳۰.۵");
    expect(vezeetaInput.value).toBe("۳۰.۵");

    // Combined > 100 shows error beside Vezeeta field
    await user.clear(vezeetaInput);
    await user.type(vezeetaInput, "70");
    expect(
      within(card).getByText(
        messages.billing.newBill.validation.combinedPercentExceeds100,
      ),
    ).toBeInTheDocument();
    expect(saveButton).toBeDisabled();

    // Switching away from Vezeeta hides and resets Vezeeta fee % to "0"
    await user.click(
      within(card).getByRole("radio", {
        name: messages.billing.patientSources.clinic,
      }),
    );
    expect(
      within(card).queryByLabelText(
        messages.billing.newBill.fields.vezeetaPercent,
      ),
    ).not.toBeInTheDocument();

    // Switching back starts at "0"
    await user.click(
      within(card).getByRole("radio", {
        name: messages.billing.patientSources.vezeeta,
      }),
    );
    expect(
      (
        within(card).getByLabelText(
          messages.billing.newBill.fields.vezeetaPercent,
        ) as HTMLInputElement
      ).value,
    ).toBe("0");

    // Select payment method -> valid & Save enabled
    await user.click(
      within(card).getByRole("radio", {
        name: messages.billing.paymentMethods.cash,
      }),
    );
    expect(saveButton).toBeEnabled();
    expect(preview).toHaveTextContent("333 EGP (33.33%)");
    expect(preview).toHaveTextContent("667 EGP (66.67%)");
  });

  it("keeps form usable when limits fetch fails, retries on focus, and formats details.maxAmountEgp on server rejection", async () => {
    const user = userEvent.setup();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const rec = makeUser({
      id: 2,
      role: "receptionist",
      defaultBranchId: 1,
      branches: [b1],
    });
    let limitsAttempt = 0;
    let allowLimitsSuccess = false;

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: rec });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url === "/api/billing/limits") {
        limitsAttempt += 1;
        if (!allowLimitsSuccess) {
          return jsonResponse(500, {
            error: { code: "INTERNAL_ERROR", message: "boom" },
          });
        }
        return jsonResponse(200, { limits: { maxTransactionAmountEgp: 2500 } });
      }
      if (call.url.startsWith("/api/doctors")) {
        return jsonResponse(200, { doctors: [makeDoctor()] });
      }
      if (call.url.startsWith("/api/reservations")) {
        return jsonResponse(200, { reservations: [] });
      }
      if (call.url.startsWith("/api/transactions") && call.method === "GET") {
        return jsonResponse(200, makeListResponse());
      }
      if (call.url === "/api/transactions" && call.method === "POST") {
        return jsonResponse(400, {
          error: {
            code: "VALIDATION_ERROR",
            message: "Request validation failed",
            details: {
              fieldErrors: {
                amount: ["amount cannot exceed 2500 EGP"],
              },
              maxAmountEgp: 2500,
            },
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

    const card = await waitForNewBillReady();
    expect(limitsAttempt).toBe(1);

    // Form stays usable with no error when initial limits fetch fails
    expect(
      within(card).queryByText(/unable to load/i),
    ).not.toBeInTheDocument();

    // User can submit an over-cap bill before limits load; server details.maxAmountEgp maps to Amount and focuses Amount
    const amountInput = within(card).getByLabelText(
      messages.billing.newBill.fields.amount,
    );
    await user.selectOptions(
      within(card).getByLabelText(messages.billing.newBill.fields.doctor),
      "1",
    );
    await user.type(amountInput, "3000");
    await user.click(
      within(card).getByRole("radio", {
        name: messages.billing.patientSources.clinic,
      }),
    );
    await user.type(
      within(card).getByLabelText(messages.billing.newBill.fields.clinicPercent),
      "20",
    );
    await user.click(
      within(card).getByRole("radio", {
        name: messages.billing.paymentMethods.cash,
      }),
    );
    await user.click(
      within(card).getByRole("button", {
        name: messages.billing.newBill.buttons.saveBill,
      }),
    );
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: messages.billing.newBill.confirmDialog.confirmButton,
      }),
    );
    expect(
      await within(card).findByText("Amount cannot exceed 2,500 EGP."),
    ).toBeInTheDocument();
    expect(document.activeElement).toBe(amountInput);

    // Next focus on the form retries fetching limits once, and does not re-fetch once loaded
    allowLimitsSuccess = true;
    const attemptsBeforeSuccessFocus = limitsAttempt;
    fireEvent.focus(amountInput);
    await waitFor(() => {
      expect(limitsAttempt).toBe(attemptsBeforeSuccessFocus + 1);
    });
    fireEvent.focus(amountInput);
    expect(limitsAttempt).toBe(attemptsBeforeSuccessFocus + 1);

    // Entering over the newly fetched 2,500 EGP limit fails client-side validation
    await user.clear(amountInput);
    await user.type(amountInput, "2600");
    expect(
      within(card).getByText("Amount cannot exceed 2,500 EGP."),
    ).toBeInTheDocument();
  });

  it("renders Booking radio selector (order, directions, no cancelled/phones, accessible names, arrow keys, Billed tag, loading/error/empty, doctor change clears)", async () => {
    const user = userEvent.setup();
    const today = getCairoTodayDate();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const rec = makeUser({
      id: 2,
      role: "receptionist",
      defaultBranchId: 1,
      branches: [b1],
    });
    const d1 = makeDoctor({ id: 1, name: "Dr. One" });
    const d2 = makeDoctor({ id: 2, name: "Dr. Two" });

    let bookingsDeferred = createDeferred<Response>();
    let doc1Call = 0;

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: rec });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url === "/api/billing/limits") {
        return jsonResponse(200, { limits: { maxTransactionAmountEgp: 100_000 } });
      }
      if (call.url.startsWith("/api/doctors")) {
        return jsonResponse(200, { doctors: [d1, d2] });
      }
      if (call.url.startsWith("/api/reservations")) {
        if (call.url.includes("doctorId=1")) {
          doc1Call += 1;
          if (doc1Call === 1) {
            return await bookingsDeferred.promise;
          }
          if (doc1Call === 2) {
            return jsonResponse(500, {
              error: { code: "INTERNAL_ERROR", message: "db error" },
            });
          }
          return jsonResponse(200, {
            reservations: [
              makeReservation({
                id: 20,
                reference: "BR1-2026-0020",
                patientName: "Cancelled Patient",
                phone: "01099999999",
                time: "08:00",
                status: "cancelled",
              }),
              makeReservation({
                id: 15,
                reference: "BR1-2026-0015",
                patientName: "سارة Abdelrahman Long Mixed Name For Wrapping",
                phone: "01122334455",
                room: "Room 7",
                time: "11:00",
                status: "completed",
              }),
              makeReservation({
                id: 11,
                reference: "BR1-2026-0011",
                patientName: "Nour Same Time",
                phone: "01555555555",
                room: "Room 4",
                time: "09:30",
                status: "booked",
              }),
              makeReservation({
                id: 10,
                reference: "BR1-2026-0010",
                patientName: "أحمد Kareem",
                phone: "01234567890",
                room: "Room 3",
                time: "09:30",
                status: "no_show",
              }),
            ],
          });
        }
        return jsonResponse(200, { reservations: [] });
      }
      if (call.url.startsWith("/api/transactions")) {
        return jsonResponse(
          200,
          makeListResponse({
            transactions: [
              toListItem(
                makeCreatedTransaction({
                  id: 1,
                  doctorId: 1,
                  reservationId: 15,
                  businessDate: today,
                }),
                "BR1-2026-0015",
              ),
            ],
          }),
        );
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    render(
      <MemoryRouter initialEntries={["/billing"]}>
        <AppShell />
      </MemoryRouter>,
    );

    const card = await waitForNewBillReady();
    const bookingGroup = within(card).getByRole("group", {
      name: messages.billing.newBill.fields.bookingLegend,
    });

    // Default Walk-in selected
    const walkInRadio = within(bookingGroup).getByRole("radio", {
      name: messages.billing.newBill.fields.walkInOption,
    }) as HTMLInputElement;
    expect(walkInRadio.checked).toBe(true);

    // Choose Doctor 1 -> shows loading state
    const doctorSelect = within(card).getByLabelText(
      messages.billing.newBill.fields.doctor,
    );
    await user.selectOptions(doctorSelect, "1");
    expect(
      within(bookingGroup).getByText(
        messages.billing.newBill.fields.loadingBookings,
      ),
    ).toBeInTheDocument();

    // First call resolves to empty
    await act(async () => {
      bookingsDeferred.resolve(jsonResponse(200, { reservations: [] }));
    });
    expect(
      await within(bookingGroup).findByText(
        messages.billing.newBill.fields.noBookingsForDoctor,
      ),
    ).toBeInTheDocument();

    // Switch to Doctor 2 (empty), then back to Doctor 1 (call 2 fails -> Retry)
    await user.selectOptions(doctorSelect, "2");
    await user.selectOptions(doctorSelect, "1");
    expect(
      await within(bookingGroup).findByText(
        messages.billing.newBill.fields.bookingsLoadError,
        { exact: false },
      ),
    ).toBeInTheDocument();

    // Retry loads Doctor 1 bookings
    await user.click(
      within(bookingGroup).getByRole("button", { name: messages.app.retry }),
    );
    const radio0930 = (await within(bookingGroup).findByRole("radio", {
      name: "09:30 BR1-2026-0010",
    })) as HTMLInputElement;
    const radio1100 = within(bookingGroup).getByRole("radio", {
      name: "11:00 BR1-2026-0015",
    }) as HTMLInputElement;

    // Accessible names exclude patient names
    expect(radio0930).toHaveAttribute("aria-label", "09:30 BR1-2026-0010");
    expect(radio1100).toHaveAttribute("aria-label", "11:00 BR1-2026-0015");

    // Ordered by time then id (09:30 id=10, 09:30 id=11, 11:00 id=15), cancelled excluded, phones/rooms never rendered
    const radio0930Second = within(bookingGroup).getByRole("radio", {
      name: "09:30 BR1-2026-0011",
    }) as HTMLInputElement;
    const radios = within(bookingGroup).getAllByRole("radio");
    expect(radios).toHaveLength(4);
    expect(radios[1]).toBe(radio0930);
    expect(radios[2]).toBe(radio0930Second);
    expect(radios[3]).toBe(radio1100);
    expect(bookingGroup.textContent).not.toContain("Cancelled Patient");
    expect(bookingGroup.textContent).not.toContain("01234567890");
    expect(bookingGroup.textContent).not.toContain("01122334455");
    expect(bookingGroup.textContent).not.toContain("Room 3");
    expect(bookingGroup.textContent).not.toContain("Room 7");

    // Visible label order (time -> patientName -> reference) and directions
    const timeEl = within(bookingGroup).getAllByText("09:30")[0]!;
    expect(timeEl).toHaveAttribute("dir", "ltr");
    const nameEl = within(bookingGroup).getByText("أحمد Kareem");
    expect(nameEl).toHaveAttribute("dir", "auto");
    const refEl = within(bookingGroup).getByText("BR1-2026-0010");
    expect(refEl).toHaveAttribute("dir", "ltr");
    expect(
      timeEl.compareDocumentPosition(nameEl) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      nameEl.compareDocumentPosition(refEl) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      within(bookingGroup).getByText(messages.reception.statuses.no_show),
    ).toBeInTheDocument();
    expect(
      within(bookingGroup).getByText(messages.reception.statuses.completed),
    ).toBeInTheDocument();
    expect(
      within(bookingGroup).getByText(messages.billing.newBill.fields.billedTag),
    ).toBeInTheDocument();

    // Arrow-key navigation selects next radio
    walkInRadio.focus();
    await user.keyboard("{ArrowDown}");
    expect(radio0930.checked).toBe(true);

    // Changing doctor clears selected booking back to Walk-in
    await user.selectOptions(doctorSelect, "2");
    expect(
      (
        within(bookingGroup).getByRole("radio", {
          name: messages.billing.newBill.fields.walkInOption,
        }) as HTMLInputElement
      ).checked,
    ).toBe(true);
  });

  it("handles confirmation dialog (focus, Escape, no patient name, double-submit), success reload, filter resetting, Clear filters, and idempotency key lifecycle", async () => {
    const user = userEvent.setup();
    const today = getCairoTodayDate();
    const yesterday = addDaysToIsoDate(today, -1);
    const b1 = makeBranch(1, "BR1", "Downtown");
    const manager = makeUser({
      id: 1,
      role: "manager",
      defaultBranchId: 1,
      branches: [b1],
    });
    const d1 = makeDoctor({ id: 1, name: "Dr. One" });
    const d2 = makeDoctor({ id: 2, name: "Dr. Two" });
    const booking = makeReservation({
      id: 12,
      reference: "BR1-2026-0012",
      doctorId: 1,
      patientName: "Secret Patient Name",
      time: "10:15",
    });

    const submittedPayloads: CreateTransactionPayload[] = [];
    let postDeferred = createDeferred<Response>();
    let txCreated = false;
    let listCallCount = 0;

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: manager });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url === "/api/billing/limits") {
        return jsonResponse(200, { limits: { maxTransactionAmountEgp: 100_000 } });
      }
      if (call.url.startsWith("/api/doctors")) {
        return jsonResponse(200, { doctors: [d1, d2] });
      }
      if (call.url.startsWith("/api/reservations")) {
        return jsonResponse(200, { reservations: [booking] });
      }
      if (call.url === "/api/transactions" && call.method === "POST") {
        const body = JSON.parse(call.bodyText ?? "{}") as CreateTransactionPayload;
        submittedPayloads.push(body);
        return await postDeferred.promise;
      }
      if (call.url.startsWith("/api/transactions") && call.method === "GET") {
        listCallCount += 1;
        const urlObj = new URL(call.url, "http://localhost");
        const queryDoctorId = urlObj.searchParams.get("doctorId");
        const queryPaymentMethod = urlObj.searchParams.get("paymentMethod");
        const appliedFilters = {
          doctorId: queryDoctorId ? Number(queryDoctorId) : null,
          paymentMethod: (queryPaymentMethod as Transaction["paymentMethod"] | null) ?? null,
        };
        const createdTx = makeCreatedTransaction({
          id: 501,
          doctorId: 1,
          reservationId: 12,
          amount: 1000,
          clinicAmount: 300,
          platformAmount: 0,
          doctorAmount: 700,
          paymentMethod: "cash",
          businessDate: today,
        });
        return jsonResponse(
          200,
          makeListResponse({
            transactions: txCreated ? [toListItem(createdTx, "BR1-2026-0012")] : [],
            summary: txCreated
              ? makeSummary({
                  billCount: 1,
                  totalAmount: 1000,
                  clinicAmount: 300,
                  doctorAmount: 700,
                  appliedFilters,
                  byDoctor: [
                    {
                      doctorId: 1,
                      doctorName: "Dr. One",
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
                })
              : makeSummary({ appliedFilters }),
            dateWindow: { earliestDate: null, latestDate: today },
          }),
        );
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    render(
      <MemoryRouter initialEntries={["/billing"]}>
        <AppShell />
      </MemoryRouter>,
    );

    const card = await waitForNewBillReady();

    // Switch list view to yesterday AND filter by Doctor 2 (which would hide Doctor 1's bill)
    await user.click(
      screen.getByRole("button", { name: messages.billing.buttons.previousDay }),
    );
    await user.selectOptions(
      screen.getByLabelText(messages.billing.filters.doctorLabel),
      "2",
    );
    // Keep paymentMethod filter = cash (would NOT hide a cash bill!)
    await user.selectOptions(
      screen.getByLabelText(messages.billing.filters.paymentMethodLabel),
      "cash",
    );
    expect(
      (screen.getByLabelText(messages.billing.filters.dateLabel) as HTMLInputElement).value,
    ).toBe(yesterday);

    // Fill New bill form with Arabic digits and linked booking
    const doctorSelect = within(card).getByLabelText(
      messages.billing.newBill.fields.doctor,
    );
    await user.selectOptions(doctorSelect, "1");
    await user.click(
      await within(card).findByRole("radio", { name: "10:15 BR1-2026-0012" }),
    );
    await user.type(
      within(card).getByLabelText(messages.billing.newBill.fields.amount),
      "١٠٠٠",
    );
    await user.click(
      within(card).getByRole("radio", {
        name: messages.billing.patientSources.clinic,
      }),
    );
    await user.type(
      within(card).getByLabelText(messages.billing.newBill.fields.clinicPercent),
      "٣٠",
    );
    await user.click(
      within(card).getByRole("radio", {
        name: messages.billing.paymentMethods.cash,
      }),
    );

    // Open confirmation dialog
    await user.click(
      within(card).getByRole("button", {
        name: messages.billing.newBill.buttons.saveBill,
      }),
    );

    const dialog = await screen.findByRole("dialog");
    const backBtn = within(dialog).getByRole("button", {
      name: messages.billing.newBill.confirmDialog.backButton,
    });
    expect(document.activeElement).toBe(backBtn);
    expect(dialog.textContent).not.toContain("Secret Patient Name");
    expect(dialog.textContent).toContain("BR1-2026-0012");
    expect(dialog.textContent).toContain("1,000 EGP");
    expect(dialog.textContent).toContain("300 EGP (30%)");
    expect(dialog.textContent).toContain("700 EGP (70%)");

    // Escape closes dialog
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // Reopen and confirm save; verify double-submit disabled while in flight
    await user.click(
      within(card).getByRole("button", {
        name: messages.billing.newBill.buttons.saveBill,
      }),
    );
    const dialog2 = await screen.findByRole("dialog");
    const confirmBtn = within(dialog2).getByRole("button", {
      name: messages.billing.newBill.confirmDialog.confirmButton,
    });
    await user.click(confirmBtn);
    expect(confirmBtn).toBeDisabled();
    expect(
      within(card).getByRole("button", {
        name: messages.billing.newBill.buttons.savingBill,
      }),
    ).toBeDisabled();
    expect(submittedPayloads).toHaveLength(1);
    const firstKey = submittedPayloads[0]!.idempotencyKey;
    expect(firstKey).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );

    // Resolve POST success
    txCreated = true;
    const callsBeforeReload = listCallCount;
    await act(async () => {
      postDeferred.resolve(
        jsonResponse(201, {
          transaction: makeCreatedTransaction(),
        }),
      );
    });

    // Success banner appears with reference, amount & shares (NO patient data), form cleared, focus on doctor
    const successBanner = await within(card).findByTestId(
      "new-bill-success-banner",
    );
    expect(successBanner).toHaveTextContent("BR1-INV-2026-0501");
    expect(successBanner).toHaveTextContent("1,000 EGP");
    expect(successBanner).toHaveTextContent("300 EGP");
    expect(successBanner).toHaveTextContent("700 EGP");
    expect(successBanner.textContent).not.toContain("Secret Patient Name");
    const liveRegions = document.querySelectorAll('[aria-live="polite"]');
    const billingAnnouncement = Array.from(liveRegions)
      .map((el) => el.textContent ?? "")
      .join(" ");
    expect(billingAnnouncement).toContain("BR1-INV-2026-0501");
    expect(billingAnnouncement).toContain(
      messages.billing.newBill.notices.switchedToTodayAndClearedFilters,
    );
    expect(billingAnnouncement).not.toContain("Secret Patient Name");
    expect(document.activeElement).toBe(doctorSelect);
    expect(
      (
        within(card).getByLabelText(
          messages.billing.newBill.fields.amount,
        ) as HTMLInputElement
      ).value,
    ).toBe("");

    // List switched to today, doctor filter cleared (was hiding bill), cash filter KEPT (didn't hide bill)
    await waitFor(() => {
      expect(listCallCount).toBeGreaterThan(callsBeforeReload);
    });
    expect(
      (screen.getByLabelText(messages.billing.filters.dateLabel) as HTMLInputElement).value,
    ).toBe(today);
    expect(
      (screen.getByLabelText(messages.billing.filters.doctorLabel) as HTMLSelectElement).value,
    ).toBe("");
    expect(
      (screen.getByLabelText(messages.billing.filters.paymentMethodLabel) as HTMLSelectElement).value,
    ).toBe("cash");

    // "Clear filters" button next to "Filtered view, not the full day" clears remaining cash filter
    await user.click(
      screen.getByRole("button", { name: messages.billing.buttons.clearFilters }),
    );
    expect(
      (screen.getByLabelText(messages.billing.filters.paymentMethodLabel) as HTMLSelectElement).value,
    ).toBe("");

    // Submit a second bill -> must have a NEW idempotencyKey
    postDeferred = createDeferred<Response>();
    await user.selectOptions(doctorSelect, "1");
    await user.type(
      within(card).getByLabelText(messages.billing.newBill.fields.amount),
      "200",
    );
    await user.click(
      within(card).getByRole("radio", {
        name: messages.billing.patientSources.clinic,
      }),
    );
    await user.type(
      within(card).getByLabelText(messages.billing.newBill.fields.clinicPercent),
      "25",
    );
    await user.click(
      within(card).getByRole("radio", {
        name: messages.billing.paymentMethods.card,
      }),
    );
    await user.click(
      within(card).getByRole("button", {
        name: messages.billing.newBill.buttons.saveBill,
      }),
    );
    const dialog3 = await screen.findByRole("dialog");
    await user.click(
      within(dialog3).getByRole("button", {
        name: messages.billing.newBill.confirmDialog.confirmButton,
      }),
    );
    expect(submittedPayloads).toHaveLength(2);
    expect(submittedPayloads[1]!.idempotencyKey).not.toBe(firstKey);

    // Resolve second save (already on today, no filters changed) -> announcement must NOT say "Showing today's bills"
    await act(async () => {
      postDeferred.resolve(
        jsonResponse(201, {
          transaction: makeCreatedTransaction({
            id: 502,
            reference: "BR1-INV-2026-0502",
            amount: 200,
            clinicAmount: 50,
            doctorAmount: 150,
            paymentMethod: "card",
          }),
        }),
      );
    });
    await within(card).findByText("BR1-INV-2026-0502");
    const afterSecondAnnouncement = Array.from(
      document.querySelectorAll('[aria-live="polite"]'),
    )
      .map((el) => el.textContent ?? "")
      .join(" ");
    expect(afterSecondAnnouncement).toContain("BR1-INV-2026-0502");
    expect(afterSecondAnnouncement).not.toContain("Showing today's bills");
  });

  it("handles ambiguous failures (5xx, 408, network error, 30s timeout), locks form, reloads at 0s & 5s, shows matching-bill hint, retries with same key (200/201), and survives range mode & navigation", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date("2026-12-06T10:00:00Z"));
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const today = getCairoTodayDate();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const manager = makeUser({
      id: 1,
      role: "manager",
      defaultBranchId: 1,
      branches: [b1],
    });
    const d1 = makeDoctor({ id: 1, name: "Dr. One" });

    const submittedKeys: string[] = [];
    let postAttempt = 0;
    let listCalls = 0;
    let serverHasSavedBill = false;

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: manager });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url === "/api/billing/limits") {
        return jsonResponse(200, { limits: { maxTransactionAmountEgp: 100_000 } });
      }
      if (call.url.startsWith("/api/doctors")) {
        return jsonResponse(200, { doctors: [d1] });
      }
      if (call.url.startsWith("/api/reservations")) {
        return jsonResponse(200, { reservations: [] });
      }
      if (call.url === "/api/transactions" && call.method === "POST") {
        const body = JSON.parse(call.bodyText ?? "{}") as CreateTransactionPayload;
        submittedKeys.push(body.idempotencyKey);
        postAttempt += 1;
        if (postAttempt === 1) {
          // Simulate 30s client timeout
          return await new Promise<Response>((_resolve, reject) => {
            call.signal?.addEventListener(
              "abort",
              () => reject(new DOMException("Aborted", "AbortError")),
              { once: true },
            );
          });
        }
        // Retry succeeds with 200 replay
        return jsonResponse(200, {
          transaction: makeCreatedTransaction({
            id: 777,
            reference: "BR1-INV-2026-0777",
            amount: 400,
            clinicAmount: 100,
            platformAmount: 0,
            doctorAmount: 300,
            clinicRateBp: 2500,
            doctorRateBp: 7500,
          }),
        });
      }
      if (call.url.startsWith("/api/transactions") && call.method === "GET") {
        listCalls += 1;
        const matchedTx = makeCreatedTransaction({
          id: 777,
          reference: "BR1-INV-2026-0777",
          amount: 400,
          clinicAmount: 100,
          platformAmount: 0,
          doctorAmount: 300,
          clinicRateBp: 2500,
          doctorRateBp: 7500,
          createdAt: "2026-12-06T12:00:15+02:00",
        });
        return jsonResponse(
          200,
          makeListResponse({
            transactions: serverHasSavedBill ? [toListItem(matchedTx)] : [],
            dateWindow: { earliestDate: null, latestDate: today },
          }),
        );
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    render(
      <MemoryRouter initialEntries={["/billing"]}>
        <AppShell />
      </MemoryRouter>,
    );

    const card = await waitForNewBillReady();
    await user.selectOptions(
      within(card).getByLabelText(messages.billing.newBill.fields.doctor),
      "1",
    );
    await user.type(
      within(card).getByLabelText(messages.billing.newBill.fields.amount),
      "400",
    );
    await user.click(
      within(card).getByRole("radio", {
        name: messages.billing.patientSources.clinic,
      }),
    );
    await user.type(
      within(card).getByLabelText(messages.billing.newBill.fields.clinicPercent),
      "25",
    );
    await user.click(
      within(card).getByRole("radio", {
        name: messages.billing.paymentMethods.cash,
      }),
    );

    await user.click(
      within(card).getByRole("button", {
        name: messages.billing.newBill.buttons.saveBill,
      }),
    );
    const dialog = await screen.findByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.billing.newBill.confirmDialog.confirmButton,
      }),
    );

    const listCallsBeforeTimeout = listCalls;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });

    // Locked banner appears, fields are disabled, immediate reload + delayed note visible
    const lockedBanner = await within(card).findByTestId(
      "new-bill-locked-banner",
    );
    expect(lockedBanner).toHaveTextContent(
      messages.billing.newBill.ambiguous.bannerTitle,
    );
    expect(
      within(card).getByLabelText(messages.billing.newBill.fields.amount),
    ).toBeDisabled();
    expect(
      within(card).queryByRole("button", {
        name: messages.billing.newBill.buttons.saveBill,
      }),
    ).not.toBeInTheDocument();
    expect(
      within(card).queryByRole("button", {
        name: messages.billing.newBill.buttons.clearForm,
      }),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("delayed-bill-note")).toHaveTextContent(
      messages.billing.newBill.ambiguous.delayedAppearanceNote,
    );
    expect(listCalls).toBeGreaterThan(listCallsBeforeTimeout);

    // After 5 seconds, delayed reload fires, finds matching bill, shows hint WITHOUT unlocking or auto-submitting
    serverHasSavedBill = true;
    const listCallsBefore5s = listCalls;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    await waitFor(() => {
      expect(listCalls).toBeGreaterThan(listCallsBefore5s);
    });
    expect(submittedKeys).toHaveLength(1);
    expect(await within(card).findByTestId("matching-bill-hint")).toHaveTextContent(
      messages.billing.newBill.ambiguous.matchingBillHint,
    );
    expect(
      within(card).getByLabelText(messages.billing.newBill.fields.amount),
    ).toBeDisabled();

    // Locked draft stays visible in range mode and survives navigation to Reception & back
    await user.click(
      screen.getByRole("button", { name: messages.billing.dateRangeMode }),
    );
    expect(within(getNewBillSection()).getByTestId("new-bill-locked-banner")).toBeInTheDocument();

    await user.click(
      screen.getByRole("link", { name: messages.shell.receptionNavLink }),
    );
    await screen.findByRole("heading", { name: messages.reception.pageTitle });
    await user.click(
      screen.getByRole("link", { name: messages.shell.billingNavLink }),
    );
    const returnedCard = await waitFor(() => getNewBillSection());
    expect(within(returnedCard).getByTestId("new-bill-locked-banner")).toBeInTheDocument();

    // Return to single-day mode and Retry -> uses EXACT SAME idempotencyKey and succeeds on 200
    await user.click(
      within(returnedCard).getByRole("button", {
        name: messages.billing.newBill.returnToSingleDay,
      }),
    );
    await user.click(
      within(returnedCard).getByRole("button", {
        name: messages.billing.newBill.buttons.retry,
      }),
    );

    expect(
      await within(returnedCard).findByTestId("new-bill-success-banner"),
    ).toBeInTheDocument();
    expect(submittedKeys).toHaveLength(2);
    expect(submittedKeys[1]).toBe(submittedKeys[0]);
  });

  it("handles 409 IDEMPOTENCY_KEY_REUSED during Retry and Discard confirmation on locked draft", async () => {
    const user = userEvent.setup();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const rec = makeUser({
      id: 2,
      role: "receptionist",
      defaultBranchId: 1,
      branches: [b1],
    });
    let postAttempt = 0;
    const keys: string[] = [];

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: rec });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url === "/api/billing/limits") {
        return jsonResponse(200, { limits: { maxTransactionAmountEgp: 100_000 } });
      }
      if (call.url.startsWith("/api/doctors")) {
        return jsonResponse(200, { doctors: [makeDoctor()] });
      }
      if (call.url.startsWith("/api/reservations")) {
        return jsonResponse(200, { reservations: [] });
      }
      if (call.url === "/api/transactions" && call.method === "POST") {
        const body = JSON.parse(call.bodyText ?? "{}") as CreateTransactionPayload;
        keys.push(body.idempotencyKey);
        postAttempt += 1;
        if (postAttempt === 1) {
          return jsonResponse(503, {
            error: { code: "INTERNAL_ERROR", message: "temp outage" },
          });
        }
        return jsonResponse(409, {
          error: { code: "IDEMPOTENCY_KEY_REUSED", message: "reused" },
        });
      }
      if (call.url.startsWith("/api/transactions") && call.method === "GET") {
        return jsonResponse(200, makeListResponse());
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    render(
      <MemoryRouter initialEntries={["/billing"]}>
        <AppShell />
      </MemoryRouter>,
    );

    const card = await waitForNewBillReady();
    await user.selectOptions(
      within(card).getByLabelText(messages.billing.newBill.fields.doctor),
      "1",
    );
    await user.type(
      within(card).getByLabelText(messages.billing.newBill.fields.amount),
      "500",
    );
    await user.click(
      within(card).getByRole("radio", {
        name: messages.billing.patientSources.clinic,
      }),
    );
    await user.type(
      within(card).getByLabelText(messages.billing.newBill.fields.clinicPercent),
      "20",
    );
    await user.click(
      within(card).getByRole("radio", {
        name: messages.billing.paymentMethods.cash,
      }),
    );

    await user.click(
      within(card).getByRole("button", {
        name: messages.billing.newBill.buttons.saveBill,
      }),
    );
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: messages.billing.newBill.confirmDialog.confirmButton,
      }),
    );

    // 503 locks form; Discard requires confirmation
    await within(card).findByTestId("new-bill-locked-banner");
    await user.click(
      within(card).getByRole("button", {
        name: messages.billing.newBill.buttons.discardAndStartNew,
      }),
    );
    const discardDialog = await screen.findByRole("dialog");
    expect(discardDialog).toHaveTextContent(
      messages.billing.newBill.discardDialog.message,
    );
    await user.click(
      within(discardDialog).getByRole("button", {
        name: messages.billing.newBill.discardDialog.keepButton,
      }),
    );

    // Retry returns 409 IDEMPOTENCY_KEY_REUSED -> offers only "Start a new bill"
    await user.click(
      within(card).getByRole("button", {
        name: messages.billing.newBill.buttons.retry,
      }),
    );
    const banner = await within(card).findByTestId("new-bill-locked-banner");
    expect(banner).toHaveTextContent(messages.errors.IDEMPOTENCY_KEY_REUSED);
    expect(
      within(banner).queryByRole("button", {
        name: messages.billing.newBill.buttons.retry,
      }),
    ).not.toBeInTheDocument();

    await user.click(
      within(banner).getByRole("button", {
        name: messages.billing.newBill.buttons.startNewBill,
      }),
    );
    expect(
      within(card).queryByTestId("new-bill-locked-banner"),
    ).not.toBeInTheDocument();
  });

  it("handles RESERVATION_ALREADY_BILLED -> confirmDuplicate with same key, RESERVATION_CANCELLED, DOCTOR_INACTIVE, DOCTOR_NOT_FOUND, and VALIDATION_ERROR field mapping", async () => {
    const user = userEvent.setup();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const rec = makeUser({
      id: 2,
      role: "receptionist",
      defaultBranchId: 1,
      branches: [b1],
    });
    const d1 = makeDoctor({ id: 1, name: "Dr. One" });
    const d2 = makeDoctor({ id: 2, name: "Dr. Two" });
    const res1 = makeReservation({
      id: 12,
      reference: "BR1-2026-0012",
      doctorId: 1,
      time: "10:00",
    });

    const payloads: CreateTransactionPayload[] = [];
    let nextPostMode:
      | "duplicate_then_ok"
      | "cancelled"
      | "doctor_inactive"
      | "doctor_not_found"
      | "doctor_mismatch" = "duplicate_then_ok";
    let dupStep = 0;
    let bookingCancelledOnServer = false;
    let reservationReloads = 0;
    let doctorReloads = 0;

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: rec });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url === "/api/billing/limits") {
        return jsonResponse(200, { limits: { maxTransactionAmountEgp: 100_000 } });
      }
      if (call.url.startsWith("/api/doctors")) {
        doctorReloads += 1;
        return jsonResponse(200, { doctors: [d1, d2] });
      }
      if (call.url.startsWith("/api/reservations")) {
        reservationReloads += 1;
        return jsonResponse(200, {
          reservations: bookingCancelledOnServer ? [] : [res1],
        });
      }
      if (call.url === "/api/transactions" && call.method === "POST") {
        const body = JSON.parse(call.bodyText ?? "{}") as CreateTransactionPayload;
        payloads.push(body);
        if (nextPostMode === "duplicate_then_ok") {
          dupStep += 1;
          if (!body.confirmDuplicate) {
            return jsonResponse(409, {
              error: {
                code: "RESERVATION_ALREADY_BILLED",
                message: "Duplicate",
                details: { existingTransactionCount: 2 },
              },
            });
          }
          return jsonResponse(201, {
            transaction: makeCreatedTransaction({ reservationId: 12 }),
          });
        }
        if (nextPostMode === "cancelled") {
          bookingCancelledOnServer = true;
          return jsonResponse(409, {
            error: { code: "RESERVATION_CANCELLED", message: "Cancelled" },
          });
        }
        if (nextPostMode === "doctor_inactive") {
          return jsonResponse(409, {
            error: { code: "DOCTOR_INACTIVE", message: "Inactive" },
          });
        }
        if (nextPostMode === "doctor_not_found") {
          return jsonResponse(404, {
            error: { code: "DOCTOR_NOT_FOUND", message: "Missing" },
          });
        }
        return jsonResponse(400, {
          error: {
            code: "VALIDATION_ERROR",
            message: "Request validation failed",
            details: {
              fieldErrors: {
                doctorId: ["Selected doctor does not match the reservation"],
              },
            },
          },
        });
      }
      if (call.url.startsWith("/api/transactions") && call.method === "GET") {
        return jsonResponse(200, makeListResponse());
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    render(
      <MemoryRouter initialEntries={["/billing"]}>
        <AppShell />
      </MemoryRouter>,
    );

    const card = await waitForNewBillReady();
    const fillAndOpenSave = async (withBooking: boolean) => {
      await user.selectOptions(
        within(card).getByLabelText(messages.billing.newBill.fields.doctor),
        "1",
      );
      if (withBooking) {
        await user.click(
          await within(card).findByRole("radio", { name: "10:00 BR1-2026-0012" }),
        );
      }
      const amt = within(card).getByLabelText(
        messages.billing.newBill.fields.amount,
      ) as HTMLInputElement;
      if (amt.value === "") {
        await user.type(amt, "500");
        await user.click(
          within(card).getByRole("radio", {
            name: messages.billing.patientSources.clinic,
          }),
        );
        await user.type(
          within(card).getByLabelText(
            messages.billing.newBill.fields.clinicPercent,
          ),
          "25",
        );
        await user.click(
          within(card).getByRole("radio", {
            name: messages.billing.paymentMethods.cash,
          }),
        );
      }
      await user.click(
        within(card).getByRole("button", {
          name: messages.billing.newBill.buttons.saveBill,
        }),
      );
      await user.click(
        within(await screen.findByRole("dialog")).getByRole("button", {
          name: messages.billing.newBill.confirmDialog.confirmButton,
        }),
      );
    };

    // 1. RESERVATION_ALREADY_BILLED -> Cancel keeps draft -> Retry opens duplicate dialog -> confirmDuplicate: true with same key
    await fillAndOpenSave(true);
    const dupDialog = await screen.findByRole("dialog");
    expect(dupDialog).toHaveTextContent(
      "This visit already has 2 active bills. Add another?",
    );
    await user.click(
      within(dupDialog).getAllByRole("button", {
        name: messages.billing.newBill.duplicateDialog.cancelButton,
      }).at(-1)!,
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(
      (
        within(card).getByLabelText(
          messages.billing.newBill.fields.amount,
        ) as HTMLInputElement
      ).value,
    ).toBe("500");

    await user.click(
      within(card).getByRole("button", {
        name: messages.billing.newBill.buttons.saveBill,
      }),
    );
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: messages.billing.newBill.confirmDialog.confirmButton,
      }),
    );
    const dupDialog2 = await screen.findByRole("dialog");
    await user.click(
      within(dupDialog2).getByRole("button", {
        name: messages.billing.newBill.duplicateDialog.confirmButton,
      }),
    );
    await within(card).findByTestId("new-bill-success-banner");
    expect(payloads[0]!.confirmDuplicate).toBeUndefined();
    expect(payloads[1]!.confirmDuplicate).toBeUndefined();
    expect(payloads[2]!.confirmDuplicate).toBe(true);
    expect(payloads[1]!.idempotencyKey).toBe(payloads[0]!.idempotencyKey);
    expect(payloads[2]!.idempotencyKey).toBe(payloads[0]!.idempotencyKey);

    // 2. RESERVATION_CANCELLED refreshes booking list, clears selection, keeps other fields
    nextPostMode = "cancelled";
    const resCountBefore = reservationReloads;
    await fillAndOpenSave(true);
    expect(
      await within(card).findByText(messages.errors.RESERVATION_CANCELLED),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(reservationReloads).toBeGreaterThan(resCountBefore);
    });
    expect(
      (
        within(card).getByRole("radio", {
          name: messages.billing.newBill.fields.walkInOption,
        }) as HTMLInputElement
      ).checked,
    ).toBe(true);
    expect(
      (
        within(card).getByLabelText(
          messages.billing.newBill.fields.amount,
        ) as HTMLInputElement
      ).value,
    ).toBe("500");

    // 3. DOCTOR_INACTIVE reloads doctors & clears doctor selection while keeping amount
    nextPostMode = "doctor_inactive";
    const docsBeforeInactive = doctorReloads;
    await fillAndOpenSave(false);
    expect(
      await within(card).findByText(
        messages.billing.newBill.validation.doctorInactiveBilling,
      ),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(doctorReloads).toBeGreaterThan(docsBeforeInactive);
    });
    expect(
      (
        within(card).getByLabelText(
          messages.billing.newBill.fields.doctor,
        ) as HTMLSelectElement
      ).value,
    ).toBe("");
    expect(
      (
        within(card).getByLabelText(
          messages.billing.newBill.fields.amount,
        ) as HTMLInputElement
      ).value,
    ).toBe("500");

    // 4. DOCTOR_NOT_FOUND reloads doctors & clears doctor selection
    nextPostMode = "doctor_not_found";
    const docsBeforeMissing = doctorReloads;
    await fillAndOpenSave(false);
    expect(
      await within(card).findByText(messages.errors.DOCTOR_NOT_FOUND),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(doctorReloads).toBeGreaterThan(docsBeforeMissing);
    });

    // 5. VALIDATION_ERROR maps doctorId mismatch to doctor field & focuses it
    nextPostMode = "doctor_mismatch";
    await fillAndOpenSave(false);
    expect(
      await within(card).findByText(
        messages.billing.newBill.validation.doctorMismatch,
      ),
    ).toBeInTheDocument();
    expect(document.activeElement).toBe(
      within(card).getByLabelText(messages.billing.newBill.fields.doctor),
    );
  });

  it("preserves draft & key across Reception <-> Billing navigation, confirms Clear form, and clears on branch change, logout, 401, and Cairo date change while keeping browser storage empty", async () => {
    const user = userEvent.setup();
    const today = getCairoTodayDate();
    const tomorrow = addDaysToIsoDate(today, 1);
    const b1 = makeBranch(1, "BR1", "Downtown");
    const b2 = makeBranch(2, "BR2", "Westbay");
    const manager = makeUser({
      id: 1,
      role: "manager",
      defaultBranchId: 1,
      branches: [b1, b2],
    });
    let serverToday = today;
    let return401OnList = false;
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: manager });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1, b2], defaultBranchId: 1 });
      }
      if (call.url === "/api/billing/limits") {
        return jsonResponse(200, { limits: { maxTransactionAmountEgp: 100_000 } });
      }
      if (call.url.startsWith("/api/doctors")) {
        return jsonResponse(200, { doctors: [makeDoctor()] });
      }
      if (call.url.startsWith("/api/reservations")) {
        return jsonResponse(200, { reservations: [] });
      }
      if (call.url.startsWith("/api/transactions")) {
        if (return401OnList) {
          return jsonResponse(401, {
            error: { code: "UNAUTHENTICATED", message: "Expired" },
          });
        }
        return jsonResponse(
          200,
          makeListResponse({
            dateWindow: { earliestDate: null, latestDate: serverToday },
          }),
        );
      }
      if (call.url === "/api/auth/logout") {
        return jsonResponse(200, { ok: true });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    render(
      <MemoryRouter initialEntries={["/billing"]}>
        <AppShell />
      </MemoryRouter>,
    );

    const card = await waitForNewBillReady();
    await user.type(
      within(card).getByLabelText(messages.billing.newBill.fields.amount),
      "750",
    );

    // Navigate to Reception and back -> draft survives
    await user.click(
      screen.getByRole("link", { name: messages.shell.receptionNavLink }),
    );
    await screen.findByRole("heading", { name: messages.reception.pageTitle });
    await user.click(
      screen.getByRole("link", { name: messages.shell.billingNavLink }),
    );
    const cardAfterNav = await waitFor(() => getNewBillSection());
    expect(
      (
        within(cardAfterNav).getByLabelText(
          messages.billing.newBill.fields.amount,
        ) as HTMLInputElement
      ).value,
    ).toBe("750");

    // Clear form asks for confirmation when dirty
    await user.click(
      within(cardAfterNav).getByRole("button", {
        name: messages.billing.newBill.buttons.clearForm,
      }),
    );
    const clearDialog = await screen.findByRole("dialog");
    await user.click(
      within(clearDialog).getByRole("button", {
        name: messages.billing.newBill.clearDialog.confirmButton,
      }),
    );
    expect(
      (
        within(cardAfterNav).getByLabelText(
          messages.billing.newBill.fields.amount,
        ) as HTMLInputElement
      ).value,
    ).toBe("");

    // Cairo date change clears unlocked draft with a short notice
    await user.type(
      within(cardAfterNav).getByLabelText(
        messages.billing.newBill.fields.amount,
      ),
      "650",
    );
    serverToday = tomorrow;
    await user.click(
      screen.getByRole("button", { name: messages.billing.buttons.refresh }),
    );
    expect(
      await within(cardAfterNav).findByText(
        messages.billing.newBill.dateChangedNotice,
      ),
    ).toBeInTheDocument();
    expect(
      (
        within(cardAfterNav).getByLabelText(
          messages.billing.newBill.fields.amount,
        ) as HTMLInputElement
      ).value,
    ).toBe("");

    // Branch switch clears draft
    await user.type(
      within(cardAfterNav).getByLabelText(
        messages.billing.newBill.fields.amount,
      ),
      "888",
    );
    await user.selectOptions(
      screen.getByLabelText(messages.branchSelector.label),
      "2",
    );
    await waitFor(() => {
      expect(
        (
          within(getNewBillSection()).getByLabelText(
            messages.billing.newBill.fields.amount,
          ) as HTMLInputElement
        ).value,
      ).toBe("");
    });

    // Nothing stored in browser storage
    expect(setItemSpy).not.toHaveBeenCalled();
    if (window.localStorage) {
      expect(window.localStorage.length).toBe(0);
    }
    if (window.sessionStorage) {
      expect(window.sessionStorage.length).toBe(0);
    }

    // 401 clears workspace & redirects to login
    return401OnList = true;
    await user.click(
      screen.getByRole("button", { name: messages.billing.buttons.refresh }),
    );
    expect(
      await screen.findByRole("heading", { name: messages.login.title }),
    ).toBeInTheDocument();
  });

  it("ignores late list responses from previous view, treats 408 as ambiguous, keeps locked draft across Cairo date rollover, and clears draft on logout", async () => {
    const user = userEvent.setup();
    const today = getCairoTodayDate();
    const tomorrow = addDaysToIsoDate(today, 1);
    const b1 = makeBranch(1, "BR1", "Downtown");
    const manager = makeUser({
      id: 1,
      role: "manager",
      defaultBranchId: 1,
      branches: [b1],
    });
    const d1 = makeDoctor({ id: 1, name: "Dr. One" });

    let serverToday = today;
    let staleYesterdayDeferred = createDeferred<Response>();
    let holdYesterday = false;
    let postMode: "ok" | "408" = "ok";

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: manager });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url === "/api/billing/limits") {
        return jsonResponse(200, { limits: { maxTransactionAmountEgp: 100_000 } });
      }
      if (call.url.startsWith("/api/doctors")) {
        return jsonResponse(200, { doctors: [d1] });
      }
      if (call.url.startsWith("/api/reservations")) {
        return jsonResponse(200, { reservations: [] });
      }
      if (call.url === "/api/transactions" && call.method === "POST") {
        if (postMode === "408") {
          return jsonResponse(408, {
            error: { code: "UNKNOWN_ERROR", message: "Request Timeout" },
          });
        }
        return jsonResponse(201, {
          transaction: makeCreatedTransaction({
            id: 901,
            reference: "BR1-INV-2026-0901",
            amount: 300,
            clinicAmount: 90,
            platformAmount: 0,
            doctorAmount: 210,
            businessDate: serverToday,
          }),
        });
      }
      if (call.url.startsWith("/api/transactions") && call.method === "GET") {
        if (holdYesterday && call.url.includes("date=")) {
          return await staleYesterdayDeferred.promise;
        }
        return jsonResponse(
          200,
          makeListResponse({
            transactions: [
              toListItem(
                makeCreatedTransaction({
                  id: 901,
                  reference: "BR1-INV-2026-0901",
                  amount: 300,
                  clinicAmount: 90,
                  platformAmount: 0,
                  doctorAmount: 210,
                  businessDate: serverToday,
                }),
              ),
            ],
            dateWindow: { earliestDate: null, latestDate: serverToday },
          }),
        );
      }
      if (call.url === "/api/auth/logout") {
        return jsonResponse(200, { ok: true });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    render(
      <MemoryRouter initialEntries={["/billing"]}>
        <AppShell />
      </MemoryRouter>,
    );

    const card = await waitForNewBillReady();

    // Start a slow previous-day list request that will resolve AFTER save completes
    holdYesterday = true;
    await user.click(
      screen.getByRole("button", { name: messages.billing.buttons.previousDay }),
    );
    holdYesterday = false;

    const fillAndConfirm = async () => {
      await user.selectOptions(
        within(card).getByLabelText(messages.billing.newBill.fields.doctor),
        "1",
      );
      await user.type(
        within(card).getByLabelText(messages.billing.newBill.fields.amount),
        "300",
      );
      await user.click(
        within(card).getByRole("radio", {
          name: messages.billing.patientSources.clinic,
        }),
      );
      await user.type(
        within(card).getByLabelText(messages.billing.newBill.fields.clinicPercent),
        "30",
      );
      await user.click(
        within(card).getByRole("radio", {
          name: messages.billing.paymentMethods.cash,
        }),
      );
      await user.click(
        within(card).getByRole("button", {
          name: messages.billing.newBill.buttons.saveBill,
        }),
      );
      await user.click(
        within(await screen.findByRole("dialog")).getByRole("button", {
          name: messages.billing.newBill.confirmDialog.confirmButton,
        }),
      );
    };

    await fillAndConfirm();
    await within(card).findByTestId("new-bill-success-banner");
    const billsRegion = screen.getByRole("region", {
      name: messages.billing.list.heading,
    });
    expect(
      await within(billsRegion).findByText("BR1-INV-2026-0901"),
    ).toBeInTheDocument();

    // Now resolve the stale previous-day response with an old bill -> MUST be ignored!
    await act(async () => {
      staleYesterdayDeferred.resolve(
        jsonResponse(
          200,
          makeListResponse({
            transactions: [
              toListItem(
                makeCreatedTransaction({
                  id: 1,
                  reference: "BR1-INV-2026-0001",
                }),
              ),
            ],
          }),
        ),
      );
    });
    expect(
      within(billsRegion).queryByText("BR1-INV-2026-0001"),
    ).not.toBeInTheDocument();
    expect(
      within(billsRegion).getByText("BR1-INV-2026-0901"),
    ).toBeInTheDocument();

    // 408 is ambiguous -> locks form; Cairo date rollover keeps locked draft with earlier-day note
    postMode = "408";
    await fillAndConfirm();
    await within(card).findByTestId("new-bill-locked-banner");

    serverToday = tomorrow;
    await user.click(
      screen.getByRole("button", { name: messages.billing.buttons.refresh }),
    );
    expect(
      await within(card).findByText(
        messages.billing.newBill.ambiguous.startedOnEarlierDayNote,
      ),
    ).toBeInTheDocument();
    expect(
      within(card).getByLabelText(messages.billing.newBill.fields.amount),
    ).toBeDisabled();

    // Logout clears workspace and redirects to login
    await user.click(
      screen.getByRole("button", { name: messages.shell.logoutButton }),
    );
    expect(
      await screen.findByRole("heading", { name: messages.login.title }),
    ).toBeInTheDocument();
  });

  it("treats network errors as ambiguous, does not lock on 400, renews key on unlocked IDEMPOTENCY_KEY_REUSED, and clears unlocked draft on window-focus Cairo date rollover", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date("2026-12-06T21:59:50Z")); // 23:59:50+02:00 Cairo
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const today = getCairoTodayDate();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const rec = makeUser({
      id: 2,
      role: "receptionist",
      defaultBranchId: 1,
      branches: [b1],
    });
    const keys: string[] = [];
    let postBehavior: "400" | "key_reused" | "network_error" = "400";

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: rec });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url === "/api/billing/limits") {
        return jsonResponse(200, { limits: { maxTransactionAmountEgp: 100_000 } });
      }
      if (call.url.startsWith("/api/doctors")) {
        return jsonResponse(200, { doctors: [makeDoctor()] });
      }
      if (call.url.startsWith("/api/reservations")) {
        return jsonResponse(200, { reservations: [] });
      }
      if (call.url === "/api/transactions" && call.method === "POST") {
        const body = JSON.parse(call.bodyText ?? "{}") as CreateTransactionPayload;
        keys.push(body.idempotencyKey);
        if (postBehavior === "400") {
          return jsonResponse(400, {
            error: {
              code: "VALIDATION_ERROR",
              message: "Bad amount",
              details: { fieldErrors: { amount: ["amount must be a whole number of EGP"] } },
            },
          });
        }
        if (postBehavior === "key_reused") {
          return jsonResponse(409, {
            error: { code: "IDEMPOTENCY_KEY_REUSED", message: "Key reused" },
          });
        }
        throw new TypeError("Failed to fetch");
      }
      if (call.url.startsWith("/api/transactions") && call.method === "GET") {
        const currentCairo = getCairoTodayDate();
        return jsonResponse(
          200,
          makeListResponse({
            dateWindow: {
              earliestDate: addDaysToIsoDate(currentCairo, -7),
              latestDate: currentCairo,
            },
          }),
        );
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    render(
      <MemoryRouter initialEntries={["/billing"]}>
        <AppShell />
      </MemoryRouter>,
    );

    const card = await waitForNewBillReady();
    const fillAndSubmit = async () => {
      await user.selectOptions(
        within(card).getByLabelText(messages.billing.newBill.fields.doctor),
        "1",
      );
      await user.type(
        within(card).getByLabelText(messages.billing.newBill.fields.amount),
        "250",
      );
      await user.click(
        within(card).getByRole("radio", {
          name: messages.billing.patientSources.clinic,
        }),
      );
      await user.type(
        within(card).getByLabelText(messages.billing.newBill.fields.clinicPercent),
        "20",
      );
      await user.click(
        within(card).getByRole("radio", {
          name: messages.billing.paymentMethods.cash,
        }),
      );
      await user.click(
        within(card).getByRole("button", {
          name: messages.billing.newBill.buttons.saveBill,
        }),
      );
      await user.click(
        within(await screen.findByRole("dialog")).getByRole("button", {
          name: messages.billing.newBill.confirmDialog.confirmButton,
        }),
      );
    };

    // 400 is NOT ambiguous -> form stays unlocked
    await fillAndSubmit();
    expect(
      within(card).queryByTestId("new-bill-locked-banner"),
    ).not.toBeInTheDocument();
    expect(
      within(card).getByLabelText(messages.billing.newBill.fields.amount),
    ).toBeEnabled();

    // Unlocked 409 IDEMPOTENCY_KEY_REUSED shows message, clears form, and creates new key
    postBehavior = "key_reused";
    await user.click(
      within(card).getByRole("button", {
        name: messages.billing.newBill.buttons.saveBill,
      }),
    );
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: messages.billing.newBill.confirmDialog.confirmButton,
      }),
    );
    expect(
      await within(card).findByText(messages.errors.IDEMPOTENCY_KEY_REUSED),
    ).toBeInTheDocument();
    expect(
      (
        within(card).getByLabelText(
          messages.billing.newBill.fields.amount,
        ) as HTMLInputElement
      ).value,
    ).toBe("");

    // Window focus after Cairo midnight clears unlocked draft
    await user.type(
      within(card).getByLabelText(messages.billing.newBill.fields.amount),
      "123",
    );
    vi.setSystemTime(new Date("2026-12-06T22:00:05Z")); // 2026-12-07T00:00:05+02:00 Cairo
    expect(getCairoTodayDate()).not.toBe(today);
    fireEvent.focus(window);
    expect(
      await within(card).findByText(messages.billing.newBill.dateChangedNotice),
    ).toBeInTheDocument();
    expect(
      (
        within(card).getByLabelText(
          messages.billing.newBill.fields.amount,
        ) as HTMLInputElement
      ).value,
    ).toBe("");

    // Network error is ambiguous -> locks form and keeps new key distinct from prior key, and Discard confirmation renews key
    postBehavior = "network_error";
    await fillAndSubmit();
    await within(card).findByTestId("new-bill-locked-banner");
    expect(keys).toHaveLength(3);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[1]);

    await user.click(
      within(card).getByRole("button", {
        name: messages.billing.newBill.buttons.discardAndStartNew,
      }),
    );
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: messages.billing.newBill.discardDialog.confirmButton,
      }),
    );
    expect(
      within(card).queryByTestId("new-bill-locked-banner"),
    ).not.toBeInTheDocument();
    await fillAndSubmit();
    expect(keys).toHaveLength(4);
    expect(keys[3]).not.toBe(keys[2]);
  });

  it("keeps unlocked draft idempotencyKey across navigation, renews key after Clear form, and tests reverse filter clearing + ambiguous past-day filter clearing + Retry 201", async () => {
    const user = userEvent.setup();
    const today = getCairoTodayDate();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const manager = makeUser({
      id: 1,
      role: "manager",
      defaultBranchId: 1,
      branches: [b1],
    });
    const d1 = makeDoctor({ id: 1, name: "Dr. One" });
    const keys: string[] = [];
    let postMode: "400_then_ok" | "500_then_201" = "400_then_ok";
    let preNavStep = 0;
    let retryStep = 0;

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: manager });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url === "/api/billing/limits") {
        return jsonResponse(200, { limits: { maxTransactionAmountEgp: 100_000 } });
      }
      if (call.url.startsWith("/api/doctors")) {
        return jsonResponse(200, { doctors: [d1] });
      }
      if (call.url.startsWith("/api/reservations")) {
        return jsonResponse(200, { reservations: [] });
      }
      if (call.url === "/api/transactions" && call.method === "POST") {
        const body = JSON.parse(call.bodyText ?? "{}") as CreateTransactionPayload;
        keys.push(body.idempotencyKey);
        if (postMode === "400_then_ok") {
          preNavStep += 1;
          if (preNavStep === 1) {
            return jsonResponse(400, {
              error: {
                code: "VALIDATION_ERROR",
                message: "Bad amount",
                details: { fieldErrors: { amount: ["amount must be a whole number of EGP"] } },
              },
            });
          }
          return jsonResponse(201, {
            transaction: makeCreatedTransaction({
              id: 801,
              reference: "BR1-INV-2026-0801",
              doctorId: 1,
              paymentMethod: "cash",
              businessDate: today,
            }),
          });
        }
        retryStep += 1;
        if (retryStep === 1) {
          return jsonResponse(500, {
            error: { code: "INTERNAL_ERROR", message: "boom" },
          });
        }
        return jsonResponse(201, {
          transaction: makeCreatedTransaction({
            id: 802,
            reference: "BR1-INV-2026-0802",
            doctorId: 1,
            paymentMethod: "cash",
            businessDate: today,
          }),
        });
      }
      if (call.url.startsWith("/api/transactions") && call.method === "GET") {
        return jsonResponse(
          200,
          makeListResponse({
            dateWindow: { earliestDate: null, latestDate: today },
          }),
        );
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    render(
      <MemoryRouter initialEntries={["/billing"]}>
        <AppShell />
      </MemoryRouter>,
    );

    let card = await waitForNewBillReady();
    // Apply reverse filters: matching doctorId=1 (KEPT), mismatching paymentMethod=card (CLEARED), includeVoided=true (KEPT)
    await user.selectOptions(
      screen.getByLabelText(messages.billing.filters.doctorLabel),
      "1",
    );
    await user.selectOptions(
      screen.getByLabelText(messages.billing.filters.paymentMethodLabel),
      "card",
    );
    await user.click(
      screen.getByLabelText(messages.billing.filters.showVoidedLabel),
    );

    const fillDraft = async (targetCard: HTMLElement) => {
      await user.selectOptions(
        within(targetCard).getByLabelText(messages.billing.newBill.fields.doctor),
        "1",
      );
      await user.type(
        within(targetCard).getByLabelText(messages.billing.newBill.fields.amount),
        "350",
      );
      await user.click(
        within(targetCard).getByRole("radio", {
          name: messages.billing.patientSources.clinic,
        }),
      );
      await user.type(
        within(targetCard).getByLabelText(
          messages.billing.newBill.fields.clinicPercent,
        ),
        "20",
      );
      await user.click(
        within(targetCard).getByRole("radio", {
          name: messages.billing.paymentMethods.cash,
        }),
      );
    };

    await fillDraft(card);

    // Trigger a known 400 error before navigation to capture the initial idempotencyKey
    await user.click(
      within(card).getByRole("button", {
        name: messages.billing.newBill.buttons.saveBill,
      }),
    );
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: messages.billing.newBill.confirmDialog.confirmButton,
      }),
    );
    expect(keys).toHaveLength(1);

    // Navigate to Reception and back -> unlocked draft keeps the exact same idempotencyKey
    await user.click(
      screen.getByRole("link", { name: messages.shell.receptionNavLink }),
    );
    await screen.findByRole("heading", { name: messages.reception.pageTitle });
    await user.click(
      screen.getByRole("link", { name: messages.shell.billingNavLink }),
    );
    card = await waitForNewBillReady();

    // Success keeps the same key across navigation, clears paymentMethod="card", and preserves matching doctorId="1" and includeVoided=true
    await user.click(
      within(card).getByRole("button", {
        name: messages.billing.newBill.buttons.saveBill,
      }),
    );
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: messages.billing.newBill.confirmDialog.confirmButton,
      }),
    );
    await within(card).findByTestId("new-bill-success-banner");
    expect(
      (screen.getByLabelText(messages.billing.filters.doctorLabel) as HTMLSelectElement).value,
    ).toBe("1");
    expect(
      (screen.getByLabelText(messages.billing.filters.paymentMethodLabel) as HTMLSelectElement).value,
    ).toBe("");
    expect(
      (screen.getByLabelText(messages.billing.filters.showVoidedLabel) as HTMLInputElement).checked,
    ).toBe(true);

    // Switch to past day + mismatching paymentMethod=card, fill form, Clear form -> renews key, then fill & trigger 500 ambiguous failure -> switches to today, clears card, keeps doctorId=1, Retry 201 succeeds with same key
    await user.click(
      screen.getByRole("button", { name: messages.billing.buttons.previousDay }),
    );
    await user.selectOptions(
      screen.getByLabelText(messages.billing.filters.paymentMethodLabel),
      "card",
    );

    await fillDraft(card);
    await user.click(
      within(card).getByRole("button", {
        name: messages.billing.newBill.buttons.clearForm,
      }),
    );
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: messages.billing.newBill.clearDialog.confirmButton,
      }),
    );

    postMode = "500_then_201";
    await fillDraft(card);
    await user.click(
      within(card).getByRole("button", {
        name: messages.billing.newBill.buttons.saveBill,
      }),
    );
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: messages.billing.newBill.confirmDialog.confirmButton,
      }),
    );

    await within(card).findByTestId("new-bill-locked-banner");
    expect(
      (screen.getByLabelText(messages.billing.filters.dateLabel) as HTMLInputElement).value,
    ).toBe(today);
    expect(
      (screen.getByLabelText(messages.billing.filters.doctorLabel) as HTMLSelectElement).value,
    ).toBe("1");
    expect(
      (screen.getByLabelText(messages.billing.filters.paymentMethodLabel) as HTMLSelectElement).value,
    ).toBe("");

    await user.click(
      within(card).getByRole("button", {
        name: messages.billing.newBill.buttons.retry,
      }),
    );
    await within(card).findByTestId("new-bill-success-banner");
    expect(keys).toHaveLength(4);
    expect(keys[1]).toBe(keys[0]); // Unlocked draft kept same key across Reception <-> Billing navigation
    expect(keys[2]).not.toBe(keys[1]); // Success + Clear form renewed key
    expect(keys[3]).toBe(keys[2]); // Retry 201 kept same key
  });
});

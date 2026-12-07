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
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import {
  CREATE_PAYOUT_TIMEOUT_MS,
  REVERSE_PAYOUT_TIMEOUT_MS,
} from "../api/payouts";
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

function makeTransactionsSummary(cashTotal = 1200): TransactionsSummary {
  return {
    billCount: 1,
    totalAmount: cashTotal,
    clinicAmount: 200,
    platformAmount: 0,
    doctorAmount: cashTotal - 200,
    voidedCount: 0,
    voidedAmount: 0,
    byPaymentMethod: {
      cash: {
        billCount: 1,
        totalAmount: cashTotal,
        clinicAmount: 200,
        platformAmount: 0,
        doctorAmount: cashTotal - 200,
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
    appliedFilters: { doctorId: null, paymentMethod: null },
  };
}

function makeTransactionsResponse(cashTotal = 1200): ListTransactionsResponse {
  const today = getCairoTodayDate();
  return {
    transactions: [],
    nextBeforeId: null,
    summary: makeTransactionsSummary(cashTotal),
    dateWindow: {
      earliestDate: addDaysToIsoDate(today, -7),
      latestDate: today,
    },
  };
}

function renderPayoutsApp() {
  return render(
    <MemoryRouter initialEntries={["/payouts"]}>
      <AppShell />
    </MemoryRouter>,
  );
}

function getLiveStatusText(): string {
  const statuses = screen.getAllByRole("status");
  const srOnly = statuses.find((el) => el.classList.contains("sr-only"));
  return srOnly?.textContent ?? "";
}

describe("Doctor payouts recording and reversing (Step 4.6b)", () => {
  it("uses named 30-second timeout constants for payout creation and reversal", () => {
    expect(CREATE_PAYOUT_TIMEOUT_MS).toBe(30_000);
    expect(REVERSE_PAYOUT_TIMEOUT_MS).toBe(30_000);
  });

  it("renders Actions column with Pay button states, visible disabled reasons via aria-describedby, accessible names, and narrow-screen card labels", async () => {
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
      if (call.url === "/api/billing/limits") {
        return jsonResponse(200, { limits: { maxTransactionAmountEgp: 5000 } });
      }
      if (call.url.startsWith("/api/payouts")) {
        return jsonResponse(
          200,
          makePayoutsResponse({
            balances: [
              makeBalance({
                doctorId: 1,
                doctorName: "Dr. Mona",
                outstandingAmount: 600,
              }),
              makeBalance({
                doctorId: 2,
                doctorName: "Dr. Karim",
                owedAmount: 400,
                paidAmount: 400,
                outstandingAmount: 0,
              }),
              makeBalance({
                doctorId: 3,
                doctorName: "Dr. Omar",
                owedAmount: 200,
                paidAmount: 500,
                outstandingAmount: -300,
              }),
            ],
            payouts: [],
          }),
        );
      }
      if (call.url.startsWith("/api/transactions")) {
        return jsonResponse(200, makeTransactionsResponse());
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderPayoutsApp();

    const balancesSection = (
      await screen.findByRole("heading", {
        name: messages.payouts.balances.heading,
      })
    ).closest("section")!;

    const table = within(balancesSection).getByRole("table");
    const headers = Array.from(table.querySelectorAll("thead th[scope='col']"));
    expect(headers.map((h) => h.textContent)).toContain(
      messages.payouts.balances.columns.actions,
    );

    // Narrow-screen mobile card label is present inside each row's action cell
    const rows = Array.from(table.querySelectorAll("tbody tr"));
    expect(rows).toHaveLength(3);
    expect(rows[0]!.textContent).toContain(
      messages.payouts.balances.columns.actions,
    );

    const payMona = screen.getByRole("button", {
      name: messages.payouts.balances.payButtonAriaLabel("Dr. Mona", today),
    });
    expect(payMona).toBeEnabled();
    expect(payMona).not.toHaveAttribute("aria-describedby");

    const payKarim = screen.getByRole("button", {
      name: messages.payouts.balances.payButtonAriaLabel("Dr. Karim", today),
    });
    expect(payKarim).toBeDisabled();
    expect(payKarim).toHaveAccessibleDescription("Nothing to pay");

    const payOmar = screen.getByRole("button", {
      name: messages.payouts.balances.payButtonAriaLabel("Dr. Omar", today),
    });
    expect(payOmar).toBeDisabled();
    expect(payOmar).toHaveAccessibleDescription("Overpaid");
  });

  it("enforces amount validation (prefill, over-limit prefill, Arabic digits, decimals, signs, zero, over-balance), method selection, confirmation step, Escape/Back, and cancel focus return", async () => {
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
      if (call.url === "/api/billing/limits") {
        return jsonResponse(200, { limits: { maxTransactionAmountEgp: 1000 } });
      }
      if (call.url.startsWith("/api/payouts")) {
        return jsonResponse(
          200,
          makePayoutsResponse({
            balances: [
              makeBalance({
                doctorId: 1,
                doctorName: "د. سارة Ahmed",
                owedAmount: 1500,
                paidAmount: 0,
                outstandingAmount: 1500,
              }),
            ],
            payouts: [],
          }),
        );
      }
      if (call.url.startsWith("/api/transactions")) {
        return jsonResponse(200, makeTransactionsResponse());
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderPayoutsApp();

    const payButton = await screen.findByRole("button", {
      name: messages.payouts.balances.payButtonAriaLabel("د. سارة Ahmed", today),
    });
    await user.click(payButton);

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("د. سارة Ahmed")).toHaveAttribute(
      "dir",
      "auto",
    );
    expect(within(dialog).getByText("1,500 EGP")).toBeInTheDocument();

    // Prefills full outstanding even when above limit (1500 > 1000), showing limit error and disabling Pay
    const amountInput = within(dialog).getByLabelText(
      messages.payouts.payDialog.amountLabel,
    ) as HTMLInputElement;
    expect(amountInput).toHaveValue("1500");
    expect(amountInput).toHaveFocus();
    expect(dialog).toHaveTextContent(
      "At most 1,000 EGP can be recorded in one payout. Enter a smaller amount.",
    );

    const cashRadio = within(dialog).getByRole("radio", { name: "Cash" });
    const bankRadio = within(dialog).getByRole("radio", {
      name: "Bank transfer",
    });
    expect(cashRadio).not.toBeChecked();
    expect(bankRadio).not.toBeChecked();

    const nextPayBtn = within(dialog).getByRole("button", {
      name: messages.payouts.payDialog.payButton,
    });
    expect(nextPayBtn).toBeDisabled();
    expect(nextPayBtn).toHaveAccessibleDescription(
      /Enter an amount.*Choose a method/,
    );

    // Rejects decimals, signs, zero, and above-outstanding
    await user.clear(amountInput);
    await user.type(amountInput, "100.5");
    expect(dialog).toHaveTextContent(
      messages.payouts.payDialog.validation.amountDecimalsRejected,
    );
    expect(nextPayBtn).toBeDisabled();

    await user.clear(amountInput);
    await user.type(amountInput, "-50");
    expect(dialog).toHaveTextContent(
      messages.payouts.payDialog.validation.amountInvalidFormat,
    );

    await user.clear(amountInput);
    await user.type(amountInput, "0");
    expect(dialog).toHaveTextContent(
      messages.payouts.payDialog.validation.amountMustBePositive,
    );

    // Accepts Arabic digits within limit and balance
    await user.clear(amountInput);
    await user.type(amountInput, "٥٠٠");
    expect(nextPayBtn).toBeDisabled();
    expect(nextPayBtn).toHaveAccessibleDescription(/Choose a method/);

    await user.click(bankRadio);
    expect(nextPayBtn).toBeEnabled();

    // Move to confirmation step
    await user.click(nextPayBtn);
    const confirmDetails = within(dialog).getByTestId("pay-confirm-details");
    expect(confirmDetails).toHaveTextContent("د. سارة Ahmed");
    expect(confirmDetails).toHaveTextContent(today);
    expect(confirmDetails).toHaveTextContent("500 EGP");
    expect(confirmDetails).toHaveTextContent("Bank transfer");

    const backButton = within(dialog).getByRole("button", {
      name: messages.payouts.payDialog.backButton,
    });
    expect(backButton).toHaveFocus();

    // Escape returns from confirm step to form step preserving typed input
    await user.keyboard("{Escape}");
    const amountAfterEscape = within(dialog).getByLabelText(
      messages.payouts.payDialog.amountLabel,
    );
    expect(amountAfterEscape).toHaveValue("٥٠٠");
    expect(
      within(dialog).getByRole("radio", { name: "Bank transfer" }),
    ).toBeChecked();

    // Forward and Back button returns to form step
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.payouts.payDialog.payButton,
      }),
    );
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.payouts.payDialog.backButton,
      }),
    );
    expect(
      within(dialog).getByLabelText(messages.payouts.payDialog.amountLabel),
    ).toHaveValue("٥٠٠");

    // Cancel closes dialog and returns focus to Pay button
    await user.click(
      within(dialog).getByText(messages.payouts.payDialog.cancelButton),
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(payButton).toHaveFocus();
  });

  it("prevents double-submit, blocks Escape/backdrop/X during request, generates/renews idempotency keys, reloads both requests on 201 and 200, announces safely, and restores focus cleanly", async () => {
    const user = userEvent.setup();
    const today = getCairoTodayDate();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const recUser = makeUser({
      id: 2,
      role: "receptionist",
      defaultBranchId: 1,
      branches: [b1],
    });

    let currentBalances: DoctorPayoutBalance[] = [
      makeBalance({
        doctorId: 1,
        doctorName: "Dr. Ahmed Hassan",
        owedAmount: 1000,
        paidAmount: 0,
        outstandingAmount: 1000,
      }),
      makeBalance({
        doctorId: 2,
        doctorName: "Dr. Salma",
        owedAmount: 500,
        paidAmount: 0,
        outstandingAmount: 500,
      }),
    ];
    let currentPayouts: ReceptionistPayoutListItem[] = [];
    const postPayloads: Array<Record<string, unknown>> = [];
    let payoutCalls = 0;
    let txCalls = 0;

    let postDeferred = createDeferred<Response>();
    let useDeferredPost = true;
    let postResponseStatus = 201;

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: recUser });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url === "/api/billing/limits") {
        return jsonResponse(200, { limits: { maxTransactionAmountEgp: 10_000 } });
      }
      if (call.url.startsWith("/api/payouts?") && call.method === "GET") {
        payoutCalls += 1;
        return jsonResponse(
          200,
          makePayoutsResponse({
            balances: currentBalances,
            payouts: currentPayouts,
          }),
        );
      }
      if (call.url === "/api/payouts" && call.method === "POST") {
        postPayloads.push(JSON.parse(call.bodyText!) as Record<string, unknown>);
        if (useDeferredPost) {
          return postDeferred.promise;
        }
        return jsonResponse(postResponseStatus, {
          payout: {
            id: 102,
            reference: "BR1-PAY-2026-0002",
            doctorId: 2,
            forDate: today,
            amount: 500,
            method: "bank_transfer",
            createdAt: `${today}T12:05:00+02:00`,
          },
        });
      }
      if (call.url.startsWith("/api/transactions")) {
        txCalls += 1;
        return jsonResponse(200, makeTransactionsResponse());
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderPayoutsApp();

    // 1. Partial payment for Doctor 1 (400 out of 1000) -> 201 -> focus returns to Doctor 1's Pay button
    const payDoc1 = await screen.findByRole("button", {
      name: messages.payouts.balances.payButtonAriaLabel("Dr. Ahmed Hassan", today),
    });
    await user.click(payDoc1);
    const dialog1 = await screen.findByRole("dialog");
    const amount1 = within(dialog1).getByLabelText(
      messages.payouts.payDialog.amountLabel,
    );
    await user.clear(amount1);
    await user.type(amount1, "400");
    await user.click(within(dialog1).getByRole("radio", { name: "Cash" }));
    await user.click(
      within(dialog1).getByRole("button", {
        name: messages.payouts.payDialog.payButton,
      }),
    );

    const confirmBtn = within(dialog1).getByRole("button", {
      name: messages.payouts.payDialog.confirmButton,
    });
    await user.click(confirmBtn);
    await user.click(confirmBtn);
    expect(postPayloads).toHaveLength(1);

    // Escape, backdrop, and X do nothing while request is running
    await user.keyboard("{Escape}");
    fireEvent.mouseDown(screen.getByTestId("modal-backdrop"));
    fireEvent.click(
      within(dialog1).getByRole("button", { name: messages.app.cancel }),
    );
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    const payoutsBeforeResolve = payoutCalls;
    const txBeforeResolve = txCalls;

    currentBalances = [
      makeBalance({
        doctorId: 1,
        doctorName: "Dr. Ahmed Hassan",
        owedAmount: 1000,
        paidAmount: 400,
        outstandingAmount: 600,
      }),
      makeBalance({
        doctorId: 2,
        doctorName: "Dr. Salma",
        owedAmount: 500,
        paidAmount: 0,
        outstandingAmount: 500,
      }),
    ];
    currentPayouts = [
      makeReceptionistPayout({
        id: 101,
        reference: "BR1-PAY-2026-0001",
        doctorId: 1,
        doctorName: "Dr. Ahmed Hassan",
        amount: 400,
        method: "cash",
      }),
    ];

    postDeferred.resolve(
      jsonResponse(201, {
        payout: {
          id: 101,
          reference: "BR1-PAY-2026-0001",
          doctorId: 1,
          forDate: today,
          amount: 400,
          method: "cash",
          createdAt: `${today}T12:00:00+02:00`,
        },
      }),
    );

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    await waitFor(() => {
      expect(payoutCalls).toBeGreaterThan(payoutsBeforeResolve);
      expect(txCalls).toBeGreaterThan(txBeforeResolve);
    });

    const announcement1 = getLiveStatusText();
    expect(announcement1).toBe("Payout BR1-PAY-2026-0001 recorded.");
    expect(announcement1).not.toContain("400");
    expect(announcement1).not.toContain("Ahmed");

    await waitFor(() => {
      const updatedPayDoc1 = screen.getByRole("button", {
        name: messages.payouts.balances.payButtonAriaLabel("Dr. Ahmed Hassan", today),
      });
      expect(updatedPayDoc1).toHaveFocus();
    });

    // 2. Full payment for Doctor 2 (500 out of 500) returning 200 -> focus moves to Doctor 2's row
    useDeferredPost = false;
    postResponseStatus = 200;
    currentBalances = [
      makeBalance({
        doctorId: 1,
        doctorName: "Dr. Ahmed Hassan",
        owedAmount: 1000,
        paidAmount: 400,
        outstandingAmount: 600,
      }),
      makeBalance({
        doctorId: 2,
        doctorName: "Dr. Salma",
        owedAmount: 500,
        paidAmount: 500,
        outstandingAmount: 0,
      }),
    ];

    await user.click(
      screen.getByRole("button", {
        name: messages.payouts.balances.payButtonAriaLabel("Dr. Salma", today),
      }),
    );
    const dialog2 = await screen.findByRole("dialog");
    await user.click(
      within(dialog2).getByRole("radio", { name: "Bank transfer" }),
    );
    await user.click(
      within(dialog2).getByRole("button", {
        name: messages.payouts.payDialog.payButton,
      }),
    );
    await user.click(
      within(dialog2).getByRole("button", {
        name: messages.payouts.payDialog.confirmButton,
      }),
    );

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(postPayloads).toHaveLength(2);
    expect(postPayloads[1]!.idempotencyKey).not.toBe(
      postPayloads[0]!.idempotencyKey,
    );
    expect(getLiveStatusText()).toBe("Payout BR1-PAY-2026-0002 recorded.");

    await waitFor(() => {
      const doc2Row = document.querySelector<HTMLElement>(
        '[data-doctor-balance-id="2"]',
      )!;
      expect(doc2Row).toHaveFocus();
    });
  });

  it("handles PAYOUT_EXCEEDS_BALANCE (keeps typed amount/method and key, updates balance, focuses Amount, disables Pay; closes if reloaded balance <= 0 or doctor missing)", async () => {
    const user = userEvent.setup();
    const today = getCairoTodayDate();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const recUser = makeUser({
      id: 2,
      role: "receptionist",
      defaultBranchId: 1,
      branches: [b1],
    });

    let reloadedBalances: DoctorPayoutBalance[] = [
      makeBalance({
        doctorId: 1,
        doctorName: "Dr. Ahmed Hassan",
        owedAmount: 1000,
        paidAmount: 0,
        outstandingAmount: 1000,
      }),
    ];
    let scenario: "partial_left" | "zero_left" | "missing_doctor" = "partial_left";
    const keysSeen: string[] = [];

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: recUser });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url === "/api/billing/limits") {
        return jsonResponse(200, { limits: { maxTransactionAmountEgp: 10_000 } });
      }
      if (call.url.startsWith("/api/payouts?") && call.method === "GET") {
        return jsonResponse(
          200,
          makePayoutsResponse({ balances: reloadedBalances, payouts: [] }),
        );
      }
      if (call.url === "/api/payouts" && call.method === "POST") {
        const body = JSON.parse(call.bodyText!) as {
          idempotencyKey: string;
          amount: number;
        };
        keysSeen.push(body.idempotencyKey);
        if (scenario === "partial_left") {
          reloadedBalances = [
            makeBalance({
              doctorId: 1,
              doctorName: "Dr. Ahmed Hassan",
              owedAmount: 1000,
              paidAmount: 600,
              outstandingAmount: 400,
            }),
          ];
          return jsonResponse(409, {
            error: {
              code: "PAYOUT_EXCEEDS_BALANCE",
              message: "Exceeds",
              details: { outstandingAmount: 400 },
            },
          });
        }
        reloadedBalances =
          scenario === "zero_left"
            ? [
                makeBalance({
                  doctorId: 1,
                  doctorName: "Dr. Ahmed Hassan",
                  owedAmount: 1000,
                  paidAmount: 1000,
                  outstandingAmount: 0,
                }),
              ]
            : [];
        return jsonResponse(409, {
          error: {
            code: "PAYOUT_EXCEEDS_BALANCE",
            message: "Exceeds",
            details: { outstandingAmount: 0 },
          },
        });
      }
      if (call.url.startsWith("/api/transactions")) {
        return jsonResponse(200, makeTransactionsResponse());
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderPayoutsApp();

    await user.click(
      await screen.findByRole("button", {
        name: messages.payouts.balances.payButtonAriaLabel(
          "Dr. Ahmed Hassan",
          today,
        ),
      }),
    );

    const dialog = await screen.findByRole("dialog");
    const amountInput = within(dialog).getByLabelText(
      messages.payouts.payDialog.amountLabel,
    );
    await user.clear(amountInput);
    await user.type(amountInput, "700");
    await user.click(within(dialog).getByRole("radio", { name: "Cash" }));
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.payouts.payDialog.payButton,
      }),
    );
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.payouts.payDialog.confirmButton,
      }),
    );

    // Returned to step 1 with new outstanding (400 EGP), typed 700 and Cash kept, Amount focused, Pay disabled
    await waitFor(() => {
      expect(within(dialog).getByTestId("payout-form-error")).toHaveTextContent(
        "That is more than the outstanding balance. At most 400 EGP can be paid for this doctor and date.",
      );
    });
    const amountAfterError = within(dialog).getByLabelText(
      messages.payouts.payDialog.amountLabel,
    ) as HTMLInputElement;
    expect(amountAfterError).toHaveValue("700");
    expect(amountAfterError).toHaveFocus();
    expect(within(dialog).getByRole("radio", { name: "Cash" })).toBeChecked();
    expect(within(dialog).getByTestId("pay-doctor-details")).toHaveTextContent(
      "400 EGP",
    );
    expect(
      within(dialog).getByRole("button", {
        name: messages.payouts.payDialog.payButton,
      }),
    ).toBeDisabled();

    // Edit to 300 and submit again with zero_left -> same key reused -> closes with neutral notice
    scenario = "zero_left";
    await user.clear(amountAfterError);
    await user.type(amountAfterError, "300");
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.payouts.payDialog.payButton,
      }),
    );
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.payouts.payDialog.confirmButton,
      }),
    );

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(keysSeen).toHaveLength(2);
    expect(keysSeen[1]).toBe(keysSeen[0]);
    expect(screen.getByRole("alert")).toHaveTextContent(
      messages.errors.PAYOUT_EXCEEDS_BALANCE_NONE_OUTSTANDING,
    );
    expect(
      screen.getByRole("heading", { name: messages.payouts.balances.heading }),
    ).toHaveFocus();

    // Missing doctor from reloaded balances also closes with neutral notice
    scenario = "missing_doctor";
    reloadedBalances = [
      makeBalance({
        doctorId: 5,
        doctorName: "Dr. Hany",
        outstandingAmount: 500,
      }),
    ];
    await user.click(
      screen.getByRole("button", { name: messages.payouts.buttons.refresh }),
    );
    await user.click(
      await screen.findByRole("button", {
        name: messages.payouts.balances.payButtonAriaLabel("Dr. Hany", today),
      }),
    );
    const dialogMissing = await screen.findByRole("dialog");
    await user.click(
      within(dialogMissing).getByRole("radio", { name: "Cash" }),
    );
    await user.click(
      within(dialogMissing).getByRole("button", {
        name: messages.payouts.payDialog.payButton,
      }),
    );
    await user.click(
      within(dialogMissing).getByRole("button", {
        name: messages.payouts.payDialog.confirmButton,
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(screen.getByRole("alert")).toHaveTextContent(
      messages.errors.PAYOUT_EXCEEDS_BALANCE_NONE_OUTSTANDING,
    );
  });

  it("handles DOCTOR_NOT_FOUND, DATE_OUT_OF_WINDOW, and VALIDATION_ERROR (details.maxAmountEgp)", async () => {
    const user = userEvent.setup();
    const today = getCairoTodayDate();
    const earliest = addDaysToIsoDate(today, -7);
    const b1 = makeBranch(1, "BR1", "Downtown");
    const recUser = makeUser({
      id: 2,
      role: "receptionist",
      defaultBranchId: 1,
      branches: [b1],
    });

    let postOutcome: "validation" | "doctor_not_found" | "date_out_of_window" =
      "validation";
    const requestedGetDates: string[] = [];

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: recUser });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url === "/api/billing/limits") {
        return jsonResponse(200, { limits: { maxTransactionAmountEgp: 10_000 } });
      }
      if (call.url.startsWith("/api/payouts?") && call.method === "GET") {
        const parsed = new URL(call.url, "http://localhost");
        requestedGetDates.push(parsed.searchParams.get("date") ?? "");
        return jsonResponse(
          200,
          makePayoutsResponse({
            balances: [makeBalance({ doctorId: 1, outstandingAmount: 500 })],
            payouts: [],
            dateWindow: { earliestDate: earliest, latestDate: today },
          }),
        );
      }
      if (call.url === "/api/payouts" && call.method === "POST") {
        if (postOutcome === "validation") {
          return jsonResponse(400, {
            error: {
              code: "VALIDATION_ERROR",
              message: "Request validation failed",
              details: {
                fieldErrors: { amount: ["amount cannot exceed 400 EGP"] },
                maxAmountEgp: 400,
              },
            },
          });
        }
        if (postOutcome === "doctor_not_found") {
          return jsonResponse(404, {
            error: {
              code: "DOCTOR_NOT_FOUND",
              message: "Doctor not found in this branch",
            },
          });
        }
        return jsonResponse(403, {
          error: {
            code: "DATE_OUT_OF_WINDOW",
            message: "Outside window",
          },
        });
      }
      if (call.url.startsWith("/api/transactions")) {
        return jsonResponse(200, makeTransactionsResponse());
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderPayoutsApp();

    // Navigate to earliest allowed date first so DATE_OUT_OF_WINDOW has a known clamp target
    const dateInput = (await screen.findByLabelText(
      messages.payouts.filters.dateLabel,
    )) as HTMLInputElement;
    fireEvent.change(dateInput, { target: { value: earliest } });

    await user.click(
      await screen.findByRole("button", {
        name: messages.payouts.balances.payButtonAriaLabel(
          "Dr. Ahmed Hassan",
          earliest,
        ),
      }),
    );

    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("radio", { name: "Cash" }));
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.payouts.payDialog.payButton,
      }),
    );
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.payouts.payDialog.confirmButton,
      }),
    );

    // 1. VALIDATION_ERROR maps beside amount field with maxAmountEgp
    await waitFor(() => {
      expect(dialog).toHaveTextContent(
        "At most 400 EGP can be recorded in one payout. Enter a smaller amount.",
      );
    });
    expect(
      within(dialog).getByLabelText(messages.payouts.payDialog.amountLabel),
    ).toHaveFocus();

    // 2. DOCTOR_NOT_FOUND closes dialog, shows notice, reloads
    postOutcome = "doctor_not_found";
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.payouts.payDialog.payButton,
      }),
    );
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.payouts.payDialog.confirmButton,
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(screen.getByRole("alert")).toHaveTextContent(
      messages.payouts.errors.DOCTOR_NOT_FOUND,
    );

    // 3. DATE_OUT_OF_WINDOW closes dialog and moves date to nearest allowed date with neutral notice
    postOutcome = "date_out_of_window";
    await user.click(
      await screen.findByRole("button", {
        name: messages.payouts.balances.payButtonAriaLabel(
          "Dr. Ahmed Hassan",
          earliest,
        ),
      }),
    );
    const dialog2 = await screen.findByRole("dialog");
    await user.click(within(dialog2).getByRole("radio", { name: "Cash" }));
    await user.click(
      within(dialog2).getByRole("button", {
        name: messages.payouts.payDialog.payButton,
      }),
    );
    await user.click(
      within(dialog2).getByRole("button", {
        name: messages.payouts.payDialog.confirmButton,
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(screen.getByRole("alert")).toHaveTextContent(
      messages.errors.DATE_OUT_OF_WINDOW,
    );
    expect(dateInput.value).toBe(today);
  });

  it("handles ambiguous failure lock (Escape/backdrop/X blocked, focus stays inside, lock announcement, delayed 5s reload, matching hint with clock offset, Retry 200)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({
      advanceTimers: (ms) => vi.advanceTimersByTime(ms),
    });
    // Simulate client clock 1 hour behind server Date header on a fixed winter Cairo day
    const realServerMs = Date.parse("2026-12-06T12:00:00+02:00");
    vi.setSystemTime(realServerMs - 60 * 60 * 1000);
    const today = getCairoTodayDate();

    const b1 = makeBranch(1, "BR1", "Downtown");
    const recUser = makeUser({
      id: 2,
      role: "receptionist",
      defaultBranchId: 1,
      branches: [b1],
    });

    const preExistingIdentical = makeReceptionistPayout({
      id: 10,
      reference: "BR1-PAY-2026-0010",
      doctorId: 1,
      amount: 300,
      method: "cash",
      createdAt: `${today}T11:55:00+02:00`,
    });

    let payoutsList: ReceptionistPayoutListItem[] = [preExistingIdentical];
    let getPayoutsCount = 0;
    let postAttempt = 0;
    const keysUsed: string[] = [];

    installFetchMock(async (call) => {
      const serverHeaders = { date: new Date(realServerMs).toUTCString() };
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: recUser }, serverHeaders);
      }
      if (call.url === "/api/branches") {
        return jsonResponse(
          200,
          { branches: [b1], defaultBranchId: 1 },
          serverHeaders,
        );
      }
      if (call.url === "/api/billing/limits") {
        return jsonResponse(
          200,
          { limits: { maxTransactionAmountEgp: 10_000 } },
          serverHeaders,
        );
      }
      if (call.url.startsWith("/api/payouts?") && call.method === "GET") {
        getPayoutsCount += 1;
        return jsonResponse(
          200,
          makePayoutsResponse({
            balances: [makeBalance({ doctorId: 1, outstandingAmount: 800 })],
            payouts: payoutsList,
          }),
          serverHeaders,
        );
      }
      if (call.url === "/api/payouts" && call.method === "POST") {
        postAttempt += 1;
        const body = JSON.parse(call.bodyText!) as { idempotencyKey: string };
        keysUsed.push(body.idempotencyKey);
        if (postAttempt === 1) {
          return jsonResponse(
            500,
            { error: { code: "INTERNAL_ERROR", message: "Boom" } },
            serverHeaders,
          );
        }
        return jsonResponse(
          200,
          {
            payout: {
              id: 25,
              reference: "BR1-PAY-2026-0025",
              doctorId: 1,
              forDate: today,
              amount: 300,
              method: "cash",
              createdAt: `${today}T12:00:02+02:00`,
            },
          },
          serverHeaders,
        );
      }
      if (call.url.startsWith("/api/transactions")) {
        return jsonResponse(200, makeTransactionsResponse(), serverHeaders);
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderPayoutsApp();

    await user.click(
      await screen.findByRole("button", {
        name: messages.payouts.balances.payButtonAriaLabel(
          "Dr. Ahmed Hassan",
          today,
        ),
      }),
    );

    const dialog = await screen.findByRole("dialog");
    const amountInput = within(dialog).getByLabelText(
      messages.payouts.payDialog.amountLabel,
    );
    await user.clear(amountInput);
    await user.type(amountInput, "300");
    await user.click(within(dialog).getByRole("radio", { name: "Cash" }));
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.payouts.payDialog.payButton,
      }),
    );
    const getCountBeforeSubmit = getPayoutsCount;
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.payouts.payDialog.confirmButton,
      }),
    );

    // Locked state rendered
    const lockedBanner = await within(dialog).findByTestId(
      "payout-locked-banner",
    );
    expect(lockedBanner).toHaveTextContent(
      messages.payouts.payDialog.ambiguous.title,
    );
    expect(lockedBanner).toHaveTextContent(
      messages.payouts.payDialog.ambiguous.guidance,
    );
    expect(getLiveStatusText()).toBe(
      messages.payouts.payDialog.ambiguous.lockedAnnouncement,
    );

    // Pre-existing identical payout (id=10) does NOT trigger matching hint!
    expect(
      within(dialog).queryByTestId("payout-matching-locked-hint"),
    ).not.toBeInTheDocument();

    // Fields are disabled; Escape, backdrop, and X are ignored; focus stays inside dialog
    expect(
      within(dialog).getByLabelText(messages.payouts.payDialog.amountLabel),
    ).toBeDisabled();
    expect(
      within(dialog).getByRole("radio", { name: "Cash" }),
    ).toBeDisabled();
    await user.keyboard("{Escape}");
    fireEvent.mouseDown(screen.getByTestId("modal-backdrop"));
    fireEvent.click(
      within(dialog).getByRole("button", { name: messages.app.cancel }),
    );
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(dialog.contains(document.activeElement)).toBe(true);

    // Immediate reload ran; now add the newly saved matching payout (id=25) before 5s delayed reload fires
    expect(getPayoutsCount).toBe(getCountBeforeSubmit + 1);

    payoutsList = [
      makeReceptionistPayout({
        id: 25,
        reference: "BR1-PAY-2026-0025",
        doctorId: 1,
        amount: 300,
        method: "cash",
        createdAt: `${today}T12:00:02+02:00`,
      }),
      preExistingIdentical,
    ];

    await act(async () => {
      vi.advanceTimersByTime(5_000);
    });

    await waitFor(() => {
      expect(getPayoutsCount).toBe(getCountBeforeSubmit + 2);
    });

    // Matching hint appears despite 1-hour-wrong browser clock; live region does not leak name/amount/ref; still locked and no auto-submit
    expect(
      await within(dialog).findByTestId("payout-matching-locked-hint"),
    ).toHaveTextContent(
      messages.payouts.payDialog.ambiguous.matchingLockedHint,
    );
    const matchAnnouncement = getLiveStatusText();
    expect(matchAnnouncement).toBe(
      messages.payouts.payDialog.ambiguous.matchingFoundAnnouncement,
    );
    expect(matchAnnouncement).not.toContain("Ahmed");
    expect(matchAnnouncement).not.toContain("300");
    expect(matchAnnouncement).not.toContain("BR1-PAY-");
    expect(postAttempt).toBe(1);
    expect(
      within(dialog).getByLabelText(messages.payouts.payDialog.amountLabel),
    ).toBeDisabled();
    expect(
      within(dialog).getByRole("radio", { name: "Cash" }),
    ).toBeDisabled();

    // Retry sends the same idempotencyKey and succeeds on 200
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.payouts.payDialog.retryButton,
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(postAttempt).toBe(2);
    expect(keysUsed[1]).toBe(keysUsed[0]);
    expect(getLiveStatusText()).toBe("Payout BR1-PAY-2026-0025 recorded.");

    vi.useRealTimers();
  });

  it("handles confirmed Discard and IDEMPOTENCY_KEY_REUSED (checking state with fields disabled, failed reload lock, new key, refilled balance 800->500, cleared method, reset hint until edit/confirm, already covered close)", async () => {
    const user = userEvent.setup();
    const today = getCairoTodayDate();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const recUser = makeUser({
      id: 2,
      role: "receptionist",
      defaultBranchId: 1,
      branches: [b1],
    });

    let balancesAfterReload: DoctorPayoutBalance[] = [
      makeBalance({
        doctorId: 1,
        doctorName: "Dr. Ahmed Hassan",
        owedAmount: 800,
        paidAmount: 0,
        outstandingAmount: 800,
      }),
    ];
    let payoutsAfterReload: ReceptionistPayoutListItem[] = [];
    let nextGetShouldFail = false;
    let getDeferred: ReturnType<typeof createDeferred<Response>> | null = null;
    let postMode: "timeout" | "key_reused" | "success" = "timeout";
    const postBodies: Array<{ idempotencyKey: string; amount: number }> = [];

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: recUser });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url === "/api/billing/limits") {
        return jsonResponse(200, { limits: { maxTransactionAmountEgp: 10_000 } });
      }
      if (call.url.startsWith("/api/payouts?") && call.method === "GET") {
        if (getDeferred !== null) {
          const d = getDeferred;
          getDeferred = null;
          return d.promise;
        }
        if (nextGetShouldFail) {
          nextGetShouldFail = false;
          return jsonResponse(500, {
            error: { code: "INTERNAL_ERROR", message: "Reload failed" },
          });
        }
        return jsonResponse(
          200,
          makePayoutsResponse({
            balances: balancesAfterReload,
            payouts: payoutsAfterReload,
          }),
        );
      }
      if (call.url === "/api/payouts" && call.method === "POST") {
        const body = JSON.parse(call.bodyText!) as {
          idempotencyKey: string;
          amount: number;
        };
        postBodies.push(body);
        if (postMode === "timeout") {
          return jsonResponse(408, {
            error: { code: "TIMEOUT", message: "Timeout" },
          });
        }
        if (postMode === "key_reused") {
          return jsonResponse(409, {
            error: { code: "IDEMPOTENCY_KEY_REUSED", message: "Key reused" },
          });
        }
        return jsonResponse(201, {
          payout: {
            id: 99,
            reference: "BR1-PAY-2026-0099",
            doctorId: 1,
            forDate: today,
            amount: body.amount,
            method: "bank_transfer",
            createdAt: `${today}T12:15:00+02:00`,
          },
        });
      }
      if (call.url.startsWith("/api/transactions")) {
        return jsonResponse(200, makeTransactionsResponse());
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderPayoutsApp();

    await user.click(
      await screen.findByRole("button", {
        name: messages.payouts.balances.payButtonAriaLabel(
          "Dr. Ahmed Hassan",
          today,
        ),
      }),
    );

    const dialog = await screen.findByRole("dialog");
    const amountInput = within(dialog).getByLabelText(
      messages.payouts.payDialog.amountLabel,
    );
    await user.clear(amountInput);
    await user.type(amountInput, "300");
    await user.click(within(dialog).getByRole("radio", { name: "Cash" }));
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.payouts.payDialog.payButton,
      }),
    );
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.payouts.payDialog.confirmButton,
      }),
    );

    // Locked after 408; click Discard -> confirmation step with Keep locked focused
    await within(dialog).findByTestId("payout-locked-banner");
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.payouts.payDialog.discardButton,
      }),
    );
    expect(
      within(dialog).getByRole("button", {
        name: messages.payouts.payDialog.keepLockedButton,
      }),
    ).toHaveFocus();

    // Confirm Discard while reload is deferred -> shows "Checking the latest balance..." and fields disabled
    const pendingReload = createDeferred<Response>();
    getDeferred = pendingReload;
    balancesAfterReload = [
      makeBalance({
        doctorId: 1,
        doctorName: "Dr. Ahmed Hassan",
        owedAmount: 800,
        paidAmount: 300,
        outstandingAmount: 500,
      }),
    ];
    payoutsAfterReload = [
      makeReceptionistPayout({
        id: 40,
        reference: "BR1-PAY-2026-0040",
        doctorId: 1,
        amount: 300,
        method: "cash",
      }),
    ];

    await user.click(
      within(dialog).getByRole("button", {
        name: messages.payouts.payDialog.discardButton,
      }),
    );
    expect(
      await within(dialog).findByTestId("payout-checking-balance"),
    ).toHaveTextContent(messages.payouts.payDialog.checkingLatestBalance);
    expect(
      within(dialog).getByLabelText(messages.payouts.payDialog.amountLabel),
    ).toBeDisabled();

    // Fail the first reload -> stays locked with Retry for reload and fields disabled
    pendingReload.resolve(
      jsonResponse(500, {
        error: { code: "INTERNAL_ERROR", message: "Reload error" },
      }),
    );
    await waitFor(() => {
      expect(dialog).toHaveTextContent(
        messages.payouts.payDialog.reloadFailedTitle,
      );
    });
    expect(
      within(dialog).getByLabelText(messages.payouts.payDialog.amountLabel),
    ).toBeDisabled();

    // Retry reload -> succeeds -> refills NEW outstanding 500 (not old 300), clears method, shows reset hint
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.payouts.payDialog.retryReloadButton,
      }),
    );

    const resetAmountInput = (await within(dialog).findByLabelText(
      messages.payouts.payDialog.amountLabel,
    )) as HTMLInputElement;
    await waitFor(() => {
      expect(resetAmountInput).toBeEnabled();
      expect(resetAmountInput).toHaveValue("500");
    });
    expect(within(dialog).getByRole("radio", { name: "Cash" })).not.toBeChecked();
    expect(
      within(dialog).getByRole("radio", { name: "Bank transfer" }),
    ).not.toBeChecked();
    expect(
      within(dialog).getByTestId("payout-matching-reset-hint"),
    ).toHaveTextContent(messages.payouts.payDialog.ambiguous.matchingResetHint);

    // Changing method keeps hint visible; changing amount clears hint
    await user.click(
      within(dialog).getByRole("radio", { name: "Bank transfer" }),
    );
    expect(
      within(dialog).getByTestId("payout-matching-reset-hint"),
    ).toBeInTheDocument();
    await user.clear(resetAmountInput);
    await user.type(resetAmountInput, "200");
    expect(
      within(dialog).queryByTestId("payout-matching-reset-hint"),
    ).not.toBeInTheDocument();

    // Now test 409 IDEMPOTENCY_KEY_REUSED following the same reset path with its message and a new key
    postMode = "key_reused";
    balancesAfterReload = [
      makeBalance({
        doctorId: 1,
        doctorName: "Dr. Ahmed Hassan",
        owedAmount: 800,
        paidAmount: 400,
        outstandingAmount: 400,
      }),
    ];
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.payouts.payDialog.payButton,
      }),
    );
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.payouts.payDialog.confirmButton,
      }),
    );

    await waitFor(() => {
      expect(within(dialog).getByTestId("payout-reset-notice")).toHaveTextContent(
        messages.payouts.errors.IDEMPOTENCY_KEY_REUSED,
      );
    });
    expect(
      within(dialog).getByLabelText(messages.payouts.payDialog.amountLabel),
    ).toHaveValue("400");
    expect(
      within(dialog).getByRole("radio", { name: "Bank transfer" }),
    ).not.toBeChecked();

    // Submit with the new key -> succeeds
    postMode = "success";
    await user.click(
      within(dialog).getByRole("radio", { name: "Bank transfer" }),
    );
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.payouts.payDialog.payButton,
      }),
    );
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.payouts.payDialog.confirmButton,
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(postBodies).toHaveLength(3);
    expect(postBodies[1]!.idempotencyKey).not.toBe(postBodies[0]!.idempotencyKey);
    expect(postBodies[2]!.idempotencyKey).not.toBe(postBodies[1]!.idempotencyKey);

    // Finally verify balance dropping to 0 during key_reused closes dialog with "already covered" notice
    balancesAfterReload = [
      makeBalance({
        doctorId: 1,
        doctorName: "Dr. Ahmed Hassan",
        owedAmount: 800,
        paidAmount: 400,
        outstandingAmount: 400,
      }),
    ];
    await user.click(
      await screen.findByRole("button", {
        name: messages.payouts.balances.payButtonAriaLabel(
          "Dr. Ahmed Hassan",
          today,
        ),
      }),
    );
    const dialogCovered = await screen.findByRole("dialog");
    postMode = "key_reused";
    balancesAfterReload = [
      makeBalance({
        doctorId: 1,
        doctorName: "Dr. Ahmed Hassan",
        owedAmount: 800,
        paidAmount: 800,
        outstandingAmount: 0,
      }),
    ];
    await user.click(within(dialogCovered).getByRole("radio", { name: "Cash" }));
    await user.click(
      within(dialogCovered).getByRole("button", {
        name: messages.payouts.payDialog.payButton,
      }),
    );
    await user.click(
      within(dialogCovered).getByRole("button", {
        name: messages.payouts.payDialog.confirmButton,
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(screen.getByRole("alert")).toHaveTextContent(
      messages.payouts.payDialog.notices.alreadyCovered,
    );
  });

  it("supports manager-only Reverse button, reversal errors, success focus restoration, and never leaks reversal reason to console/storage/URL/live regions", async () => {
    const user = userEvent.setup();
    const today = getCairoTodayDate();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const mgrUser = makeUser({
      id: 1,
      role: "manager",
      defaultBranchId: 1,
      branches: [b1],
    });
    let currentAuthUser = mgrUser;

    const consoleInfoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    const consoleLogSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const consoleWarnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const consoleErrorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    let currentPayouts: ManagerPayoutListItem[] = [
      makeManagerPayout({
        id: 10,
        reference: "BR1-PAY-2026-0010",
        doctorName: "Dr. Ahmed Hassan",
        amount: 400,
        method: "cash",
      }),
      makeManagerPayout({
        id: 11,
        reference: "BR1-PAY-2026-0011",
        doctorName: "Dr. Salma",
        amount: 250,
        method: "bank_transfer",
      }),
    ];

    let reverseMode:
      | "validation"
      | "clock_conflict"
      | "network_error"
      | "success"
      | "already_reversed"
      | "manager_only" = "validation";

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: currentAuthUser });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url === "/api/billing/limits") {
        return jsonResponse(200, { limits: { maxTransactionAmountEgp: 10_000 } });
      }
      if (call.url.startsWith("/api/payouts?") && call.method === "GET") {
        return jsonResponse(
          200,
          makePayoutsResponse({
            balances: [makeBalance()],
            payouts: currentPayouts,
          }),
        );
      }
      if (call.url === "/api/payouts/10/reverse" && call.method === "POST") {
        if (reverseMode === "validation") {
          return jsonResponse(400, {
            error: {
              code: "VALIDATION_ERROR",
              message: "Invalid",
              details: {
                fieldErrors: {
                  reason: [
                    "Describe the reason in words, without phone numbers",
                  ],
                },
              },
            },
          });
        }
        if (reverseMode === "clock_conflict") {
          return jsonResponse(409, {
            error: { code: "PAYOUT_CLOCK_CONFLICT", message: "Clock" },
          });
        }
        if (reverseMode === "network_error") {
          throw new ApiError({
            status: 0,
            code: "NETWORK_ERROR",
            serverMessage: "Offline",
            isNetworkError: true,
          });
        }
        if (reverseMode === "already_reversed") {
          return jsonResponse(409, {
            error: { code: "PAYOUT_ALREADY_REVERSED", message: "Reversed" },
          });
        }
        if (reverseMode === "manager_only") {
          currentAuthUser = makeUser({
            id: 1,
            role: "receptionist",
            defaultBranchId: 1,
            branches: [b1],
          });
          return jsonResponse(403, {
            error: { code: "MANAGER_ONLY", message: "Manager only" },
          });
        }
        currentPayouts = [
          makeManagerPayout({
            id: 10,
            reference: "BR1-PAY-2026-0010",
            reversed: true,
            reversedAt: `${today}T13:00:00+02:00`,
            reversalReason: "Secret reversal reason",
          }),
          currentPayouts[1]!,
        ];
        return jsonResponse(200, {
          payout: {
            id: 10,
            reference: "BR1-PAY-2026-0010",
            reversedAt: `${today}T13:00:00+02:00`,
          },
        });
      }
      if (call.url.startsWith("/api/transactions")) {
        return jsonResponse(200, makeTransactionsResponse());
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderPayoutsApp();

    const reverseBtn = await screen.findByRole("button", {
      name: messages.payouts.list.reverseButtonAriaLabel("BR1-PAY-2026-0010"),
    });
    await user.click(reverseBtn);

    const dialog = await screen.findByRole("dialog");
    const reasonField = within(dialog).getByLabelText(
      messages.payouts.reverseDialog.reasonLabel,
    );
    expect(reasonField).toHaveFocus();
    expect(reasonField).toHaveAttribute("dir", "auto");
    expect(dialog).toHaveTextContent(
      messages.payouts.reverseDialog.reasonHint,
    );
    expect(within(dialog).getByTestId("reverse-reason-count")).toHaveTextContent(
      "0 / 200",
    );

    const secretReason = "Secret reversal reason";
    await user.type(reasonField, `${secretReason}{enter}`);
    // Enter never adds newline
    expect(reasonField).toHaveValue(secretReason);

    // 1. VALIDATION_ERROR maps beside reason field with Reversal reason wording
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.payouts.reverseDialog.confirmButton,
      }),
    );
    await waitFor(() => {
      expect(dialog).toHaveTextContent(
        messages.payouts.reversalReasonMessages.digitRun,
      );
    });
    expect(reasonField).toHaveFocus();

    // 2. PAYOUT_CLOCK_CONFLICT keeps dialog open with reason kept
    reverseMode = "clock_conflict";
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.payouts.reverseDialog.confirmButton,
      }),
    );
    await waitFor(() => {
      expect(dialog).toHaveTextContent(messages.errors.PAYOUT_CLOCK_CONFLICT);
    });
    expect(reasonField).toHaveValue(secretReason);

    // 3. Ambiguous network error keeps dialog open with Retry and reloads list in background
    reverseMode = "network_error";
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.payouts.reverseDialog.confirmButton,
      }),
    );
    await waitFor(() => {
      expect(within(dialog).getByTestId("reverse-ambiguous")).toHaveTextContent(
        messages.payouts.reverseDialog.ambiguousTitle,
      );
    });
    expect(reasonField).toHaveValue(secretReason);

    // 4. Retry succeeds -> closes, reloads, announces reference only, focuses reversed payout row (never another Reverse button)
    reverseMode = "success";
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.payouts.reverseDialog.retryButton,
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    const revAnnouncement = getLiveStatusText();
    expect(revAnnouncement).toBe("Payout BR1-PAY-2026-0010 reversed.");
    expect(revAnnouncement).not.toContain(secretReason);
    expect(revAnnouncement).not.toContain("400");
    expect(revAnnouncement).not.toContain("Ahmed");

    await waitFor(() => {
      const reversedRow = document.querySelector<HTMLElement>(
        '[data-payout-id="10"]',
      )!;
      expect(reversedRow).toHaveFocus();
    });
    const otherReverseBtn = screen.getByRole("button", {
      name: messages.payouts.list.reverseButtonAriaLabel("BR1-PAY-2026-0011"),
    });
    expect(otherReverseBtn).not.toHaveFocus();

    // Privacy check: secretReason never reached console, storage, or URL
    for (const spy of [
      consoleInfoSpy,
      consoleLogSpy,
      consoleWarnSpy,
      consoleErrorSpy,
    ]) {
      expect(JSON.stringify(spy.mock.calls)).not.toContain(secretReason);
    }
    expect(window.location.href).not.toContain(encodeURIComponent(secretReason));
    expect(window.localStorage?.length ?? 0).toBe(0);
    expect(window.sessionStorage?.length ?? 0).toBe(0);

    // 5. PAYOUT_ALREADY_REVERSED closes with neutral notice; MANAGER_ONLY calls GET /api/auth/me and hides Reverse buttons
    currentPayouts = [
      makeManagerPayout({
        id: 10,
        reference: "BR1-PAY-2026-0010",
        reversed: false,
      }),
    ];
    await user.click(
      screen.getByRole("button", { name: messages.payouts.buttons.refresh }),
    );
    await user.click(
      await screen.findByRole("button", {
        name: messages.payouts.list.reverseButtonAriaLabel("BR1-PAY-2026-0010"),
      }),
    );
    const dialog2 = await screen.findByRole("dialog");
    await user.type(
      within(dialog2).getByLabelText(
        messages.payouts.reverseDialog.reasonLabel,
      ),
      "Duplicate entry",
    );
    reverseMode = "already_reversed";
    await user.click(
      within(dialog2).getByRole("button", {
        name: messages.payouts.reverseDialog.confirmButton,
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(screen.getByRole("alert")).toHaveTextContent(
      messages.errors.PAYOUT_ALREADY_REVERSED,
    );

    // Now test MANAGER_ONLY
    await user.click(
      await screen.findByRole("button", {
        name: messages.payouts.list.reverseButtonAriaLabel("BR1-PAY-2026-0010"),
      }),
    );
    const dialog3 = await screen.findByRole("dialog");
    await user.type(
      within(dialog3).getByLabelText(
        messages.payouts.reverseDialog.reasonLabel,
      ),
      "Role changed test",
    );
    reverseMode = "manager_only";
    await user.click(
      within(dialog3).getByRole("button", {
        name: messages.payouts.reverseDialog.confirmButton,
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    await waitFor(() => {
      expect(
        screen.queryByRole("button", { name: /reverse/i }),
      ).not.toBeInTheDocument();
    });
    expect(screen.getByRole("alert")).toHaveTextContent(
      messages.errors.MANAGER_ONLY,
    );
  });

  it("clears Pay and Reverse dialog state, timers, and focus restores on branch change, logout, and 401", async () => {
    const user = userEvent.setup();
    const today = getCairoTodayDate();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const b2 = makeBranch(2, "BR2", "Westbay");
    const mgrUser = makeUser({
      id: 1,
      role: "manager",
      defaultBranchId: 1,
      branches: [b1, b2],
    });
    let sessionValid = true;

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return sessionValid
          ? jsonResponse(200, { user: mgrUser })
          : jsonResponse(401, {
              error: { code: "UNAUTHENTICATED", message: "Ended" },
            });
      }
      if (call.url === "/api/auth/logout") {
        sessionValid = false;
        return jsonResponse(200, { ok: true });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, {
          branches: [b1, b2],
          defaultBranchId: 1,
        });
      }
      if (call.url === "/api/billing/limits") {
        return jsonResponse(200, { limits: { maxTransactionAmountEgp: 10_000 } });
      }
      if (call.url.startsWith("/api/payouts?") && call.method === "GET") {
        return jsonResponse(
          200,
          makePayoutsResponse({
            balances: [makeBalance({ doctorId: 1, outstandingAmount: 500 })],
            payouts: [makeManagerPayout({ id: 10, reference: "BR1-PAY-2026-0010" })],
          }),
        );
      }
      if (call.url === "/api/payouts" && call.method === "POST") {
        return jsonResponse(500, {
          error: { code: "INTERNAL_ERROR", message: "Fail" },
        });
      }
      if (call.url.startsWith("/api/transactions")) {
        return jsonResponse(200, makeTransactionsResponse());
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderPayoutsApp();

    // Open Reverse dialog, type a reason, then change branch -> dialog closes and reason is cleared
    await user.click(
      await screen.findByRole("button", {
        name: messages.payouts.list.reverseButtonAriaLabel("BR1-PAY-2026-0010"),
      }),
    );
    const reverseDialog = await screen.findByRole("dialog");
    await user.type(
      within(reverseDialog).getByLabelText(
        messages.payouts.reverseDialog.reasonLabel,
      ),
      "Typed before branch switch",
    );

    const branchSelect = screen.getByLabelText(messages.branchSelector.label);
    await user.selectOptions(branchSelect, "2");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    // Reopen Reverse dialog on branch 2 -> reason is completely empty
    await user.click(
      await screen.findByRole("button", {
        name: messages.payouts.list.reverseButtonAriaLabel("BR1-PAY-2026-0010"),
      }),
    );
    expect(
      within(screen.getByRole("dialog")).getByLabelText(
        messages.payouts.reverseDialog.reasonLabel,
      ),
    ).toHaveValue("");

    // Cancel and open Pay dialog, enter 200 and trigger ambiguous lock, then logout
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: messages.payouts.reverseDialog.backButton,
      }),
    );
    await user.click(
      await screen.findByRole("button", {
        name: messages.payouts.balances.payButtonAriaLabel(
          "Dr. Ahmed Hassan",
          today,
        ),
      }),
    );
    const payDialog = await screen.findByRole("dialog");
    const amt = within(payDialog).getByLabelText(
      messages.payouts.payDialog.amountLabel,
    );
    await user.clear(amt);
    await user.type(amt, "200");
    await user.click(within(payDialog).getByRole("radio", { name: "Cash" }));
    await user.click(
      within(payDialog).getByRole("button", {
        name: messages.payouts.payDialog.payButton,
      }),
    );
    await user.click(
      within(payDialog).getByRole("button", {
        name: messages.payouts.payDialog.confirmButton,
      }),
    );
    await within(payDialog).findByTestId("payout-locked-banner");

    // Logout clears Pay dialog & navigates to /login
    await user.click(
      screen.getByRole("button", { name: messages.shell.logoutButton }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(
        screen.getByRole("heading", { name: messages.login.title }),
      ).toBeInTheDocument();
    });
  });

  it("clears Pay dialog state on 401 UNAUTHENTICATED and skips focus restore if user interacts with another control during reload", async () => {
    const user = userEvent.setup();
    const today = getCairoTodayDate();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const recUser = makeUser({
      id: 2,
      role: "receptionist",
      defaultBranchId: 1,
      branches: [b1],
    });

    let reloadDeferred = createDeferred<Response>();
    let useDeferredReload = false;
    let return401OnPost = false;

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: recUser });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url === "/api/billing/limits") {
        return jsonResponse(200, { limits: { maxTransactionAmountEgp: 10_000 } });
      }
      if (call.url.startsWith("/api/payouts?") && call.method === "GET") {
        if (useDeferredReload) {
          useDeferredReload = false;
          return reloadDeferred.promise;
        }
        return jsonResponse(
          200,
          makePayoutsResponse({
            balances: [makeBalance({ doctorId: 1, outstandingAmount: 500 })],
            payouts: [],
          }),
        );
      }
      if (call.url === "/api/payouts" && call.method === "POST") {
        if (return401OnPost) {
          return jsonResponse(401, {
            error: { code: "UNAUTHENTICATED", message: "Ended" },
          });
        }
        useDeferredReload = true;
        return jsonResponse(201, {
          payout: {
            id: 50,
            reference: "BR1-PAY-2026-0050",
            doctorId: 1,
            forDate: today,
            amount: 200,
            method: "cash",
            createdAt: `${today}T12:00:00+02:00`,
          },
        });
      }
      if (call.url.startsWith("/api/transactions")) {
        return jsonResponse(200, makeTransactionsResponse());
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderPayoutsApp();

    // 1. User interacts with date picker while post-success reload is pending -> focus is NOT stolen
    await user.click(
      await screen.findByRole("button", {
        name: messages.payouts.balances.payButtonAriaLabel(
          "Dr. Ahmed Hassan",
          today,
        ),
      }),
    );
    const dialog = await screen.findByRole("dialog");
    const amt = within(dialog).getByLabelText(
      messages.payouts.payDialog.amountLabel,
    );
    await user.clear(amt);
    await user.type(amt, "200");
    await user.click(within(dialog).getByRole("radio", { name: "Cash" }));
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.payouts.payDialog.payButton,
      }),
    );
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.payouts.payDialog.confirmButton,
      }),
    );

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    const dateInput = screen.getByLabelText(messages.payouts.filters.dateLabel);
    await user.click(dateInput);
    expect(dateInput).toHaveFocus();

    reloadDeferred.resolve(
      jsonResponse(
        200,
        makePayoutsResponse({
          balances: [makeBalance({ doctorId: 1, outstandingAmount: 300 })],
          payouts: [],
        }),
      ),
    );
    await waitFor(() => {
      expect(screen.queryByText(messages.payouts.states.updating)).not.toBeInTheDocument();
    });
    expect(dateInput).toHaveFocus();

    // 2. 401 on POST clears dialog and redirects to login
    return401OnPost = true;
    await user.click(
      screen.getByRole("button", {
        name: messages.payouts.balances.payButtonAriaLabel(
          "Dr. Ahmed Hassan",
          today,
        ),
      }),
    );
    const dialog401 = await screen.findByRole("dialog");
    await user.click(within(dialog401).getByRole("radio", { name: "Cash" }));
    await user.click(
      within(dialog401).getByRole("button", {
        name: messages.payouts.payDialog.payButton,
      }),
    );
    await user.click(
      within(dialog401).getByRole("button", {
        name: messages.payouts.payDialog.confirmButton,
      }),
    );

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(
        screen.getByRole("heading", { name: messages.login.title }),
      ).toBeInTheDocument();
    });
  });

  it("handles 30-second timeouts for recording and reversing, Retry returning 201, and heading focus when the paid doctor row disappears after reload", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date("2026-12-06T10:00:00Z"));
    try {
      const user = userEvent.setup({
        advanceTimers: (ms) => vi.advanceTimersByTime(ms),
      });
      const today = getCairoTodayDate();
      const b1 = makeBranch(1, "BR1", "Downtown");
      const mgrUser = makeUser({
        id: 1,
        role: "manager",
        defaultBranchId: 1,
        branches: [b1],
      });

      let balancesList: DoctorPayoutBalance[] = [
        makeBalance({ doctorId: 1, doctorName: "Dr. Ahmed Hassan", outstandingAmount: 500 }),
      ];
      let payoutsList: ManagerPayoutListItem[] = [
        makeManagerPayout({ id: 10, reference: "BR1-PAY-2026-0010", reversed: false }),
      ];
      let payPostCount = 0;
      let reversePostCount = 0;
      const payKeys: string[] = [];

      installFetchMock(async (call) => {
        if (call.url === "/api/auth/me") {
          return jsonResponse(200, { user: mgrUser });
        }
        if (call.url === "/api/branches") {
          return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
        }
        if (call.url === "/api/billing/limits") {
          return jsonResponse(200, { limits: { maxTransactionAmountEgp: 10_000 } });
        }
        if (call.url.startsWith("/api/payouts?") && call.method === "GET") {
          return jsonResponse(
            200,
            makePayoutsResponse({ balances: balancesList, payouts: payoutsList }),
          );
        }
        if (call.url === "/api/payouts" && call.method === "POST") {
          payPostCount += 1;
          const body = JSON.parse(call.bodyText!) as { idempotencyKey: string };
          payKeys.push(body.idempotencyKey);
          if (payPostCount === 1) {
            return await new Promise<Response>((_resolve, reject) => {
              call.signal?.addEventListener(
                "abort",
                () => reject(new DOMException("Aborted", "AbortError")),
                { once: true },
              );
            });
          }
          balancesList = [];
          return jsonResponse(201, {
            payout: {
              id: 77,
              reference: "BR1-PAY-2026-0077",
              doctorId: 1,
              forDate: today,
              amount: 500,
              method: "cash",
              createdAt: `${today}T12:00:00+02:00`,
            },
          });
        }
        if (call.url === "/api/payouts/10/reverse" && call.method === "POST") {
          reversePostCount += 1;
          if (reversePostCount === 1) {
            return await new Promise<Response>((_resolve, reject) => {
              call.signal?.addEventListener(
                "abort",
                () => reject(new DOMException("Aborted", "AbortError")),
                { once: true },
              );
            });
          }
          payoutsList = [
            makeManagerPayout({
              id: 10,
              reference: "BR1-PAY-2026-0010",
              reversed: true,
              reversedAt: `${today}T13:00:00+02:00`,
              reversalReason: "Timeout retry test",
            }),
          ];
          return jsonResponse(200, {
            payout: {
              id: 10,
              reference: "BR1-PAY-2026-0010",
              reversedAt: `${today}T13:00:00+02:00`,
            },
          });
        }
        if (call.url.startsWith("/api/transactions")) {
          return jsonResponse(200, makeTransactionsResponse());
        }
        return jsonResponse(200, { status: "ok", database: "connected" });
      });

      renderPayoutsApp();

      // Part A: Recording 30s timeout -> ambiguous_locked -> Retry returning 201 -> missing doctor row -> Balances heading focus
      await user.click(
        await screen.findByRole("button", {
          name: messages.payouts.balances.payButtonAriaLabel("Dr. Ahmed Hassan", today),
        }),
      );
      const payDialog = await screen.findByRole("dialog");
      await user.click(within(payDialog).getByRole("radio", { name: "Cash" }));
      await user.click(
        within(payDialog).getByRole("button", {
          name: messages.payouts.payDialog.payButton,
        }),
      );
      await user.click(
        within(payDialog).getByRole("button", {
          name: messages.payouts.payDialog.confirmButton,
        }),
      );

      await act(async () => {
        vi.advanceTimersByTime(CREATE_PAYOUT_TIMEOUT_MS);
      });

      expect(
        await within(payDialog).findByTestId("payout-locked-banner"),
      ).toHaveTextContent(messages.payouts.payDialog.ambiguous.title);

      await user.click(
        within(payDialog).getByRole("button", {
          name: messages.payouts.payDialog.retryButton,
        }),
      );

      await waitFor(() => {
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      });
      expect(payPostCount).toBe(2);
      expect(payKeys[1]).toBe(payKeys[0]);
      expect(getLiveStatusText()).toBe("Payout BR1-PAY-2026-0077 recorded.");
      await waitFor(() => {
        expect(
          screen.getByRole("heading", { name: messages.payouts.balances.heading }),
        ).toHaveFocus();
      });

      // Part B: Reversing 30s timeout -> reverse-ambiguous -> Retry returning 200
      await user.click(
        screen.getByRole("button", {
          name: messages.payouts.list.reverseButtonAriaLabel("BR1-PAY-2026-0010"),
        }),
      );
      const reverseDialog = await screen.findByRole("dialog");
      await user.type(
        within(reverseDialog).getByLabelText(
          messages.payouts.reverseDialog.reasonLabel,
        ),
        "Timeout retry test",
      );
      await user.click(
        within(reverseDialog).getByRole("button", {
          name: messages.payouts.reverseDialog.confirmButton,
        }),
      );

      await act(async () => {
        vi.advanceTimersByTime(REVERSE_PAYOUT_TIMEOUT_MS);
      });

      expect(
        await within(reverseDialog).findByTestId("reverse-ambiguous"),
      ).toHaveTextContent(messages.payouts.reverseDialog.ambiguousTitle);
      expect(
        within(reverseDialog).getByLabelText(
          messages.payouts.reverseDialog.reasonLabel,
        ),
      ).toHaveValue("Timeout retry test");

      await user.click(
        within(reverseDialog).getByRole("button", {
          name: messages.payouts.reverseDialog.retryButton,
        }),
      );

      await waitFor(() => {
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      });
      expect(reversePostCount).toBe(2);
      expect(getLiveStatusText()).toBe("Payout BR1-PAY-2026-0010 reversed.");
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows visible missing-fields message linked via aria-describedby on Pay step 1 and removes it once both amount and method are valid", async () => {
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
      if (call.url === "/api/billing/limits") {
        return jsonResponse(200, { limits: { maxTransactionAmountEgp: 10_000 } });
      }
      if (call.url.startsWith("/api/payouts")) {
        return jsonResponse(
          200,
          makePayoutsResponse({
            balances: [makeBalance({ doctorId: 1, outstandingAmount: 600 })],
            payouts: [],
          }),
        );
      }
      if (call.url.startsWith("/api/transactions")) {
        return jsonResponse(200, makeTransactionsResponse());
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderPayoutsApp();

    await user.click(
      await screen.findByRole("button", {
        name: messages.payouts.balances.payButtonAriaLabel(
          "Dr. Ahmed Hassan",
          today,
        ),
      }),
    );

    const dialog = await screen.findByRole("dialog");
    const payBtn = within(dialog).getByRole("button", {
      name: messages.payouts.payDialog.payButton,
    });
    const amountInput = within(dialog).getByLabelText(
      messages.payouts.payDialog.amountLabel,
    );

    // 1. Initial prefilled valid amount + no method: only "Choose a method"
    expect(payBtn).toBeDisabled();
    const initialDescId = payBtn.getAttribute("aria-describedby");
    expect(initialDescId).toBeTruthy();
    const initialDescEl = document.getElementById(initialDescId!)!;
    expect(initialDescEl).toBeVisible();
    expect(initialDescEl).toHaveTextContent(
      messages.payouts.payDialog.missingMethod,
    );
    expect(initialDescEl).not.toHaveTextContent(
      messages.payouts.payDialog.missingAmount,
    );

    // 2. Empty amount + no method: both "Enter an amount" and "Choose a method"
    await user.clear(amountInput);
    expect(payBtn).toBeDisabled();
    const bothDescEl = document.getElementById(payBtn.getAttribute("aria-describedby")!)!;
    expect(bothDescEl).toBeVisible();
    expect(bothDescEl).toHaveTextContent(
      messages.payouts.payDialog.missingAmount,
    );
    expect(bothDescEl).toHaveTextContent(
      messages.payouts.payDialog.missingMethod,
    );

    // 3. Method chosen + empty amount: only "Enter an amount"
    await user.click(within(dialog).getByRole("radio", { name: "Cash" }));
    expect(payBtn).toBeDisabled();
    const amountOnlyDescEl = document.getElementById(
      payBtn.getAttribute("aria-describedby")!,
    )!;
    expect(amountOnlyDescEl).toBeVisible();
    expect(amountOnlyDescEl).toHaveTextContent(
      messages.payouts.payDialog.missingAmount,
    );
    expect(amountOnlyDescEl).not.toHaveTextContent(
      messages.payouts.payDialog.missingMethod,
    );

    // 4. Valid amount + chosen method: Pay enabled, aria-describedby removed, missing message gone
    await user.type(amountInput, "300");
    expect(payBtn).toBeEnabled();
    expect(payBtn).not.toHaveAttribute("aria-describedby");
    expect(
      within(dialog).queryByText(
        new RegExp(
          `${messages.payouts.payDialog.missingAmount}|${messages.payouts.payDialog.missingMethod}`,
        ),
      ),
    ).not.toBeInTheDocument();
  });

  it("renders Pay dialog (both steps, every error and lock state), Reverse dialog, and every Payouts live-region announcement with zero 'bill' or 'Void reason' text, and Billing void dialog/announcements with zero 'payout' or 'Reversal reason' text", async () => {
    const user = userEvent.setup();
    const today = getCairoTodayDate();
    const b1 = makeBranch(1, "BR1", "Downtown");

    const assertPayoutTextClean = (text: string, label: string): void => {
      const withoutCashContextLine = text.replaceAll(
        messages.payouts.totals.cashReceivedLabel,
        "",
      );
      expect(withoutCashContextLine, `${label} contains 'bill'`).not.toMatch(
        /\bbills?\b/i,
      );
      expect(
        withoutCashContextLine,
        `${label} contains 'Void reason'`,
      ).not.toMatch(/void reason/i);
    };

    const assertBillingTextClean = (text: string, label: string): void => {
      expect(text, `${label} contains 'payout'`).not.toMatch(/\bpayouts?\b/i);
      expect(text, `${label} contains 'Reversal reason'`).not.toMatch(
        /reversal reason/i,
      );
    };

    // --- PART 1: Payouts screen, Pay dialog, Reverse dialog, and all live announcements ---
    let mgrUser = makeUser({
      id: 1,
      role: "manager",
      defaultBranchId: 1,
      branches: [b1],
    });
    let balancesList: DoctorPayoutBalance[] = [
      makeBalance({
        doctorId: 1,
        doctorName: "Dr. OverLimit",
        owedAmount: 1500,
        paidAmount: 0,
        outstandingAmount: 1500,
      }),
      makeBalance({
        doctorId: 2,
        doctorName: "Dr. Normal",
        owedAmount: 500,
        paidAmount: 0,
        outstandingAmount: 500,
      }),
    ];
    let payoutsList: ManagerPayoutListItem[] = [
      makeManagerPayout({
        id: 10,
        reference: "BR1-PAY-2026-0010",
        doctorId: 2,
        doctorName: "Dr. Normal",
        amount: 200,
        method: "cash",
        reversed: false,
      }),
    ];
    let getPayoutsMode: "ok" | "fail_once" = "ok";
    let payoutGetDeferred: ReturnType<typeof createDeferred<Response>> | null =
      null;
    let postPayMode:
      | "validation_cap"
      | "exceeds_balance"
      | "ambiguous_500"
      | "key_reused"
      | "doctor_not_found"
      | "date_out_of_window"
      | "success_201" = "validation_cap";
    let reverseMode:
      | "validation_reason"
      | "clock_conflict"
      | "ambiguous_500"
      | "already_reversed"
      | "success_200"
      | "manager_only" = "validation_reason";

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: mgrUser });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url === "/api/billing/limits") {
        return jsonResponse(200, { limits: { maxTransactionAmountEgp: 1000 } });
      }
      if (call.url.startsWith("/api/payouts?") && call.method === "GET") {
        if (payoutGetDeferred !== null) {
          const pending = payoutGetDeferred;
          payoutGetDeferred = null;
          return pending.promise;
        }
        if (getPayoutsMode === "fail_once") {
          getPayoutsMode = "ok";
          return jsonResponse(500, {
            error: { code: "INTERNAL_ERROR", message: "Reload error" },
          });
        }
        return jsonResponse(
          200,
          makePayoutsResponse({
            balances: balancesList,
            payouts: payoutsList,
          }),
        );
      }
      if (call.url === "/api/payouts" && call.method === "POST") {
        if (postPayMode === "validation_cap") {
          return jsonResponse(400, {
            error: {
              code: "VALIDATION_ERROR",
              message: "Request validation failed",
              details: {
                fieldErrors: { amount: ["amount cannot exceed 900 EGP"] },
                maxAmountEgp: 900,
              },
            },
          });
        }
        if (postPayMode === "exceeds_balance") {
          balancesList = [
            makeBalance({
              doctorId: 1,
              doctorName: "Dr. OverLimit",
              owedAmount: 1500,
              paidAmount: 1100,
              outstandingAmount: 400,
            }),
            balancesList[1]!,
          ];
          return jsonResponse(409, {
            error: {
              code: "PAYOUT_EXCEEDS_BALANCE",
              message: "Exceeds",
              details: { outstandingAmount: 400 },
            },
          });
        }
        if (postPayMode === "ambiguous_500") {
          payoutsList = [
            makeManagerPayout({
              id: 30,
              reference: "BR1-PAY-2026-0030",
              doctorId: 1,
              doctorName: "Dr. OverLimit",
              amount: 300,
              method: "cash",
              reversed: false,
            }),
            ...payoutsList,
          ];
          return jsonResponse(500, {
            error: { code: "INTERNAL_ERROR", message: "Boom" },
          });
        }
        if (postPayMode === "key_reused") {
          return jsonResponse(409, {
            error: { code: "IDEMPOTENCY_KEY_REUSED", message: "Reused" },
          });
        }
        if (postPayMode === "doctor_not_found") {
          return jsonResponse(404, {
            error: { code: "DOCTOR_NOT_FOUND", message: "Missing" },
          });
        }
        if (postPayMode === "date_out_of_window") {
          return jsonResponse(403, {
            error: { code: "DATE_OUT_OF_WINDOW", message: "Window" },
          });
        }
        return jsonResponse(201, {
          payout: {
            id: 31,
            reference: "BR1-PAY-2026-0031",
            doctorId: 2,
            forDate: today,
            amount: 500,
            method: "cash",
            createdAt: `${today}T12:20:00+02:00`,
          },
        });
      }
      if (call.url.startsWith("/api/payouts/") && call.url.endsWith("/reverse")) {
        if (reverseMode === "validation_reason") {
          return jsonResponse(400, {
            error: {
              code: "VALIDATION_ERROR",
              message: "Invalid",
              details: {
                fieldErrors: { reason: ["Void reason is required"] },
              },
            },
          });
        }
        if (reverseMode === "clock_conflict") {
          return jsonResponse(409, {
            error: { code: "PAYOUT_CLOCK_CONFLICT", message: "Clock" },
          });
        }
        if (reverseMode === "ambiguous_500") {
          return jsonResponse(500, {
            error: { code: "INTERNAL_ERROR", message: "Boom" },
          });
        }
        if (reverseMode === "already_reversed") {
          return jsonResponse(409, {
            error: { code: "PAYOUT_ALREADY_REVERSED", message: "Already" },
          });
        }
        if (reverseMode === "manager_only") {
          mgrUser = makeUser({
            id: 1,
            role: "receptionist",
            defaultBranchId: 1,
            branches: [b1],
          });
          return jsonResponse(403, {
            error: { code: "MANAGER_ONLY", message: "Manager only" },
          });
        }
        return jsonResponse(200, {
          payout: {
            id: 10,
            reference: "BR1-PAY-2026-0010",
            reversedAt: `${today}T12:30:00+02:00`,
          },
        });
      }
      if (call.url.startsWith("/api/transactions")) {
        return jsonResponse(200, makeTransactionsResponse());
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    const payoutsView = renderPayoutsApp();

    await screen.findByRole("button", {
      name: messages.payouts.balances.payButtonAriaLabel("Dr. OverLimit", today),
    });
    assertPayoutTextClean(
      screen.getByRole("main").textContent ?? "",
      "Payouts screen initial",
    );
    assertPayoutTextClean(getLiveStatusText(), "Payouts loaded announcement");

    // Open Pay dialog on OverLimit doctor (1500 > 1000 limit)
    await user.click(
      screen.getByRole("button", {
        name: messages.payouts.balances.payButtonAriaLabel("Dr. OverLimit", today),
      }),
    );
    const payDialog = await screen.findByRole("dialog");
    assertPayoutTextClean(payDialog.textContent ?? "", "Pay dialog over-limit prefill");

    const amt = within(payDialog).getByLabelText(
      messages.payouts.payDialog.amountLabel,
    );
    await user.clear(amt);
    await user.tab();
    assertPayoutTextClean(payDialog.textContent ?? "", "Pay dialog required error");

    await user.type(amt, "12.5");
    assertPayoutTextClean(payDialog.textContent ?? "", "Pay dialog decimal error");

    await user.clear(amt);
    await user.type(amt, "-5");
    assertPayoutTextClean(payDialog.textContent ?? "", "Pay dialog invalid format error");

    await user.clear(amt);
    await user.type(amt, "0");
    assertPayoutTextClean(payDialog.textContent ?? "", "Pay dialog zero error");

    await user.clear(amt);
    await user.type(amt, "1600");
    assertPayoutTextClean(payDialog.textContent ?? "", "Pay dialog over-balance error");

    await user.clear(amt);
    await user.type(amt, "300");
    await user.click(within(payDialog).getByRole("radio", { name: "Cash" }));
    await user.click(
      within(payDialog).getByRole("button", {
        name: messages.payouts.payDialog.payButton,
      }),
    );

    // Step 2 confirmation
    assertPayoutTextClean(payDialog.textContent ?? "", "Pay dialog step 2 confirm");

    // Server VALIDATION_ERROR (maxAmountEgp)
    postPayMode = "validation_cap";
    await user.click(
      within(payDialog).getByRole("button", {
        name: messages.payouts.payDialog.confirmButton,
      }),
    );
    await waitFor(() => {
      expect(payDialog).toHaveTextContent("900 EGP");
    });
    assertPayoutTextClean(payDialog.textContent ?? "", "Pay dialog server VALIDATION_ERROR");

    // Server PAYOUT_EXCEEDS_BALANCE (type 500 > new 400)
    const amtAfterCap = within(payDialog).getByLabelText(
      messages.payouts.payDialog.amountLabel,
    );
    await user.clear(amtAfterCap);
    await user.type(amtAfterCap, "500");
    await user.click(
      within(payDialog).getByRole("button", {
        name: messages.payouts.payDialog.payButton,
      }),
    );
    postPayMode = "exceeds_balance";
    await user.click(
      within(payDialog).getByRole("button", {
        name: messages.payouts.payDialog.confirmButton,
      }),
    );
    await waitFor(() => {
      expect(within(payDialog).getByTestId("payout-form-error")).toBeInTheDocument();
    });
    assertPayoutTextClean(payDialog.textContent ?? "", "Pay dialog PAYOUT_EXCEEDS_BALANCE");

    // Server 500 ambiguous lock + matching locked hint + announcements
    const amtAfterExceeds = within(payDialog).getByLabelText(
      messages.payouts.payDialog.amountLabel,
    );
    await user.clear(amtAfterExceeds);
    await user.type(amtAfterExceeds, "300");
    await user.click(
      within(payDialog).getByRole("button", {
        name: messages.payouts.payDialog.payButton,
      }),
    );
    postPayMode = "ambiguous_500";
    await user.click(
      within(payDialog).getByRole("button", {
        name: messages.payouts.payDialog.confirmButton,
      }),
    );
    await within(payDialog).findByTestId("payout-matching-locked-hint");
    assertPayoutTextClean(payDialog.textContent ?? "", "Pay dialog ambiguous lock + matching hint");
    assertPayoutTextClean(getLiveStatusText(), "Pay dialog ambiguous/matching announcement");

    // Discard confirmation -> checking balance loading -> failed reload lock -> retry reload -> reset hint
    await user.click(
      within(payDialog).getByRole("button", {
        name: messages.payouts.payDialog.discardButton,
      }),
    );
    assertPayoutTextClean(payDialog.textContent ?? "", "Pay dialog discard confirm");

    const deferredCheck = createDeferred<Response>();
    payoutGetDeferred = deferredCheck;
    await user.click(
      within(payDialog).getByRole("button", {
        name: messages.payouts.payDialog.discardButton,
      }),
    );
    await within(payDialog).findByTestId("payout-checking-balance");
    assertPayoutTextClean(payDialog.textContent ?? "", "Pay dialog checking balance");

    deferredCheck.resolve(
      jsonResponse(500, { error: { code: "INTERNAL_ERROR", message: "Fail" } }),
    );
    await waitFor(() => {
      expect(payDialog).toHaveTextContent(messages.payouts.payDialog.reloadFailedTitle);
    });
    assertPayoutTextClean(payDialog.textContent ?? "", "Pay dialog checking reload failed");

    await user.click(
      within(payDialog).getByRole("button", {
        name: messages.payouts.payDialog.retryReloadButton,
      }),
    );
    await within(payDialog).findByTestId("payout-matching-reset-hint");
    assertPayoutTextClean(payDialog.textContent ?? "", "Pay dialog reset with matching hint");

    // IDEMPOTENCY_KEY_REUSED (balance > 0)
    postPayMode = "key_reused";
    await user.click(within(payDialog).getByRole("radio", { name: "Cash" }));
    await user.click(
      within(payDialog).getByRole("button", {
        name: messages.payouts.payDialog.payButton,
      }),
    );
    await user.click(
      within(payDialog).getByRole("button", {
        name: messages.payouts.payDialog.confirmButton,
      }),
    );
    await within(payDialog).findByTestId("payout-reset-notice");
    assertPayoutTextClean(payDialog.textContent ?? "", "Pay dialog IDEMPOTENCY_KEY_REUSED reset");
    assertPayoutTextClean(getLiveStatusText(), "Pay dialog IDEMPOTENCY_KEY_REUSED announcement");

    // IDEMPOTENCY_KEY_REUSED (balance drops to 0 -> already covered close)
    balancesList = [
      makeBalance({ doctorId: 1, doctorName: "Dr. OverLimit", outstandingAmount: 0 }),
      balancesList[1]!,
    ];
    await user.click(within(payDialog).getByRole("radio", { name: "Cash" }));
    await user.click(
      within(payDialog).getByRole("button", {
        name: messages.payouts.payDialog.payButton,
      }),
    );
    await user.click(
      within(payDialog).getByRole("button", {
        name: messages.payouts.payDialog.confirmButton,
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    assertPayoutTextClean(screen.getByRole("alert").textContent ?? "", "Pay already covered notice");
    assertPayoutTextClean(getLiveStatusText(), "Pay already covered announcement");

    // DOCTOR_NOT_FOUND
    await user.click(
      screen.getByRole("button", {
        name: messages.payouts.balances.payButtonAriaLabel("Dr. Normal", today),
      }),
    );
    const payDialog2 = await screen.findByRole("dialog");
    postPayMode = "doctor_not_found";
    await user.click(within(payDialog2).getByRole("radio", { name: "Cash" }));
    await user.click(
      within(payDialog2).getByRole("button", {
        name: messages.payouts.payDialog.payButton,
      }),
    );
    await user.click(
      within(payDialog2).getByRole("button", {
        name: messages.payouts.payDialog.confirmButton,
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    assertPayoutTextClean(screen.getByRole("alert").textContent ?? "", "Pay DOCTOR_NOT_FOUND notice");
    assertPayoutTextClean(getLiveStatusText(), "Pay DOCTOR_NOT_FOUND announcement");

    // DATE_OUT_OF_WINDOW
    await user.click(
      screen.getByRole("button", {
        name: messages.payouts.balances.payButtonAriaLabel("Dr. Normal", today),
      }),
    );
    const payDialog3 = await screen.findByRole("dialog");
    postPayMode = "date_out_of_window";
    await user.click(within(payDialog3).getByRole("radio", { name: "Cash" }));
    await user.click(
      within(payDialog3).getByRole("button", {
        name: messages.payouts.payDialog.payButton,
      }),
    );
    await user.click(
      within(payDialog3).getByRole("button", {
        name: messages.payouts.payDialog.confirmButton,
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    assertPayoutTextClean(screen.getByRole("alert").textContent ?? "", "Pay DATE_OUT_OF_WINDOW notice");
    assertPayoutTextClean(getLiveStatusText(), "Pay DATE_OUT_OF_WINDOW announcement");

    // 201 recorded announcement
    await user.click(
      screen.getByRole("button", {
        name: messages.payouts.balances.payButtonAriaLabel("Dr. Normal", today),
      }),
    );
    const payDialog4 = await screen.findByRole("dialog");
    postPayMode = "success_201";
    await user.click(within(payDialog4).getByRole("radio", { name: "Cash" }));
    await user.click(
      within(payDialog4).getByRole("button", {
        name: messages.payouts.payDialog.payButton,
      }),
    );
    await user.click(
      within(payDialog4).getByRole("button", {
        name: messages.payouts.payDialog.confirmButton,
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    assertPayoutTextClean(getLiveStatusText(), "Pay recorded announcement");

    // Reverse dialog: client validations, server VALIDATION_ERROR, PAYOUT_CLOCK_CONFLICT, 500 ambiguous, 200 reversed, ALREADY_REVERSED, MANAGER_ONLY
    await user.click(
      screen.getByRole("button", {
        name: messages.payouts.list.reverseButtonAriaLabel("BR1-PAY-2026-0010"),
      }),
    );
    const revDialog = await screen.findByRole("dialog");
    assertPayoutTextClean(revDialog.textContent ?? "", "Reverse dialog initial");

    const revReason = within(revDialog).getByLabelText(
      messages.payouts.reverseDialog.reasonLabel,
    );
    await user.click(revReason);
    await user.tab();
    assertPayoutTextClean(revDialog.textContent ?? "", "Reverse dialog required error");

    await user.type(revReason, "ab");
    assertPayoutTextClean(revDialog.textContent ?? "", "Reverse dialog short error");

    await user.clear(revReason);
    await user.type(revReason, "12345");
    assertPayoutTextClean(revDialog.textContent ?? "", "Reverse dialog no-letter error");

    await user.clear(revReason);
    await user.type(revReason, "Call 01012345678");
    assertPayoutTextClean(revDialog.textContent ?? "", "Reverse dialog digit-run error");

    await user.clear(revReason);
    await user.type(revReason, "Wrong payout entry");
    reverseMode = "validation_reason";
    await user.click(
      within(revDialog).getByRole("button", {
        name: messages.payouts.reverseDialog.confirmButton,
      }),
    );
    await waitFor(() => {
      expect(revDialog).toHaveTextContent(
        messages.payouts.reversalReasonMessages.required,
      );
    });
    assertPayoutTextClean(revDialog.textContent ?? "", "Reverse dialog server VALIDATION_ERROR");

    reverseMode = "clock_conflict";
    await user.click(
      within(revDialog).getByRole("button", {
        name: messages.payouts.reverseDialog.confirmButton,
      }),
    );
    await waitFor(() => {
      expect(revDialog).toHaveTextContent(messages.errors.PAYOUT_CLOCK_CONFLICT);
    });
    assertPayoutTextClean(revDialog.textContent ?? "", "Reverse dialog PAYOUT_CLOCK_CONFLICT");

    reverseMode = "ambiguous_500";
    await user.click(
      within(revDialog).getByRole("button", {
        name: messages.payouts.reverseDialog.confirmButton,
      }),
    );
    await within(revDialog).findByTestId("reverse-ambiguous");
    assertPayoutTextClean(revDialog.textContent ?? "", "Reverse dialog ambiguous 500");

    reverseMode = "success_200";
    await user.click(
      within(revDialog).getByRole("button", {
        name: messages.payouts.reverseDialog.retryButton,
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    assertPayoutTextClean(getLiveStatusText(), "Reverse 200 announcement");

    // Reopen to check PAYOUT_ALREADY_REVERSED and MANAGER_ONLY
    await user.click(
      screen.getByRole("button", {
        name: messages.payouts.list.reverseButtonAriaLabel("BR1-PAY-2026-0010"),
      }),
    );
    const revDialog2 = await screen.findByRole("dialog");
    await user.type(
      within(revDialog2).getByLabelText(
        messages.payouts.reverseDialog.reasonLabel,
      ),
      "Already reversed test",
    );
    reverseMode = "already_reversed";
    await user.click(
      within(revDialog2).getByRole("button", {
        name: messages.payouts.reverseDialog.confirmButton,
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    assertPayoutTextClean(screen.getByRole("alert").textContent ?? "", "Reverse ALREADY_REVERSED notice");
    assertPayoutTextClean(getLiveStatusText(), "Reverse ALREADY_REVERSED announcement");

    await user.click(
      screen.getByRole("button", {
        name: messages.payouts.list.reverseButtonAriaLabel("BR1-PAY-2026-0010"),
      }),
    );
    const revDialog3 = await screen.findByRole("dialog");
    await user.type(
      within(revDialog3).getByLabelText(
        messages.payouts.reverseDialog.reasonLabel,
      ),
      "Manager only test",
    );
    reverseMode = "manager_only";
    await user.click(
      within(revDialog3).getByRole("button", {
        name: messages.payouts.reverseDialog.confirmButton,
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    assertPayoutTextClean(screen.getByRole("alert").textContent ?? "", "Reverse MANAGER_ONLY notice");
    assertPayoutTextClean(getLiveStatusText(), "Reverse MANAGER_ONLY announcement");

    payoutsView.unmount();

    // --- PART 2: Billing Void dialog & announcements never contain 'payout' or 'Reversal reason' ---
    const billingMgr = makeUser({
      id: 1,
      role: "manager",
      defaultBranchId: 1,
      branches: [b1],
    });
    let voidMode:
      | "validation"
      | "clock_conflict"
      | "ambiguous_500"
      | "already_voided"
      | "success_200" = "validation";

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: billingMgr });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url === "/api/billing/limits") {
        return jsonResponse(200, { limits: { maxTransactionAmountEgp: 10_000 } });
      }
      if (call.url.startsWith("/api/doctors")) {
        return jsonResponse(200, {
          doctors: [
            { id: 1, name: "Dr. Ahmed Hassan", specialty: "Cardiology", active: true },
          ],
        });
      }
      if (call.url.startsWith("/api/transactions/101/void") && call.method === "POST") {
        if (voidMode === "validation") {
          return jsonResponse(400, {
            error: {
              code: "VALIDATION_ERROR",
              message: "Invalid",
              details: { fieldErrors: { reason: ["Void reason is required"] } },
            },
          });
        }
        if (voidMode === "clock_conflict") {
          return jsonResponse(409, {
            error: { code: "VOID_CLOCK_CONFLICT", message: "Clock" },
          });
        }
        if (voidMode === "ambiguous_500") {
          return jsonResponse(500, {
            error: { code: "INTERNAL_ERROR", message: "Boom" },
          });
        }
        if (voidMode === "already_voided") {
          return jsonResponse(409, {
            error: { code: "ALREADY_VOIDED", message: "Already" },
          });
        }
        return jsonResponse(200, {
          transaction: {
            id: 101,
            reference: "BR1-INV-2026-0001",
            voidedAt: `${today}T15:00:00+02:00`,
          },
        });
      }
      if (call.url.startsWith("/api/transactions")) {
        return jsonResponse(200, {
          transactions: [
            {
              id: 101,
              reference: "BR1-INV-2026-0001",
              branchId: 1,
              doctorId: 1,
              reservationId: null,
              reservationReference: null,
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
              createdAt: `${today}T14:00:00+02:00`,
              voided: false,
              voidedAt: null,
              voidReason: null,
            },
          ],
          nextBeforeId: null,
          summary: makeTransactionsSummary(1000),
          dateWindow: { earliestDate: null, latestDate: today },
        });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    render(
      <MemoryRouter initialEntries={["/billing"]}>
        <AppShell />
      </MemoryRouter>,
    );

    await user.click(
      await screen.findByRole("button", {
        name: messages.billing.list.voidButtonAriaLabel("BR1-INV-2026-0001"),
      }),
    );

    const voidDialog = await screen.findByRole("dialog");
    assertBillingTextClean(voidDialog.textContent ?? "", "Void dialog initial");

    const voidReason = within(voidDialog).getByLabelText(
      messages.billing.voidDialog.reasonLabel,
    );
    await user.click(voidReason);
    await user.tab();
    assertBillingTextClean(voidDialog.textContent ?? "", "Void dialog required error");

    await user.type(voidReason, "ab");
    assertBillingTextClean(voidDialog.textContent ?? "", "Void dialog short error");

    await user.clear(voidReason);
    await user.type(voidReason, "Call 01012345678");
    assertBillingTextClean(voidDialog.textContent ?? "", "Void dialog digit-run error");

    await user.clear(voidReason);
    await user.type(voidReason, "Wrong entry test");
    voidMode = "validation";
    await user.click(
      within(voidDialog).getByRole("button", {
        name: messages.billing.voidDialog.confirmButton,
      }),
    );
    await waitFor(() => {
      expect(voidDialog).toHaveTextContent(
        messages.billing.voidReasonMessages.required,
      );
    });
    assertBillingTextClean(voidDialog.textContent ?? "", "Void dialog server VALIDATION_ERROR");

    voidMode = "clock_conflict";
    await user.click(
      within(voidDialog).getByRole("button", {
        name: messages.billing.voidDialog.confirmButton,
      }),
    );
    await waitFor(() => {
      expect(voidDialog).toHaveTextContent(messages.errors.VOID_CLOCK_CONFLICT);
    });
    assertBillingTextClean(voidDialog.textContent ?? "", "Void dialog VOID_CLOCK_CONFLICT");

    voidMode = "ambiguous_500";
    await user.click(
      within(voidDialog).getByRole("button", {
        name: messages.billing.voidDialog.confirmButton,
      }),
    );
    await within(voidDialog).findByTestId("void-ambiguous");
    assertBillingTextClean(voidDialog.textContent ?? "", "Void dialog ambiguous 500");

    voidMode = "already_voided";
    await user.click(
      within(voidDialog).getByRole("button", {
        name: messages.billing.voidDialog.retryButton,
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    assertBillingTextClean(screen.getByRole("alert").textContent ?? "", "Void ALREADY_VOIDED notice");
    const voidAlreadyAnnouncementEl = document.querySelector(
      'div[aria-live="polite"].sr-only',
    );
    expect(voidAlreadyAnnouncementEl?.textContent).toBe(
      messages.errors.ALREADY_VOIDED,
    );
    assertBillingTextClean(
      voidAlreadyAnnouncementEl?.textContent ?? "",
      "Void ALREADY_VOIDED announcement",
    );

    await user.click(
      screen.getByRole("button", {
        name: messages.billing.list.voidButtonAriaLabel("BR1-INV-2026-0001"),
      }),
    );
    const voidDialog2 = await screen.findByRole("dialog");
    await user.type(
      within(voidDialog2).getByLabelText(
        messages.billing.voidDialog.reasonLabel,
      ),
      "Duplicate entry",
    );
    voidMode = "success_200";
    await user.click(
      within(voidDialog2).getByRole("button", {
        name: messages.billing.voidDialog.confirmButton,
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    const voidedAnnouncementEl = document.querySelector(
      'div[aria-live="polite"].sr-only',
    );
    assertBillingTextClean(
      voidedAnnouncementEl?.textContent ?? "",
      "Void 200 announcement",
    );
    expect(voidedAnnouncementEl?.textContent).toBe(
      "Bill BR1-INV-2026-0001 voided.",
    );
  }, 25_000);
});

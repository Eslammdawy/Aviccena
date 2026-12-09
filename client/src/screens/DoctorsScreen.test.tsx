import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  Doctor,
  PayoutBalancesReportResponse,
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
import { getCairoTodayDate } from "../utils/cairoDate";

function makeDoctor(overrides: Partial<Doctor> = {}): Doctor {
  return {
    id: 1,
    name: "Dr. Tariq Al-Farsi",
    specialty: "Internal Medicine",
    active: true,
    ...overrides,
  };
}

function makePayoutBalancesReport(
  branchId: number,
  fromDate: string,
  toDate: string,
  byDoctor: PayoutBalancesReportResponse["byDoctor"] = [],
): PayoutBalancesReportResponse {
  let owedAmount = 0;
  let paidAmount = 0;
  let outstandingAmount = 0;
  let overpaidAmount = 0;
  for (const row of byDoctor) {
    owedAmount += row.owedAmount;
    paidAmount += row.paidAmount;
    outstandingAmount += row.outstandingAmount;
    overpaidAmount += row.overpaidAmount;
  }
  return {
    period: {
      fromDate,
      toDate,
      scope: "branch",
      branchId,
    },
    totals: {
      owedAmount,
      paidAmount,
      outstandingAmount,
      overpaidAmount,
    },
    byBranch: [
      {
        branchId,
        branchCode: `BR${branchId}`,
        branchName: `Branch ${branchId}`,
        owedAmount,
        paidAmount,
        outstandingAmount,
        overpaidAmount,
      },
    ],
    byDoctor,
  };
}

function renderAppAt(initialEntries: string[]) {
  return render(
    <MemoryRouter initialEntries={initialEntries}>
      <AppShell />
    </MemoryRouter>,
  );
}

describe("Manager Doctors screen (/doctors, Step 5.6b)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows Doctors nav link to managers only with aria-current='page', redirects receptionists to / with zero doctor requests, and enforces Select branch", async () => {
    const b1 = makeBranch(1, "BR1", "Downtown");
    const rec = makeUser({ role: "receptionist", defaultBranchId: 1, branches: [b1] });

    const { calls: recCalls } = installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: rec });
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

    const recView = renderAppAt(["/doctors"]);
    expect(
      await screen.findByRole("heading", {
        name: messages.reception.bookingSectionTitle,
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: messages.shell.doctorsNavLink }),
    ).not.toBeInTheDocument();
    expect(
      recCalls.filter(
        (c) => c.url.startsWith("/api/doctors") && c.url.includes("includeInactive=true"),
      ),
    ).toHaveLength(0);
    recView.unmount();

    // Manager with no default branch (and multiple branches so BranchProvider does not auto-select) sees "Select branch" and makes zero /api/doctors requests
    const b2 = makeBranch(2, "BR2", "Westbay");
    const mgrNoBranch = makeUser({
      id: 2,
      role: "manager",
      defaultBranchId: null,
      branches: [b1, b2],
    });
    const { calls: mgrCalls } = installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: mgrNoBranch });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1, b2], defaultBranchId: null });
      }
      if (call.url.startsWith("/api/doctors")) {
        return jsonResponse(200, { doctors: [] });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/doctors"]);
    expect(
      await screen.findByRole("heading", {
        name: messages.shell.selectBranchHeading,
      }),
    ).toBeInTheDocument();

    const doctorsLink = screen.getByRole("link", {
      name: messages.shell.doctorsNavLink,
    });
    expect(doctorsLink).toHaveAttribute("aria-current", "page");
    expect(mgrCalls.filter((c) => c.url.startsWith("/api/doctors"))).toHaveLength(
      0,
    );
  });

  it("preserves server order, shows status words, counts, dir='auto' names, caption/scoped headers, card layout, empty state, and latest-only cancellation/Retry", async () => {
    const user = userEvent.setup();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const mgr = makeUser({
      id: 2,
      role: "manager",
      defaultBranchId: 1,
      branches: [b1],
    });

    // Deliberately unsorted alphabetically within active/inactive to prove client does NOT re-sort
    const serverDoctors: Doctor[] = [
      makeDoctor({ id: 10, name: "Dr. Zayd", specialty: "Surgery", active: true }),
      makeDoctor({
        id: 11,
        name: "د. سارة Ahmed",
        specialty: "طب الأطفال / Pediatrics",
        active: true,
      }),
      makeDoctor({ id: 12, name: "Dr. Adam", specialty: "Cardiology", active: false }),
    ];

    const firstDeferred = createDeferred<Response>();
    let doctorGetCount = 0;

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: mgr });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url === "/api/doctors?branchId=1&includeInactive=true") {
        doctorGetCount += 1;
        if (doctorGetCount === 1) {
          return await firstDeferred.promise;
        }
        if (doctorGetCount === 2) {
          return jsonResponse(500, {
            error: { code: "INTERNAL_ERROR", message: "DB error" },
          });
        }
        if (doctorGetCount === 3) {
          return jsonResponse(200, { doctors: serverDoctors });
        }
        return jsonResponse(200, { doctors: [] });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    const view1 = renderAppAt(["/doctors"]);
    expect(await screen.findByText(messages.doctors.loading)).toBeInTheDocument();
    // Add doctor button is NOT available before list loads
    expect(
      screen.queryByRole("button", { name: messages.doctors.addButton }),
    ).not.toBeInTheDocument();
    view1.unmount();

    // Mount fresh: first call fails -> clears list, hides Add doctor, shows Retry -> Retry succeeds
    const view2 = renderAppAt(["/doctors"]);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      messages.doctors.loadError,
    );
    expect(
      screen.queryByRole("button", { name: messages.doctors.addButton }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: messages.app.retry }));

    // Table with caption and scoped headers
    const table = await screen.findByRole("table");
    expect(
      within(table).getByText(messages.doctors.tableCaption),
    ).toBeInTheDocument();
    const headers = within(table).getAllByRole("columnheader");
    expect(headers).toHaveLength(4);
    for (const th of headers) {
      expect(th).toHaveAttribute("scope", "col");
    }

    // Exact server order preserved in table rows
    const bodyRows = within(table).getAllByRole("row").slice(1);
    expect(bodyRows.map((row) => row.getAttribute("data-testid"))).toEqual([
      "doctor-row-10",
      "doctor-row-11",
      "doctor-row-12",
    ]);

    // dir="auto" on names and status in words
    const mixedName = within(bodyRows[1]!).getByText("د. سارة Ahmed");
    expect(mixedName).toHaveAttribute("dir", "auto");
    expect(within(bodyRows[0]!).getByText("Active")).toBeInTheDocument();
    expect(within(bodyRows[2]!).getByText("Inactive")).toBeInTheDocument();

    // Count line
    expect(screen.getByText("2 active, 1 inactive")).toBeInTheDocument();

    // Card layout for narrow screens renders same doctors in server order
    const card10 = screen.getByTestId("doctor-card-10");
    const card11 = screen.getByTestId("doctor-card-11");
    const card12 = screen.getByTestId("doctor-card-12");
    expect(within(card11).getByText("د. سارة Ahmed")).toHaveAttribute(
      "dir",
      "auto",
    );
    expect(within(card10).getByText("Active")).toBeInTheDocument();
    expect(within(card12).getByText("Inactive")).toBeInTheDocument();
    expect(
      within(card12).getByRole("button", {
        name: messages.doctors.actions.reactivate,
      }),
    ).toBeInTheDocument();
    view2.unmount();

    // Empty state still keeps Add doctor button available
    renderAppAt(["/doctors"]);
    expect(
      await screen.findByText(messages.doctors.emptyState),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: messages.doctors.addButton }),
    ).toBeInTheDocument();
  });

  it("ignores stale list responses when a newer request finishes first", async () => {
    const user = userEvent.setup();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const b2 = makeBranch(2, "BR2", "Westbay");
    const mgr = makeUser({
      id: 2,
      role: "manager",
      defaultBranchId: 1,
      branches: [b1, b2],
    });

    const staleBranch1Req = createDeferred<Response>();

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: mgr });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1, b2], defaultBranchId: 1 });
      }
      if (call.url === "/api/doctors?branchId=1&includeInactive=true") {
        // Deliberately wait without checking abort so stale response arrives later
        return await staleBranch1Req.promise;
      }
      if (call.url === "/api/doctors?branchId=2&includeInactive=true") {
        return jsonResponse(200, {
          doctors: [makeDoctor({ id: 2, name: "Dr. Newest Branch Two", active: true })],
        });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/doctors"]);
    expect(await screen.findByText(messages.doctors.loading)).toBeInTheDocument();

    // Switch to Branch 2 while Branch 1 request is still pending -> Branch 2 loads first
    await user.selectOptions(
      screen.getByLabelText(messages.branchSelector.label),
      "2",
    );
    const branch2Table = await screen.findByRole("table");
    expect(
      within(branch2Table).getByText("Dr. Newest Branch Two"),
    ).toBeInTheDocument();

    // Now resolve the stale Branch 1 response -> must NOT overwrite Branch 2's list
    staleBranch1Req.resolve(
      jsonResponse(200, {
        doctors: [makeDoctor({ id: 1, name: "Dr. Stale Branch One", active: true })],
      }),
    );

    await waitFor(() => {
      expect(
        within(screen.getByRole("table")).getByText("Dr. Newest Branch Two"),
      ).toBeInTheDocument();
    });
    expect(screen.queryByText("Dr. Stale Branch One")).not.toBeInTheDocument();
  });

  it("supports Add doctor from both empty and loaded states, shows inactive-reactivate hint on DOCTOR_NAME_TAKEN, reloads list, updates caches, announces, and returns focus", async () => {
    const user = userEvent.setup();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const mgr = makeUser({
      id: 2,
      role: "manager",
      defaultBranchId: 1,
      branches: [b1],
    });

    let doctorList: Doctor[] = [];
    let postAttempt = 0;
    const newDoctor = makeDoctor({
      id: 50,
      name: "Dr. Layla",
      specialty: "Dermatology",
      active: true,
    });

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: mgr });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url === "/api/doctors?branchId=1&includeInactive=true") {
        return jsonResponse(200, { doctors: doctorList });
      }
      if (call.url === "/api/doctors" && call.method === "POST") {
        postAttempt += 1;
        if (postAttempt === 1) {
          return jsonResponse(409, {
            error: {
              code: "DOCTOR_NAME_TAKEN",
              message: "A doctor with this name already exists in this branch",
            },
          });
        }
        doctorList = [newDoctor];
        return jsonResponse(201, { doctor: newDoctor });
      }
      if (call.url.startsWith("/api/reservations")) {
        return jsonResponse(200, { reservations: [] });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/doctors"]);
    expect(
      await screen.findByText(messages.doctors.emptyState),
    ).toBeInTheDocument();

    const addBtn = screen.getByRole("button", {
      name: messages.doctors.addButton,
    });
    await user.click(addBtn);

    const dialog = await screen.findByRole("dialog");
    const nameInput = within(dialog).getByLabelText(
      messages.reception.addDoctorDialog.nameLabel,
    );
    const specialtyInput = within(dialog).getByLabelText(
      messages.reception.addDoctorDialog.specialtyLabel,
    );

    await user.type(nameInput, "Dr. Inactive");
    await user.type(specialtyInput, "Dermatology");
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.reception.addDoctorDialog.submit,
      }),
    );

    expect(
      await within(dialog).findByText(messages.errors.DOCTOR_NAME_TAKEN),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText(messages.doctors.addDuplicateHint),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(document.activeElement).toBe(nameInput);
    });

    await user.clear(nameInput);
    await user.type(nameInput, "Dr. Layla");
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.reception.addDoctorDialog.submit,
      }),
    );

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    const row50 = await screen.findByTestId("doctor-row-50");
    expect(within(row50).getByText("Dr. Layla")).toBeInTheDocument();
    expect(within(row50).getByText("Active")).toBeInTheDocument();
    expect(screen.getByText("1 active, 0 inactive")).toBeInTheDocument();
    expect(screen.getByText(messages.doctors.announcements.added)).toBeInTheDocument();
    await waitFor(() => {
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: messages.doctors.addButton }),
      );
    });
  });

  it("handles Edit dialog: title dir='auto', focus trap, Escape focus return, validation, changed fields only, unchanged no-op, DOCTOR_NAME_TAKEN focus, double-submit guard, and reload focus", async () => {
    const user = userEvent.setup();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const mgr = makeUser({
      id: 2,
      role: "manager",
      defaultBranchId: 1,
      branches: [b1],
    });

    let doctorList: Doctor[] = [
      makeDoctor({
        id: 10,
        name: "د. كريم Sami",
        specialty: "Orthopedics",
        active: true,
      }),
      makeDoctor({
        id: 11,
        name: "Dr. Other",
        specialty: "ENT",
        active: true,
      }),
    ];

    let patchCalls = 0;
    const patchDeferred = createDeferred<Response>();

    const { calls } = installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: mgr });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url === "/api/doctors?branchId=1&includeInactive=true") {
        return jsonResponse(200, { doctors: doctorList });
      }
      if (call.url === "/api/doctors/10" && call.method === "PATCH") {
        patchCalls += 1;
        if (patchCalls === 1) {
          return await patchDeferred.promise;
        }
        const parsed = JSON.parse(call.bodyText ?? "{}") as {
          name?: string;
          specialty?: string;
        };
        doctorList = doctorList.map((d) =>
          d.id === 10
            ? {
                ...d,
                ...(parsed.name !== undefined ? { name: parsed.name } : {}),
                ...(parsed.specialty !== undefined
                  ? { specialty: parsed.specialty }
                  : {}),
              }
            : d,
        );
        return jsonResponse(200, { doctor: doctorList[0] });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/doctors"]);
    const row10 = await screen.findByTestId("doctor-row-10");
    const editBtn = within(row10).getByRole("button", {
      name: messages.doctors.actions.edit,
    });

    // Open Edit dialog -> labelled by doctor's name with dir="auto", focus trap, Escape returns focus
    await user.click(editBtn);
    const dialog = await screen.findByRole("dialog");
    const titleEl = within(dialog).getByRole("heading");
    expect(within(titleEl).getByText("د. كريم Sami")).toHaveAttribute(
      "dir",
      "auto",
    );

    const nameInput = within(dialog).getByLabelText(
      messages.doctors.editDialog.nameLabel,
    ) as HTMLInputElement;
    const specialtyInput = within(dialog).getByLabelText(
      messages.doctors.editDialog.specialtyLabel,
    ) as HTMLInputElement;
    await waitFor(() => {
      expect(document.activeElement).toBe(nameInput);
    });

    // Focus trap cycles with Tab / Shift+Tab inside modal
    await user.tab({ shift: true });
    expect(dialog.contains(document.activeElement)).toBe(true);

    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(document.activeElement).toBe(editBtn);

    // Unchanged (whitespace-only) submission sends zero PATCH requests and makes no announcement
    await user.click(editBtn);
    const dialog2 = await screen.findByRole("dialog");
    const nameInput2 = within(dialog2).getByLabelText(
      messages.doctors.editDialog.nameLabel,
    ) as HTMLInputElement;
    await user.clear(nameInput2);
    await user.type(nameInput2, "  د.   كريم  Sami  ");
    await user.click(
      within(dialog2).getByRole("button", {
        name: messages.doctors.editDialog.submit,
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(
      calls.filter((c) => c.method === "PATCH"),
    ).toHaveLength(0);
    expect(
      screen.queryByText(messages.doctors.announcements.updated),
    ).not.toBeInTheDocument();
    expect(document.activeElement).toBe(editBtn);

    // Client validation mirrors server rules
    await user.click(editBtn);
    const dialog3 = await screen.findByRole("dialog");
    const nameInput3 = within(dialog3).getByLabelText(
      messages.doctors.editDialog.nameLabel,
    ) as HTMLInputElement;
    const specialtyInput3 = within(dialog3).getByLabelText(
      messages.doctors.editDialog.specialtyLabel,
    ) as HTMLInputElement;
    await user.clear(nameInput3);
    await user.type(nameInput3, "Dr. 123");
    await user.click(
      within(dialog3).getByRole("button", {
        name: messages.doctors.editDialog.submit,
      }),
    );
    expect(
      within(dialog3).getByText(
        "Doctor name may contain only Arabic or Latin letters, spaces, and . ' ’ - ( ).",
      ),
    ).toBeInTheDocument();
    expect(document.activeElement).toBe(nameInput3);
    expect(calls.filter((c) => c.method === "PATCH")).toHaveLength(0);

    // Edit name only -> double submit blocked -> 409 DOCTOR_NAME_TAKEN moves focus to name field
    await user.clear(nameInput3);
    await user.type(nameInput3, "Dr. Other");
    const saveBtn = within(dialog3).getByRole("button", {
      name: messages.doctors.editDialog.submit,
    });
    await user.click(saveBtn);
    await user.click(saveBtn);
    expect(patchCalls).toBe(1);
    expect(saveBtn).toBeDisabled();

    patchDeferred.resolve(
      jsonResponse(409, {
        error: {
          code: "DOCTOR_NAME_TAKEN",
          message: "A doctor with this name already exists in this branch",
        },
      }),
    );

    expect(
      await within(dialog3).findByText(messages.errors.DOCTOR_NAME_TAKEN),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(document.activeElement).toBe(nameInput3);
    });

    // Change only specialty (restoring original name) -> sends ONLY specialty in PATCH
    await user.clear(nameInput3);
    await user.type(nameInput3, "د. كريم Sami");
    await user.clear(specialtyInput3);
    await user.type(specialtyInput3, "Cardiology");
    await user.click(
      within(dialog3).getByRole("button", {
        name: messages.doctors.editDialog.submit,
      }),
    );

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    const lastPatch = calls.filter((c) => c.method === "PATCH").at(-1);
    expect(JSON.parse(lastPatch?.bodyText ?? "{}")).toEqual({
      branchId: 1,
      specialty: "Cardiology",
    });
    expect(
      await screen.findByText(messages.doctors.announcements.updated),
    ).toBeInTheDocument();
    const updatedRow10 = screen.getByTestId("doctor-row-10");
    expect(within(updatedRow10).getByText("Cardiology")).toBeInTheDocument();
    await waitFor(() => {
      expect(document.activeElement).toBe(
        within(updatedRow10).getByRole("button", {
          name: messages.doctors.actions.edit,
        }),
      );
    });
  });

  it("handles Deactivate dialog: exact 366-day Cairo dates, owed/overpaid/both/no-balance texts, loading disabled Confirm, failed check Retry with Confirm enabled, abort on close, DOCTOR_HAS_UPCOMING_BOOKINGS with no Retry, and heading focus fallback", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-09T10:00:00Z")); // 2026-12-09 in Africa/Cairo
    const expectedToDate = getCairoTodayDate();
    expect(expectedToDate).toBe("2026-12-09");
    const expectedFromDate = "2025-12-09"; // minus 365 days = 366 inclusive days

    const user = userEvent.setup();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const mgr = makeUser({
      id: 2,
      role: "manager",
      defaultBranchId: 1,
      branches: [b1],
    });

    const docOwed = makeDoctor({ id: 21, name: "Dr. Owed", active: true });
    const docOverpaid = makeDoctor({ id: 22, name: "Dr. Overpaid", active: true });
    const docBoth = makeDoctor({ id: 23, name: "Dr. Both", active: true });
    const docNone = makeDoctor({ id: 24, name: "Dr. None", active: true });
    let doctorList: Doctor[] = [docOwed, docOverpaid, docBoth, docNone];

    let reportCallCount = 0;
    const reportDeferredAbortable = createDeferred<Response>();
    let abortObserved = false;
    let patchDeactivateCount = 0;

    const { calls } = installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: mgr });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url === "/api/doctors?branchId=1&includeInactive=true") {
        return jsonResponse(200, { doctors: doctorList });
      }
      if (call.url.startsWith("/api/reports/payout-balances")) {
        reportCallCount += 1;
        // First check: Dr. Owed -> owed 1250 EGP
        if (reportCallCount === 1) {
          return jsonResponse(
            200,
            makePayoutBalancesReport(1, expectedFromDate, expectedToDate, [
              {
                branchId: 1,
                branchCode: "BR1",
                doctorId: 21,
                doctorName: "Dr. Owed",
                doctorActive: true,
                owedAmount: 1250,
                paidAmount: 0,
                outstandingAmount: 1250,
                overpaidAmount: 0,
                openDateCount: 1,
                oldestOpenDate: expectedToDate,
                dates: [],
              },
            ]),
          );
        }
        // Second check: Dr. Overpaid -> overpaid 300 EGP
        if (reportCallCount === 2) {
          return jsonResponse(
            200,
            makePayoutBalancesReport(1, expectedFromDate, expectedToDate, [
              {
                branchId: 1,
                branchCode: "BR1",
                doctorId: 22,
                doctorName: "Dr. Overpaid",
                doctorActive: true,
                owedAmount: 0,
                paidAmount: 300,
                outstandingAmount: 0,
                overpaidAmount: 300,
                openDateCount: 0,
                oldestOpenDate: null,
                dates: [],
              },
            ]),
          );
        }
        // Third check: Dr. Both -> owed 500 AND overpaid 100
        if (reportCallCount === 3) {
          return jsonResponse(
            200,
            makePayoutBalancesReport(1, expectedFromDate, expectedToDate, [
              {
                branchId: 1,
                branchCode: "BR1",
                doctorId: 23,
                doctorName: "Dr. Both",
                doctorActive: true,
                owedAmount: 600,
                paidAmount: 200,
                outstandingAmount: 500,
                overpaidAmount: 100,
                openDateCount: 1,
                oldestOpenDate: expectedToDate,
                dates: [],
              },
            ]),
          );
        }
        // Fourth check: Dr. None -> stays pending to test loading & abort on close
        if (reportCallCount === 4) {
          call.signal?.addEventListener("abort", () => {
            abortObserved = true;
          });
          return await reportDeferredAbortable.promise;
        }
        // Fifth check: Dr. None -> fails (500)
        if (reportCallCount === 5) {
          return jsonResponse(500, {
            error: { code: "INTERNAL_ERROR", message: "Report error" },
          });
        }
        // Sixth check (Retry): Dr. None absent from report -> No unpaid balance
        return jsonResponse(
          200,
          makePayoutBalancesReport(1, expectedFromDate, expectedToDate, []),
        );
      }
      if (call.url === "/api/doctors/21" && call.method === "PATCH") {
        patchDeactivateCount += 1;
        if (patchDeactivateCount === 1) {
          return jsonResponse(409, {
            error: {
              code: "DOCTOR_HAS_UPCOMING_BOOKINGS",
              message: "Cannot deactivate a doctor with upcoming booked reservations",
              details: { upcomingBookingsCount: 2 },
            },
          });
        }
        doctorList = doctorList.map((d) =>
          d.id === 21 ? { ...d, active: false } : d,
        );
        return jsonResponse(200, { doctor: { ...docOwed, active: false } });
      }
      if (call.url === "/api/doctors/24" && call.method === "PATCH") {
        // Simulate row disappearing after reload (testing heading focus fallback)
        doctorList = doctorList.filter((d) => d.id !== 24);
        return jsonResponse(200, { doctor: { ...docNone, active: false } });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/doctors"]);

    // 1. Dr. Owed -> verify exact dates in report query, owed warning with dir="ltr", and DOCTOR_HAS_UPCOMING_BOOKINGS
    const row21 = await screen.findByTestId("doctor-row-21");
    await user.click(
      within(row21).getByRole("button", {
        name: messages.doctors.actions.deactivate,
      }),
    );

    const dlg1 = await screen.findByRole("dialog");
    expect(
      await within(dlg1).findByText(/1,250 EGP/),
    ).toHaveAttribute("dir", "ltr");
    expect(dlg1).toHaveTextContent(
      "This doctor is still owed 1,250 EGP for the last 366 days. Deactivating does not pay or cancel this balance.",
    );

    const reportUrl1 = calls
      .filter((c) => c.url.startsWith("/api/reports/payout-balances"))
      .at(-1)?.url;
    expect(reportUrl1).toBe(
      `/api/reports/payout-balances?branchId=1&fromDate=${expectedFromDate}&toDate=${expectedToDate}`,
    );

    // Trigger 409 DOCTOR_HAS_UPCOMING_BOOKINGS
    await user.click(
      within(dlg1).getByRole("button", {
        name: messages.doctors.deactivateDialog.confirm,
      }),
    );
    const upcomingMsg = await within(dlg1).findByText(
      messages.doctors.deactivateDialog.upcomingBookingsError,
    );
    expect(upcomingMsg).toBeInTheDocument();
    expect(document.activeElement).toBe(upcomingMsg);
    expect(
      within(dlg1).queryByRole("button", { name: messages.app.retry }),
    ).not.toBeInTheDocument();

    await user.click(
      within(dlg1).getByText(messages.app.cancel),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    // 2. Dr. Overpaid -> overpaid warning
    await user.click(
      within(screen.getByTestId("doctor-row-22")).getByRole("button", {
        name: messages.doctors.actions.deactivate,
      }),
    );
    const dlg2 = await screen.findByRole("dialog");
    expect(await within(dlg2).findByText(/300 EGP/)).toHaveAttribute(
      "dir",
      "ltr",
    );
    expect(dlg2).toHaveTextContent(
      "This doctor was overpaid by 300 EGP in the last 366 days.",
    );
    await user.click(
      within(dlg2).getByText(messages.app.cancel),
    );

    // 3. Dr. Both -> both warnings shown together
    await user.click(
      within(screen.getByTestId("doctor-row-23")).getByRole("button", {
        name: messages.doctors.actions.deactivate,
      }),
    );
    const dlg3 = await screen.findByRole("dialog");
    expect(await within(dlg3).findByText(/500 EGP/)).toBeInTheDocument();
    expect(within(dlg3).getByText(/100 EGP/)).toBeInTheDocument();
    await user.click(
      within(dlg3).getByText(messages.app.cancel),
    );

    // 4. Dr. None -> loading state keeps Confirm disabled, closing aborts request
    await user.click(
      within(screen.getByTestId("doctor-row-24")).getByRole("button", {
        name: messages.doctors.actions.deactivate,
      }),
    );
    const dlg4 = await screen.findByRole("dialog");
    expect(
      within(dlg4).getByText(messages.doctors.deactivateDialog.checkingBalance),
    ).toBeInTheDocument();
    expect(
      within(dlg4).getByRole("button", {
        name: messages.doctors.deactivateDialog.confirm,
      }),
    ).toBeDisabled();

    await user.click(
      within(dlg4).getByText(messages.app.cancel),
    );
    await waitFor(() => {
      expect(abortObserved).toBe(true);
    });

    // 5. Dr. None -> failed balance check shows message + Retry, never 0 EGP, Confirm still enabled -> Retry succeeds -> Deactivate succeeds -> heading focus fallback when row absent
    await user.click(
      within(screen.getByTestId("doctor-row-24")).getByRole("button", {
        name: messages.doctors.actions.deactivate,
      }),
    );
    const dlg5 = await screen.findByRole("dialog");
    expect(
      await within(dlg5).findByText(messages.doctors.deactivateDialog.checkFailed),
    ).toBeInTheDocument();
    expect(dlg5).not.toHaveTextContent("0 EGP");
    expect(
      within(dlg5).getByRole("button", {
        name: messages.doctors.deactivateDialog.confirm,
      }),
    ).toBeEnabled();

    await user.click(
      within(dlg5).getByRole("button", { name: messages.app.retry }),
    );
    expect(
      await within(dlg5).findByText(
        messages.doctors.deactivateDialog.noUnpaidBalance,
      ),
    ).toBeInTheDocument();

    await user.click(
      within(dlg5).getByRole("button", {
        name: messages.doctors.deactivateDialog.confirm,
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(
      await screen.findByText(messages.doctors.announcements.deactivated),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(document.activeElement).toBe(
        screen.getByRole("heading", { name: messages.doctors.pageTitle }),
      );
    });
  });

  it("handles Reactivation (including DOCTOR_NAME_TAKEN and success focus return)", async () => {
    const user = userEvent.setup();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const mgr = makeUser({
      id: 2,
      role: "manager",
      defaultBranchId: 1,
      branches: [b1],
    });

    let doctorList: Doctor[] = [
      makeDoctor({ id: 30, name: "Dr. Inactive", specialty: "ENT", active: false }),
    ];
    let patchCount = 0;

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: mgr });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url === "/api/doctors?branchId=1&includeInactive=true") {
        return jsonResponse(200, { doctors: doctorList });
      }
      if (call.url === "/api/doctors/30" && call.method === "PATCH") {
        patchCount += 1;
        if (patchCount === 1) {
          return jsonResponse(409, {
            error: {
              code: "DOCTOR_NAME_TAKEN",
              message: "A doctor with this name already exists in this branch",
            },
          });
        }
        doctorList = [{ ...doctorList[0]!, active: true }];
        return jsonResponse(200, { doctor: doctorList[0] });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/doctors"]);
    const row30 = await screen.findByTestId("doctor-row-30");
    await user.click(
      within(row30).getByRole("button", {
        name: messages.doctors.actions.reactivate,
      }),
    );

    const dialog = await screen.findByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.doctors.reactivateDialog.confirm,
      }),
    );

    const errAlert = await within(dialog).findByText(
      messages.errors.DOCTOR_NAME_TAKEN,
    );
    expect(document.activeElement).toBe(errAlert);

    await user.click(
      within(dialog).getByRole("button", {
        name: messages.doctors.reactivateDialog.confirm,
      }),
    );

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(
      await screen.findByText(messages.doctors.announcements.reactivated),
    ).toBeInTheDocument();
    const updatedRow30 = screen.getByTestId("doctor-row-30");
    expect(within(updatedRow30).getByText("Active")).toBeInTheDocument();
    await waitFor(() => {
      expect(document.activeElement).toBe(
        within(updatedRow30).getByRole("button", {
          name: messages.doctors.actions.deactivate,
        }),
      );
    });
  });

  it("refreshes cached doctor lists on Reception, Billing, and Payouts after add, edit, deactivate, and reactivate", async () => {
    const user = userEvent.setup();
    const today = getCairoTodayDate();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const mgr = makeUser({
      id: 2,
      role: "manager",
      defaultBranchId: 1,
      branches: [b1],
    });

    let doctorList: Doctor[] = [
      makeDoctor({ id: 10, name: "Dr. Original", specialty: "General", active: true }),
      makeDoctor({ id: 11, name: "Dr. Standby", specialty: "ENT", active: true }),
    ];

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: mgr });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url.startsWith("/api/doctors")) {
        if (call.method === "GET") {
          return jsonResponse(200, {
            doctors: call.url.includes("includeInactive=true")
              ? doctorList
              : doctorList.filter((d) => d.active),
          });
        }
        if (call.method === "POST") {
          const added = makeDoctor({
            id: 12,
            name: "Dr. Added",
            specialty: "Cardiology",
            active: true,
          });
          doctorList = [...doctorList, added];
          return jsonResponse(201, { doctor: added });
        }
      }
      if (call.url === "/api/doctors/10" && call.method === "PATCH") {
        const body = JSON.parse(call.bodyText ?? "{}") as {
          name?: string;
          active?: boolean;
        };
        doctorList = doctorList.map((d) =>
          d.id === 10
            ? {
                ...d,
                ...(body.name !== undefined ? { name: body.name } : {}),
                ...(body.active !== undefined ? { active: body.active } : {}),
              }
            : d,
        );
        return jsonResponse(200, { doctor: doctorList[0] });
      }
      if (call.url.startsWith("/api/reservations")) {
        return jsonResponse(200, { reservations: [] });
      }
      if (call.url === "/api/billing/limits") {
        return jsonResponse(200, { limits: { maxTransactionAmountEgp: 1000000 } });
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
            byDoctor: doctorList
              .filter((d) => d.active)
              .map((d) => ({
                doctorId: d.id,
                doctorName: d.name,
                billCount: 1,
                totalAmount: 100,
                doctorAmount: 50,
                doctorAmountByMethod: { cash: 50, card: 0, insurance: 0, bank_transfer: 0 },
              })),
            appliedFilters: { doctorId: null, paymentMethod: null },
          },
          dateWindow: { earliestDate: null, latestDate: today },
        });
      }
      if (call.url.startsWith("/api/payouts")) {
        return jsonResponse(200, {
          forDate: today,
          balances: doctorList.map((d) => ({
            doctorId: d.id,
            doctorName: d.name,
            active: d.active,
            owedAmount: 100,
            paidAmount: 0,
            outstandingAmount: 100,
          })),
          payouts: [],
          dateWindow: { earliestDate: null, latestDate: today },
        });
      }
      if (call.url.startsWith("/api/reports/payout-balances")) {
        return jsonResponse(200, makePayoutBalancesReport(1, today, today, []));
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/"]);

    // Visit Reception, Billing, and Payouts to prime all cached WorkspaceDataProvider slices
    const recDoctorSelect = (await screen.findByLabelText(
      messages.reception.fields.doctor,
    )) as HTMLSelectElement;
    expect(
      await within(recDoctorSelect).findByText(/Dr\. Original/),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("link", { name: messages.shell.billingNavLink }));
    const initialBillDoctorSelect = (await screen.findByLabelText(
      messages.billing.newBill.fields.doctor,
    )) as HTMLSelectElement;
    expect(
      await within(initialBillDoctorSelect).findByText(/Dr\. Original/),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("link", { name: messages.shell.payoutsNavLink }));
    expect(
      (await screen.findAllByText("Dr. Original")).length,
    ).toBeGreaterThanOrEqual(1);

    // Go to Doctors, rename Dr. Original -> Dr. Renamed, and deactivate Dr. Renamed
    await user.click(screen.getByRole("link", { name: messages.shell.doctorsNavLink }));
    const row10 = await screen.findByTestId("doctor-row-10");
    await user.click(
      within(row10).getByRole("button", { name: messages.doctors.actions.edit }),
    );
    const editDlg = await screen.findByRole("dialog");
    const editName = within(editDlg).getByLabelText(messages.doctors.editDialog.nameLabel);
    await user.clear(editName);
    await user.type(editName, "Dr. Renamed");
    await user.click(
      within(editDlg).getByRole("button", { name: messages.doctors.editDialog.submit }),
    );
    expect(
      await within(await screen.findByTestId("doctor-row-10")).findByText(
        "Dr. Renamed",
      ),
    ).toBeInTheDocument();

    // Add Dr. Added
    await user.click(screen.getByRole("button", { name: messages.doctors.addButton }));
    const addDlg = await screen.findByRole("dialog");
    await user.type(
      within(addDlg).getByLabelText(messages.reception.addDoctorDialog.nameLabel),
      "Dr. Added",
    );
    await user.type(
      within(addDlg).getByLabelText(messages.reception.addDoctorDialog.specialtyLabel),
      "Cardiology",
    );
    await user.click(
      within(addDlg).getByRole("button", {
        name: messages.reception.addDoctorDialog.submit,
      }),
    );
    expect(
      await within(await screen.findByTestId("doctor-row-12")).findByText(
        "Dr. Added",
      ),
    ).toBeInTheDocument();

    // Deactivate Dr. Renamed
    await user.click(
      within(screen.getByTestId("doctor-row-10")).getByRole("button", {
        name: messages.doctors.actions.deactivate,
      }),
    );
    const deactDlg = await screen.findByRole("dialog");
    const confirmDeactBtn = within(deactDlg).getByRole("button", {
      name: messages.doctors.deactivateDialog.confirm,
    });
    await waitFor(() => expect(confirmDeactBtn).toBeEnabled());
    await user.click(confirmDeactBtn);
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    // Return to Reception: Dr. Renamed is NOT in active booking dropdown, Dr. Added IS
    await user.click(screen.getByRole("link", { name: messages.shell.receptionNavLink }));
    const recDoctorSelectAfter = (await screen.findByLabelText(
      messages.reception.fields.doctor,
    )) as HTMLSelectElement;
    expect(
      await within(recDoctorSelectAfter).findByText(/Dr\. Added/),
    ).toBeInTheDocument();
    expect(
      within(recDoctorSelectAfter).queryByText(/Dr\. Original/),
    ).not.toBeInTheDocument();
    expect(
      within(recDoctorSelectAfter).queryByText(/Dr\. Renamed/),
    ).not.toBeInTheDocument();

    // Return to Billing: New bill dropdown omits Dr. Renamed and includes Dr. Added
    await user.click(screen.getByRole("link", { name: messages.shell.billingNavLink }));
    const newBillDoctorSelect = (await screen.findByLabelText(
      messages.billing.newBill.fields.doctor,
    )) as HTMLSelectElement;
    expect(
      await within(newBillDoctorSelect).findByText(/Dr\. Added/),
    ).toBeInTheDocument();
    expect(
      within(newBillDoctorSelect).queryByText(/Dr\. Renamed/),
    ).not.toBeInTheDocument();

    // Return to Payouts: shows Dr. Renamed (with Inactive) and Dr. Added, never Dr. Original
    await user.click(screen.getByRole("link", { name: messages.shell.payoutsNavLink }));
    expect(
      (await screen.findAllByText("Dr. Renamed")).length,
    ).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("Dr. Added").length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText("Dr. Original")).not.toBeInTheDocument();

    // Go back to Doctors and reactivate Dr. Renamed -> Reception/Billing reflect active again
    await user.click(screen.getByRole("link", { name: messages.shell.doctorsNavLink }));
    await user.click(
      within(await screen.findByTestId("doctor-row-10")).getByRole("button", {
        name: messages.doctors.actions.reactivate,
      }),
    );
    const reactDlg = await screen.findByRole("dialog");
    await user.click(
      within(reactDlg).getByRole("button", {
        name: messages.doctors.reactivateDialog.confirm,
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    await user.click(screen.getByRole("link", { name: messages.shell.receptionNavLink }));
    const recDoctorSelectReactivated = (await screen.findByLabelText(
      messages.reception.fields.doctor,
    )) as HTMLSelectElement;
    expect(
      within(recDoctorSelectReactivated).getByText(/Dr\. Renamed/),
    ).toBeInTheDocument();
  });

  it("handles MANAGER_ONLY_OPTION and MANAGER_ONLY (demoted user redirects to / keeping branch; still-manager shows banner with Retry) and 404 neutral notice + reload", async () => {
    const user = userEvent.setup();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const b2 = makeBranch(2, "BR2", "Westbay");
    let currentRole: "manager" | "receptionist" = "manager";

    const currentUserPayload = () =>
      makeUser({
        id: 2,
        role: currentRole,
        defaultBranchId: 2,
        branches: currentRole === "manager" ? [b1, b2] : [b1, b2],
      });

    let doctorsGetCount = 0;
    let patchErrorMode: "manager_only" | "not_found" = "manager_only";

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: currentUserPayload() });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, {
          branches: [b1, b2],
          defaultBranchId: 2,
        });
      }
      if (call.url.startsWith("/api/doctors?branchId=2&includeInactive=true")) {
        doctorsGetCount += 1;
        if (doctorsGetCount === 1) {
          return jsonResponse(403, {
            error: {
              code: "MANAGER_ONLY_OPTION",
              message: "This option is available to managers only",
            },
          });
        }
        if (doctorsGetCount === 2) {
          return jsonResponse(200, {
            doctors: [makeDoctor({ id: 40, name: "Dr. Westbay", active: true })],
          });
        }
        return jsonResponse(200, { doctors: [] });
      }
      if (call.url.startsWith("/api/doctors?branchId=1&includeInactive=true")) {
        return jsonResponse(200, {
          doctors: [makeDoctor({ id: 41, name: "Dr. Downtown", active: true })],
        });
      }
      if (call.url.startsWith("/api/doctors/40") && call.method === "PATCH") {
        if (patchErrorMode === "not_found") {
          return jsonResponse(404, {
            error: { code: "NOT_FOUND", message: "Resource not found" },
          });
        }
        return jsonResponse(403, {
          error: {
            code: "MANAGER_ONLY",
            message: "Only a manager can perform this action",
          },
        });
      }
      if (call.url.startsWith("/api/reservations")) {
        return jsonResponse(200, { reservations: [] });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    // 1. MANAGER_ONLY_OPTION while user is STILL manager -> stays on /doctors with banner and Retry, then Retry succeeds
    renderAppAt(["/doctors"]);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      messages.errors.MANAGER_ONLY_OPTION,
    );
    await user.click(screen.getByRole("button", { name: messages.app.retry }));
    expect(
      await within(await screen.findByTestId("doctor-row-40")).findByText(
        "Dr. Westbay",
      ),
    ).toBeInTheDocument();

    // 2. 404 on doctor mutation -> closes dialog, shows neutral notice, reloads list
    patchErrorMode = "not_found";
    await user.click(
      within(screen.getByTestId("doctor-row-40")).getByRole("button", {
        name: messages.doctors.actions.edit,
      }),
    );
    const editDlg1 = await screen.findByRole("dialog");
    const editSpec = within(editDlg1).getByLabelText(
      messages.doctors.editDialog.specialtyLabel,
    );
    await user.clear(editSpec);
    await user.type(editSpec, "Surgery");
    await user.click(
      within(editDlg1).getByRole("button", {
        name: messages.doctors.editDialog.submit,
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(
      await screen.findByText(messages.doctors.notices.doctorNotFound),
    ).toBeInTheDocument();

    // 3. Switch to branch 1, then demote user mid-session and trigger MANAGER_ONLY on PATCH -> redirects to / with neutral notice and KEEPS selected branch (BR1)
    await user.selectOptions(
      screen.getByLabelText(messages.branchSelector.label),
      "1",
    );
    const row41 = await screen.findByTestId("doctor-row-41");
    expect(screen.getByTestId("active-branch-header")).toHaveTextContent(
      "Downtown",
    );

    patchErrorMode = "manager_only";
    currentRole = "receptionist";
    await user.click(
      within(row41).getByRole("button", { name: messages.doctors.actions.edit }),
    );
    const editDlg2 = await screen.findByRole("dialog");
    const editName2 = within(editDlg2).getByLabelText(
      messages.doctors.editDialog.nameLabel,
    );
    await user.clear(editName2);
    await user.type(editName2, "Dr. Downtown Edited");

    // Mock PATCH /api/doctors/41 to return 403 MANAGER_ONLY
    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: currentUserPayload() });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1, b2], defaultBranchId: 2 });
      }
      if (call.url === "/api/doctors/41" && call.method === "PATCH") {
        return jsonResponse(403, {
          error: {
            code: "MANAGER_ONLY",
            message: "Only a manager can perform this action",
          },
        });
      }
      if (call.url.startsWith("/api/doctors")) {
        return jsonResponse(200, { doctors: [] });
      }
      if (call.url.startsWith("/api/reservations")) {
        return jsonResponse(200, { reservations: [] });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    await user.click(
      within(editDlg2).getByRole("button", {
        name: messages.doctors.editDialog.submit,
      }),
    );

    expect(
      await screen.findByText(messages.notices.managerAccessRemoved),
    ).toBeInTheDocument();
    expect(screen.getByTestId("active-branch-header")).toHaveTextContent(
      "Downtown",
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("clears state, closes open dialogs, and aborts in-flight requests on branch change, logout, and 401, and renders cleanly in RTL with zero storage/console leaks", async () => {
    applyDocumentLocale("ar");
    expect(document.documentElement.dir).toBe("rtl");

    const consoleInfoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    const consoleLogSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    const user = userEvent.setup();
    const b1 = makeBranch(1, "BR1", "الفرع الأول");
    const b2 = makeBranch(2, "BR2", "Westbay");
    const mgr = makeUser({
      id: 2,
      role: "manager",
      defaultBranchId: 1,
      branches: [b1, b2],
    });

    const pendingReportDeferred = createDeferred<Response>();
    let abortedOnBranchOrLogout = false;
    let return401OnPatch = false;

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: mgr });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1, b2], defaultBranchId: 1 });
      }
      if (call.url === "/api/doctors?branchId=1&includeInactive=true") {
        return jsonResponse(200, {
          doctors: [makeDoctor({ id: 60, name: "د. سلمى", active: true })],
        });
      }
      if (call.url === "/api/doctors?branchId=2&includeInactive=true") {
        return jsonResponse(200, {
          doctors: [makeDoctor({ id: 61, name: "Dr. Branch Two", active: true })],
        });
      }
      if (call.url.startsWith("/api/reports/payout-balances")) {
        call.signal?.addEventListener("abort", () => {
          abortedOnBranchOrLogout = true;
        });
        return await pendingReportDeferred.promise;
      }
      if (call.url === "/api/doctors/61" && call.method === "PATCH") {
        if (return401OnPatch) {
          return jsonResponse(401, {
            error: { code: "UNAUTHENTICATED", message: "Auth required" },
          });
        }
      }
      if (call.url === "/api/auth/logout") {
        return jsonResponse(200, { ok: true });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    const view1 = renderAppAt(["/doctors"]);
    const row60 = await screen.findByTestId("doctor-row-60");
    await user.click(
      within(row60).getByRole("button", {
        name: messages.doctors.actions.deactivate,
      }),
    );
    expect(await screen.findByRole("dialog")).toBeInTheDocument();

    // Branch change closes dialog, aborts balance check, and clears old branch doctors
    await user.selectOptions(
      screen.getByLabelText(messages.branchSelector.label),
      "2",
    );
    await waitFor(() => {
      expect(abortedOnBranchOrLogout).toBe(true);
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByText("د. سلمى")).not.toBeInTheDocument();
    expect(
      await within(await screen.findByTestId("doctor-row-61")).findByText(
        "Dr. Branch Two",
      ),
    ).toBeInTheDocument();

    // 401 on mutation closes dialog and navigates to /login
    return401OnPatch = true;
    await user.click(
      within(screen.getByTestId("doctor-row-61")).getByRole("button", {
        name: messages.doctors.actions.edit,
      }),
    );
    const dlg61 = await screen.findByRole("dialog");
    const spec61 = within(dlg61).getByLabelText(
      messages.doctors.editDialog.specialtyLabel,
    );
    await user.clear(spec61);
    await user.type(spec61, "Surgery");
    await user.click(
      within(dlg61).getByRole("button", {
        name: messages.doctors.editDialog.submit,
      }),
    );
    expect(
      await screen.findByRole("heading", { name: messages.login.title }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    view1.unmount();

    // Logout while a dialog is open and in-flight balance check is pending -> aborts request, closes dialog, goes to /login
    return401OnPatch = false;
    abortedOnBranchOrLogout = false;
    const pendingLogoutReport = createDeferred<Response>();
    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: mgr });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1, b2], defaultBranchId: 1 });
      }
      if (call.url === "/api/doctors?branchId=1&includeInactive=true") {
        return jsonResponse(200, {
          doctors: [makeDoctor({ id: 60, name: "د. سلمى", active: true })],
        });
      }
      if (call.url.startsWith("/api/reports/payout-balances")) {
        call.signal?.addEventListener("abort", () => {
          abortedOnBranchOrLogout = true;
        });
        return await pendingLogoutReport.promise;
      }
      if (call.url === "/api/auth/logout") {
        return jsonResponse(200, { ok: true });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    const view2 = renderAppAt(["/doctors"]);
    const row60Again = await screen.findByTestId("doctor-row-60");
    await user.click(
      within(row60Again).getByRole("button", {
        name: messages.doctors.actions.deactivate,
      }),
    );
    expect(await screen.findByRole("dialog")).toBeInTheDocument();

    // Logout button sits in header behind modal; trigger logout via Auth/header button directly
    const logoutBtn = screen.getByRole("button", {
      name: messages.shell.logoutButton,
    });
    await user.click(logoutBtn);
    await waitFor(() => {
      expect(abortedOnBranchOrLogout).toBe(true);
    });
    expect(
      await screen.findByRole("heading", { name: messages.login.title }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    view2.unmount();

    // AddDoctorDialog closes and aborts POST /api/doctors on branch change, 401, and logout
    let addPostAborted = false;
    let addPostMode: "pending" | "401" = "pending";
    const pendingAddPost = createDeferred<Response>();

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: mgr });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1, b2], defaultBranchId: 1 });
      }
      if (call.url === "/api/doctors?branchId=1&includeInactive=true") {
        return jsonResponse(200, { doctors: [] });
      }
      if (call.url === "/api/doctors?branchId=2&includeInactive=true") {
        return jsonResponse(200, { doctors: [] });
      }
      if (call.url === "/api/doctors" && call.method === "POST") {
        if (addPostMode === "401") {
          return jsonResponse(401, {
            error: { code: "UNAUTHENTICATED", message: "Auth required" },
          });
        }
        call.signal?.addEventListener("abort", () => {
          addPostAborted = true;
        });
        return await pendingAddPost.promise;
      }
      if (call.url === "/api/auth/logout") {
        return jsonResponse(200, { ok: true });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    const view3 = renderAppAt(["/doctors"]);
    await screen.findByText(messages.doctors.emptyState);
    await user.click(
      screen.getByRole("button", { name: messages.doctors.addButton }),
    );
    const addDlgBranch = await screen.findByRole("dialog");
    await user.type(
      within(addDlgBranch).getByLabelText(
        messages.reception.addDoctorDialog.nameLabel,
      ),
      "Dr. Aborted",
    );
    await user.type(
      within(addDlgBranch).getByLabelText(
        messages.reception.addDoctorDialog.specialtyLabel,
      ),
      "ENT",
    );
    await user.click(
      within(addDlgBranch).getByRole("button", {
        name: messages.reception.addDoctorDialog.submit,
      }),
    );
    await user.selectOptions(
      screen.getByLabelText(messages.branchSelector.label),
      "2",
    );
    await waitFor(() => {
      expect(addPostAborted).toBe(true);
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // 401 from AddDoctorDialog closes dialog and redirects to /login
    addPostMode = "401";
    await user.click(
      screen.getByRole("button", { name: messages.doctors.addButton }),
    );
    const addDlg401 = await screen.findByRole("dialog");
    await user.type(
      within(addDlg401).getByLabelText(
        messages.reception.addDoctorDialog.nameLabel,
      ),
      "Dr. SessionExpired",
    );
    await user.type(
      within(addDlg401).getByLabelText(
        messages.reception.addDoctorDialog.specialtyLabel,
      ),
      "ENT",
    );
    await user.click(
      within(addDlg401).getByRole("button", {
        name: messages.reception.addDoctorDialog.submit,
      }),
    );
    expect(
      await screen.findByRole("heading", { name: messages.login.title }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    view3.unmount();

    // Logout while AddDoctorDialog is open and submitting aborts POST /api/doctors
    addPostMode = "pending";
    addPostAborted = false;
    const pendingAddLogout = createDeferred<Response>();
    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: mgr });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1, b2], defaultBranchId: 1 });
      }
      if (call.url.startsWith("/api/doctors") && call.method === "GET") {
        return jsonResponse(200, { doctors: [] });
      }
      if (call.url === "/api/doctors" && call.method === "POST") {
        call.signal?.addEventListener("abort", () => {
          addPostAborted = true;
        });
        return await pendingAddLogout.promise;
      }
      if (call.url === "/api/auth/logout") {
        return jsonResponse(200, { ok: true });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/doctors"]);
    await screen.findByText(messages.doctors.emptyState);
    await user.click(
      screen.getByRole("button", { name: messages.doctors.addButton }),
    );
    const addDlgLogout = await screen.findByRole("dialog");
    await user.type(
      within(addDlgLogout).getByLabelText(
        messages.reception.addDoctorDialog.nameLabel,
      ),
      "Dr. LogoutAbort",
    );
    await user.type(
      within(addDlgLogout).getByLabelText(
        messages.reception.addDoctorDialog.specialtyLabel,
      ),
      "ENT",
    );
    await user.click(
      within(addDlgLogout).getByRole("button", {
        name: messages.reception.addDoctorDialog.submit,
      }),
    );
    await user.click(
      screen.getByRole("button", { name: messages.shell.logoutButton }),
    );
    await waitFor(() => {
      expect(addPostAborted).toBe(true);
    });
    expect(
      await screen.findByRole("heading", { name: messages.login.title }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    expect(window.localStorage?.length ?? 0).toBe(0);
    expect(window.sessionStorage?.length ?? 0).toBe(0);
    expect(consoleInfoSpy).not.toHaveBeenCalled();
    expect(consoleLogSpy).not.toHaveBeenCalled();
  });

  it("handles 403 MANAGER_ONLY during Deactivate payout-balance check (still-manager keeps dialog open with Retry and Confirm enabled; demoted redirects to / keeping branch)", async () => {
    const user = userEvent.setup();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const b2 = makeBranch(2, "BR2", "Westbay");
    let currentRole: "manager" | "receptionist" = "manager";

    const currentUser = () =>
      makeUser({
        id: 2,
        role: currentRole,
        defaultBranchId: 2,
        branches: [b1, b2],
      });

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: currentUser() });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1, b2], defaultBranchId: 2 });
      }
      if (call.url === "/api/doctors?branchId=2&includeInactive=true") {
        return jsonResponse(200, {
          doctors: [makeDoctor({ id: 70, name: "Dr. Check", active: true })],
        });
      }
      if (call.url.startsWith("/api/reports/payout-balances")) {
        return jsonResponse(403, {
          error: {
            code: "MANAGER_ONLY",
            message: "Only a manager can perform this action",
          },
        });
      }
      if (call.url.startsWith("/api/doctors")) {
        return jsonResponse(200, { doctors: [] });
      }
      if (call.url.startsWith("/api/reservations")) {
        return jsonResponse(200, { reservations: [] });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/doctors"]);
    const row70 = await screen.findByTestId("doctor-row-70");
    await user.click(
      within(row70).getByRole("button", {
        name: messages.doctors.actions.deactivate,
      }),
    );

    // 1. Still manager -> dialog stays open with error message, Retry, and Confirm enabled
    const dlg = await screen.findByRole("dialog");
    expect(
      await within(dlg).findByText(messages.doctors.deactivateDialog.checkFailed),
    ).toBeInTheDocument();
    expect(
      within(dlg).getByRole("button", {
        name: messages.doctors.deactivateDialog.confirm,
      }),
    ).toBeEnabled();

    // 2. Demoted -> Retry hits 403 MANAGER_ONLY -> /auth/me confirms demotion -> closes dialog, redirects to / with neutral notice keeping BR2
    currentRole = "receptionist";
    await user.click(
      within(dlg).getByRole("button", { name: messages.app.retry }),
    );
    expect(
      await screen.findByText(messages.notices.managerAccessRemoved),
    ).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByTestId("active-branch-header")).toHaveTextContent(
      "Westbay",
    );
  });

  it("displays independent owed (500 EGP) and overpaid (120 EGP) warnings in order without netting (380 EGP), covers single/zero balance cases, and keeps Deactivate enabled", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-09T10:00:00Z"));
    const expectedToDate = getCairoTodayDate();
    expect(expectedToDate).toBe("2026-12-09");
    const expectedFromDate = "2025-12-09";

    const user = userEvent.setup();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const mgr = makeUser({
      id: 2,
      role: "manager",
      defaultBranchId: 1,
      branches: [b1],
    });

    const docBoth = makeDoctor({ id: 81, name: "Dr. Both Balances", active: true });
    const docOwedOnly = makeDoctor({ id: 82, name: "Dr. Owed Only", active: true });
    const docOverpaidOnly = makeDoctor({ id: 83, name: "Dr. Overpaid Only", active: true });
    const docBothZero = makeDoctor({ id: 84, name: "Dr. Settled Zero", active: true });
    let doctorList: Doctor[] = [docBoth, docOwedOnly, docOverpaidOnly, docBothZero];

    const balanceRowsByDoctorId: Record<
      number,
      PayoutBalancesReportResponse["byDoctor"][number]
    > = {
      81: {
        branchId: 1,
        branchCode: "BR1",
        doctorId: 81,
        doctorName: "Dr. Both Balances",
        doctorActive: true,
        owedAmount: 620,
        paidAmount: 240,
        outstandingAmount: 500,
        overpaidAmount: 120,
        openDateCount: 1,
        oldestOpenDate: expectedToDate,
        dates: [],
      },
      82: {
        branchId: 1,
        branchCode: "BR1",
        doctorId: 82,
        doctorName: "Dr. Owed Only",
        doctorActive: true,
        owedAmount: 500,
        paidAmount: 0,
        outstandingAmount: 500,
        overpaidAmount: 0,
        openDateCount: 1,
        oldestOpenDate: expectedToDate,
        dates: [],
      },
      83: {
        branchId: 1,
        branchCode: "BR1",
        doctorId: 83,
        doctorName: "Dr. Overpaid Only",
        doctorActive: true,
        owedAmount: 0,
        paidAmount: 120,
        outstandingAmount: 0,
        overpaidAmount: 120,
        openDateCount: 0,
        oldestOpenDate: null,
        dates: [],
      },
      84: {
        branchId: 1,
        branchCode: "BR1",
        doctorId: 84,
        doctorName: "Dr. Settled Zero",
        doctorActive: true,
        owedAmount: 400,
        paidAmount: 400,
        outstandingAmount: 0,
        overpaidAmount: 0,
        openDateCount: 0,
        oldestOpenDate: null,
        dates: [],
      },
    };

    const { calls } = installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: mgr });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url === "/api/doctors?branchId=1&includeInactive=true") {
        return jsonResponse(200, { doctors: doctorList });
      }
      if (call.url.startsWith("/api/reports/payout-balances")) {
        return jsonResponse(
          200,
          makePayoutBalancesReport(
            1,
            expectedFromDate,
            expectedToDate,
            Object.values(balanceRowsByDoctorId),
          ),
        );
      }
      if (call.url === "/api/doctors/81" && call.method === "PATCH") {
        doctorList = doctorList.map((d) =>
          d.id === 81 ? { ...d, active: false } : d,
        );
        return jsonResponse(200, { doctor: { ...docBoth, active: false } });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/doctors"]);

    // 1. Outstanding-only (500, 0)
    await user.click(
      within(await screen.findByTestId("doctor-row-82")).getByRole("button", {
        name: messages.doctors.actions.deactivate,
      }),
    );
    const owedDlg = await screen.findByRole("dialog");
    const owedOnlyMatches = await within(owedDlg).findAllByText(
      (_, node) =>
        node?.tagName.toLowerCase() === "p" &&
        node.textContent ===
          "This doctor is still owed 500 EGP for the last 366 days. Deactivating does not pay or cancel this balance.",
    );
    expect(owedOnlyMatches).toHaveLength(1);
    expect(within(owedDlg).getByText("500 EGP")).toHaveAttribute("dir", "ltr");
    expect(
      within(owedDlg).queryByText(/This doctor was overpaid by/),
    ).not.toBeInTheDocument();
    expect(
      within(owedDlg).queryByText(
        messages.doctors.deactivateDialog.noUnpaidBalance,
      ),
    ).not.toBeInTheDocument();
    expect(
      within(owedDlg).getByRole("button", {
        name: messages.doctors.deactivateDialog.confirm,
      }),
    ).toBeEnabled();
    await user.click(within(owedDlg).getByText(messages.app.cancel));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    // 2. Overpaid-only (0, 120)
    await user.click(
      within(screen.getByTestId("doctor-row-83")).getByRole("button", {
        name: messages.doctors.actions.deactivate,
      }),
    );
    const overpaidDlg = await screen.findByRole("dialog");
    const overpaidOnlyMatches = await within(overpaidDlg).findAllByText(
      (_, node) =>
        node?.tagName.toLowerCase() === "p" &&
        node.textContent ===
          "This doctor was overpaid by 120 EGP in the last 366 days.",
    );
    expect(overpaidOnlyMatches).toHaveLength(1);
    expect(within(overpaidDlg).getByText("120 EGP")).toHaveAttribute(
      "dir",
      "ltr",
    );
    expect(
      within(overpaidDlg).queryByText(/This doctor is still owed/),
    ).not.toBeInTheDocument();
    expect(
      within(overpaidDlg).queryByText(
        messages.doctors.deactivateDialog.noUnpaidBalance,
      ),
    ).not.toBeInTheDocument();
    expect(
      within(overpaidDlg).getByRole("button", {
        name: messages.doctors.deactivateDialog.confirm,
      }),
    ).toBeEnabled();
    await user.click(within(overpaidDlg).getByText(messages.app.cancel));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    // 3. Both-zero settled row (0, 0)
    await user.click(
      within(screen.getByTestId("doctor-row-84")).getByRole("button", {
        name: messages.doctors.actions.deactivate,
      }),
    );
    const zeroDlg = await screen.findByRole("dialog");
    const zeroMatches = await within(zeroDlg).findAllByText(
      messages.doctors.deactivateDialog.noUnpaidBalance,
    );
    expect(zeroMatches).toHaveLength(1);
    expect(
      within(zeroDlg).queryByText(/This doctor is still owed/),
    ).not.toBeInTheDocument();
    expect(
      within(zeroDlg).queryByText(/This doctor was overpaid by/),
    ).not.toBeInTheDocument();
    expect(
      within(zeroDlg).getByRole("button", {
        name: messages.doctors.deactivateDialog.confirm,
      }),
    ).toBeEnabled();
    await user.click(within(zeroDlg).getByText(messages.app.cancel));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    // 4. Simultaneous outstanding 500 AND overpaid 120: both warnings once, owed first then overpaid, no 380 EGP net, no "No unpaid balance", Confirm enabled & actually deactivates
    await user.click(
      within(screen.getByTestId("doctor-row-81")).getByRole("button", {
        name: messages.doctors.actions.deactivate,
      }),
    );
    const bothDlg = await screen.findByRole("dialog");

    const owedNodes = await within(bothDlg).findAllByText(
      (_, node) =>
        node?.tagName.toLowerCase() === "p" &&
        node.textContent ===
          "This doctor is still owed 500 EGP for the last 366 days. Deactivating does not pay or cancel this balance.",
    );
    const overpaidNodes = within(bothDlg).getAllByText(
      (_, node) =>
        node?.tagName.toLowerCase() === "p" &&
        node.textContent ===
          "This doctor was overpaid by 120 EGP in the last 366 days.",
    );
    expect(owedNodes).toHaveLength(1);
    expect(overpaidNodes).toHaveLength(1);

    expect(within(bothDlg).getByText("500 EGP")).toHaveAttribute("dir", "ltr");
    expect(within(bothDlg).getByText("120 EGP")).toHaveAttribute("dir", "ltr");
    expect(bothDlg).not.toHaveTextContent("380 EGP");
    expect(
      within(bothDlg).queryByText(
        messages.doctors.deactivateDialog.noUnpaidBalance,
      ),
    ).not.toBeInTheDocument();

    // Verify reading order: owed paragraph strictly precedes overpaid paragraph
    const positionMask = owedNodes[0]!.compareDocumentPosition(overpaidNodes[0]!);
    expect(Boolean(positionMask & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    const dialogText = bothDlg.textContent ?? "";
    expect(dialogText.indexOf("500 EGP")).toBeLessThan(
      dialogText.indexOf("120 EGP"),
    );

    const confirmBtn = within(bothDlg).getByRole("button", {
      name: messages.doctors.deactivateDialog.confirm,
    });
    expect(confirmBtn).toBeEnabled();
    await user.click(confirmBtn);

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    const deactivatePatch = calls.find(
      (c) => c.url === "/api/doctors/81" && c.method === "PATCH",
    );
    expect(JSON.parse(deactivatePatch?.bodyText ?? "{}")).toEqual({
      branchId: 1,
      active: false,
    });
    expect(
      within(screen.getByTestId("doctor-row-81")).getByText("Inactive"),
    ).toBeInTheDocument();
  });

  it("renders simultaneous owed (500 EGP) and overpaid (120 EGP) warnings cleanly in RTL with dir='ltr' amounts and no netting", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-09T10:00:00Z"));
    const expectedToDate = getCairoTodayDate();
    const expectedFromDate = "2025-12-09";

    applyDocumentLocale("ar");
    expect(document.documentElement.dir).toBe("rtl");

    const user = userEvent.setup();
    const b1 = makeBranch(1, "BR1", "الفرع الرئيسي");
    const mgr = makeUser({
      id: 2,
      role: "manager",
      defaultBranchId: 1,
      branches: [b1],
    });

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: mgr });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url === "/api/doctors?branchId=1&includeInactive=true") {
        return jsonResponse(200, {
          doctors: [makeDoctor({ id: 91, name: "د. نادية Karim", active: true })],
        });
      }
      if (call.url.startsWith("/api/reports/payout-balances")) {
        return jsonResponse(
          200,
          makePayoutBalancesReport(1, expectedFromDate, expectedToDate, [
            {
              branchId: 1,
              branchCode: "BR1",
              doctorId: 91,
              doctorName: "د. نادية Karim",
              doctorActive: true,
              owedAmount: 620,
              paidAmount: 240,
              outstandingAmount: 500,
              overpaidAmount: 120,
              openDateCount: 1,
              oldestOpenDate: expectedToDate,
              dates: [],
            },
          ]),
        );
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/doctors"]);
    await user.click(
      within(await screen.findByTestId("doctor-row-91")).getByRole("button", {
        name: messages.doctors.actions.deactivate,
      }),
    );

    const dlg = await screen.findByRole("dialog");
    const owedNodes = await within(dlg).findAllByText(
      (_, node) =>
        node?.tagName.toLowerCase() === "p" &&
        node.textContent ===
          "This doctor is still owed 500 EGP for the last 366 days. Deactivating does not pay or cancel this balance.",
    );
    const overpaidNodes = within(dlg).getAllByText(
      (_, node) =>
        node?.tagName.toLowerCase() === "p" &&
        node.textContent ===
          "This doctor was overpaid by 120 EGP in the last 366 days.",
    );
    expect(owedNodes).toHaveLength(1);
    expect(overpaidNodes).toHaveLength(1);
    expect(within(dlg).getByText("500 EGP")).toHaveAttribute("dir", "ltr");
    expect(within(dlg).getByText("120 EGP")).toHaveAttribute("dir", "ltr");
    expect(dlg).not.toHaveTextContent("380 EGP");
    expect(
      within(dlg).queryByText(messages.doctors.deactivateDialog.noUnpaidBalance),
    ).not.toBeInTheDocument();
    const pos = owedNodes[0]!.compareDocumentPosition(overpaidNodes[0]!);
    expect(Boolean(pos & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    expect(
      within(dlg).getByRole("button", {
        name: messages.doctors.deactivateDialog.confirm,
      }),
    ).toBeEnabled();
  });
});

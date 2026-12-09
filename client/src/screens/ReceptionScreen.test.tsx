import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import type { Doctor, Reservation } from "../api/types";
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

function makeReservation(overrides: Partial<Reservation> = {}): Reservation {
  return {
    id: 100,
    reference: "BR1-2026-0001",
    doctorId: 1,
    patientName: "Mona Adel",
    phone: "01012345678",
    date: getCairoTodayDate(),
    time: "14:30",
    room: "Room 2",
    status: "booked",
    ...overrides,
  };
}

function renderAppAt(initialEntries: string[] = ["/"]) {
  return render(
    <MemoryRouter initialEntries={initialEntries}>
      <AppShell />
    </MemoryRouter>,
  );
}

describe("ReceptionScreen inside WorkspaceShell", () => {
  it("lands receptionist on Reception screen after login, loads active doctors only, and hides Users nav link", async () => {
    const user = userEvent.setup();
    const today = getCairoTodayDate();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const recUser = makeUser({
      id: 2,
      username: "rec1",
      role: "receptionist",
      defaultBranchId: 1,
      branches: [b1],
    });
    let signedIn = false;

    const { calls } = installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        if (!signedIn) {
          return jsonResponse(401, {
            error: { code: "UNAUTHENTICATED", message: "Auth required" },
          });
        }
        return jsonResponse(200, { user: recUser });
      }
      if (call.url === "/api/auth/login") {
        signedIn = true;
        return jsonResponse(200, { user: recUser });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url.startsWith("/api/doctors")) {
        return jsonResponse(200, { doctors: [makeDoctor()] });
      }
      if (call.url.startsWith("/api/reservations")) {
        return jsonResponse(200, {
          reservations: [makeReservation({ date: today })],
        });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/"]);

    await user.type(
      await screen.findByLabelText(messages.login.usernameLabel),
      "rec1",
    );
    await user.type(
      screen.getByLabelText(messages.login.passwordLabel),
      "StrongPass-123",
    );
    await user.click(screen.getByRole("button", { name: messages.login.submit }));

    expect(
      await screen.findByRole("heading", { name: messages.reception.pageTitle }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: messages.shell.usersNavLink }),
    ).not.toBeInTheDocument();

    await waitFor(() => {
      const doctorCalls = calls.filter((c) => c.url.startsWith("/api/doctors"));
      expect(doctorCalls).toHaveLength(1);
      expect(doctorCalls[0]?.url).toBe("/api/doctors?branchId=1");
      expect(doctorCalls[0]?.url).not.toContain("includeInactive");

      const resCalls = calls.filter((c) => c.url.startsWith("/api/reservations"));
      expect(resCalls).toHaveLength(1);
      expect(resCalls[0]?.url).toBe(`/api/reservations?branchId=1&date=${today}`);
    });
    expect(await screen.findByText("Mona Adel")).toBeInTheDocument();
  });

  it("handles manager default branch, manager with no selected branch, user with no branches, Users link, and refresh on '/'", async () => {
    const user = userEvent.setup();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const b2 = makeBranch(2, "BR2", "Westbay");

    // 1. Manager with defaultBranchId=1 lands directly on Reception screen (and keeps Users link)
    const managerWithDefault = makeUser({
      id: 1,
      role: "manager",
      defaultBranchId: 1,
      branches: [b1, b2],
    });
    const { calls: mgrCalls } = installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: managerWithDefault });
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
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    const view1 = renderAppAt(["/"]);
    expect(
      await screen.findByRole("heading", { name: messages.reception.pageTitle }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: messages.shell.usersNavLink }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(
        mgrCalls.some((c) => c.url === "/api/doctors?branchId=1&includeInactive=true"),
      ).toBe(true);
    });
    expect(
      await within(
        screen.getByLabelText(messages.reception.fields.doctor),
      ).findByRole("option", { name: /Dr\. Ahmed Hassan/ }),
    ).toBeInTheDocument();
    expect(
      await screen.findByText(messages.reception.states.emptySchedule),
    ).toBeInTheDocument();
    view1.unmount();

    // 2. Manager with defaultBranchId=null and >1 branches sees prompt and makes ZERO doctor/reservation requests
    const managerNoDefault = makeUser({
      id: 1,
      role: "manager",
      defaultBranchId: null,
      branches: [b1, b2],
    });
    const { calls: promptCalls } = installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: managerNoDefault });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1, b2], defaultBranchId: null });
      }
      if (call.url.startsWith("/api/doctors")) {
        return jsonResponse(200, { doctors: [makeDoctor()] });
      }
      if (call.url.startsWith("/api/reservations")) {
        return jsonResponse(200, { reservations: [] });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    const view2 = renderAppAt(["/"]);
    expect(
      await screen.findByText(messages.shell.selectBranchPrompt),
    ).toBeInTheDocument();
    expect(
      promptCalls.filter(
        (c) =>
          c.url.startsWith("/api/doctors") || c.url.startsWith("/api/reservations"),
      ),
    ).toHaveLength(0);

    await user.selectOptions(
      screen.getByLabelText(messages.branchSelector.label),
      "2",
    );
    expect(
      await screen.findByRole("heading", { name: messages.reception.pageTitle }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(
        promptCalls.some(
          (c) => c.url === "/api/doctors?branchId=2&includeInactive=true",
        ),
      ).toBe(true);
    });
    expect(
      await within(
        screen.getByLabelText(messages.reception.fields.doctor),
      ).findByRole("option", { name: /Dr\. Ahmed Hassan/ }),
    ).toBeInTheDocument();
    expect(
      await screen.findByText(messages.reception.states.emptySchedule),
    ).toBeInTheDocument();
    view2.unmount();

    // 3. User with no branches sees empty branches notice and makes ZERO data requests
    const noBranchUser = makeUser({
      id: 3,
      role: "receptionist",
      defaultBranchId: null,
      branches: [],
    });
    const { calls: emptyCalls } = installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: noBranchUser });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [], defaultBranchId: null });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/"]);
    expect(
      await screen.findByText(messages.shell.noBranchesMessage),
    ).toBeInTheDocument();
    expect(
      emptyCalls.filter(
        (c) =>
          c.url.startsWith("/api/doctors") || c.url.startsWith("/api/reservations"),
      ),
    ).toHaveLength(0);
  });

  it("syncs booking date until manually edited, enforces min date, sends 24h time without step, displays dir='auto'/'ltr', and handles validation & server field errors", async () => {
    const user = userEvent.setup();
    const today = getCairoTodayDate();
    const tomorrow = addDaysToIsoDate(today, 1);
    const dayAfter = addDaysToIsoDate(today, 2);

    const b1 = makeBranch(1, "BR1", "Downtown");
    const recUser = makeUser({ role: "receptionist", branches: [b1] });
    const d1 = makeDoctor({ id: 1, name: "د. علي", specialty: "باطنة" });
    const d2 = makeDoctor({ id: 2, name: "Dr. Sara", specialty: "Dental" });

    let doctorsFetchCount = 0;
    let createCalls = 0;
    const bookingDeferred = createDeferred<Response>();

    const { calls } = installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: recUser });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url.startsWith("/api/doctors")) {
        doctorsFetchCount += 1;
        if (doctorsFetchCount === 1) {
          return jsonResponse(200, { doctors: [d1, d2] });
        }
        // d2 became inactive on reload
        return jsonResponse(200, { doctors: [d1] });
      }
      if (call.url.startsWith("/api/reservations") && call.method === "GET") {
        return jsonResponse(200, {
          reservations: [
            makeReservation({
              id: 50,
              reference: "BR1-2026-0050",
              doctorId: 1,
              patientName: "أحمد Mohamed",
              phone: "01099887766",
              date: today,
              time: "11:00",
              room: "غرفة 3",
              status: "booked",
            }),
          ],
        });
      }
      if (call.url === "/api/reservations" && call.method === "POST") {
        createCalls += 1;
        if (createCalls === 1) {
          return await bookingDeferred.promise;
        }
        return jsonResponse(400, {
          error: {
            code: "RESERVATION_TOO_FAR_AHEAD",
            message: "Reservation date cannot be more than one year ahead",
          },
        });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/"]);

    const doctorSelect = (await screen.findByLabelText(
      messages.reception.fields.doctor,
    )) as HTMLSelectElement;
    await within(doctorSelect).findByRole("option", { name: /Dr\. Sara/ });
    const bookingDateInput = screen.getByLabelText(
      messages.reception.fields.date,
    ) as HTMLInputElement;
    const timeInput = screen.getByLabelText(
      messages.reception.fields.time,
    ) as HTMLInputElement;
    const patientInput = screen.getByLabelText(
      messages.reception.fields.patientName,
    ) as HTMLInputElement;
    const phoneInput = screen.getByLabelText(
      messages.reception.fields.phone,
    ) as HTMLInputElement;
    const roomInput = screen.getByLabelText(
      messages.reception.fields.room,
    ) as HTMLInputElement;

    // Direction attributes & native time input contract
    expect(bookingDateInput).toHaveAttribute("min", today);
    expect(bookingDateInput.value).toBe(today);
    expect(timeInput.type).toBe("time");
    expect(timeInput).not.toHaveAttribute("step");
    expect(patientInput).toHaveAttribute("dir", "auto");
    expect(phoneInput).toHaveAttribute("dir", "ltr");

    const scheduleName = await screen.findByText("أحمد Mohamed");
    expect(scheduleName.tagName.toLowerCase()).toBe("bdi");
    expect(scheduleName).toHaveAttribute("dir", "auto");
    expect(screen.getByText("01099887766")).toHaveAttribute("dir", "ltr");
    expect(screen.getByText("BR1-2026-0050")).toHaveAttribute("dir", "ltr");

    // Next day updates booking date while not manually edited
    await user.click(
      screen.getByRole("button", { name: messages.reception.buttons.nextDay }),
    );
    expect(bookingDateInput.value).toBe(tomorrow);

    // Manually editing booking date stops automatic sync from schedule date changes
    fireEvent.change(bookingDateInput, { target: { value: dayAfter } });
    expect(bookingDateInput.value).toBe(dayAfter);

    await user.click(
      screen.getByRole("button", { name: messages.reception.buttons.today }),
    );
    expect(bookingDateInput.value).toBe(dayAfter);

    // Client validation focuses first errored field
    const submitBtn = screen.getByRole("button", {
      name: messages.reception.buttons.bookAppointment,
    });
    await user.click(submitBtn);
    expect(
      screen.getByText(messages.reception.validation.doctorRequired),
    ).toBeInTheDocument();
    expect(document.activeElement).toBe(doctorSelect);

    // Fill form and test double-submit prevention + DOCTOR_INACTIVE reload
    await user.selectOptions(doctorSelect, "2");
    fireEvent.change(timeInput, { target: { value: "16:45" } });
    await user.type(patientInput, "Youssef Ali");
    await user.type(phoneInput, "01012345678");
    await user.type(roomInput, "202");

    await user.click(submitBtn);
    await user.click(submitBtn);

    const postCalls = calls.filter(
      (c) => c.url === "/api/reservations" && c.method === "POST",
    );
    expect(postCalls).toHaveLength(1);
    expect(JSON.parse(postCalls[0]?.bodyText ?? "{}")).toEqual({
      branchId: 1,
      doctorId: 2,
      patientName: "Youssef Ali",
      phone: "01012345678",
      date: dayAfter,
      time: "16:45",
      room: "202",
    });
    expect(submitBtn).toBeDisabled();

    // Resolve with DOCTOR_INACTIVE -> keeps typed fields, refreshes doctors, clears inactive selection, shows notice
    bookingDeferred.resolve(
      jsonResponse(409, {
        error: {
          code: "DOCTOR_INACTIVE",
          message: "Doctor is inactive",
        },
      }),
    );

    expect(
      await screen.findByText(messages.errors.DOCTOR_INACTIVE),
    ).toBeInTheDocument();
    expect(
      await screen.findByText(
        messages.reception.states.selectedDoctorBecameInactive,
      ),
    ).toBeInTheDocument();
    expect(doctorSelect.value).toBe("");
    expect(patientInput.value).toBe("Youssef Ali");
    expect(phoneInput.value).toBe("01012345678");
    expect(timeInput.value).toBe("16:45");
    await waitFor(() => {
      expect(document.activeElement).toBe(doctorSelect);
    });

    // Select active doctor and verify RESERVATION_TOO_FAR_AHEAD attaches to date field and focuses date
    await user.selectOptions(doctorSelect, "1");
    await user.click(submitBtn);

    expect(
      await screen.findByText(messages.errors.RESERVATION_TOO_FAR_AHEAD),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(document.activeElement).toBe(bookingDateInput);
    });
    expect(patientInput.value).toBe("Youssef Ali");
  });

  it("jumps schedule on booking success, resets hiding filters, shows PII-free banner, highlights new row, and clears banner on next action", async () => {
    const user = userEvent.setup();
    const today = getCairoTodayDate();
    const nextWeek = addDaysToIsoDate(today, 7);

    const b1 = makeBranch(1, "BR1", "Downtown");
    const recUser = makeUser({ role: "receptionist", branches: [b1] });
    const d1 = makeDoctor({ id: 1, name: "Dr. One", specialty: "Cardiology" });
    const d2 = makeDoctor({ id: 2, name: "Dr. Two", specialty: "ENT" });

    const createdBooking = makeReservation({
      id: 777,
      reference: "BR1-2026-0777",
      doctorId: 2,
      patientName: "Confidential Patient",
      phone: "01122334455",
      date: nextWeek,
      time: "18:15",
      room: "Suite 4",
      status: "booked",
    });

    const { calls } = installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: recUser });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url.startsWith("/api/doctors")) {
        return jsonResponse(200, { doctors: [d1, d2] });
      }
      if (call.url === "/api/reservations" && call.method === "POST") {
        return jsonResponse(201, { reservation: createdBooking });
      }
      if (call.url.startsWith("/api/reservations") && call.method === "GET") {
        if (call.url.includes(`date=${nextWeek}`) && !call.url.includes("doctorId=")) {
          return jsonResponse(200, { reservations: [createdBooking] });
        }
        return jsonResponse(200, { reservations: [] });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/"]);

    const doctorFilter = (await screen.findByLabelText(
      messages.reception.filters.doctorLabel,
    )) as HTMLSelectElement;
    await within(doctorFilter).findByRole("option", { name: /Dr\. One/ });

    // Filter schedule to Doctor 1 & Status cancelled so booking for Doctor 2 would be hidden
    await user.selectOptions(doctorFilter, "1");
    await user.selectOptions(
      screen.getByLabelText(messages.reception.filters.statusLabel),
      "cancelled",
    );

    const doctorSelect = screen.getByLabelText(
      messages.reception.fields.doctor,
    ) as HTMLSelectElement;
    const bookingDateInput = screen.getByLabelText(
      messages.reception.fields.date,
    ) as HTMLInputElement;
    const timeInput = screen.getByLabelText(
      messages.reception.fields.time,
    ) as HTMLInputElement;
    const patientInput = screen.getByLabelText(
      messages.reception.fields.patientName,
    ) as HTMLInputElement;
    const phoneInput = screen.getByLabelText(
      messages.reception.fields.phone,
    ) as HTMLInputElement;

    await user.selectOptions(doctorSelect, "2");
    fireEvent.change(bookingDateInput, { target: { value: nextWeek } });
    fireEvent.change(timeInput, { target: { value: "18:15" } });
    await user.type(patientInput, "Confidential Patient");
    await user.type(phoneInput, "01122334455");

    await user.click(
      screen.getByRole("button", {
        name: messages.reception.buttons.bookAppointment,
      }),
    );

    // Form cleared & focus returned to doctor select
    await waitFor(() => {
      expect(doctorSelect.value).toBe("");
    });
    expect(patientInput.value).toBe("");
    expect(phoneInput.value).toBe("");
    expect(timeInput.value).toBe("");
    await waitFor(() => {
      expect(document.activeElement).toBe(doctorSelect);
    });

    // Polite success banner shows reference (dir="ltr"), date, time, filter-reset note, and NO patient name/phone
    const bannerText = await screen.findByText(/Booking created for/);
    const liveStatus = bannerText.closest("[role='status']")!;
    expect(liveStatus).toHaveAttribute("aria-live", "polite");
    expect(liveStatus).toHaveTextContent("BR1-2026-0777");
    expect(liveStatus).toHaveTextContent(nextWeek);
    expect(liveStatus).toHaveTextContent("18:15");
    expect(liveStatus).toHaveTextContent(
      messages.reception.notices.bookingCreatedFiltersReset,
    );
    expect(liveStatus).not.toHaveTextContent("Confidential Patient");
    expect(liveStatus).not.toHaveTextContent("01122334455");

    // Filters were reset and schedule jumped to nextWeek & reloaded from server
    expect(
      (
        screen.getByLabelText(
          messages.reception.filters.doctorLabel,
        ) as HTMLSelectElement
      ).value,
    ).toBe("");
    expect(
      (
        screen.getByLabelText(
          messages.reception.filters.statusLabel,
        ) as HTMLSelectElement
      ).value,
    ).toBe("all");
    expect(
      (
        screen.getByLabelText(
          messages.reception.filters.dateLabel,
        ) as HTMLInputElement
      ).value,
    ).toBe(nextWeek);
    await waitFor(() => {
      expect(
        calls.some(
          (c) =>
            c.method === "GET" &&
            c.url === `/api/reservations?branchId=1&date=${nextWeek}`,
        ),
      ).toBe(true);
    });

    // New row is highlighted with "New" label
    expect(
      await screen.findByText(messages.reception.badges.newBooking),
    ).toBeInTheDocument();

    // Next action clears the success banner
    await user.type(patientInput, "Next Patient");
    expect(screen.queryByText("BR1-2026-0777", { selector: "span.font-mono.font-semibold" })).not.toBeInTheDocument();
  });

  it("handles 409 SLOT_TAKEN on same and different dates, highlights & announces conflict without PII, handles missing row, and clicking a taken row never fills form", async () => {
    const user = userEvent.setup();
    const today = getCairoTodayDate();
    const otherDate = addDaysToIsoDate(today, 3);

    const b1 = makeBranch(1, "BR1", "Downtown");
    const recUser = makeUser({ role: "receptionist", branches: [b1] });
    const d1 = makeDoctor({ id: 1, name: "Dr. Khaled", specialty: "Ortho" });

    const takenSameDate = makeReservation({
      id: 301,
      reference: "BR1-2026-0301",
      doctorId: 1,
      patientName: "Secret Existing Patient",
      phone: "01234567890",
      date: today,
      time: "15:00",
      status: "booked",
    });

    const takenOtherDate = makeReservation({
      id: 302,
      reference: "BR1-2026-0302",
      doctorId: 1,
      patientName: "Other Secret Patient",
      phone: "01555555555",
      date: otherDate,
      time: "17:30",
      status: "booked",
    });

    let postCount = 0;

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: recUser });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url.startsWith("/api/doctors")) {
        return jsonResponse(200, { doctors: [d1] });
      }
      if (call.url === "/api/reservations" && call.method === "POST") {
        postCount += 1;
        return jsonResponse(409, {
          error: {
            code: "SLOT_TAKEN",
            message: "This doctor is already booked for the selected date and time",
          },
        });
      }
      if (call.url.startsWith("/api/reservations") && call.method === "GET") {
        if (call.url.includes(`date=${otherDate}`)) {
          // 2nd POST returns matching row; 3rd POST returns empty to test missing conflict row
          if (postCount >= 3) {
            return jsonResponse(200, { reservations: [] });
          }
          return jsonResponse(200, { reservations: [takenOtherDate] });
        }
        return jsonResponse(200, { reservations: [takenSameDate] });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/"]);

    const doctorSelect = (await screen.findByLabelText(
      messages.reception.fields.doctor,
    )) as HTMLSelectElement;
    await within(doctorSelect).findByRole("option", { name: /Dr\. Khaled/ });
    const bookingDateInput = screen.getByLabelText(
      messages.reception.fields.date,
    ) as HTMLInputElement;
    const timeInput = screen.getByLabelText(
      messages.reception.fields.time,
    ) as HTMLInputElement;
    const patientInput = screen.getByLabelText(
      messages.reception.fields.patientName,
    ) as HTMLInputElement;
    const phoneInput = screen.getByLabelText(
      messages.reception.fields.phone,
    ) as HTMLInputElement;
    const submitBtn = screen.getByRole("button", {
      name: messages.reception.buttons.bookAppointment,
    });

    // Case 1: SLOT_TAKEN on same date
    await user.selectOptions(doctorSelect, "1");
    fireEvent.change(timeInput, { target: { value: "15:00" } });
    await user.type(patientInput, "New Caller");
    await user.type(phoneInput, "01011112222");
    await user.click(submitBtn);

    expect(await screen.findByText(messages.errors.SLOT_TAKEN)).toBeInTheDocument();
    await waitFor(() => {
      expect(document.activeElement).toBe(timeInput);
    });
    expect(patientInput.value).toBe("New Caller");
    expect(phoneInput.value).toBe("01011112222");
    expect(timeInput.value).toBe("15:00");
    expect(postCount).toBe(1); // Never auto-retries

    const takenBadge = await screen.findByText(
      messages.reception.badges.takenSlot,
    );
    expect(takenBadge).toBeInTheDocument();
    const announcement = screen.getByText(
      messages.reception.notices.slotTakenAnnouncement("15:00"),
    );
    expect(announcement).toBeInTheDocument();
    expect(announcement).not.toHaveTextContent("Secret Existing Patient");

    // Clicking the taken row selects/highlights it and NEVER fills the booking form
    const takenRow = takenBadge.closest("li")!;
    await user.click(takenRow);
    expect(patientInput.value).toBe("New Caller");
    expect(phoneInput.value).toBe("01011112222");
    expect(timeInput.value).toBe("15:00");

    // Case 2: SLOT_TAKEN on a different date -> switches schedule date and highlights conflict
    fireEvent.change(bookingDateInput, { target: { value: otherDate } });
    fireEvent.change(timeInput, { target: { value: "17:30" } });
    await user.click(submitBtn);

    await waitFor(() => {
      expect(
        (
          screen.getByLabelText(
            messages.reception.filters.dateLabel,
          ) as HTMLInputElement
        ).value,
      ).toBe(otherDate);
    });
    expect(
      await screen.findByText(
        messages.reception.notices.slotTakenAnnouncement("17:30"),
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("Other Secret Patient")).toBeInTheDocument();

    // Case 3: SLOT_TAKEN when reloaded schedule does not show conflicting row -> neutral refresh notice
    await user.click(submitBtn);
    expect(
      await screen.findByText(messages.reception.notices.slotTakenNotFound),
    ).toBeInTheDocument();
  });

  it("handles Add Doctor dialog validation, 409 DOCTOR_NAME_TAKEN, Escape/busy lock, server reload & focus move to date, and reload failure fallback", async () => {
    const user = userEvent.setup();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const recUser = makeUser({ role: "receptionist", branches: [b1] });

    const d1 = makeDoctor({ id: 1, name: "Dr. Existing", specialty: "General" });
    const d2 = makeDoctor({ id: 2, name: "د. مريم", specialty: "Pediatrics" });
    const d3 = makeDoctor({ id: 3, name: "Dr. Fallback", specialty: "ENT" });

    let doctorList: Doctor[] = [d1];
    let doctorGetCount = 0;
    let postDoctorCount = 0;
    const doctorCreateDeferred = createDeferred<Response>();

    const { calls } = installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: recUser });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url.startsWith("/api/doctors") && call.method === "GET") {
        doctorGetCount += 1;
        if (doctorGetCount === 3) {
          return jsonResponse(500, {
            error: { code: "INTERNAL_ERROR", message: "Reload failed" },
          });
        }
        return jsonResponse(200, { doctors: doctorList });
      }
      if (call.url === "/api/doctors" && call.method === "POST") {
        postDoctorCount += 1;
        if (postDoctorCount === 1) {
          return await doctorCreateDeferred.promise;
        }
        if (postDoctorCount === 2) {
          doctorList = [d1, d2];
          return jsonResponse(201, { doctor: d2 });
        }
        return jsonResponse(201, { doctor: d3 });
      }
      if (call.url.startsWith("/api/reservations")) {
        return jsonResponse(200, { reservations: [] });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/"]);

    const addDoctorBtn = await screen.findByRole("button", {
      name: messages.reception.buttons.addDoctor,
    });
    const doctorSelect = screen.getByLabelText(
      messages.reception.fields.doctor,
    ) as HTMLSelectElement;
    const bookingDateInput = screen.getByLabelText(
      messages.reception.fields.date,
    ) as HTMLInputElement;

    // Open and close with Escape -> restores focus to Add doctor button
    await user.click(addDoctorBtn);
    const dialog = await screen.findByRole("dialog");
    const nameInput = within(dialog).getByLabelText(
      messages.reception.addDoctorDialog.nameLabel,
    ) as HTMLInputElement;
    const specialtyInput = within(dialog).getByLabelText(
      messages.reception.addDoctorDialog.specialtyLabel,
    ) as HTMLInputElement;
    expect(nameInput).toHaveAttribute("dir", "auto");
    expect(specialtyInput).toHaveAttribute("dir", "auto");
    await waitFor(() => {
      expect(document.activeElement).toBe(nameInput);
    });

    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(addDoctorBtn);
    });

    // Reopen, test client validation, busy lock, and 409 DOCTOR_NAME_TAKEN
    await user.click(addDoctorBtn);
    const dialog2 = await screen.findByRole("dialog");
    const nameInput2 = within(dialog2).getByLabelText(
      messages.reception.addDoctorDialog.nameLabel,
    ) as HTMLInputElement;
    const specialtyInput2 = within(dialog2).getByLabelText(
      messages.reception.addDoctorDialog.specialtyLabel,
    ) as HTMLInputElement;
    const dialogSubmit = within(dialog2).getByRole("button", {
      name: messages.reception.addDoctorDialog.submit,
    });

    await user.click(dialogSubmit);
    expect(
      within(dialog2).getByText(messages.reception.validation.doctorNameRequired),
    ).toBeInTheDocument();
    expect(document.activeElement).toBe(nameInput2);

    await user.type(nameInput2, "Dr. Existing");
    await user.type(specialtyInput2, "General");
    await user.click(dialogSubmit);
    await user.click(dialogSubmit); // Double submit blocked

    const postDoctorCalls = calls.filter(
      (c) => c.url === "/api/doctors" && c.method === "POST",
    );
    expect(postDoctorCalls).toHaveLength(1);
    expect(JSON.parse(postDoctorCalls[0]?.bodyText ?? "{}")).toEqual({
      branchId: 1,
      name: "Dr. Existing",
      specialty: "General",
    });
    expect(dialogSubmit).toBeDisabled();

    // Escape is ignored while request is running
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    doctorCreateDeferred.resolve(
      jsonResponse(409, {
        error: {
          code: "DOCTOR_NAME_TAKEN",
          message: "A doctor with this name already exists in this branch",
        },
      }),
    );

    expect(
      await within(dialog2).findByText(messages.errors.DOCTOR_NAME_TAKEN),
    ).toBeInTheDocument();
    expect(
      within(dialog2).queryByText(messages.doctors.addDuplicateHint),
    ).not.toBeInTheDocument();
    expect(nameInput2.value).toBe("Dr. Existing");
    expect(specialtyInput2.value).toBe("General");
    await waitFor(() => {
      expect(document.activeElement).toBe(nameInput2);
    });

    // Fix name -> succeeds, closes dialog, reloads doctors from server, selects new doctor, moves focus to date
    await user.clear(nameInput2);
    await user.type(nameInput2, "د. مريم");
    await user.clear(specialtyInput2);
    await user.type(specialtyInput2, "Pediatrics");
    await user.click(dialogSubmit);

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    await waitFor(() => {
      expect(doctorSelect.value).toBe("2");
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(bookingDateInput);
    });
    expect(
      screen.getByText(messages.reception.notices.doctorAdded),
    ).toBeInTheDocument();

    // Reload failure fallback keeps dialog result selectable with neutral notice
    await user.click(addDoctorBtn);
    const dialog3 = await screen.findByRole("dialog");
    await user.type(
      within(dialog3).getByLabelText(messages.reception.addDoctorDialog.nameLabel),
      "Dr. Fallback",
    );
    await user.type(
      within(dialog3).getByLabelText(
        messages.reception.addDoctorDialog.specialtyLabel,
      ),
      "ENT",
    );
    await user.click(
      within(dialog3).getByRole("button", {
        name: messages.reception.addDoctorDialog.submit,
      }),
    );

    expect(
      await screen.findByText(
        messages.reception.notices.doctorReloadFailedAfterAdd,
      ),
    ).toBeInTheDocument();
    expect(doctorSelect.value).toBe("3");
  });

  it("shows inactive doctors to managers in schedule & filter (never booking dropdown) and shows neutral fallback to receptionists", async () => {
    const b1 = makeBranch(1, "BR1", "Downtown");
    const activeDoc = makeDoctor({ id: 1, name: "Dr. Active", specialty: "GP", active: true });
    const inactiveDoc = makeDoctor({ id: 9, name: "Dr. Retired", specialty: "ENT", active: false });
    const rowWithInactive = makeReservation({
      id: 90,
      reference: "BR1-2026-0090",
      doctorId: 9,
      patientName: "Patient One",
      status: "completed",
    });

    // 1. Manager view
    const manager = makeUser({ role: "manager", branches: [b1], defaultBranchId: 1 });
    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: manager });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url === "/api/doctors?branchId=1&includeInactive=true") {
        return jsonResponse(200, { doctors: [activeDoc, inactiveDoc] });
      }
      if (call.url.startsWith("/api/reservations")) {
        return jsonResponse(200, { reservations: [rowWithInactive] });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    const mgrView = renderAppAt(["/"]);
    const bookingDoctor = await screen.findByLabelText(
      messages.reception.fields.doctor,
    );
    const filterDoctor = screen.getByLabelText(
      messages.reception.filters.doctorLabel,
    );

    expect(
      await within(filterDoctor).findByText(/Dr\. Retired/),
    ).toBeInTheDocument();
    expect(within(bookingDoctor).queryByText(/Dr\. Retired/)).not.toBeInTheDocument();
    expect(await screen.findByText("Dr. Retired")).toBeInTheDocument();
    expect(
      screen.getByText(messages.reception.badges.inactiveDoctor),
    ).toBeInTheDocument();
    mgrView.unmount();

    // 2. Receptionist view
    const rec = makeUser({ role: "receptionist", branches: [b1], defaultBranchId: 1 });
    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: rec });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url === "/api/doctors?branchId=1") {
        return jsonResponse(200, { doctors: [activeDoc] });
      }
      if (call.url.startsWith("/api/reservations")) {
        return jsonResponse(200, { reservations: [rowWithInactive] });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/"]);
    expect(
      await screen.findByText(messages.reception.inactiveDoctorFallback),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Dr\. Retired/)).not.toBeInTheDocument();
  });

  it("enforces role/status buttons, one-click Complete/No-show, Cancel & manager correction dialogs without PII, per-row busy lock, and server error refreshes", async () => {
    const user = userEvent.setup();
    const b1 = makeBranch(1, "BR1", "Downtown");
    let currentUser = makeUser({
      id: 1,
      role: "manager",
      defaultBranchId: 1,
      branches: [b1],
    });
    const d1 = makeDoctor({ id: 1, name: "Dr. Samy", specialty: "Surgery" });

    const bookedRow = makeReservation({
      id: 1,
      reference: "BR1-2026-0001",
      doctorId: 1,
      patientName: "Private Patient A",
      phone: "01011111111",
      time: "10:00",
      status: "booked",
    });
    const bookedRow2 = makeReservation({
      id: 2,
      reference: "BR1-2026-0002",
      doctorId: 1,
      patientName: "Private Patient B",
      phone: "01022222222",
      time: "11:00",
      status: "booked",
    });
    const completedRow = makeReservation({
      id: 3,
      reference: "BR1-2026-0003",
      doctorId: 1,
      patientName: "Private Patient C",
      phone: "01033333333",
      time: "12:00",
      status: "completed",
    });
    const noShowRow = makeReservation({
      id: 4,
      reference: "BR1-2026-0004",
      doctorId: 1,
      patientName: "Private Patient D",
      phone: "01044444444",
      time: "13:00",
      status: "no_show",
    });
    const cancelledRow = makeReservation({
      id: 5,
      reference: "BR1-2026-0005",
      doctorId: 1,
      patientName: "Private Patient E",
      phone: "01055555555",
      time: "14:00",
      status: "cancelled",
    });

    let rowsState: Reservation[] = [
      bookedRow,
      bookedRow2,
      completedRow,
      noShowRow,
      cancelledRow,
    ];
    const patch1Deferred = createDeferred<Response>();
    const cancelDeferred = createDeferred<Response>();
    let patchCalls = 0;

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: currentUser });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url.startsWith("/api/doctors")) {
        return jsonResponse(200, { doctors: [d1] });
      }
      if (call.url.startsWith("/api/reservations") && call.method === "GET") {
        return jsonResponse(200, { reservations: rowsState });
      }
      if (call.url === "/api/reservations/1" && call.method === "PATCH") {
        patchCalls += 1;
        return await patch1Deferred.promise;
      }
      if (call.url === "/api/reservations/2" && call.method === "PATCH") {
        return await cancelDeferred.promise;
      }
      if (call.url === "/api/reservations/3" && call.method === "PATCH") {
        const body = JSON.parse(call.bodyText ?? "{}") as { status: Reservation["status"] };
        if (body.status === "no_show") {
          const updated = { ...completedRow, status: "no_show" as const };
          rowsState = rowsState.map((r) => (r.id === 3 ? updated : r));
          return jsonResponse(200, { reservation: updated });
        }
        // Simulate role demotion on 403
        currentUser = makeUser({
          id: 1,
          role: "receptionist",
          defaultBranchId: 1,
          branches: [b1],
        });
        return jsonResponse(403, {
          error: {
            code: "STATUS_CHANGE_MANAGER_ONLY",
            message: "Only a manager can make this status change",
          },
        });
      }
      if (call.url === "/api/reservations/4" && call.method === "PATCH") {
        return jsonResponse(409, {
          error: {
            code: "INVALID_STATUS_TRANSITION",
            message: "This reservation status transition is not allowed",
          },
        });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/"]);

    // Verify accessible names include action + time ONLY, and cancelled row has no buttons
    const completeBtn1 = await screen.findByRole("button", {
      name: messages.reception.ariaActions.completeAt("10:00"),
    });
    const noShowBtn1 = screen.getByRole("button", {
      name: messages.reception.ariaActions.noShowAt("10:00"),
    });
    const cancelBtn1 = screen.getByRole("button", {
      name: messages.reception.ariaActions.cancelAt("10:00"),
    });
    expect(completeBtn1.getAttribute("aria-label")).not.toContain("Private Patient");
    expect(completeBtn1.getAttribute("aria-label")).not.toContain("01011111111");

    const cancelledRowEl = screen
      .getByText("BR1-2026-0005")
      .closest("li")!;
    expect(within(cancelledRowEl).queryAllByRole("button")).toHaveLength(0);
    expect(
      within(cancelledRowEl).getByText(messages.reception.badges.cancelledFinal),
    ).toBeInTheDocument();

    // One-click Complete on booked row 1 with double-click protection & per-row disable
    await user.click(completeBtn1);
    await user.click(completeBtn1);
    expect(patchCalls).toBe(1);
    expect(completeBtn1).toBeDisabled();
    expect(noShowBtn1).toBeDisabled();
    expect(cancelBtn1).toBeDisabled();

    const updated1 = { ...bookedRow, status: "completed" as const };
    rowsState = rowsState.map((r) => (r.id === 1 ? updated1 : r));
    patch1Deferred.resolve(jsonResponse(200, { reservation: updated1 }));

    await waitFor(() => {
      expect(
        screen.getByRole("button", {
          name: messages.reception.ariaActions.reopenAt("10:00"),
        }),
      ).toBeInTheDocument();
    });

    // Cancel dialog on booked row 2: check text, NO PII, initial focus on Keep booking, Escape, busy lock
    await user.click(
      screen.getByRole("button", {
        name: messages.reception.ariaActions.cancelAt("11:00"),
      }),
    );
    const cancelDialog = await screen.findByRole("dialog");
    expect(
      within(cancelDialog).getByText(messages.reception.cancelDialog.warning),
    ).toBeInTheDocument();
    expect(within(cancelDialog).getByText("11:00")).toBeInTheDocument();
    expect(within(cancelDialog).getByText("Dr. Samy")).toBeInTheDocument();
    expect(cancelDialog).not.toHaveTextContent("Private Patient B");
    expect(cancelDialog).not.toHaveTextContent("01022222222");

    const keepBtn = within(cancelDialog).getByRole("button", {
      name: messages.reception.cancelDialog.keepButton,
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(keepBtn);
    });

    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    // Reopen cancel dialog and confirm -> busy lock, then RESERVATION_HAS_PAYMENT closes dialog and refreshes
    await user.click(
      screen.getByRole("button", {
        name: messages.reception.ariaActions.cancelAt("11:00"),
      }),
    );
    const cancelDialog2 = await screen.findByRole("dialog");
    const confirmCancelBtn = within(cancelDialog2).getByRole("button", {
      name: messages.reception.cancelDialog.confirmButton,
    });
    await user.click(confirmCancelBtn);
    expect(confirmCancelBtn).toBeDisabled();

    cancelDeferred.resolve(
      jsonResponse(409, {
        error: {
          code: "RESERVATION_HAS_PAYMENT",
          message: "Cannot cancel a reservation that has an active payment",
        },
      }),
    );

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(
      screen.getByText(messages.errors.RESERVATION_HAS_PAYMENT),
    ).toBeInTheDocument();

    // Manager correction dialog: completed -> no_show
    await user.click(
      screen.getByRole("button", {
        name: messages.reception.ariaActions.noShowAt("12:00"),
      }),
    );
    const corrDialog = await screen.findByRole("dialog");
    expect(
      within(corrDialog).getByText(
        messages.reception.correctionDialog.descriptions.completedToNoShow,
      ),
    ).toBeInTheDocument();
    expect(corrDialog).not.toHaveTextContent("Private Patient C");
    expect(corrDialog).not.toHaveTextContent("01033333333");

    await user.click(
      within(corrDialog).getByRole("button", {
        name: messages.reception.correctionDialog.confirmButton,
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    // 409 INVALID_STATUS_TRANSITION closes dialog, refreshes, and shows neutral message
    await user.click(
      screen.getByRole("button", {
        name: messages.reception.ariaActions.reopenAt("13:00"),
      }),
    );
    const corrDialog2 = await screen.findByRole("dialog");
    await user.click(
      within(corrDialog2).getByRole("button", {
        name: messages.reception.correctionDialog.confirmButton,
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(
      screen.getByText(messages.errors.INVALID_STATUS_TRANSITION),
    ).toBeInTheDocument();

    // 403 STATUS_CHANGE_MANAGER_ONLY after manager demotion -> closes dialog, refreshes session/schedule, hides manager buttons
    await user.click(
      screen.getByRole("button", {
        name: messages.reception.ariaActions.reopenAt("12:00"),
      }),
    );
    const corrDialog3 = await screen.findByRole("dialog");
    await user.click(
      within(corrDialog3).getByRole("button", {
        name: messages.reception.correctionDialog.confirmButton,
      }),
    );

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(
      screen.getByText(messages.errors.STATUS_CHANGE_MANAGER_ONLY),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(
        screen.queryByRole("button", {
          name: messages.reception.ariaActions.reopenAt("12:00"),
        }),
      ).not.toBeInTheDocument();
    });
  });

  it("drops all patient and schedule data on branch switch, logout, or 401 and writes nothing to browser storage", async () => {
    const user = userEvent.setup();
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");

    const b1 = makeBranch(1, "BR1", "Downtown");
    const b2 = makeBranch(2, "BR2", "Westbay");
    const manager = makeUser({
      role: "manager",
      defaultBranchId: 1,
      branches: [b1, b2],
    });

    const b1Res = makeReservation({
      id: 10,
      reference: "BR1-2026-0010",
      patientName: "Branch1 Secret Patient",
      phone: "01077778888",
    });
    const b2Res = makeReservation({
      id: 20,
      reference: "BR2-2026-0020",
      patientName: "Branch2 Patient",
      phone: "01099990000",
    });

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: manager });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1, b2], defaultBranchId: 1 });
      }
      if (call.url.startsWith("/api/doctors")) {
        return jsonResponse(200, { doctors: [makeDoctor()] });
      }
      if (call.url.startsWith("/api/reservations?branchId=1")) {
        return jsonResponse(200, { reservations: [b1Res] });
      }
      if (call.url.startsWith("/api/reservations?branchId=2")) {
        return jsonResponse(200, { reservations: [b2Res] });
      }
      if (call.url === "/api/auth/logout") {
        return jsonResponse(200, { ok: true });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/"]);

    expect(
      await screen.findByText("Branch1 Secret Patient"),
    ).toBeInTheDocument();
    const patientInput = screen.getByLabelText(
      messages.reception.fields.patientName,
    ) as HTMLInputElement;
    await user.type(patientInput, "Draft Patient Name");

    // Switch branch -> drops Branch 1 reservations & draft patient name
    await user.selectOptions(
      screen.getByLabelText(messages.branchSelector.label),
      "2",
    );

    expect(await screen.findByText("Branch2 Patient")).toBeInTheDocument();
    expect(
      screen.queryByText("Branch1 Secret Patient"),
    ).not.toBeInTheDocument();
    expect(
      (
        screen.getByLabelText(
          messages.reception.fields.patientName,
        ) as HTMLInputElement
      ).value,
    ).toBe("");

    // Logout -> drops Branch 2 reservations
    await user.click(
      screen.getByRole("button", { name: messages.shell.logoutButton }),
    );
    expect(
      await screen.findByRole("heading", { name: messages.login.title }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Branch2 Patient")).not.toBeInTheDocument();
    expect(setItemSpy).not.toHaveBeenCalled();
  });

  it("clears reception schedule and booking draft on 401 UNAUTHENTICATED", async () => {
    const user = userEvent.setup();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const manager = makeUser({
      role: "manager",
      defaultBranchId: 1,
      branches: [b1],
    });
    const b1Res = makeReservation({
      id: 10,
      reference: "BR1-2026-0010",
      patientName: "Session Expiry Patient",
      phone: "01077778888",
    });

    let trigger401 = false;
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
        if (trigger401) {
          return jsonResponse(401, {
            error: { code: "UNAUTHENTICATED", message: "Expired" },
          });
        }
        return jsonResponse(200, { reservations: [b1Res] });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/"]);

    expect(
      await screen.findByText("Session Expiry Patient"),
    ).toBeInTheDocument();
    const patientInput = screen.getByLabelText(
      messages.reception.fields.patientName,
    ) as HTMLInputElement;
    await user.type(patientInput, "Unsaved Reception Draft");

    trigger401 = true;
    await user.click(
      screen.getByRole("button", { name: messages.reception.buttons.previousDay }),
    );

    expect(
      await screen.findByRole("heading", { name: messages.login.title }),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Session Expiry Patient"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByDisplayValue("Unsaved Reception Draft"),
    ).not.toBeInTheDocument();
  });
});

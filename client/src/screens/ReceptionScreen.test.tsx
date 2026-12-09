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

  it("shows Edit only on booked rows (including billed booked bookings), opens dialog with initial values and read-only doctor, validates, sends branchId + changed fields only, and guards double-submit & Escape", async () => {
    const user = userEvent.setup();
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");
    const consoleLogSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const consoleWarnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const today = getCairoTodayDate();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const manager = makeUser({
      id: 1,
      role: "manager",
      defaultBranchId: 1,
      branches: [b1],
    });

    const bookedRow = makeReservation({
      id: 201,
      reference: "BR1-2026-0201",
      doctorId: 1,
      patientName: "Mona Adel",
      phone: "01012345678",
      date: today,
      time: "14:30",
      room: "Room 2",
      status: "booked",
    });
    const completedRow = makeReservation({
      id: 202,
      reference: "BR1-2026-0202",
      doctorId: 1,
      patientName: "Completed Patient",
      phone: "01112345678",
      date: today,
      time: "15:00",
      status: "completed",
    });
    const noShowRow = makeReservation({
      id: 203,
      reference: "BR1-2026-0203",
      doctorId: 1,
      patientName: "NoShow Patient",
      phone: "01212345678",
      date: today,
      time: "15:30",
      status: "no_show",
    });
    const cancelledRow = makeReservation({
      id: 204,
      reference: "BR1-2026-0204",
      doctorId: 1,
      patientName: "Cancelled Patient",
      phone: "01512345678",
      date: today,
      time: "16:00",
      status: "cancelled",
    });

    let currentBooked = bookedRow;
    const patchDeferred = createDeferred<Response>();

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
      if (call.url.startsWith("/api/reservations") && call.method === "GET") {
        return jsonResponse(200, {
          reservations: [currentBooked, completedRow, noShowRow, cancelledRow],
        });
      }
      if (call.url === "/api/reservations/201" && call.method === "PATCH") {
        return await patchDeferred.promise;
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/"]);

    // Edit button visible ONLY on booked row (not on completed, no_show, cancelled)
    const editBtn = await screen.findByRole("button", {
      name: messages.reception.ariaActions.editAt("14:30"),
    });
    expect(editBtn.getAttribute("aria-label")).not.toContain("Mona Adel");
    expect(editBtn.getAttribute("aria-label")).not.toContain("01012345678");

    expect(
      screen.queryByRole("button", {
        name: messages.reception.ariaActions.editAt("15:00"),
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", {
        name: messages.reception.ariaActions.editAt("15:30"),
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", {
        name: messages.reception.ariaActions.editAt("16:00"),
      }),
    ).not.toBeInTheDocument();

    // Open Edit dialog
    await user.click(editBtn);
    const dialog = await screen.findByRole("dialog", {
      name: messages.reception.editDialog.title,
    });

    // Read-only doctor displayed, no doctor <select> inside dialog
    expect(within(dialog).getByText("Dr. Ahmed Hassan")).toBeInTheDocument();
    expect(within(dialog).getByText("BR1-2026-0201")).toBeInTheDocument();
    expect(within(dialog).queryByRole("combobox")).not.toBeInTheDocument();

    const nameInput = within(dialog).getByLabelText(
      messages.reception.fields.patientName,
    ) as HTMLInputElement;
    const phoneInput = within(dialog).getByLabelText(
      messages.reception.fields.phone,
    ) as HTMLInputElement;
    const dateInput = within(dialog).getByLabelText(
      messages.reception.fields.date,
    ) as HTMLInputElement;
    const timeInput = within(dialog).getByLabelText(
      messages.reception.fields.time,
    ) as HTMLInputElement;
    const roomInput = within(dialog).getByLabelText(
      messages.reception.fields.room,
    ) as HTMLInputElement;
    const saveBtn = within(dialog).getByRole("button", {
      name: messages.reception.editDialog.submit,
    });

    expect(nameInput.value).toBe("Mona Adel");
    expect(phoneInput.value).toBe("01012345678");
    expect(dateInput.value).toBe(today);
    expect(timeInput.value).toBe("14:30");
    expect(roomInput.value).toBe("Room 2");
    expect(saveBtn).toBeDisabled();

    // Focus trap inside EditBookingDialog: Shift+Tab from first focusable wraps to last (Cancel), Tab wraps back to first
    const closeIconBtn = within(dialog).getAllByRole("button", {
      name: messages.app.cancel,
    })[0]!;
    const cancelFooterBtn = within(dialog).getAllByRole("button", {
      name: messages.app.cancel,
    })[1]!;
    expect(document.activeElement).toBe(nameInput);
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(closeIconBtn);
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(cancelFooterBtn);
    await user.tab();
    expect(document.activeElement).toBe(closeIconBtn);
    await user.tab();
    expect(document.activeElement).toBe(nameInput);

    // Escape closes dialog and restores focus to row's Edit button
    await user.keyboard("{Escape}");
    expect(
      screen.queryByRole("dialog", {
        name: messages.reception.editDialog.title,
      }),
    ).not.toBeInTheDocument();
    expect(document.activeElement).toBe(editBtn);

    // Reopen dialog, verify whitespace-only normalization stays unchanged (Save disabled)
    await user.click(editBtn);
    const dialog2 = await screen.findByRole("dialog", {
      name: messages.reception.editDialog.title,
    });
    const nameInput2 = within(dialog2).getByLabelText(
      messages.reception.fields.patientName,
    );
    const saveBtn2 = within(dialog2).getByRole("button", {
      name: messages.reception.editDialog.submit,
    });
    await user.clear(nameInput2);
    await user.type(nameInput2, "  Mona   Adel  ");
    expect(saveBtn2).toBeDisabled();

    // Invalid name shows validation error and keeps Save disabled
    await user.clear(nameInput2);
    await user.type(nameInput2, "A");
    expect(
      within(dialog2).getByText(
        "Patient name must be between 2 and 100 characters.",
      ),
    ).toBeInTheDocument();
    expect(saveBtn2).toBeDisabled();

    // Change only patientName and room -> payload has branchId + patientName + room ONLY (never doctorId/phone/date/time)
    await user.clear(nameInput2);
    await user.type(nameInput2, "Nadia Hassan");
    const roomInput2 = within(dialog2).getByLabelText(
      messages.reception.fields.room,
    );
    await user.clear(roomInput2);
    expect(saveBtn2).toBeEnabled();

    await user.click(saveBtn2);
    // Double-submit guard: clicking again while submitting does not send a second PATCH
    await user.click(
      within(dialog2).getByRole("button", {
        name: messages.reception.editDialog.submitting,
      }),
    );

    const patchCalls = calls.filter(
      (c) => c.url === "/api/reservations/201" && c.method === "PATCH",
    );
    expect(patchCalls).toHaveLength(1);
    const parsedPatchBody = JSON.parse(patchCalls[0]!.bodyText!) as Record<
      string,
      unknown
    >;
    expect(parsedPatchBody).toEqual({
      branchId: 1,
      patientName: "Nadia Hassan",
      room: null,
    });
    expect(parsedPatchBody).not.toHaveProperty("doctorId");

    currentBooked = {
      ...bookedRow,
      patientName: "Nadia Hassan",
      room: null,
    };
    patchDeferred.resolve(jsonResponse(200, { reservation: currentBooked }));

    // Success: dialog closes, polite announcement without PII, schedule reloads, focus returns to row Edit button
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", {
          name: messages.reception.editDialog.title,
        }),
      ).not.toBeInTheDocument();
    });
    const statusBanner = await screen.findByText(
      messages.reception.notices.bookingUpdated,
    );
    expect(statusBanner.closest("[role='status']")).toHaveAttribute(
      "aria-live",
      "polite",
    );
    expect(statusBanner.textContent).not.toContain("Nadia Hassan");
    expect(statusBanner.textContent).not.toContain("01012345678");
    expect(await screen.findByText("Nadia Hassan")).toBeInTheDocument();
    await waitFor(() => {
      expect(document.activeElement).toBe(
        screen.getByRole("button", {
          name: messages.reception.ariaActions.editAt("14:30"),
        }),
      );
    });

    // No patient data written to URL, browser storage, or console
    expect(window.location.href).not.toContain("Mona");
    expect(window.location.href).not.toContain("Nadia");
    expect(window.location.href).not.toContain("01012345678");
    expect(setItemSpy).not.toHaveBeenCalled();
    const allConsoleOutput = [
      ...consoleLogSpy.mock.calls,
      ...consoleWarnSpy.mock.calls,
      ...consoleErrorSpy.mock.calls,
    ]
      .flat()
      .map(String)
      .join(" ");
    expect(allConsoleOutput).not.toContain("Mona Adel");
    expect(allConsoleOutput).not.toContain("Nadia Hassan");
    expect(allConsoleOutput).not.toContain("01012345678");
    setItemSpy.mockRestore();
    consoleLogSpy.mockRestore();
    consoleWarnSpy.mockRestore();
    consoleErrorSpy.mockRestore();
  });

  it("allows editing name/phone/room on a past booked reservation, validates changed date/time, and handles inactive-doctor bookings and DOCTOR_INACTIVE", async () => {
    const user = userEvent.setup();
    const today = getCairoTodayDate();
    const yesterday = addDaysToIsoDate(today, -1);
    const tomorrow = addDaysToIsoDate(today, 1);
    const b1 = makeBranch(1, "BR1", "Downtown");
    const manager = makeUser({
      id: 1,
      role: "manager",
      defaultBranchId: 1,
      branches: [b1],
    });
    const inactiveDoctor = makeDoctor({
      id: 9,
      name: "Dr. Retired",
      specialty: "ENT",
      active: false,
    });

    const pastBooked = makeReservation({
      id: 301,
      reference: "BR1-2026-0301",
      doctorId: 9,
      patientName: "Past Patient",
      phone: "01012345678",
      date: yesterday,
      time: "10:00",
      room: "Room 1",
      status: "booked",
    });

    let currentRow = pastBooked;
    const { calls } = installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: manager });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url.startsWith("/api/doctors")) {
        return jsonResponse(200, { doctors: [inactiveDoctor] });
      }
      if (call.url.startsWith("/api/reservations") && call.method === "GET") {
        return jsonResponse(200, { reservations: [currentRow] });
      }
      if (call.url === "/api/reservations/301" && call.method === "PATCH") {
        const body = JSON.parse(call.bodyText ?? "{}") as Record<string, unknown>;
        if (body.date !== undefined || body.time !== undefined) {
          return jsonResponse(409, {
            error: {
              code: "DOCTOR_INACTIVE",
              message: "Doctor is inactive and cannot accept new reservations",
            },
          });
        }
        currentRow = {
          ...currentRow,
          phone: (body.phone as string | undefined) ?? currentRow.phone,
        };
        return jsonResponse(200, { reservation: currentRow });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/"]);

    // Navigate schedule to yesterday
    await user.click(
      await screen.findByRole("button", {
        name: messages.reception.buttons.previousDay,
      }),
    );

    const editBtn = await screen.findByRole("button", {
      name: messages.reception.ariaActions.editAt("10:00"),
    });
    await user.click(editBtn);

    const dialog = await screen.findByRole("dialog", {
      name: messages.reception.editDialog.title,
    });
    expect(within(dialog).getByText("Dr. Retired")).toBeInTheDocument();
    expect(
      within(dialog).getByText(messages.reception.badges.inactiveDoctor),
    ).toBeInTheDocument();
    // Opening a past booked reservation must NOT show a past-date error
    expect(
      within(dialog).queryByText(messages.reception.validation.dateInPast),
    ).not.toBeInTheDocument();

    // Changing only phone succeeds even though date is in the past and doctor is inactive
    const phoneInput = within(dialog).getByLabelText(
      messages.reception.fields.phone,
    );
    await user.clear(phoneInput);
    await user.type(phoneInput, "01199887766");
    const saveBtn = within(dialog).getByRole("button", {
      name: messages.reception.editDialog.submit,
    });
    expect(saveBtn).toBeEnabled();
    await user.click(saveBtn);

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", {
          name: messages.reception.editDialog.title,
        }),
      ).not.toBeInTheDocument();
    });
    expect(await screen.findByText("01199887766")).toBeInTheDocument();

    // Reopen dialog: changing date to another past date shows past-date error and disables Save
    await user.click(
      screen.getByRole("button", {
        name: messages.reception.ariaActions.editAt("10:00"),
      }),
    );
    const dialog2 = await screen.findByRole("dialog", {
      name: messages.reception.editDialog.title,
    });
    const dateInput2 = within(dialog2).getByLabelText(
      messages.reception.fields.date,
    );
    const twoDaysAgo = addDaysToIsoDate(today, -2);
    fireEvent.change(dateInput2, { target: { value: twoDaysAgo } });
    expect(
      within(dialog2).getByText(messages.reception.validation.dateInPast),
    ).toBeInTheDocument();
    expect(
      within(dialog2).getByRole("button", {
        name: messages.reception.editDialog.submit,
      }),
    ).toBeDisabled();

    // Changing date to tomorrow passes client validation, server returns 409 DOCTOR_INACTIVE -> keeps dialog open, shows message near doctor/date/time, moves focus, no Retry
    fireEvent.change(dateInput2, { target: { value: tomorrow } });
    await user.click(
      within(dialog2).getByRole("button", {
        name: messages.reception.editDialog.submit,
      }),
    );

    expect(
      await within(dialog2).findByText(messages.errors.DOCTOR_INACTIVE),
    ).toBeInTheDocument();
    expect(
      within(dialog2).queryByRole("button", { name: messages.app.retry }),
    ).not.toBeInTheDocument();
    expect(document.activeElement).toBe(dateInput2);
    expect(
      calls.filter(
        (c) => c.url === "/api/reservations/301" && c.method === "PATCH",
      ),
    ).toHaveLength(2);
  });

  it("handles same-date reschedule, cross-date reschedule (removing row, keeping date, focusing heading), billed-booked edit, and clears Billing cached bookings", async () => {
    const user = userEvent.setup();
    const today = getCairoTodayDate();
    const tomorrow = addDaysToIsoDate(today, 1);
    const b1 = makeBranch(1, "BR1", "Downtown");
    const recUser = makeUser({
      id: 2,
      role: "receptionist",
      defaultBranchId: 1,
      branches: [b1],
    });

    let currentRes = makeReservation({
      id: 401,
      reference: "BR1-2026-0401",
      doctorId: 1,
      patientName: "Reschedule Patient",
      phone: "01055551111",
      date: today,
      time: "14:00",
      room: "Room 3",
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
        return jsonResponse(200, { doctors: [makeDoctor()] });
      }
      if (call.url === "/api/billing/limits") {
        return jsonResponse(200, { limits: { maxTransactionAmountEgp: 1000000 } });
      }
      if (call.url.startsWith("/api/transactions")) {
        return jsonResponse(200, {
          transactions: [
            {
              id: 88,
              reference: "BR1-INV-2026-0088",
              branchId: 1,
              doctorId: 1,
              reservationId: 401,
              reservationReference: "BR1-2026-0401",
              businessDate: today,
              amount: 500,
              clinicAmount: 150,
              platformAmount: 0,
              doctorAmount: 350,
              clinicRateBp: 3000,
              platformRateBp: 0,
              doctorRateBp: 7000,
              patientSource: "clinic",
              paymentMethod: "cash",
              createdAt: `${today}T10:00:00+02:00`,
              voided: false,
              voidedAt: null,
            },
          ],
          summary: {
            billCount: 1,
            totalAmount: 500,
            clinicAmount: 150,
            platformAmount: 0,
            doctorAmount: 350,
            voidedCount: 0,
            voidedAmount: 0,
            byPaymentMethod: {
              cash: { billCount: 1, totalAmount: 500, clinicAmount: 150, platformAmount: 0, doctorAmount: 350 },
              card: { billCount: 0, totalAmount: 0, clinicAmount: 0, platformAmount: 0, doctorAmount: 0 },
              insurance: { billCount: 0, totalAmount: 0, clinicAmount: 0, platformAmount: 0, doctorAmount: 0 },
              bank_transfer: { billCount: 0, totalAmount: 0, clinicAmount: 0, platformAmount: 0, doctorAmount: 0 },
            },
            byDoctor: [],
            appliedFilters: { doctorId: null, paymentMethod: null },
          },
          nextBeforeId: null,
          dateWindow: { earliestDate: addDaysToIsoDate(today, -7), latestDate: today },
        });
      }
      if (call.url.startsWith("/api/reservations") && call.method === "GET") {
        const urlObj = new URL(call.url, "http://localhost");
        const queryDate = urlObj.searchParams.get("date");
        return jsonResponse(200, {
          reservations: currentRes.date === queryDate ? [currentRes] : [],
        });
      }
      if (call.url === "/api/reservations/401" && call.method === "PATCH") {
        const body = JSON.parse(call.bodyText ?? "{}") as Record<string, unknown>;
        currentRes = {
          ...currentRes,
          date: (body.date as string | undefined) ?? currentRes.date,
          time: (body.time as string | undefined) ?? currentRes.time,
        };
        return jsonResponse(200, { reservation: currentRes });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/"]);

    // 1. Go to Billing and select doctor so billing:doctorBookings caches 14:00 booking
    const nav = await screen.findByRole("navigation", {
      name: messages.shell.navAriaLabel,
    });
    await user.click(
      within(nav).getByRole("link", { name: messages.shell.billingNavLink }),
    );
    const newBillDoctorSelect = await screen.findByLabelText(
      messages.billing.newBill.fields.doctor,
    );
    await user.selectOptions(newBillDoctorSelect, "1");
    expect(
      await screen.findByRole("radio", { name: "14:00 BR1-2026-0401" }),
    ).toBeInTheDocument();

    // 2. Return to Reception; billed booked booking still exposes Edit
    await user.click(
      within(nav).getByRole("link", { name: messages.shell.receptionNavLink }),
    );
    await user.click(
      await screen.findByRole("button", {
        name: messages.reception.ariaActions.editAt("14:00"),
      }),
    );

    // Same-date reschedule: 14:00 -> 15:15
    const dialog1 = await screen.findByRole("dialog", {
      name: messages.reception.editDialog.title,
    });
    const timeInput1 = within(dialog1).getByLabelText(
      messages.reception.fields.time,
    );
    fireEvent.change(timeInput1, { target: { value: "15:15" } });
    await user.click(
      within(dialog1).getByRole("button", {
        name: messages.reception.editDialog.submit,
      }),
    );

    const newEditBtn = await screen.findByRole("button", {
      name: messages.reception.ariaActions.editAt("15:15"),
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(newEditBtn);
    });

    // 3. Navigate back to Billing: cached booking was cleared so Billing shows fresh 15:15 slot
    const billingResCallsBefore = calls.filter(
      (c) =>
        c.url === `/api/reservations?branchId=1&date=${today}&doctorId=1` &&
        c.method === "GET",
    ).length;
    await user.click(
      within(nav).getByRole("link", { name: messages.shell.billingNavLink }),
    );
    expect(
      await screen.findByRole("radio", { name: "15:15 BR1-2026-0401" }),
    ).toBeInTheDocument();
    const billingResCallsAfter = calls.filter(
      (c) =>
        c.url === `/api/reservations?branchId=1&date=${today}&doctorId=1` &&
        c.method === "GET",
    ).length;
    expect(billingResCallsAfter).toBeGreaterThan(billingResCallsBefore);

    // 4. Return to Reception and reschedule to tomorrow -> stays on today's schedule, row disappears, focus moves to heading
    await user.click(
      within(nav).getByRole("link", { name: messages.shell.receptionNavLink }),
    );
    await user.click(
      await screen.findByRole("button", {
        name: messages.reception.ariaActions.editAt("15:15"),
      }),
    );
    const dialog2 = await screen.findByRole("dialog", {
      name: messages.reception.editDialog.title,
    });
    fireEvent.change(
      within(dialog2).getByLabelText(messages.reception.fields.date),
      { target: { value: tomorrow } },
    );
    await user.click(
      within(dialog2).getByRole("button", {
        name: messages.reception.editDialog.submit,
      }),
    );

    expect(
      await screen.findByText(messages.reception.states.emptySchedule),
    ).toBeInTheDocument();
    expect(screen.queryByText("Reschedule Patient")).not.toBeInTheDocument();
    expect(
      (
        screen.getByLabelText(
          messages.reception.filters.dateLabel,
        ) as HTMLInputElement
      ).value,
    ).toBe(today);
    await waitFor(() => {
      expect(document.activeElement).toBe(
        screen.getByRole("heading", { name: messages.reception.pageTitle }),
      );
    });
  });

  it("handles 409 SLOT_TAKEN beside date/time/room with focus & no Retry, 409 RESERVATION_NOT_EDITABLE, and 404 NOT_FOUND with reload", async () => {
    const user = userEvent.setup();
    const today = getCairoTodayDate();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const manager = makeUser({
      id: 1,
      role: "manager",
      defaultBranchId: 1,
      branches: [b1],
    });

    let serverRows = [
      makeReservation({
        id: 501,
        reference: "BR1-2026-0501",
        doctorId: 1,
        patientName: "Conflict Patient",
        phone: "01012345678",
        date: today,
        time: "14:00",
        status: "booked",
      }),
    ];
    let nextPatchOutcome: "slot_taken" | "locked" | "not_found" = "slot_taken";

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
      if (call.url.startsWith("/api/reservations") && call.method === "GET") {
        return jsonResponse(200, { reservations: serverRows });
      }
      if (call.url === "/api/reservations/501" && call.method === "PATCH") {
        if (nextPatchOutcome === "slot_taken") {
          return jsonResponse(409, {
            error: {
              code: "SLOT_TAKEN",
              message: "This doctor is already booked for the selected date and time",
            },
          });
        }
        if (nextPatchOutcome === "locked") {
          serverRows = [{ ...serverRows[0]!, status: "completed" }];
          return jsonResponse(409, {
            error: {
              code: "RESERVATION_NOT_EDITABLE",
              message: "This booking can no longer be edited.",
            },
          });
        }
        serverRows = [];
        return jsonResponse(404, {
          error: { code: "NOT_FOUND", message: "Resource not found" },
        });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/"]);

    // 1. 409 SLOT_TAKEN keeps dialog open beside date/time/room, focuses time, and has no Retry
    await user.click(
      await screen.findByRole("button", {
        name: messages.reception.ariaActions.editAt("14:00"),
      }),
    );
    const dialog1 = await screen.findByRole("dialog", {
      name: messages.reception.editDialog.title,
    });
    const timeInput = within(dialog1).getByLabelText(
      messages.reception.fields.time,
    );
    fireEvent.change(timeInput, { target: { value: "16:00" } });
    await user.click(
      within(dialog1).getByRole("button", {
        name: messages.reception.editDialog.submit,
      }),
    );

    const slotAlert = await within(dialog1).findByText(
      messages.errors.SLOT_TAKEN,
    );
    expect(slotAlert).toHaveAttribute("role", "alert");
    expect(
      within(dialog1).queryByRole("button", { name: messages.app.retry }),
    ).not.toBeInTheDocument();
    expect(document.activeElement).toBe(timeInput);

    // 2. 409 RESERVATION_NOT_EDITABLE closes dialog, shows message with no Retry, reloads schedule, focuses heading
    nextPatchOutcome = "locked";
    fireEvent.change(timeInput, { target: { value: "17:00" } });
    await user.click(
      within(dialog1).getByRole("button", {
        name: messages.reception.editDialog.submit,
      }),
    );

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", {
          name: messages.reception.editDialog.title,
        }),
      ).not.toBeInTheDocument();
    });
    expect(
      await screen.findByText(messages.errors.RESERVATION_NOT_EDITABLE),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: messages.app.retry }),
    ).not.toBeInTheDocument();
    // Reloaded schedule now reflects completed status (Edit button gone)
    await waitFor(() => {
      expect(
        screen.queryByRole("button", {
          name: messages.reception.ariaActions.editAt("14:00"),
        }),
      ).not.toBeInTheDocument();
    });
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: messages.reception.pageTitle }),
    );

    // 3. Re-seed a booked row and verify 404 NOT_FOUND closes dialog, shows neutral notice, and reloads schedule
    serverRows = [
      makeReservation({
        id: 501,
        reference: "BR1-2026-0501",
        doctorId: 1,
        patientName: "Missing Patient",
        phone: "01012345678",
        date: today,
        time: "14:00",
        status: "booked",
      }),
    ];
    await user.click(
      screen.getByRole("button", {
        name: messages.reception.buttons.nextDay,
      }),
    );
    await user.click(
      screen.getByRole("button", {
        name: messages.reception.buttons.today,
      }),
    );
    nextPatchOutcome = "not_found";
    await user.click(
      await screen.findByRole("button", {
        name: messages.reception.ariaActions.editAt("14:00"),
      }),
    );
    const dialog2 = await screen.findByRole("dialog", {
      name: messages.reception.editDialog.title,
    });
    await user.clear(
      within(dialog2).getByLabelText(messages.reception.fields.room),
    );
    await user.type(
      within(dialog2).getByLabelText(messages.reception.fields.room),
      "Room 9",
    );
    await user.click(
      within(dialog2).getByRole("button", {
        name: messages.reception.editDialog.submit,
      }),
    );

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", {
          name: messages.reception.editDialog.title,
        }),
      ).not.toBeInTheDocument();
    });
    expect(
      await screen.findByText(messages.reception.notices.bookingNotFound),
    ).toBeInTheDocument();
    expect(
      await screen.findByText(messages.reception.states.emptySchedule),
    ).toBeInTheDocument();
  });

  it("aborts in-flight edit requests on dialog close, branch change, logout, 401, and navigation/unmount, and enforces latest-request-wins on schedule reload", async () => {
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

    const resRow = makeReservation({
      id: 601,
      reference: "BR1-2026-0601",
      doctorId: 1,
      patientName: "Abort Test Patient",
      phone: "01012345678",
      date: today,
      time: "14:00",
      status: "booked",
    });

    const capturedSignals: AbortSignal[] = [];
    let return401OnPatch = false;
    let firstReloadDeferred: ReturnType<typeof createDeferred<Response>> | null =
      null;
    let getReservationsCount = 0;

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
      if (call.url === "/api/auth/logout") {
        return jsonResponse(200, { ok: true });
      }
      if (call.url.startsWith("/api/reservations") && call.method === "GET") {
        getReservationsCount += 1;
        if (firstReloadDeferred && getReservationsCount === 2) {
          return await firstReloadDeferred.promise;
        }
        return jsonResponse(200, {
          reservations: [
            {
              ...resRow,
              patientName:
                getReservationsCount >= 3 ? "Newest Schedule Row" : resRow.patientName,
            },
          ],
        });
      }
      if (call.url === "/api/reservations/601" && call.method === "PATCH") {
        if (return401OnPatch) {
          return jsonResponse(401, {
            error: { code: "UNAUTHENTICATED", message: "Expired" },
          });
        }
        if (call.signal) {
          capturedSignals.push(call.signal);
        }
        return await new Promise<Response>((_resolve, reject) => {
          call.signal?.addEventListener(
            "abort",
            () => reject(new DOMException("Aborted", "AbortError")),
            { once: true },
          );
        });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    const view1 = renderAppAt(["/"]);

    // 1. Abort on dialog close (Cancel)
    await user.click(
      await screen.findByRole("button", {
        name: messages.reception.ariaActions.editAt("14:00"),
      }),
    );
    const dialog1 = await screen.findByRole("dialog", {
      name: messages.reception.editDialog.title,
    });
    await user.type(
      within(dialog1).getByLabelText(messages.reception.fields.room),
      " X",
    );
    await user.click(
      within(dialog1).getByRole("button", {
        name: messages.reception.editDialog.submit,
      }),
    );
    await waitFor(() => expect(capturedSignals).toHaveLength(1));
    expect(capturedSignals[0]?.aborted).toBe(false);
    const cancelButtons = within(dialog1).getAllByRole("button", {
      name: messages.app.cancel,
    });
    await user.click(cancelButtons[cancelButtons.length - 1]!);
    expect(capturedSignals[0]?.aborted).toBe(true);

    // 2. Abort on branch switch
    await user.click(
      await screen.findByRole("button", {
        name: messages.reception.ariaActions.editAt("14:00"),
      }),
    );
    const dialog2 = await screen.findByRole("dialog", {
      name: messages.reception.editDialog.title,
    });
    await user.type(
      within(dialog2).getByLabelText(messages.reception.fields.room),
      " Y",
    );
    await user.click(
      within(dialog2).getByRole("button", {
        name: messages.reception.editDialog.submit,
      }),
    );
    await waitFor(() => expect(capturedSignals).toHaveLength(2));
    await user.selectOptions(
      screen.getByLabelText(messages.branchSelector.label),
      "2",
    );
    expect(capturedSignals[1]?.aborted).toBe(true);

    // 3. Abort on navigation/unmount
    await user.click(
      await screen.findByRole("button", {
        name: messages.reception.ariaActions.editAt("14:00"),
      }),
    );
    const dialog3 = await screen.findByRole("dialog", {
      name: messages.reception.editDialog.title,
    });
    await user.type(
      within(dialog3).getByLabelText(messages.reception.fields.room),
      " Z",
    );
    await user.click(
      within(dialog3).getByRole("button", {
        name: messages.reception.editDialog.submit,
      }),
    );
    await waitFor(() => expect(capturedSignals).toHaveLength(3));
    view1.unmount();
    expect(capturedSignals[2]?.aborted).toBe(true);

    // 4. Latest-request-wins on schedule loads
    getReservationsCount = 0;
    firstReloadDeferred = createDeferred<Response>();
    const view2 = renderAppAt(["/"]);
    expect(await screen.findByText("Abort Test Patient")).toBeInTheDocument();

    // Trigger stale load (count=2, deferred) then newer load (count=3, resolves immediately)
    await user.click(
      screen.getByRole("button", { name: messages.reception.buttons.nextDay }),
    );
    await user.click(
      screen.getByRole("button", { name: messages.reception.buttons.today }),
    );
    expect(await screen.findByText("Newest Schedule Row")).toBeInTheDocument();

    firstReloadDeferred.resolve(
      jsonResponse(200, {
        reservations: [{ ...resRow, patientName: "Stale Old Row" }],
      }),
    );
    await waitFor(() => {
      expect(screen.queryByText("Stale Old Row")).not.toBeInTheDocument();
      expect(screen.getByText("Newest Schedule Row")).toBeInTheDocument();
    });

    // 5. Abort on logout
    await user.click(
      screen.getByRole("button", {
        name: messages.reception.ariaActions.editAt("14:00"),
      }),
    );
    const dialog4 = await screen.findByRole("dialog", {
      name: messages.reception.editDialog.title,
    });
    await user.type(
      within(dialog4).getByLabelText(messages.reception.fields.room),
      " L",
    );
    await user.click(
      within(dialog4).getByRole("button", {
        name: messages.reception.editDialog.submit,
      }),
    );
    await waitFor(() => expect(capturedSignals).toHaveLength(4));
    await user.click(
      screen.getByRole("button", { name: messages.shell.logoutButton }),
    );
    expect(capturedSignals[3]?.aborted).toBe(true);
    expect(
      await screen.findByRole("heading", { name: messages.login.title }),
    ).toBeInTheDocument();
    view2.unmount();

    // 6. 401 during edit navigates to /login
    return401OnPatch = true;
    const view3 = renderAppAt(["/"]);
    await user.click(
      await screen.findByRole("button", {
        name: messages.reception.ariaActions.editAt("14:00"),
      }),
    );
    const dialog5 = await screen.findByRole("dialog", {
      name: messages.reception.editDialog.title,
    });
    await user.type(
      within(dialog5).getByLabelText(messages.reception.fields.room),
      " W",
    );
    await user.click(
      within(dialog5).getByRole("button", {
        name: messages.reception.editDialog.submit,
      }),
    );
    expect(
      await screen.findByRole("heading", { name: messages.login.title }),
    ).toBeInTheDocument();
    view3.unmount();
  });

  it("renders Edit action in consistent reading order in card/narrow layout and works cleanly in RTL", async () => {
    const user = userEvent.setup();
    const today = getCairoTodayDate();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const recUser = makeUser({
      id: 2,
      role: "receptionist",
      defaultBranchId: 1,
      branches: [b1],
    });

    const bookedRow = makeReservation({
      id: 701,
      reference: "BR1-2026-0701",
      doctorId: 1,
      patientName: "سارة محمود",
      phone: "01012345678",
      date: today,
      time: "14:00",
      room: "غرفة ١",
      status: "booked",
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
      if (call.url.startsWith("/api/reservations") && call.method === "GET") {
        return jsonResponse(200, { reservations: [bookedRow] });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    render(
      <div dir="rtl">
        <MemoryRouter initialEntries={["/"]}>
          <AppShell />
        </MemoryRouter>
      </div>,
    );

    const rowEl = (await screen.findByText("سارة محمود")).closest("li");
    expect(rowEl).not.toBeNull();

    // Reading order of actions in the row card: Complete -> No-show -> Edit -> Cancel
    const rowButtons = within(rowEl!).getAllByRole("button");
    expect(rowButtons.map((btn) => btn.textContent)).toEqual([
      messages.reception.buttons.complete,
      messages.reception.buttons.noShow,
      messages.reception.buttons.edit,
      messages.reception.buttons.cancel,
    ]);

    // Mobile card labels remain present (`md:hidden`) and logical text-start is used
    const scheduleSection = rowEl!.closest("section");
    expect(scheduleSection).toHaveClass("text-start");

    await user.click(rowButtons[2]!);
    const dialog = await screen.findByRole("dialog", {
      name: messages.reception.editDialog.title,
    });
    expect(dialog).toHaveClass("text-start");
    expect(
      within(dialog).getByLabelText(messages.reception.fields.patientName),
    ).toHaveAttribute("dir", "auto");
    expect(
      within(dialog).getByLabelText(messages.reception.fields.phone),
    ).toHaveAttribute("dir", "ltr");
  });
});

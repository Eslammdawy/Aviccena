import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import type { AuthBranch, ManagedUser } from "../api/types";
import { messages } from "../i18n/messages";
import { AppShell } from "../routes/AppRoutes";
import { TestPatientConsumer } from "../test/TestPatientConsumer";
import {
  createDeferred,
  installFetchMock,
  jsonResponse,
  makeBranch,
  makeUser,
} from "../test/mockFetch";

function makeManagedUser(overrides: Partial<ManagedUser> = {}): ManagedUser {
  return {
    id: 1,
    username: "mgr1",
    fullName: "Manager One",
    role: "manager",
    defaultBranchId: null,
    active: true,
    mustChangePassword: false,
    branches: [],
    createdAt: "2026-12-01T10:00:00+02:00",
    updatedAt: "2026-12-01T10:00:00+02:00",
    ...overrides,
  };
}

function renderAppAt(initialPath: string) {
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <AppShell workspaceHome={<TestPatientConsumer />} />
    </MemoryRouter>,
  );
}

describe("UsersScreen, navigation guards, filters, modals, and one-time password dialog", () => {
  it("hides Users link for receptionists and redirects /users to / without requesting /api/users", async () => {
    const recUser = makeUser({
      id: 2,
      username: "rec1",
      role: "receptionist",
      defaultBranchId: 1,
      branches: [makeBranch(1, "BR1", "Downtown")],
    });

    const { calls } = installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: recUser });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, {
          branches: recUser.branches,
          defaultBranchId: 1,
        });
      }
      if (call.url === "/api/health") {
        return jsonResponse(200, { status: "ok", database: "connected" });
      }
      return jsonResponse(404, { error: { code: "NOT_FOUND", message: "No" } });
    });

    renderAppAt("/users");

    expect(
      await screen.findByTestId("test-patient-consumer"),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: messages.shell.usersNavLink }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: messages.users.pageTitle }),
    ).not.toBeInTheDocument();
    expect(calls.filter((c) => c.url.startsWith("/api/users"))).toHaveLength(0);
  });

  it("allows a branchless manager to open /users with no branch selected while keeping / branch-gated", async () => {
    const branches: AuthBranch[] = [
      makeBranch(1, "BR1", "Downtown"),
      makeBranch(2, "BR2", "Westbay"),
    ];
    const mgrUser = makeUser({
      id: 1,
      username: "mgr1",
      fullName: "د. سارة Ahmed",
      role: "manager",
      defaultBranchId: null,
      branches,
    });
    const usersList: ManagedUser[] = [
      makeManagedUser({ id: 1, username: "mgr1", fullName: "د. سارة Ahmed" }),
      makeManagedUser({
        id: 2,
        username: "rec.one",
        fullName: "أحمد Mohamed",
        role: "receptionist",
        defaultBranchId: 1,
        branches: [branches[0]!],
      }),
    ];

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: mgrUser });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches, defaultBranchId: null });
      }
      if (call.url === "/api/users") {
        return jsonResponse(200, { users: usersList });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    const user = userEvent.setup();
    renderAppAt("/");

    expect(
      await screen.findByText(messages.shell.selectBranchHeading),
    ).toBeInTheDocument();

    const usersLink = screen.getByRole("link", {
      name: messages.shell.usersNavLink,
    });
    await user.click(usersLink);

    expect(
      await screen.findByRole("heading", { name: messages.users.pageTitle }),
    ).toBeInTheDocument();

    // Mixed name uses <bdi dir="auto"> and username uses dir="ltr"
    const row = screen.getByTestId("user-row-2");
    const nameBdi = within(row).getByText("أحمد Mohamed");
    expect(nameBdi.tagName.toLowerCase()).toBe("bdi");
    expect(nameBdi).toHaveAttribute("dir", "auto");
    const usernameSpan = within(row).getByText("rec.one");
    expect(usernameSpan).toHaveAttribute("dir", "ltr");

    // No sensitive fields in rendered DOM
    expect(document.body.innerHTML).not.toMatch(/password_hash|passwordHash/);
  });

  it("filters in-memory without touching URL, preserves filters across reloads, and enforces disabled row/self controls", async () => {
    const branches = [makeBranch(1, "BR1", "Downtown")];
    const mgrUser = makeUser({
      id: 1,
      username: "mgr1",
      fullName: "Sole Active Manager",
      role: "manager",
      defaultBranchId: null,
      branches,
    });
    const usersList: ManagedUser[] = [
      makeManagedUser({ id: 1, username: "mgr1", fullName: "Sole Active Manager" }),
      makeManagedUser({
        id: 2,
        username: "rec_active",
        fullName: "Active Reception",
        role: "receptionist",
        defaultBranchId: 1,
        branches,
        active: true,
      }),
      makeManagedUser({
        id: 3,
        username: "rec_inactive",
        fullName: "Inactive Reception",
        role: "receptionist",
        defaultBranchId: 1,
        branches,
        active: false,
      }),
    ];

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: mgrUser });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches, defaultBranchId: null });
      }
      if (call.url === "/api/users" && call.method === "GET") {
        return jsonResponse(200, { users: usersList });
      }
      if (call.url === "/api/users/1" && call.method === "GET") {
        return jsonResponse(200, {
          user: usersList[0],
          review: { preservedBranches: [], reviewVersion: "v1" },
        });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    const user = userEvent.setup();
    renderAppAt("/users");

    const selfRow = await screen.findByTestId("user-row-1");
    expect(
      within(selfRow).getByRole("button", {
        name: messages.users.actions.resetPassword,
      }),
    ).toBeDisabled();
    expect(
      within(selfRow).getByRole("button", {
        name: messages.users.actions.deactivate,
      }),
    ).toBeDisabled();
    expect(within(selfRow).getByText(messages.users.hints.selfAction)).toBeInTheDocument();

    // Opening Edit on signed-in manager's own row disables Role with hint while keeping Full name & Default branch editable
    await user.click(
      within(selfRow).getByRole("button", { name: messages.users.actions.edit }),
    );
    const selfEditDialog = await screen.findByRole("dialog");
    expect(
      await within(selfEditDialog).findByLabelText(messages.users.fields.role),
    ).toBeDisabled();
    expect(
      within(selfEditDialog).getByText(messages.users.hints.selfRoleLocked),
    ).toBeInTheDocument();
    expect(
      within(selfEditDialog).getByLabelText(messages.users.fields.fullName),
    ).toBeEnabled();
    expect(
      within(selfEditDialog).getByLabelText(
        messages.users.fields.defaultBranch,
      ),
    ).toBeEnabled();
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    const inactiveRow = screen.getByTestId("user-row-3");
    expect(
      within(inactiveRow).getByRole("button", {
        name: messages.users.actions.resetPassword,
      }),
    ).toBeDisabled();
    expect(
      within(inactiveRow).getByText(messages.users.hints.inactiveReset),
    ).toBeInTheDocument();

    // Filter by status and search query
    await user.selectOptions(
      screen.getByLabelText(messages.users.statusFilterLabel),
      "inactive",
    );
    expect(screen.queryByTestId("user-row-1")).not.toBeInTheDocument();
    expect(screen.queryByTestId("user-row-2")).not.toBeInTheDocument();
    expect(screen.getByTestId("user-row-3")).toBeInTheDocument();

    await user.selectOptions(
      screen.getByLabelText(messages.users.statusFilterLabel),
      "all",
    );
    await user.type(
      screen.getByLabelText(messages.users.searchLabel),
      "rec_active",
    );
    expect(screen.getByTestId("user-row-2")).toBeInTheDocument();
    expect(screen.queryByTestId("user-row-3")).not.toBeInTheDocument();
    expect(window.location.search).toBe("");
  });

  it("handles Create modal focus/Escape/busy lock, double-submit prevention, and one-time password dialog", async () => {
    const branches = [makeBranch(1, "BR1", "Downtown")];
    const mgrUser = makeUser({
      id: 1,
      username: "mgr1",
      role: "manager",
      defaultBranchId: null,
      branches,
    });
    const usersList: ManagedUser[] = [makeManagedUser()];
    const createPostDeferred = createDeferred<Response>();

    const { calls } = installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: mgrUser });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches, defaultBranchId: null });
      }
      if (call.url === "/api/users" && call.method === "GET") {
        return jsonResponse(200, { users: usersList });
      }
      if (call.url === "/api/users" && call.method === "POST") {
        return await createPostDeferred.promise;
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    const user = userEvent.setup();
    const writeTextMock = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockResolvedValue(undefined);
    renderAppAt("/users");

    const createBtn = await screen.findByRole("button", {
      name: messages.users.createButton,
    });
    await user.click(createBtn);

    const dialog = await screen.findByRole("dialog");
    expect(dialog.contains(document.activeElement)).toBe(true);

    // Focus trap keeps Tab / Shift+Tab inside the open modal
    const closeBtn = within(dialog).getAllByRole("button", {
      name: messages.app.cancel,
    })[0]!;
    expect(document.activeElement).toBe(closeBtn);
    await user.keyboard("{Shift>}{Tab}{/Shift}");
    expect(dialog.contains(document.activeElement)).toBe(true);
    await user.tab();
    expect(document.activeElement).toBe(closeBtn);

    // Escape closes modal when idle and restores focus to Create button
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(document.activeElement).toBe(createBtn);

    // Reopen and submit
    await user.click(createBtn);
    const createDialog = await screen.findByRole("dialog");
    await user.type(
      within(createDialog).getByLabelText(messages.users.fields.username),
      "new.rec",
    );
    await user.type(
      within(createDialog).getByLabelText(messages.users.fields.fullName),
      "New Reception",
    );

    const submitBtn = within(createDialog).getByRole("button", {
      name: messages.users.createModal.submit,
    });
    await user.click(submitBtn);

    expect(
      within(createDialog).getByRole("button", {
        name: messages.users.createModal.submitting,
      }),
    ).toBeDisabled();
    expect(calls.filter((c) => c.url === "/api/users" && c.method === "POST")).toHaveLength(1);

    // Escape & backdrop click do not close while loading
    await user.keyboard("{Escape}");
    fireEvent.mouseDown(screen.getByTestId("modal-backdrop"));
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    const createdUser = makeManagedUser({
      id: 2,
      username: "new.rec",
      fullName: "New Reception",
      role: "receptionist",
      defaultBranchId: 1,
      branches,
      mustChangePassword: true,
    });
    usersList.push(createdUser);

    createPostDeferred.resolve(
      jsonResponse(201, {
        user: createdUser,
        temporaryPassword: "AbCd-2345-EfGh-6789",
      }),
    );

    // One-time temporary password dialog opens
    const tempPassEl = await screen.findByTestId("temporary-password-value");
    expect(tempPassEl).toHaveTextContent("AbCd-2345-EfGh-6789");

    // Cannot dismiss temp password dialog with Escape or backdrop click
    await user.keyboard("{Escape}");
    fireEvent.mouseDown(screen.getByTestId("modal-backdrop"));
    expect(screen.getByTestId("temporary-password-value")).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", {
        name: messages.users.tempPasswordModal.copyButton,
      }),
    );
    expect(writeTextMock).toHaveBeenCalledWith("AbCd-2345-EfGh-6789");
    expect(
      await screen.findByText(messages.users.tempPasswordModal.copiedStatus),
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", {
        name: messages.users.tempPasswordModal.acknowledgeButton,
      }),
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain("AbCd-2345-EfGh-6789");
  });

  it("shows membership review on manager -> receptionist demotion, reloads on 409 STALE_REVIEW, and shows neutral notice on 409 ALREADY_INACTIVE", async () => {
    const branches = [
      makeBranch(1, "BR1", "Downtown"),
      makeBranch(2, "BR2", "Westbay"),
    ];
    const mgrUser = makeUser({
      id: 1,
      username: "mgr1",
      role: "manager",
      defaultBranchId: null,
      branches,
    });
    const mgr2 = makeManagedUser({
      id: 2,
      username: "mgr2",
      fullName: "Manager Two",
      role: "manager",
      defaultBranchId: 1,
      branches: [],
    });
    let usersList: ManagedUser[] = [makeManagedUser(), mgr2];
    let getDetailCalls = 0;
    let patchCalls = 0;

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: mgrUser });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches, defaultBranchId: null });
      }
      if (call.url === "/api/users" && call.method === "GET") {
        return jsonResponse(200, { users: usersList });
      }
      if (call.url === "/api/users/2" && call.method === "GET") {
        getDetailCalls += 1;
        return jsonResponse(200, {
          user: mgr2,
          review: {
            preservedBranches: getDetailCalls === 1 ? [branches[0]!] : branches,
            reviewVersion: `v${getDetailCalls}`,
          },
        });
      }
      if (call.url === "/api/users/2" && call.method === "PATCH") {
        patchCalls += 1;
        if (patchCalls === 1) {
          return jsonResponse(409, {
            error: { code: "STALE_REVIEW", message: "Stale review" },
          });
        }
        const demoted: ManagedUser = {
          ...mgr2,
          role: "receptionist",
          defaultBranchId: 2,
          branches,
        };
        usersList = [usersList[0]!, demoted];
        return jsonResponse(200, { user: demoted });
      }
      if (call.url === "/api/users/2/deactivate" && call.method === "POST") {
        usersList = [usersList[0]!, { ...usersList[1]!, active: false }];
        return jsonResponse(409, {
          error: { code: "ALREADY_INACTIVE", message: "Already inactive" },
        });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    const user = userEvent.setup();
    renderAppAt("/users");

    const searchInput = await screen.findByLabelText(
      messages.users.searchLabel,
    );
    await user.type(searchInput, "mgr2");

    const row2 = await screen.findByTestId("user-row-2");
    await user.click(
      within(row2).getByRole("button", { name: messages.users.actions.edit }),
    );

    const editDialog = await screen.findByRole("dialog");
    const roleSelect = await within(editDialog).findByLabelText(
      messages.users.fields.role,
    );
    await user.selectOptions(roleSelect, "receptionist");

    const reviewSection = await within(editDialog).findByTestId(
      "membership-review-section",
    );
    const preservedList = within(reviewSection).getByRole("list");
    expect(within(preservedList).getByText("Downtown")).toBeInTheDocument();

    const confirmCheckbox = within(reviewSection).getByRole("checkbox", {
      name: messages.users.editModal.confirmReviewLabel,
    });
    await user.click(confirmCheckbox);
    await user.click(
      within(editDialog).getByRole("button", {
        name: messages.users.editModal.submit,
      }),
    );

    // 409 STALE_REVIEW reloads review details and unchecks confirmation
    expect(
      await within(editDialog).findByText(messages.errors.STALE_REVIEW),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(getDetailCalls).toBe(2);
    });
    expect(confirmCheckbox).not.toBeChecked();

    await user.click(confirmCheckbox);
    await user.click(
      within(editDialog).getByRole("button", {
        name: messages.users.editModal.submit,
      }),
    );

    expect(
      await screen.findByText(messages.users.notices.userUpdated),
    ).toBeInTheDocument();

    // Deactivate returning 409 ALREADY_INACTIVE closes dialog, reloads, and shows neutral notice
    const updatedRow2 = await screen.findByTestId("user-row-2");
    await user.click(
      within(updatedRow2).getByRole("button", {
        name: messages.users.actions.deactivate,
      }),
    );
    await user.click(
      screen.getByRole("button", {
        name: messages.users.confirmModal.deactivateSubmit,
      }),
    );

    expect(
      await screen.findByText(messages.errors.ALREADY_INACTIVE),
    ).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(searchInput).toHaveValue("mgr2");
  });
});

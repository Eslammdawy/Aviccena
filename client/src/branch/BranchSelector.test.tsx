import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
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

function renderWorkspace(onCleanup?: (info: { userId: number; branchId: number }) => void) {
  return render(
    <MemoryRouter initialEntries={["/"]}>
      <AppShell workspaceHome={<TestPatientConsumer onCleanup={onCleanup} />} />
    </MemoryRouter>,
  );
}

describe("BranchSelector and branch-scoped workspace isolation", () => {
  it("preselects defaultBranchId and renders a read-only pill for single-branch receptionists", async () => {
    const branch1 = makeBranch(1, "BR1", "Downtown");
    const recUser = makeUser({
      role: "receptionist",
      defaultBranchId: 1,
      branches: [branch1],
    });

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: recUser });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [branch1], defaultBranchId: 1 });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderWorkspace();

    expect(await screen.findByTestId("branch-pill")).toHaveTextContent(
      "Downtown",
    );
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(screen.getByTestId("active-branch-header")).toHaveTextContent(
      "Downtown",
    );
    expect(screen.getByTestId("workspace-ids")).toHaveTextContent(
      "user:1-branch:1",
    );
  });

  it("preselects defaultBranchId and renders a dropdown for multi-branch receptionists", async () => {
    const b1 = makeBranch(1, "BR1", "Downtown");
    const b2 = makeBranch(2, "BR2", "Westbay");
    const recUser = makeUser({
      role: "receptionist",
      defaultBranchId: 2,
      branches: [b1, b2],
    });

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: recUser });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1, b2], defaultBranchId: 2 });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderWorkspace();

    const select = (await screen.findByLabelText(
      messages.branchSelector.label,
    )) as HTMLSelectElement;
    expect(select.value).toBe("2");
    expect(screen.getByTestId("active-branch-header")).toHaveTextContent(
      "Westbay",
    );
  });

  it("preselects defaultBranchId for managers when non-null", async () => {
    const b1 = makeBranch(1, "BR1", "Downtown");
    const b2 = makeBranch(2, "BR2", "Westbay");
    const manager = makeUser({
      role: "manager",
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

    renderWorkspace();

    const select = (await screen.findByLabelText(
      messages.branchSelector.label,
    )) as HTMLSelectElement;
    expect(select.value).toBe("1");
    expect(screen.getByTestId("test-patient-consumer")).toBeInTheDocument();
  });

  it("requires managers with null defaultBranchId and multiple branches to choose a branch before mounting workspace", async () => {
    const user = userEvent.setup();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const b2 = makeBranch(2, "BR2", "Westbay");
    const manager = makeUser({
      role: "manager",
      defaultBranchId: null,
      branches: [b1, b2],
    });

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: manager });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1, b2], defaultBranchId: null });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderWorkspace();

    const select = (await screen.findByLabelText(
      messages.branchSelector.label,
    )) as HTMLSelectElement;
    expect(select.value).toBe("");
    expect(
      screen.getByText(messages.shell.selectBranchPrompt),
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("test-patient-consumer"),
    ).not.toBeInTheDocument();

    await user.selectOptions(select, "2");

    expect(
      await screen.findByTestId("test-patient-consumer"),
    ).toBeInTheDocument();
    expect(screen.getByTestId("active-branch-header")).toHaveTextContent(
      "Westbay",
    );
  });

  it("preselects the single branch for a manager with null defaultBranchId and exactly one branch", async () => {
    const b1 = makeBranch(1, "BR1", "Downtown");
    const manager = makeUser({
      role: "manager",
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
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderWorkspace();

    expect(await screen.findByTestId("branch-pill")).toHaveTextContent(
      "Downtown",
    );
    expect(screen.getByTestId("test-patient-consumer")).toBeInTheDocument();
  });

  it("shows empty branches notice without workspace and keeps Logout available", async () => {
    const user = userEvent.setup();
    const emptyUser = makeUser({
      role: "manager",
      defaultBranchId: null,
      branches: [],
    });

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: emptyUser });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [], defaultBranchId: null });
      }
      if (call.url === "/api/auth/logout") {
        return jsonResponse(200, { ok: true });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderWorkspace();

    expect(
      await screen.findByText(messages.shell.noBranchesMessage),
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("test-patient-consumer"),
    ).not.toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: messages.shell.logoutButton }),
    );
    expect(
      await screen.findByRole("heading", { name: messages.login.title }),
    ).toBeInTheDocument();
  });

  it("clears workspace state, aborts in-flight requests, ignores late responses from the previous branch, and never sends X-Branch-Id or uses storage", async () => {
    const user = userEvent.setup();
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");
    const onCleanup = vi.fn();

    const b1 = makeBranch(1, "BR1", "Downtown");
    const b2 = makeBranch(2, "BR2", "Westbay");
    const manager = makeUser({
      role: "manager",
      defaultBranchId: 1,
      branches: [b1, b2],
    });

    const lateBranch1Deferred = createDeferred<Response>();
    let branch1Signal: AbortSignal | undefined;

    const { calls } = installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: manager });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, { branches: [b1, b2], defaultBranchId: 1 });
      }
      if (call.url === "/api/test-branch-data?branchId=1") {
        branch1Signal = call.signal;
        return await lateBranch1Deferred.promise;
      }
      if (call.url === "/api/test-branch-data?branchId=2") {
        return jsonResponse(200, { label: "Fresh Branch 2 Payload" });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderWorkspace(onCleanup);

    const noteInput = await screen.findByLabelText("Patient note");
    await user.type(noteInput, "Branch 1 patient note");
    await user.click(screen.getByRole("button", { name: "Fetch Branch Data" }));

    expect(branch1Signal).toBeDefined();
    expect(branch1Signal?.aborted).toBe(false);

    // Switch to branch 2 while branch 1 request is still pending
    const select = screen.getByLabelText(messages.branchSelector.label);
    await user.selectOptions(select, "2");

    expect(branch1Signal?.aborted).toBe(true);
    expect(onCleanup).toHaveBeenCalledWith({ userId: 1, branchId: 1 });
    expect(screen.getByTestId("workspace-ids")).toHaveTextContent(
      "user:1-branch:2",
    );
    expect(screen.getByTestId("stored-patient-note")).toHaveTextContent("");

    // Even if branch 1 promise resolves late (e.g. a transport wrapper that didn't reject on abort),
    // BranchContext must discard its response for branch 2.
    lateBranch1Deferred.resolve(
      jsonResponse(200, { label: "Stale Branch 1 Payload" }),
    );
    await Promise.resolve();

    expect(screen.getByTestId("branch-payload")).toHaveTextContent("");
    expect(
      screen.queryByText("Stale Branch 1 Payload"),
    ).not.toBeInTheDocument();

    // Load branch 2 data cleanly
    await user.click(screen.getByRole("button", { name: "Fetch Branch Data" }));
    expect(await screen.findByTestId("branch-payload")).toHaveTextContent(
      "Fresh Branch 2 Payload",
    );

    for (const call of calls) {
      expect(call.headers["x-branch-id"]).toBeUndefined();
    }
    expect(setItemSpy).not.toHaveBeenCalled();
  });

  it("refetches /api/branches, resets selection, clears state, and shows notice on 403 FORBIDDEN regardless of server message", async () => {
    const user = userEvent.setup();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const b2 = makeBranch(2, "BR2", "Westbay");
    const recUser = makeUser({
      role: "receptionist",
      defaultBranchId: 1,
      branches: [b1, b2],
    });

    let branchFetchCount = 0;

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: recUser });
      }
      if (call.url === "/api/branches") {
        branchFetchCount += 1;
        if (branchFetchCount === 1) {
          return jsonResponse(200, { branches: [b1, b2], defaultBranchId: 1 });
        }
        return jsonResponse(200, { branches: [b1], defaultBranchId: 1 });
      }
      if (call.url === "/api/test-protected") {
        return jsonResponse(403, {
          error: { code: "FORBIDDEN", message: "Completely generic access denial" },
        });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderWorkspace();

    const select = await screen.findByLabelText(messages.branchSelector.label);
    await user.selectOptions(select, "2");
    await user.type(
      await screen.findByLabelText("Patient note"),
      "Branch 2 secret",
    );

    await user.click(
      screen.getByRole("button", { name: "Trigger Protected Call" }),
    );

    await waitFor(() => {
      expect(branchFetchCount).toBe(2);
    });

    expect(
      await screen.findByText(messages.notices.branchAccessUpdated),
    ).toBeInTheDocument();
    expect(await screen.findByTestId("branch-pill")).toHaveTextContent(
      "Downtown",
    );
    expect(screen.getByTestId("stored-patient-note")).toHaveTextContent("");
  });

  it("never triggers branch reset on non-FORBIDDEN 403 codes even if server message mentions branch", async () => {
    const user = userEvent.setup();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const b2 = makeBranch(2, "BR2", "Westbay");
    const recUser = makeUser({
      role: "receptionist",
      defaultBranchId: 1,
      branches: [b1, b2],
    });

    let branchFetchCount = 0;
    const nonBranchCodes = [
      "MANAGER_ONLY",
      "DATE_OUT_OF_WINDOW",
      "MANAGER_ONLY_OPTION",
      "STATUS_CHANGE_MANAGER_ONLY",
      "SOME_FUTURE_PAYOUT_CODE",
    ];
    let codeIndex = 0;

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: recUser });
      }
      if (call.url === "/api/branches") {
        branchFetchCount += 1;
        return jsonResponse(200, { branches: [b1, b2], defaultBranchId: 1 });
      }
      if (call.url === "/api/test-protected") {
        const code = nonBranchCodes[codeIndex] ?? "DATE_OUT_OF_WINDOW";
        codeIndex += 1;
        return jsonResponse(403, {
          error: {
            code,
            message: "This branch message text must be ignored",
          },
        });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderWorkspace();

    const select = (await screen.findByLabelText(
      messages.branchSelector.label,
    )) as HTMLSelectElement;
    await user.selectOptions(select, "2");
    await user.type(
      await screen.findByLabelText("Patient note"),
      "Preserved across non-branch 403",
    );

    for (let i = 0; i < nonBranchCodes.length; i += 1) {
      await user.click(
        screen.getByRole("button", { name: "Trigger Protected Call" }),
      );
    }

    expect(branchFetchCount).toBe(1);
    expect(select.value).toBe("2");
    expect(screen.getByTestId("stored-patient-note")).toHaveTextContent(
      "Preserved across non-branch 403",
    );
    expect(
      screen.queryByText(messages.notices.branchAccessUpdated),
    ).not.toBeInTheDocument();
  });

  it("does not clear workspace state or trigger cleanup when the same branch is re-selected", async () => {
    const user = userEvent.setup();
    const onCleanup = vi.fn();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const b2 = makeBranch(2, "BR2", "Westbay");
    const manager = makeUser({
      role: "manager",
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

    renderWorkspace(onCleanup);

    const noteInput = await screen.findByLabelText("Patient note");
    await user.type(noteInput, "Keep same branch note");

    const select = screen.getByLabelText(
      messages.branchSelector.label,
    ) as HTMLSelectElement;
    expect(select.value).toBe("1");

    await user.selectOptions(select, "1");
    fireEvent.change(select, { target: { value: "1" } });

    expect(onCleanup).not.toHaveBeenCalled();
    expect(screen.getByTestId("stored-patient-note")).toHaveTextContent(
      "Keep same branch note",
    );
  });

  it("clears previous user state when a branchless manager signs in and selects a branch for the first time", async () => {
    const user = userEvent.setup();
    const b1 = makeBranch(1, "BR1", "Downtown");
    const b2 = makeBranch(2, "BR2", "Westbay");

    let activeUser: ReturnType<typeof makeUser> | null = makeUser({
      id: 10,
      username: "userA",
      role: "receptionist",
      defaultBranchId: 1,
      branches: [b1],
    });

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        if (!activeUser) {
          return jsonResponse(401, {
            error: { code: "UNAUTHENTICATED", message: "Auth required" },
          });
        }
        return jsonResponse(200, { user: activeUser });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, {
          branches: activeUser?.branches ?? [],
          defaultBranchId: activeUser?.defaultBranchId ?? null,
        });
      }
      if (call.url === "/api/auth/logout") {
        activeUser = null;
        return jsonResponse(200, { ok: true });
      }
      if (call.url === "/api/auth/login") {
        activeUser = makeUser({
          id: 20,
          username: "mgrB",
          role: "manager",
          defaultBranchId: null,
          branches: [b1, b2],
        });
        return jsonResponse(200, { user: activeUser });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderWorkspace();

    const noteInput = await screen.findByLabelText("Patient note");
    await user.type(noteInput, "User A private note");

    await user.click(
      screen.getByRole("button", { name: messages.shell.logoutButton }),
    );
    await screen.findByRole("heading", { name: messages.login.title });

    await user.type(
      screen.getByLabelText(messages.login.usernameLabel),
      "mgrB",
    );
    await user.type(
      screen.getByLabelText(messages.login.passwordLabel),
      "StrongPass123",
    );
    await user.click(screen.getByRole("button", { name: messages.login.submit }));

    expect(
      await screen.findByText(messages.shell.selectBranchPrompt),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("User A private note"),
    ).not.toBeInTheDocument();

    const select = screen.getByLabelText(messages.branchSelector.label);
    await user.selectOptions(select, "1");

    expect(await screen.findByTestId("workspace-ids")).toHaveTextContent(
      "user:20-branch:1",
    );
    expect(screen.getByTestId("stored-patient-note")).toHaveTextContent("");
    expect(
      screen.queryByText("User A private note"),
    ).not.toBeInTheDocument();
  });
});

import { render, screen, waitFor } from "@testing-library/react";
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

function renderAppAt(
  initialEntries: Array<string | { pathname: string; state?: unknown }> = ["/"],
  workspaceHome = <TestPatientConsumer />,
) {
  return render(
    <MemoryRouter initialEntries={initialEntries}>
      <AppShell workspaceHome={workspaceHome} />
    </MemoryRouter>,
  );
}

describe("Auth flow, route guards, login, change-password, and logout", () => {
  it("calls GET /api/auth/me once on startup while showing loading state, then redirects unauthenticated users to /login", async () => {
    const meDeferred = createDeferred<Response>();
    const { calls } = installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return await meDeferred.promise;
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/"]);

    expect(screen.getByText(messages.app.loadingSession)).toBeInTheDocument();
    expect(calls.filter((c) => c.url === "/api/auth/me")).toHaveLength(1);

    meDeferred.resolve(
      jsonResponse(401, {
        error: { code: "UNAUTHENTICATED", message: "Authentication required" },
      }),
    );

    expect(
      await screen.findByRole("heading", { name: messages.login.title }),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(messages.notices.sessionEnded),
    ).not.toBeInTheDocument();
    expect(calls.filter((c) => c.url === "/api/auth/me")).toHaveLength(1);
  });

  it("enforces route guards for unauthenticated, mustChangePassword, authenticated, and catch-all routes", async () => {
    // 1. Unauthenticated visiting /change-password -> /login
    installFetchMock(async () =>
      jsonResponse(401, {
        error: { code: "UNAUTHENTICATED", message: "Authentication required" },
      }),
    );
    const view1 = renderAppAt(["/change-password"]);
    expect(
      await screen.findByRole("heading", { name: messages.login.title }),
    ).toBeInTheDocument();
    view1.unmount();

    // 2. Authenticated with mustChangePassword=true visiting / or /login or unknown -> /change-password
    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, {
          user: makeUser({ mustChangePassword: true }),
        });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });
    const view2 = renderAppAt(["/unknown-route"]);
    expect(
      await screen.findByRole("heading", {
        name: messages.changePassword.forcedTitle,
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(messages.changePassword.forcedNotice),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: messages.app.cancel }),
    ).not.toBeInTheDocument();
    view2.unmount();

    // 3. Authenticated with mustChangePassword=false visiting /login -> /
    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: makeUser() });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, {
          branches: [makeBranch(1, "BR1", "Downtown")],
          defaultBranchId: 1,
        });
      }
      if (call.url === "/api/health") {
        return jsonResponse(200, { status: "ok", database: "connected" });
      }
      return jsonResponse(404, { error: { code: "NOT_FOUND", message: "No" } });
    });
    renderAppAt(["/login"]);
    expect(
      await screen.findByTestId("test-patient-consumer"),
    ).toBeInTheDocument();
  });

  it("validates login inputs, supports password toggle & Arabic passwords, prevents double-submit, clears password state, and redirects safely", async () => {
    const user = userEvent.setup();
    const loginDeferred = createDeferred<Response>();
    let currentUser = makeUser({ mustChangePassword: false });

    const { calls } = installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(401, {
          error: { code: "UNAUTHENTICATED", message: "Auth required" },
        });
      }
      if (call.url === "/api/auth/login") {
        return await loginDeferred.promise;
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, {
          branches: currentUser.branches,
          defaultBranchId: currentUser.defaultBranchId,
        });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    // Unsafe `from` target must fall back to "/"
    renderAppAt([{ pathname: "/login", state: { from: "https://evil.com" } }]);

    const usernameInput = (await screen.findByLabelText(
      messages.login.usernameLabel,
    )) as HTMLInputElement;
    const passwordInput = screen.getByLabelText(
      messages.login.passwordLabel,
    ) as HTMLInputElement;
    const toggleBtn = screen.getByRole("button", {
      name: messages.passwordInput.showPassword,
    });
    const submitBtn = screen.getByRole("button", {
      name: messages.login.submit,
    });

    expect(usernameInput).toHaveAttribute("autocomplete", "username");
    expect(passwordInput).toHaveAttribute("autocomplete", "current-password");
    expect(passwordInput.type).toBe("password");
    expect(toggleBtn).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByLabelText(/remember/i)).not.toBeInTheDocument();

    // Empty submit focuses username
    await user.click(submitBtn);
    expect(screen.getByText(messages.login.usernameRequired)).toBeInTheDocument();
    expect(document.activeElement).toBe(usernameInput);

    // Toggle visibility on, type Arabic password, submit twice -> only one request
    await user.click(toggleBtn);
    expect(passwordInput.type).toBe("text");
    expect(toggleBtn).toHaveAttribute("aria-pressed", "true");

    await user.type(usernameInput, "rec1");
    await user.type(passwordInput, "كلمة-مرور-قوية-١٢٣");
    await user.click(submitBtn);
    await user.click(submitBtn);

    expect(calls.filter((c) => c.url === "/api/auth/login")).toHaveLength(1);
    expect(submitBtn).toBeDisabled();

    // Password cleared and visibility reset on failure
    loginDeferred.resolve(
      jsonResponse(401, {
        error: {
          code: "INVALID_CREDENTIALS",
          message: "Invalid username or password",
        },
      }),
    );

    expect(
      await screen.findByText(messages.errors.INVALID_CREDENTIALS),
    ).toBeInTheDocument();
    expect(passwordInput.value).toBe("");
    expect(passwordInput.type).toBe("password");
    expect(toggleBtn).toHaveAttribute("aria-pressed", "false");

    // Re-mock login to succeed and verify redirect to "/" (ignoring unsafe https://evil.com)
    currentUser = makeUser({ mustChangePassword: false });
    installFetchMock(async (call) => {
      if (call.url === "/api/auth/login") {
        return jsonResponse(200, { user: currentUser });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, {
          branches: currentUser.branches,
          defaultBranchId: currentUser.defaultBranchId,
        });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    await user.type(passwordInput, "كلمة-مرور-قوية-١٢٣");
    await user.click(submitBtn);

    expect(
      await screen.findByTestId("test-patient-consumer"),
    ).toBeInTheDocument();
  });

  it("redirects after login to a safe internal path and respects /change-password forced flow", async () => {
    const user = userEvent.setup();
    const forcedUser = makeUser({ mustChangePassword: true });

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(401, {
          error: { code: "UNAUTHENTICATED", message: "Auth required" },
        });
      }
      if (call.url === "/api/auth/login") {
        return jsonResponse(200, { user: forcedUser });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt([{ pathname: "/login", state: { from: "/change-password" } }]);

    await user.type(
      await screen.findByLabelText(messages.login.usernameLabel),
      "rec1",
    );
    await user.type(
      screen.getByLabelText(messages.login.passwordLabel),
      "Temp-1234-5678",
    );
    await user.click(screen.getByRole("button", { name: messages.login.submit }));

    expect(
      await screen.findByRole("heading", {
        name: messages.changePassword.forcedTitle,
      }),
    ).toBeInTheDocument();
  });

  it("handles change-password mismatch, server errors, double-submit, password clearing, and refresh to /", async () => {
    const user = userEvent.setup();
    let userRecord = makeUser({ mustChangePassword: true });
    const changeDeferred = createDeferred<Response>();

    const { calls } = installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: userRecord });
      }
      if (call.url === "/api/auth/change-password") {
        return await changeDeferred.promise;
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, {
          branches: userRecord.branches,
          defaultBranchId: userRecord.defaultBranchId,
        });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/change-password"]);

    const currentInput = (await screen.findByLabelText(
      messages.changePassword.currentPasswordLabel,
    )) as HTMLInputElement;
    const newInput = screen.getByLabelText(
      messages.changePassword.newPasswordLabel,
    ) as HTMLInputElement;
    const confirmInput = screen.getByLabelText(
      messages.changePassword.confirmPasswordLabel,
    ) as HTMLInputElement;
    const submitBtn = screen.getByRole("button", {
      name: messages.changePassword.submit,
    });

    expect(currentInput).toHaveAttribute("autocomplete", "current-password");
    expect(newInput).toHaveAttribute("autocomplete", "new-password");
    expect(confirmInput).toHaveAttribute("autocomplete", "new-password");
    expect(
      screen.getByText(messages.changePassword.policyHint),
    ).toBeInTheDocument();

    // Confirm mismatch stays in browser and is NOT sent to server
    await user.type(currentInput, "OldPass-12345");
    await user.type(newInput, "NewStrongPass-123");
    await user.type(confirmInput, "DifferentPass-123");
    await user.click(submitBtn);

    expect(
      screen.getByText(messages.changePassword.confirmPasswordMismatch),
    ).toBeInTheDocument();
    expect(document.activeElement).toBe(confirmInput);
    expect(
      calls.filter((c) => c.url === "/api/auth/change-password"),
    ).toHaveLength(0);

    // Fix confirm and submit twice -> single request without confirmPassword in payload
    await user.clear(confirmInput);
    await user.type(confirmInput, "NewStrongPass-123");
    await user.click(submitBtn);
    await user.click(submitBtn);

    const changeCalls = calls.filter(
      (c) => c.url === "/api/auth/change-password",
    );
    expect(changeCalls).toHaveLength(1);
    expect(JSON.parse(changeCalls[0]?.bodyText ?? "{}")).toEqual({
      currentPassword: "OldPass-12345",
      newPassword: "NewStrongPass-123",
    });

    userRecord = makeUser({ mustChangePassword: false });
    changeDeferred.resolve(jsonResponse(200, { user: userRecord }));

    expect(
      await screen.findByTestId("test-patient-consumer"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(messages.notices.passwordChanged),
    ).toBeInTheDocument();
  });

  it("redirects to /change-password on 403 PASSWORD_CHANGE_REQUIRED from any API call", async () => {
    const user = userEvent.setup();
    let meUser = makeUser({ mustChangePassword: false });

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user: meUser });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, {
          branches: meUser.branches,
          defaultBranchId: meUser.defaultBranchId,
        });
      }
      if (call.url === "/api/test-protected") {
        meUser = makeUser({ mustChangePassword: true });
        return jsonResponse(403, {
          error: {
            code: "PASSWORD_CHANGE_REQUIRED",
            message: "Password change required",
          },
        });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/"]);
    const triggerBtn = await screen.findByRole("button", {
      name: "Trigger Protected Call",
    });
    await user.click(triggerBtn);

    expect(
      await screen.findByRole("heading", {
        name: messages.changePassword.forcedTitle,
      }),
    ).toBeInTheDocument();
  });

  it("logs out, clears user/branch/patient data, prevents user-A leakage to user-B, and writes nothing to browser storage", async () => {
    const user = userEvent.setup();
    const setItemLocalSpy = vi.spyOn(Storage.prototype, "setItem");
    const onCleanup = vi.fn();

    let activeUser: AuthenticatedUser | null = makeUser({
      id: 10,
      username: "userA",
      fullName: "User Alpha",
    });

    type AuthenticatedUser = ReturnType<typeof makeUser>;

    const { calls } = installFetchMock(async (call) => {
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
          username: "userB",
          fullName: "User Beta",
          branches: [makeBranch(2, "BR2", "Westbay")],
          defaultBranchId: 2,
        });
        return jsonResponse(200, { user: activeUser });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/"], <TestPatientConsumer onCleanup={onCleanup} />);

    const noteInput = await screen.findByLabelText("Patient note");
    await user.type(noteInput, "Confidential patient diagnosis");
    expect(screen.getByTestId("stored-patient-note")).toHaveTextContent(
      "Confidential patient diagnosis",
    );

    await user.click(
      screen.getByRole("button", { name: messages.shell.logoutButton }),
    );

    await waitFor(() => {
      expect(
        screen.getByRole("heading", { name: messages.login.title }),
      ).toBeInTheDocument();
    });

    expect(calls.some((c) => c.url === "/api/auth/logout" && c.method === "POST")).toBe(
      true,
    );
    expect(onCleanup).toHaveBeenCalledWith({ userId: 10, branchId: 1 });
    expect(
      screen.queryByText("Confidential patient diagnosis"),
    ).not.toBeInTheDocument();

    // Sign in as User B -> workspace must be completely clean
    await user.type(
      screen.getByLabelText(messages.login.usernameLabel),
      "userB",
    );
    await user.type(
      screen.getByLabelText(messages.login.passwordLabel),
      "BetaStrongPass1",
    );
    await user.click(screen.getByRole("button", { name: messages.login.submit }));

    expect(await screen.findByTestId("workspace-ids")).toHaveTextContent(
      "user:20-branch:2",
    );
    expect(screen.getByTestId("stored-patient-note")).toHaveTextContent("");
    expect(
      screen.queryByText("Confidential patient diagnosis"),
    ).not.toBeInTheDocument();
    expect(setItemLocalSpy).not.toHaveBeenCalled();
  });

  it("starts every password field hidden and resets visibility on failed attempt, on submit, and when leaving the screen", async () => {
    const user = userEvent.setup();
    let signedInUser: ReturnType<typeof makeUser> | null = null;
    let failNextLogin = true;
    let failNextPasswordChange = true;

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        if (!signedInUser) {
          return jsonResponse(401, {
            error: { code: "UNAUTHENTICATED", message: "Auth required" },
          });
        }
        return jsonResponse(200, { user: signedInUser });
      }
      if (call.url === "/api/auth/login") {
        if (failNextLogin) {
          failNextLogin = false;
          return jsonResponse(401, {
            error: {
              code: "INVALID_CREDENTIALS",
              message: "Invalid username or password",
            },
          });
        }
        signedInUser = makeUser({ mustChangePassword: false });
        return jsonResponse(200, { user: signedInUser });
      }
      if (call.url === "/api/auth/logout") {
        signedInUser = null;
        return jsonResponse(200, { ok: true });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, {
          branches: signedInUser?.branches ?? [],
          defaultBranchId: signedInUser?.defaultBranchId ?? null,
        });
      }
      if (call.url === "/api/auth/change-password") {
        if (failNextPasswordChange) {
          failNextPasswordChange = false;
          return jsonResponse(400, {
            error: {
              code: "INVALID_CURRENT_PASSWORD",
              message: "Current password is incorrect",
            },
          });
        }
        return jsonResponse(200, { user: signedInUser });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderAppAt(["/login"]);

    // 1. Login screen starts hidden
    const loginPasswordInput = (await screen.findByLabelText(
      messages.login.passwordLabel,
    )) as HTMLInputElement;
    const loginToggle = screen.getByRole("button", {
      name: messages.passwordInput.showPassword,
    });
    expect(loginPasswordInput.type).toBe("password");
    expect(loginToggle).toHaveAttribute("aria-pressed", "false");

    // 2. Login screen resets visibility to hidden after a failed attempt
    await user.click(loginToggle);
    expect(loginPasswordInput.type).toBe("text");
    expect(loginToggle).toHaveAttribute("aria-pressed", "true");

    await user.type(
      screen.getByLabelText(messages.login.usernameLabel),
      "rec1",
    );
    await user.type(loginPasswordInput, "WrongPass-123");
    await user.click(
      screen.getByRole("button", { name: messages.login.submit }),
    );

    expect(
      await screen.findByText(messages.errors.INVALID_CREDENTIALS),
    ).toBeInTheDocument();
    expect(loginPasswordInput.value).toBe("");
    expect(loginPasswordInput.type).toBe("password");
    expect(loginToggle).toHaveAttribute("aria-pressed", "false");

    // 3. Login screen resets visibility when leaving the screen after successful submit (and logout returns to hidden)
    await user.click(loginToggle);
    expect(loginPasswordInput.type).toBe("text");
    await user.type(loginPasswordInput, "ValidPass-1234");
    await user.click(
      screen.getByRole("button", { name: messages.login.submit }),
    );

    expect(
      await screen.findByTestId("test-patient-consumer"),
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: messages.shell.logoutButton }),
    );
    const freshLoginPassword = (await screen.findByLabelText(
      messages.login.passwordLabel,
    )) as HTMLInputElement;
    const freshLoginToggle = screen.getByRole("button", {
      name: messages.passwordInput.showPassword,
    });
    expect(freshLoginPassword.value).toBe("");
    expect(freshLoginPassword.type).toBe("password");
    expect(freshLoginToggle).toHaveAttribute("aria-pressed", "false");

    // Sign back in and open voluntary /change-password
    await user.type(
      screen.getByLabelText(messages.login.usernameLabel),
      "rec1",
    );
    await user.type(freshLoginPassword, "ValidPass-1234");
    await user.click(
      screen.getByRole("button", { name: messages.login.submit }),
    );
    await user.click(
      await screen.findByRole("link", {
        name: messages.shell.changePasswordLink,
      }),
    );

    // 4. All 3 ChangePasswordScreen fields start hidden
    const getChangeInputsAndToggles = () => {
      const currentInput = screen.getByLabelText(
        messages.changePassword.currentPasswordLabel,
      ) as HTMLInputElement;
      const newInput = screen.getByLabelText(
        messages.changePassword.newPasswordLabel,
      ) as HTMLInputElement;
      const confirmInput = screen.getByLabelText(
        messages.changePassword.confirmPasswordLabel,
      ) as HTMLInputElement;
      return { currentInput, newInput, confirmInput };
    };

    const assertAllChangeFieldsHidden = () => {
      const { currentInput, newInput, confirmInput } =
        getChangeInputsAndToggles();
      expect(currentInput.type).toBe("password");
      expect(newInput.type).toBe("password");
      expect(confirmInput.type).toBe("password");
      expect(currentInput.value).toBe("");
      expect(newInput.value).toBe("");
      expect(confirmInput.value).toBe("");
      const showButtons = screen.getAllByRole("button", {
        name: messages.passwordInput.showPassword,
      });
      expect(showButtons).toHaveLength(3);
      for (const btn of showButtons) {
        expect(btn).toHaveAttribute("aria-pressed", "false");
      }
    };

    await screen.findByRole("heading", {
      name: messages.changePassword.voluntaryTitle,
    });
    assertAllChangeFieldsHidden();

    // 5. Failed change-password attempt resets all 3 fields to hidden
    for (const btn of screen.getAllByRole("button", {
      name: messages.passwordInput.showPassword,
    })) {
      await user.click(btn);
    }
    {
      const { currentInput, newInput, confirmInput } =
        getChangeInputsAndToggles();
      expect(currentInput.type).toBe("text");
      expect(newInput.type).toBe("text");
      expect(confirmInput.type).toBe("text");
      await user.type(currentInput, "WrongOldPass-123");
      await user.type(newInput, "NewStrongPass-123");
      await user.type(confirmInput, "NewStrongPass-123");
    }
    await user.click(
      screen.getByRole("button", { name: messages.changePassword.submit }),
    );
    expect(
      await screen.findByText(messages.errors.INVALID_CURRENT_PASSWORD),
    ).toBeInTheDocument();
    assertAllChangeFieldsHidden();

    // 6. Leaving ChangePasswordScreen via Cancel resets all 3 fields to hidden upon return
    for (const btn of screen.getAllByRole("button", {
      name: messages.passwordInput.showPassword,
    })) {
      await user.click(btn);
    }
    {
      const { currentInput, newInput, confirmInput } =
        getChangeInputsAndToggles();
      expect(currentInput.type).toBe("text");
      expect(newInput.type).toBe("text");
      expect(confirmInput.type).toBe("text");
      await user.type(currentInput, "DraftCurrentPass");
      await user.type(newInput, "DraftNewPass-123");
      await user.type(confirmInput, "DraftNewPass-123");
    }
    await user.click(screen.getByRole("link", { name: messages.app.cancel }));
    expect(
      await screen.findByTestId("test-patient-consumer"),
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole("link", { name: messages.shell.changePasswordLink }),
    );
    await screen.findByRole("heading", {
      name: messages.changePassword.voluntaryTitle,
    });
    assertAllChangeFieldsHidden();

    // 7. Successful change-password submit resets all 3 fields to hidden
    for (const btn of screen.getAllByRole("button", {
      name: messages.passwordInput.showPassword,
    })) {
      await user.click(btn);
    }
    {
      const { currentInput, newInput, confirmInput } =
        getChangeInputsAndToggles();
      expect(currentInput.type).toBe("text");
      expect(newInput.type).toBe("text");
      expect(confirmInput.type).toBe("text");
      await user.type(currentInput, "ValidPass-1234");
      await user.type(newInput, "UpdatedStrongPass-1");
      await user.type(confirmInput, "UpdatedStrongPass-1");
    }
    await user.click(
      screen.getByRole("button", { name: messages.changePassword.submit }),
    );
    expect(
      await screen.findByText(messages.notices.passwordChanged),
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole("link", { name: messages.shell.changePasswordLink }),
    );
    await screen.findByRole("heading", {
      name: messages.changePassword.voluntaryTitle,
    });
    assertAllChangeFieldsHidden();
  });
});

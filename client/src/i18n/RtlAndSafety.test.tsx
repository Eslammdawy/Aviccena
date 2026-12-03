import fs from "node:fs";
import path from "node:path";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { applyDocumentLocale } from "./direction";
import { messages } from "./messages";
import { AppShell } from "../routes/AppRoutes";
import { TestPatientConsumer } from "../test/TestPatientConsumer";
import { installFetchMock, jsonResponse, makeBranch, makeUser } from "../test/mockFetch";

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

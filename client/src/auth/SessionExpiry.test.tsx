import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SESSION_POLL_INTERVAL_MS } from "../auth/AuthContext";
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

class MockBroadcastChannel {
  static instances = new Set<MockBroadcastChannel>();
  static postedPayloads: unknown[] = [];

  readonly name: string;
  private listeners = new Set<(event: MessageEvent<unknown>) => void>();

  constructor(name: string) {
    this.name = name;
    MockBroadcastChannel.instances.add(this);
  }

  postMessage(data: unknown): void {
    MockBroadcastChannel.postedPayloads.push(data);
    for (const instance of MockBroadcastChannel.instances) {
      if (instance !== this && instance.name === this.name) {
        const event = new MessageEvent("message", { data });
        for (const listener of instance.listeners) {
          listener(event);
        }
      }
    }
  }

  addEventListener(
    type: string,
    listener: (event: MessageEvent<unknown>) => void,
  ): void {
    if (type === "message") {
      this.listeners.add(listener);
    }
  }

  removeEventListener(
    type: string,
    listener: (event: MessageEvent<unknown>) => void,
  ): void {
    if (type === "message") {
      this.listeners.delete(listener);
    }
  }

  close(): void {
    this.listeners.clear();
    MockBroadcastChannel.instances.delete(this);
  }
}

function renderSessionApp(onCleanup?: () => void) {
  return render(
    <MemoryRouter initialEntries={["/"]}>
      <AppShell workspaceHome={<TestPatientConsumer onCleanup={onCleanup} />} />
    </MemoryRouter>,
  );
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("Session expiry detection, bfcache, network resilience, and cross-tab sync", () => {
  const originalBroadcastChannel = globalThis.BroadcastChannel;

  beforeEach(() => {
    vi.useFakeTimers();
    MockBroadcastChannel.instances.clear();
    MockBroadcastChannel.postedPayloads = [];
    (globalThis as unknown as { BroadcastChannel: unknown }).BroadcastChannel =
      MockBroadcastChannel;
  });

  afterEach(() => {
    vi.useRealTimers();
    (globalThis as unknown as { BroadcastChannel: unknown }).BroadcastChannel =
      originalBroadcastChannel;
  });

  it("clears state before navigating to /login on reactive 401 and shows session-ended notice", async () => {
    const events: string[] = [];
    const user = makeUser();

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, {
          branches: user.branches,
          defaultBranchId: 1,
        });
      }
      if (call.url === "/api/test-protected") {
        return jsonResponse(401, {
          error: { code: "UNAUTHENTICATED", message: "Session expired" },
        });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderSessionApp(() => {
      events.push("workspace-unmounted");
    });
    await flushMicrotasks();

    const noteInput = screen.getByLabelText("Patient note");
    fireEvent.change(noteInput, { target: { value: "Sensitive patient" } });
    expect(screen.getByTestId("stored-patient-note")).toHaveTextContent(
      "Sensitive patient",
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Trigger Protected Call" }),
    );
    await flushMicrotasks();

    expect(events).toContain("workspace-unmounted");
    expect(
      screen.getByRole("heading", { name: messages.login.title }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(messages.notices.sessionEnded),
    ).toBeInTheDocument();
    expect(screen.queryByText("Sensitive patient")).not.toBeInTheDocument();
  });

  it("polls /api/auth/me every 60s without overlapping, clears on 401, and stops polling after logout", async () => {
    const user = makeUser();
    let meCalls = 0;
    const hangingPoll = createDeferred<Response>();

    const { calls } = installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        meCalls += 1;
        if (meCalls === 1) {
          return jsonResponse(200, { user });
        }
        if (meCalls === 2) {
          return await hangingPoll.promise;
        }
        return jsonResponse(401, {
          error: { code: "UNAUTHENTICATED", message: "Expired" },
        });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, {
          branches: user.branches,
          defaultBranchId: 1,
        });
      }
      if (call.url === "/api/auth/logout") {
        return jsonResponse(200, { ok: true });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderSessionApp();
    await flushMicrotasks();
    expect(screen.getByTestId("test-patient-consumer")).toBeInTheDocument();

    // First 60s poll starts and stays pending
    await act(async () => {
      vi.advanceTimersByTime(SESSION_POLL_INTERVAL_MS);
    });
    expect(calls.filter((c) => c.url === "/api/auth/me")).toHaveLength(2);

    // Another 60s + focus event must NOT overlap while check #2 is pending
    await act(async () => {
      vi.advanceTimersByTime(SESSION_POLL_INTERVAL_MS);
      window.dispatchEvent(new Event("focus"));
    });
    expect(calls.filter((c) => c.url === "/api/auth/me")).toHaveLength(2);

    // Resolve pending poll #2 with 200 -> next poll #3 returns 401 and redirects
    hangingPoll.resolve(jsonResponse(200, { user }));
    await flushMicrotasks();

    await act(async () => {
      vi.advanceTimersByTime(SESSION_POLL_INTERVAL_MS);
    });
    await flushMicrotasks();

    expect(
      screen.getByRole("heading", { name: messages.login.title }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(messages.notices.sessionEnded),
    ).toBeInTheDocument();

    const countAfterExpiry = calls.filter((c) => c.url === "/api/auth/me").length;
    await act(async () => {
      vi.advanceTimersByTime(SESSION_POLL_INTERVAL_MS * 3);
    });
    expect(calls.filter((c) => c.url === "/api/auth/me")).toHaveLength(
      countAfterExpiry,
    );
  });

  it("stops polling immediately after explicit logout", async () => {
    const user = makeUser();
    const { calls } = installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, {
          branches: user.branches,
          defaultBranchId: 1,
        });
      }
      if (call.url === "/api/auth/logout") {
        return jsonResponse(200, { ok: true });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderSessionApp();
    await flushMicrotasks();

    fireEvent.click(
      screen.getByRole("button", { name: messages.shell.logoutButton }),
    );
    await flushMicrotasks();

    const countAtLogout = calls.filter((c) => c.url === "/api/auth/me").length;
    await act(async () => {
      vi.advanceTimersByTime(SESSION_POLL_INTERVAL_MS * 4);
      window.dispatchEvent(new Event("focus"));
    });
    expect(calls.filter((c) => c.url === "/api/auth/me")).toHaveLength(
      countAtLogout,
    );
  });

  it("keeps workspace data and shows Connection lost banner on 500 or network error, clearing banner on recovery", async () => {
    const user = makeUser();
    let meCalls = 0;

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        meCalls += 1;
        if (meCalls === 1) {
          return jsonResponse(200, { user });
        }
        if (meCalls === 2) {
          throw new TypeError("Failed to fetch");
        }
        if (meCalls === 3) {
          return jsonResponse(500, {
            error: { code: "INTERNAL_ERROR", message: "Server error" },
          });
        }
        return jsonResponse(200, { user });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, {
          branches: user.branches,
          defaultBranchId: 1,
        });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderSessionApp();
    await flushMicrotasks();

    fireEvent.change(screen.getByLabelText("Patient note"), {
      target: { value: "Keep me during outage" },
    });

    // Poll #2 -> network error
    await act(async () => {
      vi.advanceTimersByTime(SESSION_POLL_INTERVAL_MS);
    });
    await flushMicrotasks();

    expect(
      screen.getByText(messages.notices.connectionLost),
    ).toBeInTheDocument();
    expect(screen.getByTestId("stored-patient-note")).toHaveTextContent(
      "Keep me during outage",
    );

    // Poll #3 -> 500 error
    await act(async () => {
      vi.advanceTimersByTime(SESSION_POLL_INTERVAL_MS);
    });
    await flushMicrotasks();
    expect(
      screen.getByText(messages.notices.connectionLost),
    ).toBeInTheDocument();
    expect(screen.getByTestId("stored-patient-note")).toHaveTextContent(
      "Keep me during outage",
    );

    // Poll #4 -> recovers 200
    await act(async () => {
      vi.advanceTimersByTime(SESSION_POLL_INTERVAL_MS);
    });
    await flushMicrotasks();
    expect(
      screen.queryByText(messages.notices.connectionLost),
    ).not.toBeInTheDocument();
  });

  it("checks /api/auth/me on focus and visible visibilitychange, and refreshes branches when role or branches change", async () => {
    const b1 = makeBranch(1, "BR1", "Downtown");
    const b2 = makeBranch(2, "BR2", "Westbay");
    let currentUser = makeUser({
      role: "receptionist",
      defaultBranchId: 2,
      branches: [b1, b2],
    });
    let meCalls = 0;

    const { calls } = installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        meCalls += 1;
        if (meCalls === 2) {
          // Simulate branch 2 revoked and default changed to branch 1
          currentUser = makeUser({
            role: "receptionist",
            defaultBranchId: 1,
            branches: [b1],
          });
        }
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

    renderSessionApp();
    await flushMicrotasks();
    expect(screen.getByTestId("active-branch-header")).toHaveTextContent(
      "Westbay",
    );

    // Hidden visibilitychange must NOT trigger /me
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "hidden",
    });
    document.dispatchEvent(new Event("visibilitychange"));
    await flushMicrotasks();
    expect(calls.filter((c) => c.url === "/api/auth/me")).toHaveLength(1);

    // Focus triggers /me -> detects branch 2 removal -> refreshes /api/branches -> resets to branch 1
    window.dispatchEvent(new Event("focus"));
    await flushMicrotasks();
    await flushMicrotasks();

    expect(calls.filter((c) => c.url === "/api/auth/me")).toHaveLength(2);
    expect(calls.filter((c) => c.url === "/api/branches")).toHaveLength(2);
    expect(screen.getByTestId("active-branch-header")).toHaveTextContent(
      "Downtown",
    );
    expect(
      screen.getByText(messages.notices.branchAccessUpdated),
    ).toBeInTheDocument();

    // Visible visibilitychange triggers /me
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "visible",
    });
    document.dispatchEvent(new Event("visibilitychange"));
    await flushMicrotasks();
    expect(calls.filter((c) => c.url === "/api/auth/me")).toHaveLength(3);
  });

  it("synchronizes logout/401 across tabs via BroadcastChannel without sending user or patient data", async () => {
    const user = makeUser();
    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        return jsonResponse(200, { user });
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, {
          branches: user.branches,
          defaultBranchId: 1,
        });
      }
      if (call.url === "/api/auth/logout") {
        return jsonResponse(200, { ok: true });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    // Tab A & Tab B
    renderSessionApp();
    await flushMicrotasks();
    fireEvent.change(screen.getByLabelText("Patient note"), {
      target: { value: "Tab A patient data" },
    });

    const otherTabChannel = new MockBroadcastChannel("avicenna-auth-session");
    act(() => {
      otherTabChannel.postMessage({ type: "session-ended", reason: "logout" });
    });
    await flushMicrotasks();

    expect(
      screen.getByRole("heading", { name: messages.login.title }),
    ).toBeInTheDocument();
    expect(screen.getByText(messages.notices.loggedOut)).toBeInTheDocument();
    expect(screen.queryByText("Tab A patient data")).not.toBeInTheDocument();
    otherTabChannel.close();

    // Also verify outgoing broadcast payload on explicit logout contains ONLY { type, reason }
    MockBroadcastChannel.postedPayloads = [];
    const view2 = renderSessionApp();
    await flushMicrotasks();
    fireEvent.click(
      screen.getByRole("button", { name: messages.shell.logoutButton }),
    );
    await flushMicrotasks();

    expect(MockBroadcastChannel.postedPayloads).toEqual([
      { type: "session-ended", reason: "logout" },
    ]);
    view2.unmount();
  });

  it("hides workspace on bfcache pageshow restore until /api/auth/me succeeds, and redirects on 401", async () => {
    const user = makeUser();
    const bfcacheMeDeferred = createDeferred<Response>();
    let meCalls = 0;

    installFetchMock(async (call) => {
      if (call.url === "/api/auth/me") {
        meCalls += 1;
        if (meCalls === 1) {
          return jsonResponse(200, { user });
        }
        return await bfcacheMeDeferred.promise;
      }
      if (call.url === "/api/branches") {
        return jsonResponse(200, {
          branches: user.branches,
          defaultBranchId: 1,
        });
      }
      return jsonResponse(200, { status: "ok", database: "connected" });
    });

    renderSessionApp();
    await flushMicrotasks();
    expect(screen.getByTestId("test-patient-consumer")).toBeInTheDocument();

    act(() => {
      const pageShowEvent = new Event("pageshow") as PageTransitionEvent;
      Object.defineProperty(pageShowEvent, "persisted", { value: true });
      window.dispatchEvent(pageShowEvent);
    });

    // Workspace must be hidden immediately while verifying bfcache restore
    expect(
      screen.getByText(messages.app.verifyingSession),
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("test-patient-consumer"),
    ).not.toBeInTheDocument();

    bfcacheMeDeferred.resolve(
      jsonResponse(401, {
        error: { code: "UNAUTHENTICATED", message: "Expired in bfcache" },
      }),
    );
    await flushMicrotasks();

    expect(
      screen.getByRole("heading", { name: messages.login.title }),
    ).toBeInTheDocument();
  });
});

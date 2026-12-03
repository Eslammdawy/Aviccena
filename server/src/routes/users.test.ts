import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type Database from "better-sqlite3";
import express, { type Express } from "express";
import { afterEach, describe, expect, it } from "vitest";
import { createApp, disposeApp, type CreateAppOptions } from "../app.js";
import type { PasswordService } from "../auth/password.js";
import { openDatabase } from "../db/connection.js";
import { resolveDefaultMigrationsDir, runMigrations } from "../db/migrator.js";
import { createApiAuthMiddleware } from "../middleware/auth.js";
import { createErrorHandler } from "../middleware/errorHandler.js";
import { findUnprotectedBranchRoutes } from "../middleware/routeAudit.js";
import { formatCairoIsoTimestamp } from "../utils/time.js";
import { createUsersRouter } from "./users.js";

const ALLOWED_ORIGIN = "http://localhost:5173";

interface RunningServer {
  baseUrl: string;
  close: () => Promise<void>;
}

interface SeededUsersEnv {
  branch1Id: number;
  branch2Id: number;
  branch3Id: number;
  manager1Id: number;
  manager2Id: number;
  mustChangeMgrId: number;
  receptionistId: number;
}

interface AuditRow {
  id: number;
  user_id: number | null;
  action: string;
  entity: string;
  entity_id: string | null;
  details: string | null;
  created_at: string;
}

function createFastPasswordService(): PasswordService {
  return {
    hashPassword: async (password: string) => `fast:${password}`,
    verifyPassword: async (password: string, storedHash: string) =>
      storedHash === `fast:${password}`,
    needsRehash: () => false,
  };
}

async function startTestServer(app: Express): Promise<RunningServer> {
  return await new Promise((resolve, reject) => {
    const server = app.listen(0, "127.0.0.1", () => {
      const address = server.address() as AddressInfo | null;
      if (!address) {
        reject(new Error("Failed to resolve test server address"));
        return;
      }

      resolve({
        baseUrl: `http://127.0.0.1:${address.port}`,
        close: async () =>
          await new Promise<void>((closeResolve, closeReject) => {
            server.close((err) => {
              if (err) {
                closeReject(err);
                return;
              }
              closeResolve();
            });
          }),
      });
    });

    server.on("error", reject);
  });
}

function extractCookiePair(setCookieHeaders: string[]): string {
  const first = setCookieHeaders[0];
  if (!first) {
    throw new Error("Expected Set-Cookie header");
  }
  return first.split(";")[0] ?? "";
}

async function loginAs(
  baseUrl: string,
  username: string,
  password: string,
): Promise<{
  status: number;
  cookie: string;
  body: Record<string, unknown>;
}> {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: ALLOWED_ORIGIN,
    },
    body: JSON.stringify({ username, password }),
  });

  const body = (await res.json()) as Record<string, unknown>;
  const cookie = res.ok ? extractCookiePair(res.headers.getSetCookie()) : "";
  return { status: res.status, cookie, body };
}

async function apiCall(
  baseUrl: string,
  method: string,
  urlPath: string,
  cookie?: string,
  body?: unknown,
): Promise<{ status: number; headers: Headers; body: Record<string, unknown> }> {
  const headers: Record<string, string> = {
    origin: ALLOWED_ORIGIN,
  };
  if (cookie) {
    headers.cookie = cookie;
  }
  if (body !== undefined) {
    headers["content-type"] = "application/json";
  }

  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const parsed = (await res.json()) as Record<string, unknown>;
  return { status: res.status, headers: res.headers, body: parsed };
}

describe("Step 2.5 manager-only /api/users routes, permissions, transactionality, and audit", () => {
  const tempDirs: string[] = [];
  const openDbs: Database.Database[] = [];
  const apps: Express[] = [];
  const servers: RunningServer[] = [];

  afterEach(async () => {
    for (const srv of servers.splice(0)) {
      await srv.close();
    }
    for (const app of apps.splice(0)) {
      disposeApp(app);
    }
    for (const db of openDbs.splice(0)) {
      if (db.open) {
        db.close();
      }
    }
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function setupDb(nowMs = Date.parse("2026-12-01T08:00:00Z")): {
    db: Database.Database;
    seeded: SeededUsersEnv;
  } {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "avicenna-users-api-"));
    tempDirs.push(dir);
    const db = openDatabase(path.join(dir, "users.sqlite"));
    openDbs.push(db);
    runMigrations(db, resolveDefaultMigrationsDir());

    const ts = formatCairoIsoTimestamp(new Date(nowMs));
    const insertBranch = db.prepare(
      "INSERT INTO branches (code, name, created_at, updated_at) VALUES (?, ?, ?, ?)",
    );
    const branch1Id = Number(
      insertBranch.run("BR1", "Downtown", ts, ts).lastInsertRowid,
    );
    const branch2Id = Number(
      insertBranch.run("BR2", "Westbay", ts, ts).lastInsertRowid,
    );
    const branch3Id = Number(
      insertBranch.run("BR3", "Southside", ts, ts).lastInsertRowid,
    );

    const insertUser = db.prepare(
      `INSERT INTO users (
         username,
         full_name,
         password_hash,
         role,
         branch_id,
         active,
         must_change_password,
         password_changed_at,
         created_at,
         updated_at
       ) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
    );

    const manager1Id = Number(
      insertUser.run(
        "mgr1",
        "Manager One",
        "fast:ManagerPass1!",
        "manager",
        null,
        0,
        ts,
        ts,
        ts,
      ).lastInsertRowid,
    );
    const manager2Id = Number(
      insertUser.run(
        "mgr2",
        "Manager Two",
        "fast:ManagerPass2!",
        "manager",
        branch1Id,
        0,
        ts,
        ts,
        ts,
      ).lastInsertRowid,
    );
    const mustChangeMgrId = Number(
      insertUser.run(
        "mgr_temp",
        "Temp Manager",
        "fast:ManagerTemp1!",
        "manager",
        null,
        1,
        null,
        ts,
        ts,
      ).lastInsertRowid,
    );
    const receptionistId = Number(
      insertUser.run(
        "rec1",
        "Reception One",
        "fast:ReceptionPass1!",
        "receptionist",
        branch1Id,
        0,
        ts,
        ts,
        ts,
      ).lastInsertRowid,
    );

    return {
      db,
      seeded: {
        branch1Id,
        branch2Id,
        branch3Id,
        manager1Id,
        manager2Id,
        mustChangeMgrId,
        receptionistId,
      },
    };
  }

  async function bootApp(
    db: Database.Database,
    options: Partial<CreateAppOptions> = {},
  ): Promise<{ app: Express; srv: RunningServer; requestLogs: string[] }> {
    const requestLogs: string[] = [];
    const app = createApp(db, {
      nodeEnv: "test",
      allowedOrigins: [ALLOWED_ORIGIN],
      passwordService: createFastPasswordService(),
      sessionPruneIntervalMs: 0,
      enableRequestLogging: true,
      logRequest: (line) => requestLogs.push(line),
      ...options,
    });
    apps.push(app);
    const srv = await startTestServer(app);
    servers.push(srv);
    return { app, srv, requestLogs };
  }

  it("enforces manager-only access, must_change_password gate, no DELETE route, no-store, and routeAudit compliance", async () => {
    const nowMs = Date.parse("2026-12-01T08:00:00Z");
    const { db, seeded } = setupDb(nowMs);
    const { app, srv } = await bootApp(db, { now: () => new Date(nowMs) });

    expect(findUnprotectedBranchRoutes(app)).toEqual([]);

    const recLogin = await loginAs(srv.baseUrl, "rec1", "ReceptionPass1!");
    const tempMgrLogin = await loginAs(srv.baseUrl, "mgr_temp", "ManagerTemp1!");
    const mgrLogin = await loginAs(srv.baseUrl, "mgr1", "ManagerPass1!");

    const auditCountBefore = (
      db.prepare("SELECT COUNT(*) AS c FROM audit_log").get() as { c: number }
    ).c;

    const endpoints: Array<[string, string, unknown?]> = [
      ["GET", "/api/users"],
      ["GET", `/api/users/${seeded.receptionistId}`],
      ["POST", "/api/users", { username: "newrec", fullName: "New Rec", role: "receptionist", defaultBranchId: seeded.branch1Id, branchIds: [seeded.branch1Id] }],
      ["PATCH", `/api/users/${seeded.receptionistId}`, { fullName: "Edited" }],
      ["POST", `/api/users/${seeded.receptionistId}/reset-password`, {}],
      ["POST", `/api/users/${seeded.receptionistId}/deactivate`, {}],
      ["POST", `/api/users/${seeded.receptionistId}/reactivate`, {}],
    ];

    for (const [method, urlPath, body] of endpoints) {
      const unauth = await apiCall(srv.baseUrl, method, urlPath, undefined, body);
      expect(unauth.status).toBe(401);

      const mustChange = await apiCall(
        srv.baseUrl,
        method,
        urlPath,
        tempMgrLogin.cookie,
        body,
      );
      expect(mustChange.status).toBe(403);
      expect((mustChange.body.error as { code: string }).code).toBe(
        "PASSWORD_CHANGE_REQUIRED",
      );

      const recForbidden = await apiCall(
        srv.baseUrl,
        method,
        urlPath,
        recLogin.cookie,
        body,
      );
      expect(recForbidden.status).toBe(403);
      expect((recForbidden.body.error as { code: string }).code).toBe("FORBIDDEN");
    }

    // Denials must not create audit_log rows
    const auditCountAfter = (
      db.prepare("SELECT COUNT(*) AS c FROM audit_log").get() as { c: number }
    ).c;
    expect(auditCountAfter).toBe(auditCountBefore);

    // DELETE route does not exist
    const delRes = await apiCall(
      srv.baseUrl,
      "DELETE",
      `/api/users/${seeded.receptionistId}`,
      mgrLogin.cookie,
    );
    expect(delRes.status).toBe(404);

    // List succeeds for manager with no-store and no sensitive fields
    const listRes = await apiCall(srv.baseUrl, "GET", "/api/users", mgrLogin.cookie);
    expect(listRes.status).toBe(200);
    expect(listRes.headers.get("cache-control")).toBe("no-store");
    const serialized = JSON.stringify(listRes.body);
    expect(serialized).not.toContain("password_hash");
    expect(serialized).not.toContain("passwordHash");
    expect(serialized).not.toContain("fast:");
  });

  it("creates receptionists and managers with server-generated temp password, rejects client password and manager branchIds", async () => {
    const nowMs = Date.parse("2026-12-01T08:00:00Z");
    const { db, seeded } = setupDb(nowMs);
    const { srv, requestLogs } = await bootApp(db, { now: () => new Date(nowMs) });
    const mgrLogin = await loginAs(srv.baseUrl, "mgr1", "ManagerPass1!");

    // Client-supplied password rejected with 400
    const badPassRes = await apiCall(srv.baseUrl, "POST", "/api/users", mgrLogin.cookie, {
      username: "bad_user",
      fullName: "Bad User",
      role: "manager",
      password: "ClientSuppliedPassword123!",
    });
    expect(badPassRes.status).toBe(400);

    // Manager with branchIds rejected with 400
    const badMgrBranches = await apiCall(
      srv.baseUrl,
      "POST",
      "/api/users",
      mgrLogin.cookie,
      {
        username: "bad_mgr",
        fullName: "Bad Manager",
        role: "manager",
        defaultBranchId: seeded.branch1Id,
        branchIds: [seeded.branch1Id],
      },
    );
    expect(badMgrBranches.status).toBe(400);

    // Create multi-branch receptionist
    const createRecRes = await apiCall(srv.baseUrl, "POST", "/api/users", mgrLogin.cookie, {
      username: "  Sara.Ali ",
      fullName: "سارة Ali",
      role: "receptionist",
      defaultBranchId: seeded.branch2Id,
      branchIds: [seeded.branch1Id, seeded.branch2Id],
    });
    expect(createRecRes.status).toBe(201);
    expect(createRecRes.headers.get("cache-control")).toBe("no-store");

    const createdUser = createRecRes.body.user as {
      id: number;
      username: string;
      fullName: string;
      role: string;
      defaultBranchId: number | null;
      active: boolean;
      mustChangePassword: boolean;
      branches: Array<{ id: number }>;
    };
    const tempPassword = createRecRes.body.temporaryPassword as string;

    expect(createdUser.username).toBe("sara.ali");
    expect(createdUser.fullName).toBe("سارة Ali");
    expect(createdUser.role).toBe("receptionist");
    expect(createdUser.defaultBranchId).toBe(seeded.branch2Id);
    expect(createdUser.active).toBe(true);
    expect(createdUser.mustChangePassword).toBe(true);
    expect(createdUser.branches.map((b) => b.id)).toEqual([
      seeded.branch1Id,
      seeded.branch2Id,
    ]);
    expect(tempPassword).toMatch(/^[A-Za-z0-9]{4}(-[A-Za-z0-9]{4}){3}$/);

    // Temp password can log in and forces password change
    const newRecLogin = await loginAs(srv.baseUrl, "sara.ali", tempPassword);
    expect(newRecLogin.status).toBe(200);
    expect((newRecLogin.body.user as { mustChangePassword: boolean }).mustChangePassword).toBe(
      true,
    );

    // Duplicate username ignoring case returns 409 USERNAME_TAKEN
    const dupRes = await apiCall(srv.baseUrl, "POST", "/api/users", mgrLogin.cookie, {
      username: "SARA.ALI",
      fullName: "Another Sara",
      role: "manager",
      defaultBranchId: null,
    });
    expect(dupRes.status).toBe(409);
    expect((dupRes.body.error as { code: string }).code).toBe("USERNAME_TAKEN");

    // Audit row written without password or fullName
    const auditRows = db
      .prepare("SELECT * FROM audit_log WHERE action = 'user.created' AND entity_id = ?")
      .all(String(createdUser.id)) as AuditRow[];
    expect(auditRows).toHaveLength(1);
    expect(auditRows[0]!.user_id).toBe(seeded.manager1Id);
    const details = JSON.parse(auditRows[0]!.details ?? "{}") as Record<string, unknown>;
    expect(details).toEqual({
      source: "api",
      username: "sara.ali",
      role: "receptionist",
      must_change_password: true,
      defaultBranchId: seeded.branch2Id,
      branchIds: [seeded.branch1Id, seeded.branch2Id],
    });
    expect(auditRows[0]!.details).not.toContain(tempPassword);
    expect(auditRows[0]!.details).not.toContain("سارة Ali");
    expect(requestLogs.join("\n")).not.toContain(tempPassword);
  });

  it("blocks self-deactivation, self-demotion, self-password-reset, and self-username edits while allowing self name/defaultBranchId edits", async () => {
    const nowMs = Date.parse("2026-12-01T08:00:00Z");
    const { db, seeded } = setupDb(nowMs);
    const { srv } = await bootApp(db, { now: () => new Date(nowMs) });
    const mgr1Login = await loginAs(srv.baseUrl, "mgr1", "ManagerPass1!");
    const mgr2Login = await loginAs(srv.baseUrl, "mgr2", "ManagerPass2!");

    // Self-blocks (including ignoring client self:false)
    const selfDeactivate = await apiCall(
      srv.baseUrl,
      "POST",
      `/api/users/${seeded.manager1Id}/deactivate`,
      mgr1Login.cookie,
      { self: false },
    );
    expect(selfDeactivate.status).toBe(403);

    const selfDeactivateWithoutFlag = await apiCall(
      srv.baseUrl,
      "POST",
      `/api/users/${seeded.manager1Id}/deactivate`,
      mgr1Login.cookie,
      {},
    );
    expect(selfDeactivateWithoutFlag.status).toBe(403);
    expect((selfDeactivateWithoutFlag.body.error as { code: string }).code).toBe(
      "SELF_ACTION_NOT_ALLOWED",
    );

    const selfReset = await apiCall(
      srv.baseUrl,
      "POST",
      `/api/users/${seeded.manager1Id}/reset-password`,
      mgr1Login.cookie,
      {},
    );
    expect(selfReset.status).toBe(403);
    expect((selfReset.body.error as { code: string }).code).toBe(
      "SELF_ACTION_NOT_ALLOWED",
    );

    const selfDemote = await apiCall(
      srv.baseUrl,
      "PATCH",
      `/api/users/${seeded.manager1Id}`,
      mgr1Login.cookie,
      {
        role: "receptionist",
        defaultBranchId: seeded.branch1Id,
        branchIds: [seeded.branch1Id],
        confirmMembershipReview: true,
      },
    );
    expect(selfDemote.status).toBe(403);
    expect((selfDemote.body.error as { code: string }).code).toBe(
      "SELF_ACTION_NOT_ALLOWED",
    );

    const selfUsername = await apiCall(
      srv.baseUrl,
      "PATCH",
      `/api/users/${seeded.manager1Id}`,
      mgr1Login.cookie,
      { username: "mgr1_renamed", fullName: "Manager One" },
    );
    expect(selfUsername.status).toBe(403);
    expect((selfUsername.body.error as { code: string }).code).toBe(
      "SELF_ACTION_NOT_ALLOWED",
    );

    const selfActivePatch = await apiCall(
      srv.baseUrl,
      "PATCH",
      `/api/users/${seeded.manager1Id}`,
      mgr1Login.cookie,
      { active: false },
    );
    expect(selfActivePatch.status).toBe(403);
    expect((selfActivePatch.body.error as { code: string }).code).toBe(
      "SELF_ACTION_NOT_ALLOWED",
    );

    // Self fullName + defaultBranchId edit succeeds and keeps current session alive
    const selfEdit = await apiCall(
      srv.baseUrl,
      "PATCH",
      `/api/users/${seeded.manager1Id}`,
      mgr1Login.cookie,
      { fullName: "Manager One Renamed", defaultBranchId: seeded.branch2Id },
    );
    expect(selfEdit.status).toBe(200);
    expect((selfEdit.body.user as { fullName: string; defaultBranchId: number }).fullName).toBe(
      "Manager One Renamed",
    );
    expect((selfEdit.body.user as { defaultBranchId: number }).defaultBranchId).toBe(
      seeded.branch2Id,
    );

    const meAfterSelfEdit = await apiCall(srv.baseUrl, "GET", "/api/auth/me", mgr1Login.cookie);
    expect(meAfterSelfEdit.status).toBe(200);
    expect((meAfterSelfEdit.body.user as { fullName: string }).fullName).toBe(
      "Manager One Renamed",
    );

    // Another manager CAN reset password, demote, and deactivate mgr1
    const otherReset = await apiCall(
      srv.baseUrl,
      "POST",
      `/api/users/${seeded.manager1Id}/reset-password`,
      mgr2Login.cookie,
      {},
    );
    expect(otherReset.status).toBe(200);

    // mgr1's old session was revoked by password reset
    const meAfterOtherReset = await apiCall(
      srv.baseUrl,
      "GET",
      "/api/auth/me",
      mgr1Login.cookie,
    );
    expect(meAfterOtherReset.status).toBe(401);

    const otherDeactivate = await apiCall(
      srv.baseUrl,
      "POST",
      `/api/users/${seeded.manager1Id}/deactivate`,
      mgr2Login.cookie,
      {},
    );
    expect(otherDeactivate.status).toBe(200);
  });

  it("handles promotion preserving user_branches, demotion requiring membership review + stale-review check, and session revocation", async () => {
    let nowMs = Date.parse("2026-12-01T08:00:00Z");
    const { db, seeded } = setupDb(nowMs);
    const { srv } = await bootApp(db, { now: () => new Date(nowMs) });
    const mgrLogin = await loginAs(srv.baseUrl, "mgr1", "ManagerPass1!");
    const recLogin = await loginAs(srv.baseUrl, "rec1", "ReceptionPass1!");

    // Give rec1 branch2 membership as well
    nowMs += 2000;
    const addBranchesRes = await apiCall(
      srv.baseUrl,
      "PATCH",
      `/api/users/${seeded.receptionistId}`,
      mgrLogin.cookie,
      {
        defaultBranchId: seeded.branch1Id,
        branchIds: [seeded.branch1Id, seeded.branch2Id],
      },
    );
    expect(addBranchesRes.status).toBe(200);

    // rec1's session was revoked with access_changed
    const recAfterBranchEdit = await apiCall(
      srv.baseUrl,
      "GET",
      "/api/auth/me",
      recLogin.cookie,
    );
    expect(recAfterBranchEdit.status).toBe(401);

    // Re-login rec1, then promote rec1 -> manager
    const recLogin2 = await loginAs(srv.baseUrl, "rec1", "ReceptionPass1!");
    nowMs += 2000;
    const promoteRes = await apiCall(
      srv.baseUrl,
      "PATCH",
      `/api/users/${seeded.receptionistId}`,
      mgrLogin.cookie,
      { role: "manager" },
    );
    expect(promoteRes.status).toBe(200);
    // Manager DTO omits preserved user_branches rows
    expect((promoteRes.body.user as { branches: unknown[] }).branches).toEqual([]);

    // Preserved rows remain in SQLite
    const preservedRows = db
      .prepare("SELECT branch_id FROM user_branches WHERE user_id = ? ORDER BY branch_id ASC")
      .all(seeded.receptionistId) as Array<{ branch_id: number }>;
    expect(preservedRows.map((r) => r.branch_id)).toEqual([
      seeded.branch1Id,
      seeded.branch2Id,
    ]);

    // rec1's session was revoked with role_changed
    const recSessionRow = db
      .prepare("SELECT revoked_reason FROM sessions WHERE user_id = ? ORDER BY id DESC LIMIT 1")
      .get(seeded.receptionistId) as { revoked_reason: string | null };
    expect(recSessionRow.revoked_reason).toBe("role_changed");
    const recAfterPromote = await apiCall(
      srv.baseUrl,
      "GET",
      "/api/auth/me",
      recLogin2.cookie,
    );
    expect(recAfterPromote.status).toBe(401);

    // Fetch review details for demoting back to receptionist
    const detailRes = await apiCall(
      srv.baseUrl,
      "GET",
      `/api/users/${seeded.receptionistId}`,
      mgrLogin.cookie,
    );
    expect(detailRes.status).toBe(200);
    const review = detailRes.body.review as {
      preservedBranches: Array<{ id: number }>;
      reviewVersion: string;
    };
    expect(review.preservedBranches.map((b) => b.id)).toEqual([
      seeded.branch1Id,
      seeded.branch2Id,
    ]);

    // Missing confirmMembershipReview -> 400 MEMBERSHIP_REVIEW_REQUIRED
    const unconfirmedDemotion = await apiCall(
      srv.baseUrl,
      "PATCH",
      `/api/users/${seeded.receptionistId}`,
      mgrLogin.cookie,
      {
        role: "receptionist",
        defaultBranchId: seeded.branch3Id,
        branchIds: [seeded.branch3Id],
        confirmMembershipReview: false,
        reviewVersion: review.reviewVersion,
      },
    );
    expect(unconfirmedDemotion.status).toBe(400);
    expect((unconfirmedDemotion.body.error as { code: string }).code).toBe(
      "MEMBERSHIP_REVIEW_REQUIRED",
    );

    // Simulate concurrent same-second modification to user_branches -> 409 STALE_REVIEW
    db.prepare(
      "INSERT INTO user_branches (user_id, branch_id, created_at) VALUES (?, ?, ?)",
    ).run(
      seeded.receptionistId,
      seeded.branch3Id,
      formatCairoIsoTimestamp(new Date(nowMs)),
    );

    const staleDemotion = await apiCall(
      srv.baseUrl,
      "PATCH",
      `/api/users/${seeded.receptionistId}`,
      mgrLogin.cookie,
      {
        role: "receptionist",
        defaultBranchId: seeded.branch2Id,
        branchIds: [seeded.branch2Id],
        confirmMembershipReview: true,
        reviewVersion: review.reviewVersion,
      },
    );
    expect(staleDemotion.status).toBe(409);
    expect((staleDemotion.body.error as { code: string }).code).toBe("STALE_REVIEW");

    // Refresh review and complete demotion keeping only branch2
    const freshDetail = await apiCall(
      srv.baseUrl,
      "GET",
      `/api/users/${seeded.receptionistId}`,
      mgrLogin.cookie,
    );
    const freshVersion = (freshDetail.body.review as { reviewVersion: string }).reviewVersion;

    nowMs += 2000;
    const demoteRes = await apiCall(
      srv.baseUrl,
      "PATCH",
      `/api/users/${seeded.receptionistId}`,
      mgrLogin.cookie,
      {
        role: "receptionist",
        defaultBranchId: seeded.branch2Id,
        branchIds: [seeded.branch2Id],
        confirmMembershipReview: true,
        reviewVersion: freshVersion,
      },
    );
    expect(demoteRes.status).toBe(200);
    expect(
      (demoteRes.body.user as { branches: Array<{ id: number }> }).branches.map(
        (b) => b.id,
      ),
    ).toEqual([seeded.branch2Id]);

    const finalRows = db
      .prepare("SELECT branch_id FROM user_branches WHERE user_id = ? ORDER BY branch_id ASC")
      .all(seeded.receptionistId) as Array<{ branch_id: number }>;
    expect(finalRows.map((r) => r.branch_id)).toEqual([seeded.branch2Id]);

    // Audit rows contain role_changed and branches_changed
    const roleAudit = db
      .prepare(
        "SELECT details FROM audit_log WHERE action = 'user.role_changed' AND entity_id = ? ORDER BY id DESC LIMIT 1",
      )
      .get(String(seeded.receptionistId)) as { details: string };
    expect(JSON.parse(roleAudit.details)).toMatchObject({
      previousRole: "manager",
      newRole: "receptionist",
      defaultBranchId: seeded.branch2Id,
      confirmMembershipReview: true,
    });

    const branchAudit = db
      .prepare(
        "SELECT details FROM audit_log WHERE action = 'user.branches_changed' AND entity_id = ? ORDER BY id DESC LIMIT 1",
      )
      .get(String(seeded.receptionistId)) as { details: string };
    expect(JSON.parse(branchAudit.details)).toMatchObject({
      defaultBranchId: seeded.branch2Id,
      addedBranchIds: [],
      removedBranchIds: [seeded.branch1Id, seeded.branch3Id],
    });
  });

  it("protects the last active manager even under simultaneous deactivate/demote requests", async () => {
    const nowMs = Date.parse("2026-12-01T08:00:00Z");
    const { db, seeded } = setupDb(nowMs);
    const ts = formatCairoIsoTimestamp(new Date(nowMs));
    db.prepare("UPDATE users SET active = 0, updated_at = ? WHERE id = ?").run(
      ts,
      seeded.mustChangeMgrId,
    );

    const { srv } = await bootApp(db, { now: () => new Date(nowMs) });
    const mgr1Login = await loginAs(srv.baseUrl, "mgr1", "ManagerPass1!");
    const mgr2Login = await loginAs(srv.baseUrl, "mgr2", "ManagerPass2!");

    // 1. Unsynchronized concurrent HTTP calls: one succeeds (200), the other is blocked (401 or 409)
    const [res1, res2] = await Promise.all([
      apiCall(
        srv.baseUrl,
        "POST",
        `/api/users/${seeded.manager2Id}/deactivate`,
        mgr1Login.cookie,
        {},
      ),
      apiCall(
        srv.baseUrl,
        "POST",
        `/api/users/${seeded.manager1Id}/deactivate`,
        mgr2Login.cookie,
        {},
      ),
    ]);

    expect([res1.status, res2.status]).toContain(200);
    const otherStatus = res1.status === 200 ? res2.status : res1.status;
    expect([401, 409]).toContain(otherStatus);

    const activeManagersAfter1 = db
      .prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'manager' AND active = 1")
      .get() as { count: number };
    expect(activeManagersAfter1.count).toBe(1);

    // 2. Synchronized post-auth concurrency barrier: both requests pass auth while both managers are active,
    //    then race into BEGIN IMMEDIATE -> exactly one 200 and one 409 LAST_MANAGER_REQUIRED.
    db.prepare("UPDATE users SET active = 1, updated_at = ? WHERE id IN (?, ?)").run(
      ts,
      seeded.manager1Id,
      seeded.manager2Id,
    );
    const mgr1Fresh = await loginAs(srv.baseUrl, "mgr1", "ManagerPass1!");
    const mgr2Fresh = await loginAs(srv.baseUrl, "mgr2", "ManagerPass2!");

    let arrived = 0;
    let releaseBarrier!: () => void;
    const barrierPromise = new Promise<void>((resolve) => {
      releaseBarrier = resolve;
    });

    const raceApp = express();
    raceApp.use(
      "/api",
      createApiAuthMiddleware({
        db,
        isProduction: false,
        sessionConfig: {
          idleTimeoutMs: 30 * 60 * 1000,
          absoluteTimeoutMs: 12 * 60 * 60 * 1000,
        },
        now: () => new Date(nowMs),
      }),
    );
    raceApp.use(express.json());
    raceApp.use("/api/users", (_req, _res, next) => {
      arrived += 1;
      if (arrived === 2) {
        releaseBarrier();
      }
      void barrierPromise.then(() => next());
    });
    raceApp.use(
      "/api/users",
      createUsersRouter({
        db,
        passwordService: createFastPasswordService(),
        now: () => new Date(nowMs),
      }),
    );
    raceApp.use(createErrorHandler());
    const raceSrv = await startTestServer(raceApp);
    servers.push(raceSrv);

    const mgr1Detail = await apiCall(
      srv.baseUrl,
      "GET",
      `/api/users/${seeded.manager1Id}`,
      mgr2Fresh.cookie,
    );
    const mgr1ReviewVersion = (
      mgr1Detail.body.review as { reviewVersion: string }
    ).reviewVersion;

    const [raceDeactivate, raceDemote] = await Promise.all([
      apiCall(
        raceSrv.baseUrl,
        "POST",
        `/api/users/${seeded.manager2Id}/deactivate`,
        mgr1Fresh.cookie,
        {},
      ),
      apiCall(
        raceSrv.baseUrl,
        "PATCH",
        `/api/users/${seeded.manager1Id}`,
        mgr2Fresh.cookie,
        {
          role: "receptionist",
          defaultBranchId: seeded.branch1Id,
          branchIds: [seeded.branch1Id],
          confirmMembershipReview: true,
          reviewVersion: mgr1ReviewVersion,
        },
      ),
    ]);

    expect([raceDeactivate.status, raceDemote.status].sort((a, b) => a - b)).toEqual([
      200,
      409,
    ]);
    const failedRace =
      raceDeactivate.status === 409 ? raceDeactivate : raceDemote;
    expect((failedRace.body.error as { code: string }).code).toBe(
      "LAST_MANAGER_REQUIRED",
    );

    const activeManagersAfter2 = db
      .prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'manager' AND active = 1")
      .get() as { count: number };
    expect(activeManagersAfter2.count).toBe(1);
  });

  it("handles inactive user edits, reset-password blocks, reactivation temp password, and simultaneous duplicate deactivate/reactivate calls", async () => {
    let nowMs = Date.parse("2026-12-01T08:00:00Z");
    const { db, seeded } = setupDb(nowMs);
    const { srv } = await bootApp(db, { now: () => new Date(nowMs) });
    const mgr1Login = await loginAs(srv.baseUrl, "mgr1", "ManagerPass1!");
    const mgr2Login = await loginAs(srv.baseUrl, "mgr2", "ManagerPass2!");
    const recLogin = await loginAs(srv.baseUrl, "rec1", "ReceptionPass1!");

    // Simultaneous deactivate on rec1 -> exactly one 200 and one 409 ALREADY_INACTIVE
    const [d1, d2] = await Promise.all([
      apiCall(
        srv.baseUrl,
        "POST",
        `/api/users/${seeded.receptionistId}/deactivate`,
        mgr1Login.cookie,
        {},
      ),
      apiCall(
        srv.baseUrl,
        "POST",
        `/api/users/${seeded.receptionistId}/deactivate`,
        mgr2Login.cookie,
        {},
      ),
    ]);
    expect([d1.status, d2.status].sort((a, b) => a - b)).toEqual([200, 409]);
    const dupDeactivate = d1.status === 409 ? d1 : d2;
    expect((dupDeactivate.body.error as { code: string }).code).toBe(
      "ALREADY_INACTIVE",
    );

    // Deactivate revoked rec1's session
    const afterDeactivateMe = await apiCall(
      srv.baseUrl,
      "GET",
      "/api/auth/me",
      recLogin.cookie,
    );
    expect(afterDeactivateMe.status).toBe(401);

    // Exactly one user.deactivated audit row
    const deactivatedAudits = db
      .prepare(
        "SELECT id FROM audit_log WHERE action = 'user.deactivated' AND entity_id = ?",
      )
      .all(String(seeded.receptionistId));
    expect(deactivatedAudits).toHaveLength(1);

    // Reset password on inactive user -> 409 USER_INACTIVE (no audit row)
    const resetInactive = await apiCall(
      srv.baseUrl,
      "POST",
      `/api/users/${seeded.receptionistId}/reset-password`,
      mgr1Login.cookie,
      {},
    );
    expect(resetInactive.status).toBe(409);
    expect((resetInactive.body.error as { code: string }).code).toBe("USER_INACTIVE");
    expect(
      db
        .prepare("SELECT id FROM audit_log WHERE action = 'user.password_reset'")
        .all(),
    ).toHaveLength(0);

    // Editing profile & branches on inactive user is allowed and keeps active=false
    nowMs += 2000;
    const editInactive = await apiCall(
      srv.baseUrl,
      "PATCH",
      `/api/users/${seeded.receptionistId}`,
      mgr1Login.cookie,
      {
        fullName: "Reception Updated Inactive",
        defaultBranchId: seeded.branch2Id,
        branchIds: [seeded.branch2Id],
      },
    );
    expect(editInactive.status).toBe(200);
    expect((editInactive.body.user as { active: boolean }).active).toBe(false);

    // Client-supplied password on reactivate -> 400
    const badReactivate = await apiCall(
      srv.baseUrl,
      "POST",
      `/api/users/${seeded.receptionistId}/reactivate`,
      mgr1Login.cookie,
      { password: "ManualPassword123!" },
    );
    expect(badReactivate.status).toBe(400);

    // Simultaneous reactivate -> one 200 (with temporaryPassword) and one 409 ALREADY_ACTIVE
    nowMs += 2000;
    const [r1, r2] = await Promise.all([
      apiCall(
        srv.baseUrl,
        "POST",
        `/api/users/${seeded.receptionistId}/reactivate`,
        mgr1Login.cookie,
        {},
      ),
      apiCall(
        srv.baseUrl,
        "POST",
        `/api/users/${seeded.receptionistId}/reactivate`,
        mgr2Login.cookie,
        {},
      ),
    ]);
    expect([r1.status, r2.status].sort((a, b) => a - b)).toEqual([200, 409]);
    const okReactivate = r1.status === 200 ? r1 : r2;
    const dupReactivate = r1.status === 409 ? r1 : r2;
    expect((dupReactivate.body.error as { code: string }).code).toBe("ALREADY_ACTIVE");

    const newTempPass = okReactivate.body.temporaryPassword as string;
    expect(newTempPass).toMatch(/^[A-Za-z0-9]{4}(-[A-Za-z0-9]{4}){3}$/);

    // Old password fails, new temporary password succeeds with mustChangePassword=true
    const oldPassLogin = await loginAs(srv.baseUrl, "rec1", "ReceptionPass1!");
    expect(oldPassLogin.status).toBe(401);

    const newPassLogin = await loginAs(srv.baseUrl, "rec1", newTempPass);
    expect(newPassLogin.status).toBe(200);
    expect((newPassLogin.body.user as { mustChangePassword: boolean }).mustChangePassword).toBe(
      true,
    );

    // Exactly one user.reactivated audit row without the password
    const reactivateAudits = db
      .prepare(
        "SELECT details FROM audit_log WHERE action = 'user.reactivated' AND entity_id = ?",
      )
      .all(String(seeded.receptionistId)) as Array<{ details: string }>;
    expect(reactivateAudits).toHaveLength(1);
    expect(reactivateAudits[0]!.details).not.toContain(newTempPass);
  });
});

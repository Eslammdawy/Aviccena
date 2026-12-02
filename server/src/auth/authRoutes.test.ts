import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type Database from "better-sqlite3";
import express, { type Express } from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, disposeApp, type CreateAppOptions } from "../app.js";
import { writeAuditLog } from "../db/audit.js";
import { openDatabase } from "../db/connection.js";
import { resolveDefaultMigrationsDir, runMigrations } from "../db/migrator.js";
import { createRequireAuth } from "../middleware/auth.js";
import { createErrorHandler } from "../middleware/errorHandler.js";
import { formatCairoIsoTimestamp } from "../utils/time.js";
import { createPasswordService, type PasswordService } from "./password.js";
import { hashSessionToken } from "./sessions.js";

const ALLOWED_ORIGIN = "http://localhost:5173";
const PROD_ORIGIN = "https://pos.avicenna.example";

interface RunningServer {
  baseUrl: string;
  close: () => Promise<void>;
}

interface SeededUsers {
  branch1Id: number;
  branch2Id: number;
  branch3Id: number;
  managerId: number;
  receptionistId: number;
  inactiveId: number;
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

function extractCookieValue(setCookieHeaders: string[], name: string): string {
  const pair = extractCookiePair(setCookieHeaders);
  const prefix = `${name}=`;
  if (!pair.startsWith(prefix)) {
    throw new Error(`Expected cookie starting with ${prefix}, got ${pair}`);
  }
  return decodeURIComponent(pair.slice(prefix.length));
}

describe("auth routes, sessions, origin check, rate limits, cookies, and auditing", () => {
  const tempDirs: string[] = [];
  const openDbs: Database.Database[] = [];
  const servers: RunningServer[] = [];
  const apps: Express[] = [];

  afterEach(async () => {
    for (const app of apps.splice(0)) {
      disposeApp(app);
    }
    for (const srv of servers.splice(0)) {
      await srv.close();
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

  function setupTestDb(nowMs: number): {
    db: Database.Database;
    seeded: SeededUsers;
  } {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "avicenna-auth-"));
    tempDirs.push(dir);
    const db = openDatabase(path.join(dir, "auth.sqlite"));
    openDbs.push(db);
    runMigrations(db, resolveDefaultMigrationsDir());

    const ts = formatCairoIsoTimestamp(new Date(nowMs));
    const branch1Id = Number(
      db
        .prepare(
          "INSERT INTO branches (code, name, created_at, updated_at) VALUES ('BR1', 'Downtown', ?, ?)",
        )
        .run(ts, ts).lastInsertRowid,
    );
    const branch2Id = Number(
      db
        .prepare(
          "INSERT INTO branches (code, name, created_at, updated_at) VALUES ('BR2', 'Westbay', ?, ?)",
        )
        .run(ts, ts).lastInsertRowid,
    );
    const branch3Id = Number(
      db
        .prepare(
          "INSERT INTO branches (code, name, created_at, updated_at) VALUES ('BR3', 'Southside', ?, ?)",
        )
        .run(ts, ts).lastInsertRowid,
    );

    const managerId = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, active, must_change_password, created_at, updated_at)
           VALUES ('mgr_one', 'Manager One', 'fast:ManagerPass123!', 'manager', NULL, 1, 1, ?, ?)`,
        )
        .run(ts, ts).lastInsertRowid,
    );

    const receptionistId = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, active, must_change_password, created_at, updated_at)
           VALUES ('rec_one', 'Reception One', 'fast:ReceptionPass123!', 'receptionist', ?, 1, 0, ?, ?)`,
        )
        .run(branch1Id, ts, ts).lastInsertRowid,
    );

    // Grant receptionist access to branch 3 as well (default remains branch 1)
    db.prepare(
      "INSERT INTO user_branches (user_id, branch_id, created_at) VALUES (?, ?, ?)",
    ).run(receptionistId, branch3Id, ts);

    const inactiveId = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, active, must_change_password, created_at, updated_at)
           VALUES ('inactive_user', 'Inactive User', 'fast:InactivePass123!', 'receptionist', ?, 0, 0, ?, ?)`,
        )
        .run(branch2Id, ts, ts).lastInsertRowid,
    );

    return {
      db,
      seeded: {
        branch1Id,
        branch2Id,
        branch3Id,
        managerId,
        receptionistId,
        inactiveId,
      },
    };
  }

  async function mountTestApp(
    db: Database.Database,
    options: CreateAppOptions = {},
  ): Promise<RunningServer> {
    const app = createApp(db, {
      enableRequestLogging: false,
      passwordService: createFastPasswordService(),
      sessionPruneIntervalMs: 0,
      ...options,
    });
    apps.push(app);
    const srv = await startTestServer(app);
    servers.push(srv);
    return srv;
  }

  it("logs in manager and receptionist with expected DTO, branches, cookie attributes, hash-only storage, and audit logs", async () => {
    const nowMs = Date.parse("2026-11-29T10:00:00Z");
    const { db, seeded } = setupTestDb(nowMs);
    const srv = await mountTestApp(db, { now: () => new Date(nowMs) });

    // Manager login (trimmed & case-insensitive username, must_change_password=1)
    const mgrLoginRes = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ALLOWED_ORIGIN,
      },
      body: JSON.stringify({
        username: "  MGR_ONE  ",
        password: "ManagerPass123!",
      }),
    });

    expect(mgrLoginRes.status).toBe(200);
    expect(mgrLoginRes.headers.get("cache-control")).toBe("no-store");
    expect(mgrLoginRes.headers.get("access-control-allow-origin")).toBeNull();

    const mgrSetCookie = mgrLoginRes.headers.getSetCookie();
    expect(mgrSetCookie).toHaveLength(1);
    expect(mgrSetCookie[0]).toContain("avicenna_session=");
    expect(mgrSetCookie[0]).toContain("HttpOnly");
    expect(mgrSetCookie[0]).toContain("SameSite=Strict");
    expect(mgrSetCookie[0]).toContain("Path=/");
    expect(mgrSetCookie[0]).not.toContain("Secure");

    const mgrToken = extractCookieValue(mgrSetCookie, "avicenna_session");
    const mgrBody = (await mgrLoginRes.json()) as Record<string, unknown>;
    expect(mgrBody).toEqual({
      user: {
        id: seeded.managerId,
        username: "mgr_one",
        fullName: "Manager One",
        role: "manager",
        defaultBranchId: null,
        mustChangePassword: true,
        branches: [
          { id: seeded.branch1Id, code: "BR1", name: "Downtown" },
          { id: seeded.branch2Id, code: "BR2", name: "Westbay" },
          { id: seeded.branch3Id, code: "BR3", name: "Southside" },
        ],
      },
    });

    // Verify only token_hash is stored, never the raw token
    const sessionRows = db
      .prepare("SELECT id, user_id, token_hash FROM sessions")
      .all() as Array<{ id: number; user_id: number; token_hash: string }>;
    expect(sessionRows).toHaveLength(1);
    expect(sessionRows[0]?.token_hash).toBe(hashSessionToken(mgrToken));
    expect(sessionRows[0]?.token_hash).not.toBe(mgrToken);

    // Receptionist login receives only user_branches memberships
    const recLoginRes = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ALLOWED_ORIGIN,
      },
      body: JSON.stringify({
        username: "rec_one",
        password: "ReceptionPass123!",
      }),
    });
    expect(recLoginRes.status).toBe(200);
    await expect(recLoginRes.json()).resolves.toEqual({
      user: {
        id: seeded.receptionistId,
        username: "rec_one",
        fullName: "Reception One",
        role: "receptionist",
        defaultBranchId: seeded.branch1Id,
        mustChangePassword: false,
        branches: [
          { id: seeded.branch1Id, code: "BR1", name: "Downtown" },
          { id: seeded.branch3Id, code: "BR3", name: "Southside" },
        ],
      },
    });

    // Login does NOT prune old expired sessions
    const oldTs = "2025-01-01T10:00:00+02:00";
    db.prepare(
      `INSERT INTO sessions (user_id, token_hash, created_at, last_activity_at, idle_expires_at, absolute_expires_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(seeded.managerId, "c".repeat(64), oldTs, oldTs, oldTs, oldTs);

    await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ALLOWED_ORIGIN,
      },
      body: JSON.stringify({
        username: "rec_one",
        password: "ReceptionPass123!",
      }),
    });
    const oldStillPresent = db
      .prepare("SELECT 1 AS present FROM sessions WHERE token_hash = ?")
      .get("c".repeat(64));
    expect(oldStillPresent).toEqual({ present: 1 });
  });

  it("returns one generic error for unknown, inactive, and wrong password, equalizes scrypt work, and audits without secrets or altering response on audit failure", async () => {
    const nowMs = Date.parse("2026-11-29T10:00:00Z");
    const { db, seeded } = setupTestDb(nowMs);
    const verifyCalls: Array<{ password: string; storedHash: string }> = [];
    const spyPasswordService: PasswordService = {
      hashPassword: async (password) => `fast:${password}`,
      verifyPassword: async (password, storedHash) => {
        verifyCalls.push({ password, storedHash });
        return storedHash === `fast:${password}`;
      },
      needsRehash: () => false,
    };

    const srv = await mountTestApp(db, {
      now: () => new Date(nowMs),
      passwordService: spyPasswordService,
    });

    const cases = [
      { username: "nobody_here", password: "SomePassword123!" },
      { username: "inactive_user", password: "InactivePass123!" },
      { username: "mgr_one", password: "WrongPassword123!" },
    ];

    const responses: Array<{ status: number; body: unknown; cache: string | null }> = [];
    for (const c of cases) {
      const res = await fetch(`${srv.baseUrl}/api/auth/login`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ALLOWED_ORIGIN,
        },
        body: JSON.stringify(c),
      });
      responses.push({
        status: res.status,
        body: await res.json(),
        cache: res.headers.get("cache-control"),
      });
    }

    for (const resp of responses) {
      expect(resp.status).toBe(401);
      expect(resp.cache).toBe("no-store");
      expect(resp.body).toEqual({
        error: {
          code: "INVALID_CREDENTIALS",
          message: "Invalid username or password",
        },
      });
    }

    // All 3 failure modes ran verifyPassword once (equalizing scrypt work)
    expect(verifyCalls).toHaveLength(3);
    expect(verifyCalls[0]?.storedHash).toMatch(/^\$scrypt\$n=131072,r=8,p=1\$/);
    expect(verifyCalls[1]?.storedHash).toMatch(/^\$scrypt\$n=131072,r=8,p=1\$/);

    const audits = db
      .prepare(
        "SELECT user_id, action, entity, entity_id, details FROM audit_log ORDER BY id ASC",
      )
      .all() as Array<{
      user_id: number | null;
      action: string;
      entity: string;
      entity_id: string | null;
      details: string;
    }>;

    expect(audits).toEqual([
      {
        user_id: null,
        action: "auth.login_failed",
        entity: "auth",
        entity_id: null,
        details: JSON.stringify({ reason: "unknown_user" }),
      },
      {
        user_id: seeded.inactiveId,
        action: "auth.login_failed",
        entity: "auth",
        entity_id: String(seeded.inactiveId),
        details: JSON.stringify({ reason: "inactive" }),
      },
      {
        user_id: seeded.managerId,
        action: "auth.login_failed",
        entity: "auth",
        entity_id: String(seeded.managerId),
        details: JSON.stringify({ reason: "wrong_password" }),
      },
    ]);

    // Audit failure never alters response or leaks anything
    const { db: db2 } = setupTestDb(nowMs);
    const auditErrSpy = vi.fn();
    const srvWithBrokenAudit = await mountTestApp(db2, {
      now: () => new Date(nowMs),
      auditWriter: () => {
        throw new Error("Simulated audit write failure");
      },
      onAuditError: auditErrSpy,
    });

    const brokenAuditRes = await fetch(`${srvWithBrokenAudit.baseUrl}/api/auth/login`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ALLOWED_ORIGIN,
      },
      body: JSON.stringify({ username: "mgr_one", password: "WrongPassword!" }),
    });
    expect(brokenAuditRes.status).toBe(401);
    await expect(brokenAuditRes.json()).resolves.toEqual({
      error: {
        code: "INVALID_CREDENTIALS",
        message: "Invalid username or password",
      },
    });
    expect(auditErrSpy).toHaveBeenCalledTimes(1);
  });

  it("enforces login rate limiting, Retry-After, block-once audit, and TRUST_PROXY hop config", async () => {
    const nowMs = Date.parse("2026-11-29T10:00:00Z");
    const { db } = setupTestDb(nowMs);
    const srvNoProxy = await mountTestApp(db, {
      now: () => new Date(nowMs),
      trustProxy: 0,
      rateLimitConfig: {
        windowMs: 15 * 60 * 1000,
        maxIpUserAttempts: 2,
        maxIpAttempts: 4,
        maxUserAttempts: 6,
        pruneIntervalMs: 0,
      },
    });

    // With TRUST_PROXY=0, spoofing X-Forwarded-For does NOT bypass ip_user limit
    for (let i = 0; i < 2; i += 1) {
      const res = await fetch(`${srvNoProxy.baseUrl}/api/auth/login`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ALLOWED_ORIGIN,
          "x-forwarded-for": `203.0.113.${i + 1}`,
        },
        body: JSON.stringify({ username: "mgr_one", password: "wrong" }),
      });
      expect(res.status).toBe(401);
    }

    const blocked1 = await fetch(`${srvNoProxy.baseUrl}/api/auth/login`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ALLOWED_ORIGIN,
        "x-forwarded-for": "203.0.113.99",
      },
      body: JSON.stringify({ username: "mgr_one", password: "ManagerPass123!" }),
    });
    expect(blocked1.status).toBe(429);
    expect(Number(blocked1.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(blocked1.headers.get("cache-control")).toBe("no-store");
    await expect(blocked1.json()).resolves.toEqual({
      error: {
        code: "RATE_LIMITED",
        message: "Too many failed login attempts. Please try again later.",
      },
    });

    // Second blocked attempt does NOT write a duplicate auth.login_blocked audit row
    const blocked2 = await fetch(`${srvNoProxy.baseUrl}/api/auth/login`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ALLOWED_ORIGIN,
      },
      body: JSON.stringify({ username: "mgr_one", password: "wrong" }),
    });
    expect(blocked2.status).toBe(429);

    const blockAudits = db
      .prepare("SELECT action, details FROM audit_log WHERE action = 'auth.login_blocked'")
      .all() as Array<{ action: string; details: string }>;
    expect(blockAudits).toEqual([
      {
        action: "auth.login_blocked",
        details: JSON.stringify({ bucket: "ip_user" }),
      },
    ]);

    // With TRUST_PROXY=1, distinct client X-Forwarded-For IPs get separate ip_user buckets
    const { db: dbProxy } = setupTestDb(nowMs);
    const srvWithProxy = await mountTestApp(dbProxy, {
      now: () => new Date(nowMs),
      trustProxy: 1,
      rateLimitConfig: {
        windowMs: 15 * 60 * 1000,
        maxIpUserAttempts: 2,
        maxIpAttempts: 10,
        maxUserAttempts: 10,
        pruneIntervalMs: 0,
      },
    });

    for (let i = 0; i < 2; i += 1) {
      await fetch(`${srvWithProxy.baseUrl}/api/auth/login`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ALLOWED_ORIGIN,
          "x-forwarded-for": "198.51.100.10",
        },
        body: JSON.stringify({ username: "mgr_one", password: "wrong" }),
      });
    }

    const proxyBlocked = await fetch(`${srvWithProxy.baseUrl}/api/auth/login`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ALLOWED_ORIGIN,
        "x-forwarded-for": "198.51.100.10",
      },
      body: JSON.stringify({ username: "mgr_one", password: "ManagerPass123!" }),
    });
    expect(proxyBlocked.status).toBe(429);

    const otherClientOk = await fetch(`${srvWithProxy.baseUrl}/api/auth/login`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ALLOWED_ORIGIN,
        "x-forwarded-for": "198.51.100.11",
      },
      body: JSON.stringify({ username: "mgr_one", password: "ManagerPass123!" }),
    });
    expect(otherClientOk.status).toBe(200);
  });

  it("handles GET /api/auth/me without sliding idle expiry, clears invalid cookies, and handles logout quietly when unauthenticated", async () => {
    let nowMs = Date.parse("2026-11-29T10:00:00Z");
    const { db, seeded } = setupTestDb(nowMs);
    const srv = await mountTestApp(db, { now: () => new Date(nowMs) });

    const loginRes = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ALLOWED_ORIGIN,
      },
      body: JSON.stringify({
        username: "rec_one",
        password: "ReceptionPass123!",
      }),
    });
    const cookie = extractCookiePair(loginRes.headers.getSetCookie());

    const initialSession = db
      .prepare("SELECT id, last_activity_at, idle_expires_at FROM sessions")
      .get() as { id: number; last_activity_at: string; idle_expires_at: string };

    // Advance 10 minutes and call /me -> must NOT extend idle_expires_at or last_activity_at
    nowMs += 10 * 60 * 1000;
    const meRes = await fetch(`${srv.baseUrl}/api/auth/me`, {
      headers: { cookie },
    });
    expect(meRes.status).toBe(200);
    expect(meRes.headers.get("cache-control")).toBe("no-store");
    await expect(meRes.json()).resolves.toMatchObject({
      user: {
        id: seeded.receptionistId,
        username: "rec_one",
        mustChangePassword: false,
      },
    });

    const afterMeSession = db
      .prepare("SELECT last_activity_at, idle_expires_at FROM sessions WHERE id = ?")
      .get(initialSession.id) as {
      last_activity_at: string;
      idle_expires_at: string;
    };
    expect(afterMeSession).toEqual({
      last_activity_at: initialSession.last_activity_at,
      idle_expires_at: initialSession.idle_expires_at,
    });

    // Advance past 30 min idle expiry -> /me returns 401 and clears cookie
    nowMs += 20 * 60 * 1000;
    const expiredMeRes = await fetch(`${srv.baseUrl}/api/auth/me`, {
      headers: { cookie },
    });
    expect(expiredMeRes.status).toBe(401);
    expect(expiredMeRes.headers.get("cache-control")).toBe("no-store");
    expect(expiredMeRes.headers.getSetCookie()[0]).toContain(
      "avicenna_session=;",
    );

    // Logout without valid session succeeds silently (no audit row added)
    const auditCountBefore = (
      db.prepare("SELECT COUNT(*) AS count FROM audit_log").get() as {
        count: number;
      }
    ).count;

    const silentLogout = await fetch(`${srv.baseUrl}/api/auth/logout`, {
      method: "POST",
      headers: { origin: ALLOWED_ORIGIN, cookie },
    });
    expect(silentLogout.status).toBe(200);
    await expect(silentLogout.json()).resolves.toEqual({ ok: true });
    expect(silentLogout.headers.getSetCookie()[0]).toContain(
      "avicenna_session=;",
    );

    const auditCountAfter = (
      db.prepare("SELECT COUNT(*) AS count FROM audit_log").get() as {
        count: number;
      }
    ).count;
    expect(auditCountAfter).toBe(auditCountBefore);

    // Valid login + logout revokes session and writes auth.logged_out
    const loginRes2 = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ALLOWED_ORIGIN,
      },
      body: JSON.stringify({
        username: "rec_one",
        password: "ReceptionPass123!",
      }),
    });
    const cookie2 = extractCookiePair(loginRes2.headers.getSetCookie());

    const logoutRes = await fetch(`${srv.baseUrl}/api/auth/logout`, {
      method: "POST",
      headers: { origin: ALLOWED_ORIGIN, cookie: cookie2 },
    });
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.headers.getSetCookie()[0]).toContain("avicenna_session=;");

    const meAfterLogout = await fetch(`${srv.baseUrl}/api/auth/me`, {
      headers: { cookie: cookie2 },
    });
    expect(meAfterLogout.status).toBe(401);

    const logoutAudit = db
      .prepare("SELECT action, entity, details FROM audit_log WHERE action = 'auth.logged_out'")
      .all() as Array<{ action: string; entity: string; details: string }>;
    expect(logoutAudit).toHaveLength(1);
    expect(logoutAudit[0]?.entity).toBe("auth");
  });

  it("changes password, clears mustChangePassword, revokes other sessions, rotates current session, audits failures/blocks, and verifies real scrypt", async () => {
    let nowMs = Date.parse("2026-11-29T10:00:00Z");
    const { db, seeded } = setupTestDb(nowMs);
    const srv = await mountTestApp(db, {
      now: () => new Date(nowMs),
      rateLimitConfig: {
        windowMs: 15 * 60 * 1000,
        maxIpUserAttempts: 3,
        maxIpAttempts: 10,
        maxUserAttempts: 10,
        pruneIntervalMs: 0,
      },
    });

    // Create 2 sessions for mgr_one
    const login1 = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ALLOWED_ORIGIN },
      body: JSON.stringify({
        username: "mgr_one",
        password: "ManagerPass123!",
      }),
    });
    const cookie1 = extractCookiePair(login1.headers.getSetCookie());

    const login2 = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ALLOWED_ORIGIN },
      body: JSON.stringify({
        username: "mgr_one",
        password: "ManagerPass123!",
      }),
    });
    const cookie2 = extractCookiePair(login2.headers.getSetCookie());

    // Wrong current password
    nowMs += 60 * 1000;
    const wrongCurrent = await fetch(`${srv.baseUrl}/api/auth/change-password`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ALLOWED_ORIGIN,
        cookie: cookie1,
      },
      body: JSON.stringify({
        currentPassword: "WrongCurrent!",
        newPassword: "BrandNewStrongPassword1!",
      }),
    });
    expect(wrongCurrent.status).toBe(400);
    await expect(wrongCurrent.json()).resolves.toEqual({
      error: {
        code: "INVALID_CURRENT_PASSWORD",
        message: "Current password is incorrect",
      },
    });

    // Policy rejected
    const weakPw = await fetch(`${srv.baseUrl}/api/auth/change-password`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ALLOWED_ORIGIN,
        cookie: cookie1,
      },
      body: JSON.stringify({
        currentPassword: "ManagerPass123!",
        newPassword: "short",
      }),
    });
    expect(weakPw.status).toBe(400);
    expect(((await weakPw.json()) as { error: { code: string } }).error.code).toBe(
      "VALIDATION_ERROR",
    );

    // Password reuse rejected
    const reusePw = await fetch(`${srv.baseUrl}/api/auth/change-password`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ALLOWED_ORIGIN,
        cookie: cookie1,
      },
      body: JSON.stringify({
        currentPassword: "ManagerPass123!",
        newPassword: "ManagerPass123!",
      }),
    });
    expect(reusePw.status).toBe(400);
    await expect(reusePw.json()).resolves.toEqual({
      error: {
        code: "PASSWORD_REUSE_NOT_ALLOWED",
        message: "New password must be different from your current password",
      },
    });

    // Successful password change
    nowMs += 60 * 1000;
    const changeOk = await fetch(`${srv.baseUrl}/api/auth/change-password`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ALLOWED_ORIGIN,
        cookie: cookie1,
      },
      body: JSON.stringify({
        currentPassword: "ManagerPass123!",
        newPassword: "BrandNewStrongPassword1!",
      }),
    });
    expect(changeOk.status).toBe(200);
    expect(changeOk.headers.get("cache-control")).toBe("no-store");
    await expect(changeOk.json()).resolves.toMatchObject({
      user: {
        id: seeded.managerId,
        username: "mgr_one",
        mustChangePassword: false,
      },
    });

    const rotatedCookie = extractCookiePair(changeOk.headers.getSetCookie());
    expect(rotatedCookie).not.toBe(cookie1);

    // Old session 1 (rotated) and session 2 (other session) are both rejected
    expect(
      (await fetch(`${srv.baseUrl}/api/auth/me`, { headers: { cookie: cookie1 } }))
        .status,
    ).toBe(401);
    expect(
      (await fetch(`${srv.baseUrl}/api/auth/me`, { headers: { cookie: cookie2 } }))
        .status,
    ).toBe(401);

    // New rotated cookie works on /me
    const meWithRotated = await fetch(`${srv.baseUrl}/api/auth/me`, {
      headers: { cookie: rotatedCookie },
    });
    expect(meWithRotated.status).toBe(200);

    // Verify user row updated
    const updatedUser = db
      .prepare(
        "SELECT must_change_password, password_changed_at FROM users WHERE id = ?",
      )
      .get(seeded.managerId) as {
      must_change_password: number;
      password_changed_at: string | null;
    };
    expect(updatedUser.must_change_password).toBe(0);
    expect(updatedUser.password_changed_at).not.toBeNull();

    // Verify audit records (including revokedSessionCount: 1, mustChangePasswordCleared: true)
    const pwAudits = db
      .prepare(
        "SELECT action, entity, entity_id, details FROM audit_log WHERE action IN ('auth.password_change_failed', 'user.password_changed') ORDER BY id ASC",
      )
      .all() as Array<{
      action: string;
      entity: string;
      entity_id: string | null;
      details: string;
    }>;

    expect(pwAudits).toEqual([
      {
        action: "auth.password_change_failed",
        entity: "auth",
        entity_id: String(seeded.managerId),
        details: JSON.stringify({ reason: "wrong_current_password" }),
      },
      {
        action: "auth.password_change_failed",
        entity: "auth",
        entity_id: String(seeded.managerId),
        details: JSON.stringify({ reason: "policy_rejected" }),
      },
      {
        action: "auth.password_change_failed",
        entity: "auth",
        entity_id: String(seeded.managerId),
        details: JSON.stringify({ reason: "reused_password" }),
      },
      {
        action: "user.password_changed",
        entity: "user",
        entity_id: String(seeded.managerId),
        details: JSON.stringify({
          revokedSessionCount: 1,
          mustChangePasswordCleared: true,
        }),
      },
    ]);

    // Trigger password_change_blocked after 3 wrong current passwords
    for (let i = 0; i < 3; i += 1) {
      const r = await fetch(`${srv.baseUrl}/api/auth/change-password`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ALLOWED_ORIGIN,
          cookie: rotatedCookie,
        },
        body: JSON.stringify({
          currentPassword: "WrongAgain!",
          newPassword: "AnotherStrongPassword2!",
        }),
      });
      expect(r.status).toBe(400);
    }
    const pwBlocked = await fetch(`${srv.baseUrl}/api/auth/change-password`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ALLOWED_ORIGIN,
        cookie: rotatedCookie,
      },
      body: JSON.stringify({
        currentPassword: "BrandNewStrongPassword1!",
        newPassword: "AnotherStrongPassword2!",
      }),
    });
    expect(pwBlocked.status).toBe(429);
    expect(Number(pwBlocked.headers.get("retry-after"))).toBeGreaterThan(0);

    // Ensure no username, IP, password, or token appears in any audit_log row
    const allAuditJson = JSON.stringify(
      db.prepare("SELECT * FROM audit_log").all(),
    );
    expect(allAuditJson).not.toContain("mgr_one");
    expect(allAuditJson).not.toContain("ManagerPass123!");
    expect(allAuditJson).not.toContain("BrandNewStrongPassword1!");
    expect(allAuditJson).not.toContain("127.0.0.1");
  });

  it("enforces Origin checks on state-changing routes, emits no Access-Control-* headers, and uses __Host- Secure cookies in production", async () => {
    const nowMs = Date.parse("2026-11-29T10:00:00Z");
    const { db } = setupTestDb(nowMs);
    const prodSrv = await mountTestApp(db, {
      nodeEnv: "production",
      allowedOrigins: [PROD_ORIGIN],
      now: () => new Date(nowMs),
    });

    // Missing, null, and mismatched origins -> 403 without Access-Control-* headers
    for (const originHeader of [undefined, "null", "https://evil.example"]) {
      const headers: Record<string, string> = {
        "content-type": "application/json",
      };
      if (originHeader !== undefined) {
        headers.origin = originHeader;
      }

      const res = await fetch(`${prodSrv.baseUrl}/api/auth/login`, {
        method: "POST",
        headers,
        body: JSON.stringify({ username: "mgr_one", password: "ManagerPass123!" }),
      });
      expect(res.status).toBe(403);
      expect(res.headers.get("access-control-allow-origin")).toBeNull();
      expect(res.headers.get("access-control-allow-credentials")).toBeNull();
      await expect(res.json()).resolves.toEqual({
        error: {
          code: "INVALID_ORIGIN",
          message: "Request origin is not allowed",
        },
      });
    }

    // Matched and unmatched OPTIONS requests carry NO Access-Control-* headers
    const matchedOptionsRes = await fetch(`${prodSrv.baseUrl}/api/auth/login`, {
      method: "OPTIONS",
      headers: { origin: PROD_ORIGIN },
    });
    expect(matchedOptionsRes.headers.get("access-control-allow-origin")).toBeNull();
    expect(matchedOptionsRes.headers.get("access-control-allow-methods")).toBeNull();

    const unmatchedOptionsRes = await fetch(`${prodSrv.baseUrl}/api/does-not-exist`, {
      method: "OPTIONS",
      headers: { origin: PROD_ORIGIN },
    });
    expect(unmatchedOptionsRes.status).toBe(401);
    await expect(unmatchedOptionsRes.json()).resolves.toEqual({
      error: {
        code: "UNAUTHENTICATED",
        message: "Authentication required",
      },
    });
    expect(unmatchedOptionsRes.headers.get("access-control-allow-origin")).toBeNull();
    expect(unmatchedOptionsRes.headers.get("access-control-allow-methods")).toBeNull();

    // GET requests without Origin remain unaffected
    const healthRes = await fetch(`${prodSrv.baseUrl}/api/health`);
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get("access-control-allow-origin")).toBeNull();

    // Production login sets __Host-avicenna_session with Secure, HttpOnly, SameSite=Strict, Path=/, no Domain
    const loginRes = await fetch(`${prodSrv.baseUrl}/api/auth/login`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: PROD_ORIGIN,
      },
      body: JSON.stringify({ username: "mgr_one", password: "ManagerPass123!" }),
    });
    expect(loginRes.status).toBe(200);
    const setCookie = loginRes.headers.getSetCookie()[0] ?? "";
    expect(setCookie).toContain("__Host-avicenna_session=");
    expect(setCookie).toContain("Secure");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Strict");
    expect(setCookie).toContain("Path=/");
    expect(setCookie).not.toContain("Domain=");

    const prodCookie = extractCookiePair(loginRes.headers.getSetCookie());

    // Production logout clears cookie with identical __Host- + Secure attributes
    const logoutRes = await fetch(`${prodSrv.baseUrl}/api/auth/logout`, {
      method: "POST",
      headers: {
        origin: PROD_ORIGIN,
        cookie: prodCookie,
      },
    });
    expect(logoutRes.status).toBe(200);
    const clearCookie = logoutRes.headers.getSetCookie()[0] ?? "";
    expect(clearCookie).toContain("__Host-avicenna_session=;");
    expect(clearCookie).toContain("Secure");
    expect(clearCookie).toContain("HttpOnly");
    expect(clearCookie).toContain("SameSite=Strict");
    expect(clearCookie).toContain("Path=/");
    expect(clearCookie).not.toContain("Domain=");
  });

  it("rejects unknown audit details keys and completes a real scrypt login + change-password smoke test", async () => {
    const nowMs = Date.parse("2026-11-29T10:00:00Z");
    const { db } = setupTestDb(nowMs);

    expect(() =>
      writeAuditLog(db, {
        userId: null,
        action: "auth.login_failed",
        entity: "auth",
        entityId: null,
        details: {
          reason: "unknown_user",
          username: "leaked",
        } as unknown as Parameters<typeof writeAuditLog<"auth.login_failed">>[1]["details"],
      }),
    ).toThrow(/Invalid audit details/);

    const realPasswordService = createPasswordService();
    const realHash = await realPasswordService.hashPassword(
      "RealScryptPass123!",
      { username: "real_mgr" },
    );
    const ts = formatCairoIsoTimestamp(new Date(nowMs));
    db.prepare(
      `INSERT INTO users (username, full_name, password_hash, role, branch_id, active, must_change_password, created_at, updated_at)
       VALUES ('real_mgr', 'Real Manager', ?, 'manager', NULL, 1, 1, ?, ?)`,
    ).run(realHash, ts, ts);

    const srv = await mountTestApp(db, {
      passwordService: realPasswordService,
      now: () => new Date(nowMs),
    });

    const loginRes = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ALLOWED_ORIGIN },
      body: JSON.stringify({
        username: "real_mgr",
        password: "RealScryptPass123!",
      }),
    });
    expect(loginRes.status).toBe(200);
    const cookie = extractCookiePair(loginRes.headers.getSetCookie());

    const changeRes = await fetch(`${srv.baseUrl}/api/auth/change-password`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ALLOWED_ORIGIN,
        cookie,
      },
      body: JSON.stringify({
        currentPassword: "RealScryptPass123!",
        newPassword: "UpdatedRealPass456!",
      }),
    });
    expect(changeRes.status).toBe(200);
  }, 15_000);

  it("slides idle expiry on non-/me authenticated routes (throttled to >= 60s) and rejects deactivated users mid-session", async () => {
    let nowMs = Date.parse("2026-11-29T10:00:00Z");
    const { db, seeded } = setupTestDb(nowMs);
    const sessionConfig = {
      idleTimeoutMs: 30 * 60 * 1000,
      absoluteTimeoutMs: 12 * 60 * 60 * 1000,
      activityUpdateThrottleMs: 60 * 1000,
    };

    const app = createApp(db, {
      enableRequestLogging: false,
      passwordService: createFastPasswordService(),
      sessionConfig,
      sessionPruneIntervalMs: 0,
      now: () => new Date(nowMs),
    });
    apps.push(app);

    // Mount an authenticated non-/me probe route before starting test server
    const probeApp = express();
    probeApp.use(
      "/api/probe",
      createRequireAuth({
        db,
        isProduction: false,
        sessionConfig,
        now: () => new Date(nowMs),
      }),
      (req, res) => {
        res.status(200).json({ userId: req.auth?.user.id });
      },
    );
    probeApp.use(createErrorHandler());
    probeApp.use(app);

    const srv = await startTestServer(probeApp);
    servers.push(srv);

    const loginRes = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ALLOWED_ORIGIN },
      body: JSON.stringify({
        username: "rec_one",
        password: "ReceptionPass123!",
      }),
    });
    expect(loginRes.status).toBe(200);
    const cookie = extractCookiePair(loginRes.headers.getSetCookie());

    const initial = db
      .prepare("SELECT id, last_activity_at, idle_expires_at FROM sessions")
      .get() as { id: number; last_activity_at: string; idle_expires_at: string };

    // Advance 20 minutes -> calling non-/me route extends idle_expires_at
    nowMs += 20 * 60 * 1000;
    const probeRes1 = await fetch(`${srv.baseUrl}/api/probe`, {
      headers: { cookie },
    });
    expect(probeRes1.status).toBe(200);

    const extended = db
      .prepare("SELECT last_activity_at, idle_expires_at FROM sessions WHERE id = ?")
      .get(initial.id) as { last_activity_at: string; idle_expires_at: string };
    expect(extended.last_activity_at).not.toBe(initial.last_activity_at);
    expect(extended.idle_expires_at).not.toBe(initial.idle_expires_at);

    // Advance 25 minutes (45 min total from login; would be expired without slide) -> still valid!
    nowMs += 25 * 60 * 1000;
    const probeRes2 = await fetch(`${srv.baseUrl}/api/auth/me`, {
      headers: { cookie },
    });
    expect(probeRes2.status).toBe(200);

    // Deactivate user mid-session -> next request returns 401, revokes session, and clears cookie
    db.prepare("UPDATE users SET active = 0 WHERE id = ?").run(
      seeded.receptionistId,
    );
    const afterDeactivate = await fetch(`${srv.baseUrl}/api/auth/me`, {
      headers: { cookie },
    });
    expect(afterDeactivate.status).toBe(401);
    expect(afterDeactivate.headers.getSetCookie()[0]).toContain(
      "avicenna_session=;",
    );
    const revokedRow = db
      .prepare("SELECT revoked_reason FROM sessions WHERE id = ?")
      .get(initial.id) as { revoked_reason: string | null };
    expect(revokedRow.revoked_reason).toBe("user_deactivated");
  });
});

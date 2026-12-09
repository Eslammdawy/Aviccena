import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type Database from "better-sqlite3";
import type { Express, Router } from "express";
import { afterEach, describe, expect, it } from "vitest";
import { createApp, disposeApp, type CreateAppOptions } from "../app.js";
import type { PasswordService } from "../auth/password.js";
import { openDatabase } from "../db/connection.js";
import { resolveDefaultMigrationsDir, runMigrations } from "../db/migrator.js";
import { formatCairoIsoTimestamp } from "../utils/time.js";
import {
  getAuthorizedRecord,
  requireBranchAccess,
  requireManagerOnly,
  requireRecordBranchAccess,
  requireRole,
} from "./auth.js";
import {
  collectRegisteredRoutes,
  findBranchScopedManagerRoutes,
  findMultiBranchManagerRoutes,
  findUnprotectedBranchRoutes,
  MANAGER_ONLY_OPTION_ROUTES,
  MULTI_BRANCH_MANAGER_API_ROUTES,
} from "./routeAudit.js";

const ALLOWED_ORIGIN = "http://localhost:5173";

interface RunningServer {
  baseUrl: string;
  close: () => Promise<void>;
}

interface SeededAuthorizationData {
  branch1Id: number;
  branch2Id: number;
  branch3Id: number;
  managerNullDefaultId: number;
  managerWithDefaultId: number;
  mustChangeRecId: number;
  recOneId: number;
  recMultiId: number;
  doctorB1Id: number;
  doctorB2Id: number;
  doctorB3Id: number;
  reservationB1Id: number;
  reservationB1Ref: string;
  reservationB2Id: number;
  reservationB2Ref: string;
  reservationB3Id: number;
  reservationB3Ref: string;
}

interface DoctorRow {
  id: number;
  branch_id: number;
  name: string;
  specialty: string;
}

interface ReservationRow {
  id: number;
  reference: string;
  branch_id: number;
  doctor_id: number;
  status: string;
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
): Promise<{ cookie: string; body: { user: { id: number; branches: unknown[]; defaultBranchId: number | null } } }> {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: ALLOWED_ORIGIN,
    },
    body: JSON.stringify({ username, password }),
  });
  expect(res.status).toBe(200);
  const cookie = extractCookiePair(res.headers.getSetCookie());
  const body = (await res.json()) as {
    user: { id: number; branches: unknown[]; defaultBranchId: number | null };
  };
  return { cookie, body };
}

function mountProtectedTestRoutes(router: Router, deps: { db: Database.Database }): void {
  router.get(
    "/test/manager-branch-check",
    requireRole("manager"),
    requireBranchAccess({ source: "query", field: "branchId" }),
    (req, res) => {
      res.status(200).json({ branchId: req.auth?.branchId });
    },
  );

  router.get(
    "/test/branches/:branchId/ping",
    requireBranchAccess({ source: "params", field: "branchId" }),
    (req, res) => {
      res.status(200).json({ branchId: req.auth?.branchId });
    },
  );

  router.get(
    "/test/branch-query/ping",
    requireBranchAccess({ source: "query", field: "branchId" }),
    (req, res) => {
      res.status(200).json({ branchId: req.auth?.branchId });
    },
  );

  router.post(
    "/test/branch-body/ping",
    requireBranchAccess({ source: "body", field: "branchId" }),
    (req, res) => {
      res.status(200).json({ branchId: req.auth?.branchId });
    },
  );

  router.get(
    "/test/doctors/:id",
    requireRecordBranchAccess<DoctorRow>({
      db: deps.db,
      table: "doctors",
      columnsSql: "id, branch_id, name, specialty",
      paramName: "id",
      keyColumn: "id",
    }),
    (req, res) => {
      const doctor = getAuthorizedRecord<DoctorRow>(res);
      res.status(200).json({
        doctor,
        verifiedBranchId: req.auth?.branchId,
      });
    },
  );

  router.get(
    "/test/reservations/by-id/:id",
    requireRecordBranchAccess<ReservationRow>({
      db: deps.db,
      table: "reservations",
      columnsSql: "id, reference, branch_id, doctor_id, status",
      paramName: "id",
      keyColumn: "id",
    }),
    (req, res) => {
      const reservation = getAuthorizedRecord<ReservationRow>(res);
      res.status(200).json({
        reservation,
        verifiedBranchId: req.auth?.branchId,
      });
    },
  );

  router.get(
    "/test/reservations/by-ref/:reference",
    requireRecordBranchAccess<ReservationRow>({
      db: deps.db,
      table: "reservations",
      columnsSql: "id, reference, branch_id, doctor_id, status",
      paramName: "reference",
      keyColumn: "reference",
    }),
    (req, res) => {
      const reservation = getAuthorizedRecord<ReservationRow>(res);
      res.status(200).json({
        reservation,
        verifiedBranchId: req.auth?.branchId,
      });
    },
  );

  router.patch(
    "/test/reservations/:id",
    requireRecordBranchAccess<ReservationRow>({
      db: deps.db,
      table: "reservations",
      columnsSql: "id, reference, branch_id, doctor_id, status",
      paramName: "id",
      keyColumn: "id",
      checkBodyBranch: true,
    }),
    (req, res) => {
      const reservation = getAuthorizedRecord<ReservationRow>(res);
      res.status(200).json({
        updated: true,
        reservationId: reservation.id,
        verifiedBranchId: req.auth?.branchId,
      });
    },
  );
}

describe("Step 2.3 authorization, must_change_password, role, branch, and cross-branch isolation", () => {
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
    seeded: SeededAuthorizationData;
  } {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "avicenna-authz-"));
    tempDirs.push(dir);
    const db = openDatabase(path.join(dir, "authz.sqlite"));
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

    const managerNullDefaultId = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, active, must_change_password, created_at, updated_at)
           VALUES ('mgr_null', 'Manager Null Default', 'fast:ManagerPass123!', 'manager', NULL, 1, 0, ?, ?)`,
        )
        .run(ts, ts).lastInsertRowid,
    );

    const managerWithDefaultId = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, active, must_change_password, created_at, updated_at)
           VALUES ('mgr_br2', 'Manager Default BR2', 'fast:ManagerPass123!', 'manager', ?, 1, 0, ?, ?)`,
        )
        .run(branch2Id, ts, ts).lastInsertRowid,
    );

    const mustChangeRecId = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, active, must_change_password, created_at, updated_at)
           VALUES ('rec_temp', 'Temp Receptionist', 'fast:TempPass1234!', 'receptionist', ?, 1, 1, ?, ?)`,
        )
        .run(branch1Id, ts, ts).lastInsertRowid,
    );

    const recOneId = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, active, must_change_password, created_at, updated_at)
           VALUES ('rec_one', 'Reception One Branch', 'fast:ReceptionPass123!', 'receptionist', ?, 1, 0, ?, ?)`,
        )
        .run(branch1Id, ts, ts).lastInsertRowid,
    );

    const recMultiId = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, active, must_change_password, created_at, updated_at)
           VALUES ('rec_multi', 'Reception Two Branches', 'fast:ReceptionPass123!', 'receptionist', ?, 1, 0, ?, ?)`,
        )
        .run(branch1Id, ts, ts).lastInsertRowid,
    );

    db.prepare(
      "INSERT INTO user_branches (user_id, branch_id, created_at) VALUES (?, ?, ?)",
    ).run(recMultiId, branch2Id, ts);

    const doctorB1Id = Number(
      db
        .prepare(
          "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, 'Dr. Branch One', 'Cardiology', 1, ?, ?)",
        )
        .run(branch1Id, ts, ts).lastInsertRowid,
    );
    const doctorB2Id = Number(
      db
        .prepare(
          "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, 'Dr. Branch Two', 'Dermatology', 1, ?, ?)",
        )
        .run(branch2Id, ts, ts).lastInsertRowid,
    );
    const doctorB3Id = Number(
      db
        .prepare(
          "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, 'Dr. Branch Three', 'Pediatrics', 1, ?, ?)",
        )
        .run(branch3Id, ts, ts).lastInsertRowid,
    );

    const reservationB1Ref = "BR1-RES-2026-0001";
    const reservationB1Id = Number(
      db
        .prepare(
          `INSERT INTO reservations (reference, branch_id, doctor_id, patient_name, phone, date, time, room, status, created_by, created_at, updated_at)
           VALUES (?, ?, ?, 'Patient One', '01000000001', '2026-12-03', '10:00', 'R1', 'booked', ?, ?, ?)`,
        )
        .run(reservationB1Ref, branch1Id, doctorB1Id, recOneId, ts, ts).lastInsertRowid,
    );

    const reservationB2Ref = "BR2-RES-2026-0001";
    const reservationB2Id = Number(
      db
        .prepare(
          `INSERT INTO reservations (reference, branch_id, doctor_id, patient_name, phone, date, time, room, status, created_by, created_at, updated_at)
           VALUES (?, ?, ?, 'Patient Two', '01000000002', '2026-12-03', '11:00', 'R2', 'booked', ?, ?, ?)`,
        )
        .run(reservationB2Ref, branch2Id, doctorB2Id, managerNullDefaultId, ts, ts).lastInsertRowid,
    );

    const reservationB3Ref = "BR3-RES-2026-0001";
    const reservationB3Id = Number(
      db
        .prepare(
          `INSERT INTO reservations (reference, branch_id, doctor_id, patient_name, phone, date, time, room, status, created_by, created_at, updated_at)
           VALUES (?, ?, ?, 'Patient Three', '01000000003', '2026-12-03', '12:00', 'R3', 'booked', ?, ?, ?)`,
        )
        .run(reservationB3Ref, branch3Id, doctorB3Id, managerNullDefaultId, ts, ts).lastInsertRowid,
    );

    return {
      db,
      seeded: {
        branch1Id,
        branch2Id,
        branch3Id,
        managerNullDefaultId,
        managerWithDefaultId,
        mustChangeRecId,
        recOneId,
        recMultiId,
        doctorB1Id,
        doctorB2Id,
        doctorB3Id,
        reservationB1Id,
        reservationB1Ref,
        reservationB2Id,
        reservationB2Ref,
        reservationB3Id,
        reservationB3Ref,
      },
    };
  }

  async function bootApp(
    db: Database.Database,
    extraOptions: Partial<CreateAppOptions> = {},
  ): Promise<{ app: Express; srv: RunningServer }> {
    const app = createApp(db, {
      enableRequestLogging: false,
      passwordService: createFastPasswordService(),
      allowedOrigins: [ALLOWED_ORIGIN],
      sessionPruneIntervalMs: 0,
      ...extraOptions,
    });
    apps.push(app);
    const srv = await startTestServer(app);
    servers.push(srv);
    return { app, srv };
  }

  it("enforces default-deny /api protection except health, login, and idempotent logout", async () => {
    const nowMs = Date.parse("2026-12-01T08:00:00Z");
    const { db } = setupTestDb(nowMs);
    const { srv } = await bootApp(db, {
      now: () => new Date(nowMs),
      extraApiRoutes: mountProtectedTestRoutes,
    });

    // Public allow-list works (including query string / trailing slash)
    const healthRes = await fetch(`${srv.baseUrl}/api/health/?check=1`);
    expect(healthRes.status).toBe(200);

    // Every non-public /api route (known, unknown, wrong method) returns 401 before 404/405
    for (const [method, url] of [
      ["GET", `${srv.baseUrl}/api/branches`],
      ["GET", `${srv.baseUrl}/api/auth/me`],
      ["POST", `${srv.baseUrl}/api/auth/change-password`],
      ["POST", `${srv.baseUrl}/api/health`],
      ["GET", `${srv.baseUrl}/api/auth/login`],
      ["GET", `${srv.baseUrl}/api/unknown-route?patient=Secret`],
      ["OPTIONS", `${srv.baseUrl}/api/unknown-route`],
      ["GET", `${srv.baseUrl}/api/test/doctors/1`],
    ] as const) {
      const res = await fetch(url, {
        method,
        headers: method === "POST" ? { origin: ALLOWED_ORIGIN } : undefined,
      });
      expect(res.status).toBe(401);
      expect(res.headers.get("cache-control")).toBe("no-store");
      await expect(res.json()).resolves.toEqual({
        error: {
          code: "UNAUTHENTICATED",
          message: "Authentication required",
        },
      });
    }

    // Authenticated request to unknown /api path returns 404 without query string
    const { cookie } = await loginAs(srv.baseUrl, "rec_one", "ReceptionPass123!");
    const auth404Res = await fetch(`${srv.baseUrl}/api/unknown-route?patient=HiddenQuery`, {
      headers: { cookie },
    });
    expect(auth404Res.status).toBe(404);
    await expect(auth404Res.json()).resolves.toEqual({
      error: {
        code: "NOT_FOUND",
        message: "Route not found: GET /api/unknown-route",
      },
    });

    // Unauthenticated logout stays idempotent (200, clears cookie, zero audit rows)
    const auditBefore = (
      db.prepare("SELECT COUNT(*) AS count FROM audit_log").get() as { count: number }
    ).count;
    const silentLogout = await fetch(`${srv.baseUrl}/api/auth/logout`, {
      method: "POST",
      headers: { origin: ALLOWED_ORIGIN, cookie: "avicenna_session=expired-or-bogus" },
    });
    expect(silentLogout.status).toBe(200);
    await expect(silentLogout.json()).resolves.toEqual({ ok: true });
    expect(silentLogout.headers.getSetCookie()[0]).toContain("avicenna_session=;");
    const auditAfter = (
      db.prepare("SELECT COUNT(*) AS count FROM audit_log").get() as { count: number }
    ).count;
    expect(auditAfter).toBe(auditBefore);
  });

  it("enforces must_change_password=1 globally except /me, /change-password, and /logout", async () => {
    const nowMs = Date.parse("2026-12-01T08:00:00Z");
    const { db, seeded } = setupTestDb(nowMs);
    const { srv } = await bootApp(db, {
      now: () => new Date(nowMs),
      extraApiRoutes: mountProtectedTestRoutes,
    });

    const { cookie } = await loginAs(srv.baseUrl, "rec_temp", "TempPass1234!");

    // /api/auth/me is allowed while must_change_password=1
    const meRes = await fetch(`${srv.baseUrl}/api/auth/me`, {
      headers: { cookie },
    });
    expect(meRes.status).toBe(200);

    // Non-allowlisted routes (branches, branch routes, unknown /api/*, unsupported methods) return generic 403 PASSWORD_CHANGE_REQUIRED
    for (const [method, url] of [
      ["GET", `${srv.baseUrl}/api/branches`],
      ["POST", `${srv.baseUrl}/api/branches`],
      ["GET", `${srv.baseUrl}/api/test/branches/${seeded.branch1Id}/ping`],
      ["GET", `${srv.baseUrl}/api/test/doctors/${seeded.doctorB1Id}`],
      ["GET", `${srv.baseUrl}/api/does-not-exist`],
    ] as const) {
      const res = await fetch(url, {
        method,
        headers: {
          cookie,
          ...(method === "POST" ? { origin: ALLOWED_ORIGIN } : {}),
        },
      });
      expect(res.status).toBe(403);
      expect(res.headers.get("cache-control")).toBe("no-store");
      const body = (await res.json()) as { error: { code: string; message: string } };
      expect(body).toEqual({
        error: {
          code: "PASSWORD_CHANGE_REQUIRED",
          message: "Password change required",
        },
      });
      expect(body.error.message).not.toContain("/api");
      expect(body.error.message).not.toContain("change-password");
    }

    // /api/auth/logout is allowed while must_change_password=1 and revokes session
    const logoutRes = await fetch(`${srv.baseUrl}/api/auth/logout`, {
      method: "POST",
      headers: { origin: ALLOWED_ORIGIN, cookie },
    });
    expect(logoutRes.status).toBe(200);
    await expect(logoutRes.json()).resolves.toEqual({ ok: true });

    // Re-login, change password -> immediately unblocked
    const { cookie: cookie2 } = await loginAs(srv.baseUrl, "rec_temp", "TempPass1234!");
    const changeRes = await fetch(`${srv.baseUrl}/api/auth/change-password`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ALLOWED_ORIGIN,
        cookie: cookie2,
      },
      body: JSON.stringify({
        currentPassword: "TempPass1234!",
        newPassword: "StrongNewPassword123!",
      }),
    });
    expect(changeRes.status).toBe(200);
    const rotatedCookie = extractCookiePair(changeRes.headers.getSetCookie());

    const branchesRes = await fetch(`${srv.baseUrl}/api/branches`, {
      headers: { cookie: rotatedCookie },
    });
    expect(branchesRes.status).toBe(200);
  });

  it("GET /api/branches returns DB-fresh accessible branches ordered by id ASC, matches login & /me, and rejects query params", async () => {
    const nowMs = Date.parse("2026-12-01T08:00:00Z");
    const { db, seeded } = setupTestDb(nowMs);
    const { srv } = await bootApp(db, { now: () => new Date(nowMs) });

    // 1. Receptionist with 1 branch
    const recOneLogin = await loginAs(srv.baseUrl, "rec_one", "ReceptionPass123!");
    const recOneMe = await fetch(`${srv.baseUrl}/api/auth/me`, {
      headers: { cookie: recOneLogin.cookie },
    });
    const recOneMeBody = (await recOneMe.json()) as { user: { branches: unknown[]; defaultBranchId: number | null } };

    const recOneBranchesRes = await fetch(`${srv.baseUrl}/api/branches`, {
      headers: { cookie: recOneLogin.cookie },
    });
    expect(recOneBranchesRes.status).toBe(200);
    expect(recOneBranchesRes.headers.get("cache-control")).toBe("no-store");
    const recOneBranchesBody = (await recOneBranchesRes.json()) as {
      branches: Array<Record<string, unknown>>;
      defaultBranchId: number | null;
    };
    expect(recOneBranchesBody).toEqual({
      branches: [{ id: seeded.branch1Id, code: "BR1", name: "Downtown" }],
      defaultBranchId: seeded.branch1Id,
    });
    expect(Object.keys(recOneBranchesBody.branches[0] ?? {}).sort()).toEqual([
      "code",
      "id",
      "name",
    ]);
    expect(recOneBranchesBody.branches).toEqual(recOneLogin.body.user.branches);
    expect(recOneBranchesBody.branches).toEqual(recOneMeBody.user.branches);

    // 2. Receptionist with multiple branches (never sees branch 3)
    const recMultiLogin = await loginAs(srv.baseUrl, "rec_multi", "ReceptionPass123!");
    const recMultiBranchesRes = await fetch(`${srv.baseUrl}/api/branches`, {
      headers: { cookie: recMultiLogin.cookie },
    });
    expect(recMultiBranchesRes.status).toBe(200);
    await expect(recMultiBranchesRes.json()).resolves.toEqual({
      branches: [
        { id: seeded.branch1Id, code: "BR1", name: "Downtown" },
        { id: seeded.branch2Id, code: "BR2", name: "Westbay" },
      ],
      defaultBranchId: seeded.branch1Id,
    });

    // 3. Manager with NULL default branch
    const mgrNullLogin = await loginAs(srv.baseUrl, "mgr_null", "ManagerPass123!");
    const mgrNullRes = await fetch(`${srv.baseUrl}/api/branches`, {
      headers: { cookie: mgrNullLogin.cookie },
    });
    expect(mgrNullRes.status).toBe(200);
    await expect(mgrNullRes.json()).resolves.toEqual({
      branches: [
        { id: seeded.branch1Id, code: "BR1", name: "Downtown" },
        { id: seeded.branch2Id, code: "BR2", name: "Westbay" },
        { id: seeded.branch3Id, code: "BR3", name: "Southside" },
      ],
      defaultBranchId: null,
    });

    // 4. Manager with explicit default branch
    const mgrBr2Login = await loginAs(srv.baseUrl, "mgr_br2", "ManagerPass123!");
    const mgrBr2Res = await fetch(`${srv.baseUrl}/api/branches`, {
      headers: { cookie: mgrBr2Login.cookie },
    });
    expect(mgrBr2Res.status).toBe(200);
    await expect(mgrBr2Res.json()).resolves.toEqual({
      branches: [
        { id: seeded.branch1Id, code: "BR1", name: "Downtown" },
        { id: seeded.branch2Id, code: "BR2", name: "Westbay" },
        { id: seeded.branch3Id, code: "BR3", name: "Southside" },
      ],
      defaultBranchId: seeded.branch2Id,
    });

    // 5. Rejects unknown query parameters with 400
    const queryRes = await fetch(`${srv.baseUrl}/api/branches?branchId=${seeded.branch1Id}`, {
      headers: { cookie: recOneLogin.cookie },
    });
    expect(queryRes.status).toBe(400);
    const queryErr = (await queryRes.json()) as { error: { code: string } };
    expect(queryErr.error.code).toBe("VALIDATION_ERROR");

    // 6. Live membership change in DB is reflected immediately on the next request
    const ts = formatCairoIsoTimestamp(new Date(nowMs + 1000));
    db.prepare(
      "INSERT INTO user_branches (user_id, branch_id, created_at) VALUES (?, ?, ?)",
    ).run(seeded.recOneId, seeded.branch3Id, ts);

    const refreshedRes = await fetch(`${srv.baseUrl}/api/branches`, {
      headers: { cookie: recOneLogin.cookie },
    });
    expect(refreshedRes.status).toBe(200);
    await expect(refreshedRes.json()).resolves.toEqual({
      branches: [
        { id: seeded.branch1Id, code: "BR1", name: "Downtown" },
        { id: seeded.branch3Id, code: "BR3", name: "Southside" },
      ],
      defaultBranchId: seeded.branch1Id,
    });
  });

  it("enforces role checks, strict check precedence, and live role demotion", async () => {
    const nowMs = Date.parse("2026-12-01T08:00:00Z");
    const { db, seeded } = setupTestDb(nowMs);
    const { srv } = await bootApp(db, {
      now: () => new Date(nowMs),
      extraApiRoutes: mountProtectedTestRoutes,
    });

    const recLogin = await loginAs(srv.baseUrl, "rec_one", "ReceptionPass123!");
    const mgrLogin = await loginAs(srv.baseUrl, "mgr_null", "ManagerPass123!");
    const tempLogin = await loginAs(srv.baseUrl, "rec_temp", "TempPass1234!");

    // Check order: 401 before 403 PASSWORD_CHANGE_REQUIRED before role 403 FORBIDDEN
    const unauthRoleRes = await fetch(
      `${srv.baseUrl}/api/test/manager-branch-check?branchId=invalid`,
    );
    expect(unauthRoleRes.status).toBe(401);

    const tempRoleRes = await fetch(
      `${srv.baseUrl}/api/test/manager-branch-check?branchId=invalid`,
      { headers: { cookie: tempLogin.cookie } },
    );
    expect(tempRoleRes.status).toBe(403);
    await expect(tempRoleRes.json()).resolves.toMatchObject({
      error: { code: "PASSWORD_CHANGE_REQUIRED" },
    });

    // Role 403 FORBIDDEN runs before branch validation/lookup
    const recRoleRes = await fetch(
      `${srv.baseUrl}/api/test/manager-branch-check?branchId=invalid`,
      { headers: { cookie: recLogin.cookie } },
    );
    expect(recRoleRes.status).toBe(403);
    await expect(recRoleRes.json()).resolves.toEqual({
      error: {
        code: "FORBIDDEN",
        message: "Access denied",
      },
    });

    // Manager allowed -> branch validation & access succeeds
    const mgrRoleRes = await fetch(
      `${srv.baseUrl}/api/test/manager-branch-check?branchId=${seeded.branch2Id}`,
      { headers: { cookie: mgrLogin.cookie } },
    );
    expect(mgrRoleRes.status).toBe(200);
    await expect(mgrRoleRes.json()).resolves.toEqual({ branchId: seeded.branch2Id });

    // Demote manager to receptionist mid-session -> immediately denied on next request
    const updateTs = formatCairoIsoTimestamp(new Date(nowMs + 5000));
    db.prepare(
      "UPDATE users SET role = 'receptionist', branch_id = ?, updated_at = ? WHERE id = ?",
    ).run(seeded.branch1Id, updateTs, seeded.managerNullDefaultId);

    const demotedRes = await fetch(
      `${srv.baseUrl}/api/test/manager-branch-check?branchId=${seeded.branch1Id}`,
      { headers: { cookie: mgrLogin.cookie } },
    );
    expect(demotedRes.status).toBe(403);
    await expect(demotedRes.json()).resolves.toEqual({
      error: {
        code: "FORBIDDEN",
        message: "Access denied",
      },
    });
  });

  it("enforces requireBranchAccess across params, query, and body with strict Zod validation and no cross-source fallback", async () => {
    const nowMs = Date.parse("2026-12-01T08:00:00Z");
    const { db, seeded } = setupTestDb(nowMs);
    const { srv } = await bootApp(db, {
      now: () => new Date(nowMs),
      extraApiRoutes: mountProtectedTestRoutes,
    });

    const recOne = await loginAs(srv.baseUrl, "rec_one", "ReceptionPass123!");
    const mgr = await loginAs(srv.baseUrl, "mgr_null", "ManagerPass123!");

    // Valid params, query, body; conflicting X-Branch-Id / query / body values are ignored
    const paramOk = await fetch(
      `${srv.baseUrl}/api/test/branches/${seeded.branch1Id}/ping?branchId=${seeded.branch2Id}`,
      {
        headers: {
          cookie: recOne.cookie,
          "x-branch-id": String(seeded.branch2Id),
        },
      },
    );
    expect(paramOk.status).toBe(200);
    await expect(paramOk.json()).resolves.toEqual({ branchId: seeded.branch1Id });

    const queryOk = await fetch(
      `${srv.baseUrl}/api/test/branch-query/ping?branchId=${seeded.branch1Id}`,
      {
        headers: {
          cookie: recOne.cookie,
          "x-branch-id": String(seeded.branch2Id),
        },
      },
    );
    expect(queryOk.status).toBe(200);
    await expect(queryOk.json()).resolves.toEqual({ branchId: seeded.branch1Id });

    const bodyOk = await fetch(
      `${srv.baseUrl}/api/test/branch-body/ping?branchId=${seeded.branch2Id}`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ALLOWED_ORIGIN,
          cookie: recOne.cookie,
          "x-branch-id": String(seeded.branch2Id),
        },
        body: JSON.stringify({ branchId: seeded.branch1Id }),
      },
    );
    expect(bodyOk.status).toBe(200);
    await expect(bodyOk.json()).resolves.toEqual({ branchId: seeded.branch1Id });

    // Missing branch in configured source returns 400 (no fallback to defaultBranchId or X-Branch-Id)
    const missingQuery = await fetch(`${srv.baseUrl}/api/test/branch-query/ping`, {
      headers: { cookie: recOne.cookie, "x-branch-id": String(seeded.branch1Id) },
    });
    expect(missingQuery.status).toBe(400);

    const missingBody = await fetch(
      `${srv.baseUrl}/api/test/branch-body/ping?branchId=${seeded.branch1Id}`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ALLOWED_ORIGIN,
          cookie: recOne.cookie,
          "x-branch-id": String(seeded.branch1Id),
        },
        body: JSON.stringify({}),
      },
    );
    expect(missingBody.status).toBe(400);

    // Malformed param/query values -> 400 VALIDATION_ERROR
    for (const raw of ["0", "-1", "01", "1.5", "1e2", "0x1", "abc", "%201%20"]) {
      const pRes = await fetch(`${srv.baseUrl}/api/test/branches/${raw}/ping`, {
        headers: { cookie: recOne.cookie },
      });
      expect(pRes.status).toBe(400);

      const qRes = await fetch(`${srv.baseUrl}/api/test/branch-query/ping?branchId=${raw}`, {
        headers: { cookie: recOne.cookie },
      });
      expect(qRes.status).toBe(400);
    }

    // Duplicate query param -> 400 VALIDATION_ERROR
    const dupQueryRes = await fetch(
      `${srv.baseUrl}/api/test/branch-query/ping?branchId=${seeded.branch1Id}&branchId=${seeded.branch1Id}`,
      { headers: { cookie: recOne.cookie } },
    );
    expect(dupQueryRes.status).toBe(400);

    // Malformed body values -> 400 VALIDATION_ERROR
    for (const badBranch of ["1", 0, -1, 1.5, null, true, Number.MAX_SAFE_INTEGER + 1]) {
      const bRes = await fetch(`${srv.baseUrl}/api/test/branch-body/ping`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ALLOWED_ORIGIN,
          cookie: recOne.cookie,
        },
        body: JSON.stringify({ branchId: badBranch }),
      });
      expect(bRes.status).toBe(400);
    }

    // Receptionist: unauthorized existing branch vs nonexistent branch -> identical 403 FORBIDDEN
    const recUnauthorized = await fetch(
      `${srv.baseUrl}/api/test/branches/${seeded.branch2Id}/ping`,
      { headers: { cookie: recOne.cookie } },
    );
    const recNonexistent = await fetch(
      `${srv.baseUrl}/api/test/branches/999999/ping`,
      { headers: { cookie: recOne.cookie } },
    );
    expect(recUnauthorized.status).toBe(403);
    expect(recNonexistent.status).toBe(403);
    expect(await recUnauthorized.json()).toEqual(await recNonexistent.json());

    // Manager: existing branch -> 200; nonexistent branch -> 404 NOT_FOUND
    const mgrExisting = await fetch(
      `${srv.baseUrl}/api/test/branches/${seeded.branch3Id}/ping`,
      { headers: { cookie: mgr.cookie } },
    );
    expect(mgrExisting.status).toBe(200);

    const mgrNonexistent = await fetch(
      `${srv.baseUrl}/api/test/branches/999999/ping`,
      { headers: { cookie: mgr.cookie } },
    );
    expect(mgrNonexistent.status).toBe(404);
    await expect(mgrNonexistent.json()).resolves.toEqual({
      error: {
        code: "NOT_FOUND",
        message: "Branch not found",
      },
    });

    // Membership added and removed between requests
    const ts = formatCairoIsoTimestamp(new Date(nowMs + 1000));
    db.prepare(
      "INSERT INTO user_branches (user_id, branch_id, created_at) VALUES (?, ?, ?)",
    ).run(seeded.recOneId, seeded.branch2Id, ts);

    const afterAdd = await fetch(
      `${srv.baseUrl}/api/test/branches/${seeded.branch2Id}/ping`,
      { headers: { cookie: recOne.cookie } },
    );
    expect(afterAdd.status).toBe(200);

    db.prepare(
      "DELETE FROM user_branches WHERE user_id = ? AND branch_id = ?",
    ).run(seeded.recOneId, seeded.branch2Id);

    const afterRemove = await fetch(
      `${srv.baseUrl}/api/test/branches/${seeded.branch2Id}/ping`,
      { headers: { cookie: recOne.cookie } },
    );
    expect(afterRemove.status).toBe(403);
  });

  it("enforces cross-branch isolation by id and reference with 404 anti-enumeration and body mismatch rejection", async () => {
    const nowMs = Date.parse("2026-12-01T08:00:00Z");
    const { db, seeded } = setupTestDb(nowMs);
    const { srv } = await bootApp(db, {
      now: () => new Date(nowMs),
      extraApiRoutes: mountProtectedTestRoutes,
    });

    const recOne = await loginAs(srv.baseUrl, "rec_one", "ReceptionPass123!");
    const recMulti = await loginAs(srv.baseUrl, "rec_multi", "ReceptionPass123!");
    const mgr = await loginAs(srv.baseUrl, "mgr_null", "ManagerPass123!");

    // Single-branch receptionist: own branch 200; other branch 404 identical to nonexistent 404
    const ownDoc = await fetch(`${srv.baseUrl}/api/test/doctors/${seeded.doctorB1Id}`, {
      headers: { cookie: recOne.cookie },
    });
    expect(ownDoc.status).toBe(200);
    await expect(ownDoc.json()).resolves.toMatchObject({
      doctor: { id: seeded.doctorB1Id, branch_id: seeded.branch1Id },
      verifiedBranchId: seeded.branch1Id,
    });

    const otherDoc = await fetch(`${srv.baseUrl}/api/test/doctors/${seeded.doctorB2Id}`, {
      headers: { cookie: recOne.cookie },
    });
    const missingDoc = await fetch(`${srv.baseUrl}/api/test/doctors/999999`, {
      headers: { cookie: recOne.cookie },
    });
    expect(otherDoc.status).toBe(404);
    expect(missingDoc.status).toBe(404);
    expect(await otherDoc.json()).toEqual(await missingDoc.json());

    // By reservation id and reference
    const ownResByRef = await fetch(
      `${srv.baseUrl}/api/test/reservations/by-ref/${seeded.reservationB1Ref}`,
      { headers: { cookie: recOne.cookie } },
    );
    expect(ownResByRef.status).toBe(200);

    const otherResById = await fetch(
      `${srv.baseUrl}/api/test/reservations/by-id/${seeded.reservationB2Id}`,
      { headers: { cookie: recOne.cookie } },
    );
    const missingResById = await fetch(
      `${srv.baseUrl}/api/test/reservations/by-id/999999`,
      { headers: { cookie: recOne.cookie } },
    );
    expect(otherResById.status).toBe(404);
    expect(missingResById.status).toBe(404);
    expect(await otherResById.json()).toEqual(await missingResById.json());

    const otherResByRef = await fetch(
      `${srv.baseUrl}/api/test/reservations/by-ref/${seeded.reservationB3Ref}`,
      { headers: { cookie: recOne.cookie } },
    );
    const missingResByRef = await fetch(
      `${srv.baseUrl}/api/test/reservations/by-ref/BR9-RES-9999-9999`,
      { headers: { cookie: recOne.cookie } },
    );
    expect(otherResByRef.status).toBe(404);
    expect(missingResByRef.status).toBe(404);
    expect(await otherResByRef.json()).toEqual(await missingResByRef.json());

    // Multi-branch receptionist reaches both branch 1 and branch 2, blocked from branch 3
    expect(
      (
        await fetch(`${srv.baseUrl}/api/test/reservations/by-id/${seeded.reservationB1Id}`, {
          headers: { cookie: recMulti.cookie },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await fetch(`${srv.baseUrl}/api/test/reservations/by-id/${seeded.reservationB2Id}`, {
          headers: { cookie: recMulti.cookie },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await fetch(`${srv.baseUrl}/api/test/reservations/by-id/${seeded.reservationB3Id}`, {
          headers: { cookie: recMulti.cookie },
        })
      ).status,
    ).toBe(404);

    // Manager reaches all 3 branches
    for (const id of [seeded.reservationB1Id, seeded.reservationB2Id, seeded.reservationB3Id]) {
      const res = await fetch(`${srv.baseUrl}/api/test/reservations/by-id/${id}`, {
        headers: { cookie: mgr.cookie },
      });
      expect(res.status).toBe(200);
    }

    // PATCH body branchId mismatch returns 400; matching branchId returns 200
    const mismatchPatch = await fetch(
      `${srv.baseUrl}/api/test/reservations/${seeded.reservationB1Id}`,
      {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          origin: ALLOWED_ORIGIN,
          cookie: recMulti.cookie,
        },
        body: JSON.stringify({ branchId: seeded.branch2Id }),
      },
    );
    expect(mismatchPatch.status).toBe(400);

    const matchingPatch = await fetch(
      `${srv.baseUrl}/api/test/reservations/${seeded.reservationB1Id}`,
      {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          origin: ALLOWED_ORIGIN,
          cookie: recMulti.cookie,
        },
        body: JSON.stringify({ branchId: seeded.branch1Id }),
      },
    );
    expect(matchingPatch.status).toBe(200);

    // Cross-branch PATCH with own branchId in body still returns 404 (never leaks record existence via 400)
    const crossBranchPatch = await fetch(
      `${srv.baseUrl}/api/test/reservations/${seeded.reservationB3Id}`,
      {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          origin: ALLOWED_ORIGIN,
          cookie: recMulti.cookie,
        },
        body: JSON.stringify({ branchId: seeded.branch1Id }),
      },
    );
    expect(crossBranchPatch.status).toBe(404);

    // Remove non-default membership mid-session -> immediately returns 404 for branch 2 record
    db.prepare(
      "DELETE FROM user_branches WHERE user_id = ? AND branch_id = ?",
    ).run(seeded.recMultiId, seeded.branch2Id);

    const afterRevoke = await fetch(
      `${srv.baseUrl}/api/test/reservations/by-id/${seeded.reservationB2Id}`,
      { headers: { cookie: recMulti.cookie } },
    );
    expect(afterRevoke.status).toBe(404);

    // Production app built without extraApiRoutes returns 404 (auth) / 401 (unauth) for test routes
    const { srv: prodDefaultSrv } = await bootApp(db, { now: () => new Date(nowMs) });
    const prodLogin = await loginAs(prodDefaultSrv.baseUrl, "mgr_null", "ManagerPass123!");
    const prodAuthRes = await fetch(
      `${prodDefaultSrv.baseUrl}/api/test/doctors/${seeded.doctorB1Id}`,
      { headers: { cookie: prodLogin.cookie } },
    );
    expect(prodAuthRes.status).toBe(404);
    const prodUnauthRes = await fetch(
      `${prodDefaultSrv.baseUrl}/api/test/doctors/${seeded.doctorB1Id}`,
    );
    expect(prodUnauthRes.status).toBe(401);
  });

  it("audits registered /api routes and detects any route missing branch-access middleware", () => {
    const nowMs = Date.parse("2026-12-01T08:00:00Z");
    const { db } = setupTestDb(nowMs);

    const prodApp = createApp(db, {
      enableRequestLogging: false,
      passwordService: createFastPasswordService(),
      allowedOrigins: [ALLOWED_ORIGIN],
      sessionPruneIntervalMs: 0,
    });
    apps.push(prodApp);
    expect(findUnprotectedBranchRoutes(prodApp)).toEqual([]);

    const protectedTestApp = createApp(db, {
      enableRequestLogging: false,
      passwordService: createFastPasswordService(),
      allowedOrigins: [ALLOWED_ORIGIN],
      sessionPruneIntervalMs: 0,
      extraApiRoutes: mountProtectedTestRoutes,
    });
    apps.push(protectedTestApp);
    expect(findUnprotectedBranchRoutes(protectedTestApp)).toEqual([]);

    const unprotectedApp = createApp(db, {
      enableRequestLogging: false,
      passwordService: createFastPasswordService(),
      allowedOrigins: [ALLOWED_ORIGIN],
      sessionPruneIntervalMs: 0,
      extraApiRoutes: (router) => {
        router.get("/test/unguarded-branch-endpoint", (_req, res) => {
          res.status(200).json({ ok: true });
        });
      },
    });
    apps.push(unprotectedApp);
    expect(findUnprotectedBranchRoutes(unprotectedApp)).toEqual([
      { method: "GET", path: "/api/test/unguarded-branch-endpoint" },
    ]);

    // 1. Registered /api/reports/* route not on any list and without requireBranchAccess is flagged
    const unlistedReportsApp = createApp(db, {
      enableRequestLogging: false,
      passwordService: createFastPasswordService(),
      allowedOrigins: [ALLOWED_ORIGIN],
      sessionPruneIntervalMs: 0,
      extraApiRoutes: (router) => {
        router.get("/reports/unlisted", requireManagerOnly(), (_req, res) => {
          res.status(200).json({ ok: true });
        });
      },
    });
    apps.push(unlistedReportsApp);
    expect(findUnprotectedBranchRoutes(unlistedReportsApp)).toEqual([
      { method: "GET", path: "/api/reports/unlisted" },
    ]);

    // 2. Entry in multiBranchManagerRoutes matching no registered route is flagged
    expect(
      findUnprotectedBranchRoutes(prodApp, {
        multiBranchManagerRoutes: [
          ...MULTI_BRANCH_MANAGER_API_ROUTES,
          { method: "GET", path: "/api/reports/missing-from-app" },
        ],
      }),
    ).toEqual([{ method: "GET", path: "/api/reports/missing-from-app" }]);

    // 3. Multi-branch route listed without any role guard is flagged
    const noGuardMultiApp = createApp(db, {
      enableRequestLogging: false,
      passwordService: createFastPasswordService(),
      allowedOrigins: [ALLOWED_ORIGIN],
      sessionPruneIntervalMs: 0,
      extraApiRoutes: (router) => {
        router.get("/reports/no-guard", (_req, res) => {
          res.status(200).json({ ok: true });
        });
      },
    });
    apps.push(noGuardMultiApp);
    expect(
      findUnprotectedBranchRoutes(noGuardMultiApp, {
        multiBranchManagerRoutes: [
          ...MULTI_BRANCH_MANAGER_API_ROUTES,
          { method: "GET", path: "/api/reports/no-guard" },
        ],
      }),
    ).toEqual([{ method: "GET", path: "/api/reports/no-guard" }]);

    // 4. Multi-branch route using requireRole("manager") (FORBIDDEN) instead of requireManagerOnly() is flagged
    const wrongGuardMultiApp = createApp(db, {
      enableRequestLogging: false,
      passwordService: createFastPasswordService(),
      allowedOrigins: [ALLOWED_ORIGIN],
      sessionPruneIntervalMs: 0,
      extraApiRoutes: (router) => {
        router.get("/reports/wrong-guard", requireRole("manager"), (_req, res) => {
          res.status(200).json({ ok: true });
        });
      },
    });
    apps.push(wrongGuardMultiApp);
    expect(
      findUnprotectedBranchRoutes(wrongGuardMultiApp, {
        multiBranchManagerRoutes: [
          ...MULTI_BRANCH_MANAGER_API_ROUTES,
          { method: "GET", path: "/api/reports/wrong-guard" },
        ],
      }),
    ).toEqual([{ method: "GET", path: "/api/reports/wrong-guard" }]);

    // 5. Route reading branchId without requireBranchAccess and not on MULTI_BRANCH_MANAGER_API_ROUTES is flagged
    const branchReaderApp = createApp(db, {
      enableRequestLogging: false,
      passwordService: createFastPasswordService(),
      allowedOrigins: [ALLOWED_ORIGIN],
      sessionPruneIntervalMs: 0,
      extraApiRoutes: (router) => {
        router.get("/test/reads-branch-id", requireManagerOnly(), (req, res) => {
          res.status(200).json({ branchId: req.query.branchId ?? null });
        });
      },
    });
    apps.push(branchReaderApp);
    expect(findUnprotectedBranchRoutes(branchReaderApp)).toEqual([
      { method: "GET", path: "/api/test/reads-branch-id" },
    ]);
  });

  it("performs zero DB writes on denials and logs user id + error code safely without secrets", async () => {
    let nowMs = Date.parse("2026-12-01T08:00:00Z");
    const logs: string[] = [];
    const { db, seeded } = setupTestDb(nowMs);
    const { srv } = await bootApp(db, {
      enableRequestLogging: true,
      logRequest: (line) => logs.push(line),
      now: () => new Date(nowMs),
      extraApiRoutes: mountProtectedTestRoutes,
    });

    const recOne = await loginAs(srv.baseUrl, "rec_one", "ReceptionPass123!");
    const recTemp = await loginAs(srv.baseUrl, "rec_temp", "TempPass1234!");

    const recSessionBefore = db
      .prepare(
        "SELECT id, last_activity_at, idle_expires_at FROM sessions WHERE user_id = ? ORDER BY id DESC LIMIT 1",
      )
      .get(seeded.recOneId) as {
      id: number;
      last_activity_at: string;
      idle_expires_at: string;
    };
    const tempSessionBefore = db
      .prepare(
        "SELECT id, last_activity_at, idle_expires_at FROM sessions WHERE user_id = ? ORDER BY id DESC LIMIT 1",
      )
      .get(seeded.mustChangeRecId) as {
      id: number;
      last_activity_at: string;
      idle_expires_at: string;
    };

    // Advance past 60s activity-update throttle so any accidental slide would write to DB
    nowMs += 2 * 60 * 1000;
    const auditCountBefore = (
      db.prepare("SELECT COUNT(*) AS count FROM audit_log").get() as { count: number }
    ).count;
    logs.length = 0;

    // 1. 401 UNAUTHENTICATED
    const res401 = await fetch(
      `${srv.baseUrl}/api/branches?secretQuery=ShouldNeverAppear`,
    );
    expect(res401.status).toBe(401);

    // 2. 403 PASSWORD_CHANGE_REQUIRED
    const resPwd = await fetch(
      `${srv.baseUrl}/api/branches?patient=HiddenTemp`,
      { headers: { cookie: recTemp.cookie } },
    );
    expect(resPwd.status).toBe(403);

    // 3. 403 FORBIDDEN (role)
    const resRole = await fetch(
      `${srv.baseUrl}/api/test/manager-branch-check?branchId=${seeded.branch1Id}`,
      { headers: { cookie: recOne.cookie } },
    );
    expect(resRole.status).toBe(403);

    // 4. 403 FORBIDDEN (branch)
    const resBranch = await fetch(
      `${srv.baseUrl}/api/test/branches/${seeded.branch2Id}/ping?secret=123`,
      { headers: { cookie: recOne.cookie } },
    );
    expect(resBranch.status).toBe(403);

    // 5. 404 NOT_FOUND (cross-branch record)
    const resCrossRecord = await fetch(
      `${srv.baseUrl}/api/test/doctors/${seeded.doctorB2Id}?patient=SecretName`,
      { headers: { cookie: recOne.cookie } },
    );
    expect(resCrossRecord.status).toBe(404);

    // Zero audit rows added
    const auditCountAfter = (
      db.prepare("SELECT COUNT(*) AS count FROM audit_log").get() as { count: number }
    ).count;
    expect(auditCountAfter).toBe(auditCountBefore);

    // Zero session activity writes on denied requests
    const recSessionAfter = db
      .prepare("SELECT id, last_activity_at, idle_expires_at FROM sessions WHERE id = ?")
      .get(recSessionBefore.id) as {
      id: number;
      last_activity_at: string;
      idle_expires_at: string;
    };
    const tempSessionAfter = db
      .prepare("SELECT id, last_activity_at, idle_expires_at FROM sessions WHERE id = ?")
      .get(tempSessionBefore.id) as {
      id: number;
      last_activity_at: string;
      idle_expires_at: string;
    };
    expect(recSessionAfter).toEqual(recSessionBefore);
    expect(tempSessionAfter).toEqual(tempSessionBefore);

    // Verify log lines contain user id / anonymous and denial error code, without query/secrets/usernames
    expect(logs).toHaveLength(5);
    expect(logs[0]).toContain(" 401 ");
    expect(logs[0]).toContain(" user=anonymous code=UNAUTHENTICATED");
    expect(logs[1]).toContain(
      ` user=${seeded.mustChangeRecId} code=PASSWORD_CHANGE_REQUIRED`,
    );
    expect(logs[2]).toContain(` user=${seeded.recOneId} code=FORBIDDEN`);
    expect(logs[3]).toContain(` user=${seeded.recOneId} code=FORBIDDEN`);
    expect(logs[4]).toContain(` user=${seeded.recOneId} code=NOT_FOUND`);

    for (const line of logs) {
      expect(line).not.toContain("ShouldNeverAppear");
      expect(line).not.toContain("HiddenTemp");
      expect(line).not.toContain("SecretName");
      expect(line).not.toContain("secret=123");
      expect(line).not.toContain("rec_one");
      expect(line).not.toContain("rec_temp");
      expect(line).not.toContain("avicenna_session");
    }
  });

  it("enforces 403 MANAGER_ONLY on every branch-scoped and multi-branch manager-only route with no exceptions", async () => {
    let currentNowMs = Date.parse("2026-12-06T10:00:00Z");
    const { db, seeded } = setupTestDb(currentNowMs);
    const { app, srv } = await bootApp(db, {
      enableRequestLogging: false,
      now: () => new Date(currentNowMs),
    });
    const recOne = await loginAs(srv.baseUrl, "rec_one", "ReceptionPass123!");
    const recMulti = await loginAs(srv.baseUrl, "rec_multi", "ReceptionPass123!");
    const mgr = await loginAs(srv.baseUrl, "mgr_null", "ManagerPass123!");

    const nowIso = formatCairoIsoTimestamp(new Date(currentNowMs));
    const todayCairo = nowIso.slice(0, 10);

    // Seed a transaction and a payout in branch 1 so real HTTP requests target valid records
    const txId = Number(
      db
        .prepare(
          `INSERT INTO transactions (
             reference, idempotency_key, branch_id, reservation_id, doctor_id, business_date,
             amount, patient_source, clinic_rate_bp, platform_rate_bp, doctor_rate_bp,
             clinic_amount, platform_amount, doctor_amount, payment_method, created_by, created_at
           ) VALUES ('BR1-INV-2026-0001', '77777777-7777-4777-8777-777777777771', ?, NULL, ?, ?, 500, 'clinic', 2000, 0, 8000, 100, 0, 400, 'cash', ?, ?)`,
        )
        .run(seeded.branch1Id, seeded.doctorB1Id, todayCairo, seeded.recOneId, nowIso)
        .lastInsertRowid,
    );
    const payoutId = Number(
      db
        .prepare(
          `INSERT INTO doctor_payouts (
             reference, idempotency_key, branch_id, doctor_id, for_date,
             amount, method, created_by, created_at
           ) VALUES ('BR1-PAY-2026-0001', '77777777-7777-4777-8777-777777777772', ?, ?, ?, 100, 'cash', ?, ?)`,
        )
        .run(seeded.branch1Id, seeded.doctorB1Id, todayCairo, seeded.recOneId, nowIso)
        .lastInsertRowid,
    );

    const discovered = findBranchScopedManagerRoutes(app);
    expect(discovered.length).toBeGreaterThanOrEqual(3);

    const EXCEPTIONS: readonly string[] = [];

    expect(EXCEPTIONS).toEqual([]);

    const discoveredSignatures = discovered.map((r) => `${r.method} ${r.path}`);
    expect(discoveredSignatures).toContain("PATCH /api/doctors/:id");
    for (const exceptionSig of EXCEPTIONS) {
      expect(discoveredSignatures).toContain(exceptionSig);
    }

    const samplePayloadByRoute: Record<
      string,
      { urlPath: string; body?: Record<string, unknown> }
    > = {
      "PATCH /api/doctors/:id": {
        urlPath: `/api/doctors/${seeded.doctorB1Id}`,
        body: { branchId: seeded.branch1Id, specialty: "Internal Medicine" },
      },
      "POST /api/transactions/:id/void": {
        urlPath: `/api/transactions/${txId}/void`,
        body: { branchId: seeded.branch1Id, reason: "Structural check void" },
      },
      "POST /api/payouts/:id/reverse": {
        urlPath: `/api/payouts/${payoutId}/reverse`,
        body: { branchId: seeded.branch1Id, reason: "Structural check reverse" },
      },
      "GET /api/reports/revenue": {
        urlPath: `/api/reports/revenue?scope=all&fromDate=${todayCairo}&toDate=${todayCairo}`,
      },
      "GET /api/reports/payout-balances": {
        urlPath: `/api/reports/payout-balances?scope=all&fromDate=${todayCairo}&toDate=${todayCairo}`,
      },
      "GET /api/reports/bills.csv": {
        urlPath: `/api/reports/bills.csv?scope=all&fromDate=${todayCairo}&toDate=${todayCairo}`,
      },
      "GET /api/reports/payouts.csv": {
        urlPath: `/api/reports/payouts.csv?scope=all&fromDate=${todayCairo}&toDate=${todayCairo}`,
      },
    };

    for (const route of discovered) {
      const signature = `${route.method} ${route.path}`;
      if ((EXCEPTIONS as readonly string[]).includes(signature)) {
        continue;
      }

      expect(
        route.denialCode,
        `Branch-scoped manager-only route ${signature} must use MANAGER_ONLY instead of FORBIDDEN`,
      ).toBe("MANAGER_ONLY");

      const sample = samplePayloadByRoute[signature];
      if (!sample) {
        throw new Error(
          `Missing sample HTTP request in structural test for branch-scoped manager route: ${signature}`,
        );
      }

      // Authenticated receptionist gets 403 MANAGER_ONLY
      const recRes = await fetch(`${srv.baseUrl}${sample.urlPath}`, {
        method: route.method,
        headers: {
          "Content-Type": "application/json",
          Origin: ALLOWED_ORIGIN,
          cookie: recOne.cookie,
        },
        ...(sample.body ? { body: JSON.stringify(sample.body) } : {}),
      });
      expect(recRes.status, `Expected 403 for receptionist on ${signature}`).toBe(403);
      const recJson = (await recRes.json()) as { error: { code: string } };
      expect(recJson.error.code, `Expected MANAGER_ONLY for ${signature}`).toBe(
        "MANAGER_ONLY",
      );

      // Even multi-branch receptionist gets 403 MANAGER_ONLY
      const multiRes = await fetch(`${srv.baseUrl}${sample.urlPath}`, {
        method: route.method,
        headers: {
          "Content-Type": "application/json",
          Origin: ALLOWED_ORIGIN,
          cookie: recMulti.cookie,
        },
        ...(sample.body ? { body: JSON.stringify(sample.body) } : {}),
      });
      expect(multiRes.status).toBe(403);
      const multiJson = (await multiRes.json()) as { error: { code: string } };
      expect(multiJson.error.code).toBe("MANAGER_ONLY");

      // Manager succeeds (not blocked by role middleware)
      const mgrRes = await fetch(`${srv.baseUrl}${sample.urlPath}`, {
        method: route.method,
        headers: {
          "Content-Type": "application/json",
          Origin: ALLOWED_ORIGIN,
          cookie: mgr.cookie,
        },
        ...(sample.body ? { body: JSON.stringify(sample.body) } : {}),
      });
      expect(mgrRes.status).toBe(200);
    }

    // Multi-branch manager routes declared in MULTI_BRANCH_MANAGER_API_ROUTES
    const multiBranchRoutes = findMultiBranchManagerRoutes(app);
    expect(multiBranchRoutes.length).toBeGreaterThanOrEqual(1);
    expect(
      multiBranchRoutes.map((r) => `${r.method} ${r.path}`),
    ).toEqual(
      MULTI_BRANCH_MANAGER_API_ROUTES.map((r) => `${r.method} ${r.path}`),
    );

    const recOneSessionBefore = db
      .prepare(
        "SELECT id, last_activity_at, idle_expires_at FROM sessions WHERE user_id = ? ORDER BY id DESC LIMIT 1",
      )
      .get(seeded.recOneId) as {
      id: number;
      last_activity_at: string;
      idle_expires_at: string;
    };
    const recMultiSessionBefore = db
      .prepare(
        "SELECT id, last_activity_at, idle_expires_at FROM sessions WHERE user_id = ? ORDER BY id DESC LIMIT 1",
      )
      .get(seeded.recMultiId) as {
      id: number;
      last_activity_at: string;
      idle_expires_at: string;
    };

    // Advance past 60s throttle so any accidental idle slide would write to DB
    currentNowMs += 2 * 60 * 1000;
    const auditCountBefore = (
      db.prepare("SELECT COUNT(*) AS count FROM audit_log").get() as {
        count: number;
      }
    ).count;

    for (const route of multiBranchRoutes) {
      const signature = `${route.method} ${route.path}`;
      expect(route.registered, `Multi-branch route ${signature} must be registered`).toBe(true);
      expect(
        route.denialCode,
        `Multi-branch manager route ${signature} must use requireManagerOnly()`,
      ).toBe("MANAGER_ONLY");

      const sample = samplePayloadByRoute[signature];
      if (!sample) {
        throw new Error(
          `Missing sample HTTP request in structural test for multi-branch manager route: ${signature}`,
        );
      }

      for (const recCookie of [recOne.cookie, recMulti.cookie]) {
        const res = await fetch(`${srv.baseUrl}${sample.urlPath}`, {
          method: route.method,
          headers: { cookie: recCookie },
        });
        expect(res.status).toBe(403);
        const body = (await res.json()) as {
          error: { code: string; message: string };
        };
        expect(body).toEqual({
          error: {
            code: "MANAGER_ONLY",
            message: "Only a manager can perform this action",
          },
        });
      }
    }

    const auditCountAfterDenials = (
      db.prepare("SELECT COUNT(*) AS count FROM audit_log").get() as {
        count: number;
      }
    ).count;
    expect(auditCountAfterDenials).toBe(auditCountBefore);

    const recOneSessionAfter = db
      .prepare("SELECT id, last_activity_at, idle_expires_at FROM sessions WHERE id = ?")
      .get(recOneSessionBefore.id);
    const recMultiSessionAfter = db
      .prepare("SELECT id, last_activity_at, idle_expires_at FROM sessions WHERE id = ?")
      .get(recMultiSessionBefore.id);
    expect(recOneSessionAfter).toEqual(recOneSessionBefore);
    expect(recMultiSessionAfter).toEqual(recMultiSessionBefore);

    for (const route of multiBranchRoutes) {
      const signature = `${route.method} ${route.path}`;
      const sample = samplePayloadByRoute[signature]!;
      const mgrRes = await fetch(`${srv.baseUrl}${sample.urlPath}`, {
        method: route.method,
        headers: { cookie: mgr.cookie },
      });
      expect(mgrRes.status).toBe(200);
    }

    // Manager 200 requests write report.exported audit rows ONLY for CSV export routes
    const exportedAudits = db
      .prepare(
        "SELECT user_id, action, entity, entity_id, details FROM audit_log WHERE id > ? ORDER BY id ASC",
      )
      .all(auditCountBefore) as Array<{
      user_id: number;
      action: string;
      entity: string;
      entity_id: string | null;
      details: string;
    }>;
    expect(exportedAudits).toHaveLength(2);
    expect(exportedAudits.map((row) => JSON.parse(row.details))).toEqual([
      { report: "bills", scope: "all", branchId: null, rowCount: 1 },
      { report: "payouts", scope: "all", branchId: null, rowCount: 1 },
    ]);
    for (const row of exportedAudits) {
      expect(row.user_id).toBe(mgr.body.user.id);
      expect(row.action).toBe("report.exported");
      expect(row.entity).toBe("report");
      expect(row.entity_id).toBeNull();
    }
  });

  it("enforces 403 MANAGER_ONLY_OPTION (never FORBIDDEN) on every receptionist-accessible route with a manager-only option", async () => {
    let currentNowMs = Date.parse("2026-12-06T10:00:00Z");
    const { db, seeded } = setupTestDb(currentNowMs);
    const { app, srv } = await bootApp(db, {
      enableRequestLogging: false,
      now: () => new Date(currentNowMs),
    });

    const recOne = await loginAs(srv.baseUrl, "rec_one", "ReceptionPass123!");
    const recMulti = await loginAs(srv.baseUrl, "rec_multi", "ReceptionPass123!");
    const mgr = await loginAs(srv.baseUrl, "mgr_null", "ManagerPass123!");

    const nowIso = formatCairoIsoTimestamp(new Date(currentNowMs));
    const todayCairo = nowIso.slice(0, 10);

    const registeredRoutes = collectRegisteredRoutes(app);

    const optionCases: ReadonlyArray<{
      readonly method: string;
      readonly path: string;
      readonly optionLabel: string;
      readonly baseUrlPath: string;
      readonly optionUrlPath: string;
    }> = [
      {
        method: "GET",
        path: "/api/doctors",
        optionLabel: "includeInactive=true",
        baseUrlPath: `/api/doctors?branchId=${seeded.branch1Id}`,
        optionUrlPath: `/api/doctors?branchId=${seeded.branch1Id}&includeInactive=true`,
      },
      {
        method: "GET",
        path: "/api/transactions",
        optionLabel: "includeVoided=true",
        baseUrlPath: `/api/transactions?branchId=${seeded.branch1Id}&date=${todayCairo}`,
        optionUrlPath: `/api/transactions?branchId=${seeded.branch1Id}&date=${todayCairo}&includeVoided=true`,
      },
      {
        method: "GET",
        path: "/api/transactions",
        optionLabel: "fromDate/toDate",
        baseUrlPath: `/api/transactions?branchId=${seeded.branch1Id}&date=${todayCairo}`,
        optionUrlPath: `/api/transactions?branchId=${seeded.branch1Id}&fromDate=${todayCairo}&toDate=${todayCairo}`,
      },
    ];

    expect(
      optionCases.map((entry) => ({
        method: entry.method,
        path: entry.path,
        optionLabel: entry.optionLabel,
      })),
    ).toEqual([...MANAGER_ONLY_OPTION_ROUTES]);

    const recOneSessionBefore = db
      .prepare(
        "SELECT id, last_activity_at, idle_expires_at FROM sessions WHERE user_id = ? ORDER BY id DESC LIMIT 1",
      )
      .get(seeded.recOneId) as {
      id: number;
      last_activity_at: string;
      idle_expires_at: string;
    };
    const recMultiSessionBefore = db
      .prepare(
        "SELECT id, last_activity_at, idle_expires_at FROM sessions WHERE user_id = ? ORDER BY id DESC LIMIT 1",
      )
      .get(seeded.recMultiId) as {
      id: number;
      last_activity_at: string;
      idle_expires_at: string;
    };

    // Advance past 60s throttle so any accidental idle slide would write to DB
    currentNowMs += 2 * 60 * 1000;
    const auditCountBefore = (
      db.prepare("SELECT COUNT(*) AS count FROM audit_log").get() as {
        count: number;
      }
    ).count;

    for (const testCase of optionCases) {
      const isRegistered = registeredRoutes.some(
        (route) =>
          route.method === testCase.method && route.path === testCase.path,
      );
      expect(
        isRegistered,
        `Manager-only option route ${testCase.method} ${testCase.path} must be registered`,
      ).toBe(true);

      for (const recCookie of [recOne.cookie, recMulti.cookie]) {
        const optionRes = await fetch(
          `${srv.baseUrl}${testCase.optionUrlPath}`,
          {
            method: testCase.method,
            headers: { cookie: recCookie },
          },
        );
        expect(
          optionRes.status,
          `Expected 403 for receptionist on ${testCase.method} ${testCase.path} (${testCase.optionLabel})`,
        ).toBe(403);
        const body = (await optionRes.json()) as {
          error: { code: string; message: string; details?: unknown };
        };
        expect(body.error.code).not.toBe("FORBIDDEN");
        expect(body).toEqual({
          error: {
            code: "MANAGER_ONLY_OPTION",
            message: "This option is available to managers only",
          },
        });
        expect("details" in body.error).toBe(false);
      }
    }

    const auditCountAfterDenials = (
      db.prepare("SELECT COUNT(*) AS count FROM audit_log").get() as {
        count: number;
      }
    ).count;
    expect(auditCountAfterDenials).toBe(auditCountBefore);

    const recOneSessionAfter = db
      .prepare(
        "SELECT id, last_activity_at, idle_expires_at FROM sessions WHERE id = ?",
      )
      .get(recOneSessionBefore.id);
    const recMultiSessionAfter = db
      .prepare(
        "SELECT id, last_activity_at, idle_expires_at FROM sessions WHERE id = ?",
      )
      .get(recMultiSessionBefore.id);
    expect(recOneSessionAfter).toEqual(recOneSessionBefore);
    expect(recMultiSessionAfter).toEqual(recMultiSessionBefore);

    // Base requests (without manager-only option) still succeed for receptionists, and manager succeeds with option
    for (const testCase of optionCases) {
      for (const recCookie of [recOne.cookie, recMulti.cookie]) {
        const baseRes = await fetch(`${srv.baseUrl}${testCase.baseUrlPath}`, {
          method: testCase.method,
          headers: { cookie: recCookie },
        });
        expect(baseRes.status).toBe(200);
      }

      const mgrRes = await fetch(`${srv.baseUrl}${testCase.optionUrlPath}`, {
        method: testCase.method,
        headers: { cookie: mgr.cookie },
      });
      expect(mgrRes.status).toBe(200);
    }
  });
});

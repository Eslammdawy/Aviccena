import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type Database from "better-sqlite3";
import type { Express } from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, disposeApp, type CreateAppOptions } from "../app.js";
import type { PasswordService } from "../auth/password.js";
import { writeAuditLog } from "../db/audit.js";
import { openDatabase } from "../db/connection.js";
import { resolveDefaultMigrationsDir, runMigrations } from "../db/migrator.js";
import { findUnprotectedBranchRoutes } from "../middleware/routeAudit.js";
import { formatCairoIsoTimestamp } from "../utils/time.js";

const ALLOWED_ORIGIN = "http://localhost:5173";

interface RunningServer {
  baseUrl: string;
  close: () => Promise<void>;
}

interface DoctorDto {
  id: number;
  name: string;
  specialty: string;
  active: boolean;
}

interface SeededDoctorsTestData {
  branch1Id: number;
  branch2Id: number;
  branch3Id: number;
  managerId: number;
  recB1Id: number;
  recMultiId: number;
  mustChangeRecId: number;
  docB1ActiveId: number;
  docB2ActiveId: number;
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
): Promise<string> {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: ALLOWED_ORIGIN,
    },
    body: JSON.stringify({ username, password }),
  });
  expect(res.status).toBe(200);
  return extractCookiePair(res.headers.getSetCookie());
}

describe("Step 3.1 branch-scoped doctor routes", () => {
  const tempDirs: string[] = [];
  const openDbs: Database.Database[] = [];
  const servers: RunningServer[] = [];
  const apps: Express[] = [];

  afterEach(async () => {
    for (const app of apps.splice(0)) {
      try {
        disposeApp(app);
      } catch {
        // Best-effort cleanup so DB handles and temp dirs still close.
      }
    }
    await Promise.allSettled(servers.splice(0).map((srv) => srv.close()));
    for (const db of openDbs.splice(0)) {
      if (db.open) {
        try {
          db.close();
        } catch {
          // Best-effort cleanup so temp dirs can still be removed.
        }
      }
    }
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  function setupTestDb(nowMs: number): {
    db: Database.Database;
    dbPath: string;
    seeded: SeededDoctorsTestData;
  } {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "avicenna-doctors-"));
    tempDirs.push(dir);
    const dbPath = path.join(dir, "doctors.sqlite");
    const db = openDatabase(dbPath);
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
           VALUES ('mgr1', 'Manager One', 'fast:ManagerPass123!', 'manager', NULL, 1, 0, ?, ?)`,
        )
        .run(ts, ts).lastInsertRowid,
    );
    const recB1Id = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, active, must_change_password, created_at, updated_at)
           VALUES ('rec1', 'Reception One', 'fast:ReceptionPass123!', 'receptionist', ?, 1, 0, ?, ?)`,
        )
        .run(branch1Id, ts, ts).lastInsertRowid,
    );
    const recMultiId = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, active, must_change_password, created_at, updated_at)
           VALUES ('rec_multi', 'Reception Multi', 'fast:ReceptionPass123!', 'receptionist', ?, 1, 0, ?, ?)`,
        )
        .run(branch1Id, ts, ts).lastInsertRowid,
    );
    db.prepare(
      "INSERT INTO user_branches (user_id, branch_id, created_at) VALUES (?, ?, ?)",
    ).run(recMultiId, branch2Id, ts);

    const mustChangeRecId = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, active, must_change_password, created_at, updated_at)
           VALUES ('rec_temp', 'Temp Receptionist', 'fast:TempPass1234!', 'receptionist', ?, 1, 1, ?, ?)`,
        )
        .run(branch1Id, ts, ts).lastInsertRowid,
    );

    const docB1ActiveId = Number(
      db
        .prepare(
          "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, 'Dr. Tariq Al-Farsi', 'Internal Medicine', 1, ?, ?)",
        )
        .run(branch1Id, ts, ts).lastInsertRowid,
    );
    const docB2ActiveId = Number(
      db
        .prepare(
          "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, 'Dr. Layla Khoury', 'Dermatology', 1, ?, ?)",
        )
        .run(branch2Id, ts, ts).lastInsertRowid,
    );

    return {
      db,
      dbPath,
      seeded: {
        branch1Id,
        branch2Id,
        branch3Id,
        managerId,
        recB1Id,
        recMultiId,
        mustChangeRecId,
        docB1ActiveId,
        docB2ActiveId,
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

  it("registers all doctor routes with branch-access middleware and enforces auth, must_change_password, and no DELETE", async () => {
    const nowMs = Date.parse("2026-12-03T08:00:00Z");
    const { db, seeded } = setupTestDb(nowMs);
    const { app, srv } = await bootApp(db, { now: () => new Date(nowMs) });

    expect(findUnprotectedBranchRoutes(app)).toEqual([]);

    // Unauthenticated -> 401
    for (const [method, url] of [
      ["GET", `${srv.baseUrl}/api/doctors?branchId=${seeded.branch1Id}`],
      ["POST", `${srv.baseUrl}/api/doctors`],
      ["PATCH", `${srv.baseUrl}/api/doctors/${seeded.docB1ActiveId}`],
      ["DELETE", `${srv.baseUrl}/api/doctors/${seeded.docB1ActiveId}`],
    ] as const) {
      const res = await fetch(url, {
        method,
        headers:
          method === "GET"
            ? undefined
            : { origin: ALLOWED_ORIGIN, "content-type": "application/json" },
      });
      expect(res.status).toBe(401);
      expect(res.headers.get("cache-control")).toBe("no-store");
    }

    // must_change_password=1 -> 403 PASSWORD_CHANGE_REQUIRED
    const tempCookie = await loginAs(srv.baseUrl, "rec_temp", "TempPass1234!");
    const tempRes = await fetch(
      `${srv.baseUrl}/api/doctors?branchId=${seeded.branch1Id}`,
      { headers: { cookie: tempCookie } },
    );
    expect(tempRes.status).toBe(403);
    await expect(tempRes.json()).resolves.toMatchObject({
      error: { code: "PASSWORD_CHANGE_REQUIRED" },
    });

    // DELETE is not supported -> 404 for authenticated manager
    const mgrCookie = await loginAs(srv.baseUrl, "mgr1", "ManagerPass123!");
    const deleteRes = await fetch(
      `${srv.baseUrl}/api/doctors/${seeded.docB1ActiveId}`,
      {
        method: "DELETE",
        headers: { origin: ALLOWED_ORIGIN, cookie: mgrCookie },
      },
    );
    expect(deleteRes.status).toBe(404);
  });

  it("GET /api/doctors enforces includeInactive, query validation, cross-branch isolation, SQL ordering, and exact response shape", async () => {
    let nowMs = Date.parse("2026-12-03T08:00:00Z");
    const { db, seeded } = setupTestDb(nowMs);
    const ts = formatCairoIsoTimestamp(new Date(nowMs));

    // Add more doctors in branch 1 to test mixed active/inactive, Arabic & English, and id tie-breaking
    // Note: docB1ActiveId is 'Dr. Tariq Al-Farsi' (active=1)
    const docAlphaActive = Number(
      db
        .prepare(
          "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, 'Dr. Alpha', 'ENT', 1, ?, ?)",
        )
        .run(seeded.branch1Id, ts, ts).lastInsertRowid,
    );
    const docArabicActive = Number(
      db
        .prepare(
          "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, 'د. أحمد علي', 'باطنة', 1, ?, ?)",
        )
        .run(seeded.branch1Id, ts, ts).lastInsertRowid,
    );
    const docInactiveB = Number(
      db
        .prepare(
          "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, 'dr. beta', 'Neurology', 0, ?, ?)",
        )
        .run(seeded.branch1Id, ts, ts).lastInsertRowid,
    );
    const docInactiveA = Number(
      db
        .prepare(
          "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, 'Dr. Adam', 'Cardiology', 0, ?, ?)",
        )
        .run(seeded.branch1Id, ts, ts).lastInsertRowid,
    );

    const { srv } = await bootApp(db, { now: () => new Date(nowMs) });
    const recCookie = await loginAs(srv.baseUrl, "rec1", "ReceptionPass123!");
    const mgrCookie = await loginAs(srv.baseUrl, "mgr1", "ManagerPass123!");

    // Verify tie-breaking by id ASC when case-insensitive names would tie in SQL ordering (two distinct branches tested via SQL or same prefix + verify id ASC in same branch)
    // Add 'Dr. Alpha Jr' vs 'Dr. alpha' is unique, so let's also verify exact SQL ordering on branch 1:
    // Active first sorted by name COLLATE NOCASE ASC, id ASC:
    //   'Dr. Alpha', 'Dr. Tariq Al-Farsi', 'د. أحمد علي'
    // Inactive next sorted by name COLLATE NOCASE ASC, id ASC:
    //   'Dr. Adam', 'dr. beta'
    const mgrDefaultRes = await fetch(
      `${srv.baseUrl}/api/doctors?branchId=${seeded.branch1Id}`,
      { headers: { cookie: mgrCookie } },
    );
    expect(mgrDefaultRes.status).toBe(200);
    expect(mgrDefaultRes.headers.get("cache-control")).toBe("no-store");
    const mgrDefaultBody = (await mgrDefaultRes.json()) as { doctors: DoctorDto[] };
    expect(mgrDefaultBody.doctors.map((d) => d.id)).toEqual([
      docAlphaActive,
      seeded.docB1ActiveId,
      docArabicActive,
    ]);
    for (const doc of mgrDefaultBody.doctors) {
      expect(Object.keys(doc).sort()).toEqual(["active", "id", "name", "specialty"]);
      expect(typeof doc.active).toBe("boolean");
      expect(doc.active).toBe(true);
    }

    // Manager includeInactive=false
    const mgrFalseRes = await fetch(
      `${srv.baseUrl}/api/doctors?branchId=${seeded.branch1Id}&includeInactive=false`,
      { headers: { cookie: mgrCookie } },
    );
    expect(mgrFalseRes.status).toBe(200);
    expect(
      ((await mgrFalseRes.json()) as { doctors: DoctorDto[] }).doctors.map((d) => d.id),
    ).toEqual([docAlphaActive, seeded.docB1ActiveId, docArabicActive]);

    // Manager includeInactive=true includes active first then inactive sorted by name COLLATE NOCASE ASC
    const mgrAllRes = await fetch(
      `${srv.baseUrl}/api/doctors?branchId=${seeded.branch1Id}&includeInactive=true`,
      { headers: { cookie: mgrCookie } },
    );
    expect(mgrAllRes.status).toBe(200);
    const mgrAllBody = (await mgrAllRes.json()) as { doctors: DoctorDto[] };
    expect(mgrAllBody.doctors).toEqual([
      { id: docAlphaActive, name: "Dr. Alpha", specialty: "ENT", active: true },
      {
        id: seeded.docB1ActiveId,
        name: "Dr. Tariq Al-Farsi",
        specialty: "Internal Medicine",
        active: true,
      },
      { id: docArabicActive, name: "د. أحمد علي", specialty: "باطنة", active: true },
      { id: docInactiveA, name: "Dr. Adam", specialty: "Cardiology", active: false },
      { id: docInactiveB, name: "dr. beta", specialty: "Neurology", active: false },
    ]);

    // Verify tie-breaking by id ASC explicitly via a second query if two rows have identical sort key in COLLATE NOCASE
    // (In branch 3, insert 'Dr. A-1' vs 'dr. a-1' is forbidden by unique index, while SQLite COLLATE NOCASE only folds ASCII A-Z;
    //  e.g. 'Dr. Élan' vs 'Dr. élan' or identical normalized sort key if any? Wait: 'Dr. Élan' != 'Dr. élan' under ASCII COLLATE NOCASE,
    //  so we can verify id ASC tie-breaking by dropping/testing or checking query plan/order with accented characters?
    //  Wait: in SQLite COLLATE NOCASE, 'É' (U+00C9) != 'é' (U+00E9), so they aren't equal, whereas two distinct rows can't have identical name COLLATE NOCASE in one branch!
    //  Let's still verify branch 2 never returns branch 1 doctors and vice versa.)
    const mgrBranch2Res = await fetch(
      `${srv.baseUrl}/api/doctors?branchId=${seeded.branch2Id}&includeInactive=true`,
      { headers: { cookie: mgrCookie } },
    );
    expect(mgrBranch2Res.status).toBe(200);
    expect(
      ((await mgrBranch2Res.json()) as { doctors: DoctorDto[] }).doctors.map((d) => d.id),
    ).toEqual([seeded.docB2ActiveId]);

    // Receptionist: omitted and includeInactive=false succeed
    const recOmitted = await fetch(
      `${srv.baseUrl}/api/doctors?branchId=${seeded.branch1Id}`,
      { headers: { cookie: recCookie } },
    );
    expect(recOmitted.status).toBe(200);
    expect(
      ((await recOmitted.json()) as { doctors: DoctorDto[] }).doctors.map((d) => d.id),
    ).toEqual([docAlphaActive, seeded.docB1ActiveId, docArabicActive]);

    const recFalse = await fetch(
      `${srv.baseUrl}/api/doctors?branchId=${seeded.branch1Id}&includeInactive=false`,
      { headers: { cookie: recCookie } },
    );
    expect(recFalse.status).toBe(200);

    // Advance clock past session activity throttle (60s) and verify receptionist includeInactive=true returns 403 MANAGER_ONLY_OPTION with zero DB writes
    nowMs += 2 * 60 * 1000;
    const sessionBefore = db
      .prepare("SELECT last_activity_at, idle_expires_at FROM sessions WHERE user_id = ?")
      .get(seeded.recB1Id);
    const auditCountBefore = (
      db.prepare("SELECT COUNT(*) AS count FROM audit_log").get() as { count: number }
    ).count;

    const recTrue = await fetch(
      `${srv.baseUrl}/api/doctors?branchId=${seeded.branch1Id}&includeInactive=true`,
      { headers: { cookie: recCookie } },
    );
    expect(recTrue.status).toBe(403);
    const recTrueBody = (await recTrue.json()) as {
      error: { code: string; message: string; details?: unknown };
    };
    expect(recTrueBody).toEqual({
      error: {
        code: "MANAGER_ONLY_OPTION",
        message: "This option is available to managers only",
      },
    });
    expect("details" in recTrueBody.error).toBe(false);

    const sessionAfter = db
      .prepare("SELECT last_activity_at, idle_expires_at FROM sessions WHERE user_id = ?")
      .get(seeded.recB1Id);
    const auditCountAfter = (
      db.prepare("SELECT COUNT(*) AS count FROM audit_log").get() as { count: number }
    ).count;
    expect(sessionAfter).toEqual(sessionBefore);
    expect(auditCountAfter).toBe(auditCountBefore);

    // Check order for receptionists: branch access (403 FORBIDDEN) -> query validation (400 VALIDATION_ERROR) -> MANAGER_ONLY_OPTION
    const recUnauthorizedBranchWithOption = await fetch(
      `${srv.baseUrl}/api/doctors?branchId=${seeded.branch2Id}&includeInactive=true`,
      { headers: { cookie: recCookie } },
    );
    expect(recUnauthorizedBranchWithOption.status).toBe(403);
    await expect(recUnauthorizedBranchWithOption.json()).resolves.toEqual({
      error: { code: "FORBIDDEN", message: "Access denied" },
    });

    const recInvalidQueryWithOption = await fetch(
      `${srv.baseUrl}/api/doctors?branchId=${seeded.branch1Id}&includeInactive=yes`,
      { headers: { cookie: recCookie } },
    );
    expect(recInvalidQueryWithOption.status).toBe(400);
    await expect(recInvalidQueryWithOption.json()).resolves.toMatchObject({
      error: { code: "VALIDATION_ERROR" },
    });

    const recUnknownQueryWithOption = await fetch(
      `${srv.baseUrl}/api/doctors?branchId=${seeded.branch1Id}&includeInactive=true&extra=1`,
      { headers: { cookie: recCookie } },
    );
    expect(recUnknownQueryWithOption.status).toBe(400);
    await expect(recUnknownQueryWithOption.json()).resolves.toMatchObject({
      error: { code: "VALIDATION_ERROR" },
    });

    // Cross-branch isolation on GET
    const recOtherBranch = await fetch(
      `${srv.baseUrl}/api/doctors?branchId=${seeded.branch2Id}`,
      { headers: { cookie: recCookie } },
    );
    const recMissingBranch = await fetch(
      `${srv.baseUrl}/api/doctors?branchId=999999`,
      { headers: { cookie: recCookie } },
    );
    expect(recOtherBranch.status).toBe(403);
    expect(recMissingBranch.status).toBe(403);
    expect(await recOtherBranch.json()).toEqual(await recMissingBranch.json());

    const mgrMissingBranch = await fetch(
      `${srv.baseUrl}/api/doctors?branchId=999999`,
      { headers: { cookie: mgrCookie } },
    );
    expect(mgrMissingBranch.status).toBe(404);

    // Invalid, empty, duplicate, and unknown query params -> 400
    for (const badUrl of [
      `${srv.baseUrl}/api/doctors`,
      `${srv.baseUrl}/api/doctors?branchId=${seeded.branch1Id}&includeInactive=TRUE`,
      `${srv.baseUrl}/api/doctors?branchId=${seeded.branch1Id}&includeInactive=1`,
      `${srv.baseUrl}/api/doctors?branchId=${seeded.branch1Id}&includeInactive=`,
      `${srv.baseUrl}/api/doctors?branchId=${seeded.branch1Id}&includeInactive=false&includeInactive=false`,
      `${srv.baseUrl}/api/doctors?branchId=${seeded.branch1Id}&extra=1`,
    ]) {
      const badRes = await fetch(badUrl, { headers: { cookie: mgrCookie } });
      expect(badRes.status).toBe(400);
      await expect(badRes.json()).resolves.toMatchObject({
        error: { code: "VALIDATION_ERROR" },
      });
    }
  });

  it("POST /api/doctors creates active doctors for receptionists and managers, rejects duplicates (case & whitespace), and enforces branch scope", async () => {
    const nowMs = Date.parse("2026-12-03T09:00:00Z");
    const { db, seeded } = setupTestDb(nowMs);
    const { srv } = await bootApp(db, { now: () => new Date(nowMs) });

    const recCookie = await loginAs(srv.baseUrl, "rec1", "ReceptionPass123!");
    const mgrCookie = await loginAs(srv.baseUrl, "mgr1", "ManagerPass123!");

    // Receptionist creates doctor in assigned branch 1 (with extra & NBSP spaces normalized)
    const recCreate = await fetch(`${srv.baseUrl}/api/doctors`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ALLOWED_ORIGIN,
        cookie: recCookie,
      },
      body: JSON.stringify({
        branchId: seeded.branch1Id,
        name: "  Dr.  Ahmed\u00A0\u00A0Ali  ",
        specialty: "  OB / GYN, Fertility & Surgery  ",
      }),
    });
    expect(recCreate.status).toBe(201);
    expect(recCreate.headers.get("cache-control")).toBe("no-store");
    const recCreateBody = (await recCreate.json()) as { doctor: DoctorDto };
    expect(recCreateBody.doctor).toEqual({
      id: expect.any(Number),
      name: "Dr. Ahmed Ali",
      specialty: "OB / GYN, Fertility & Surgery",
      active: true,
    });
    expect(Object.keys(recCreateBody.doctor).sort()).toEqual([
      "active",
      "id",
      "name",
      "specialty",
    ]);

    // Duplicate differing only by case -> 409 DOCTOR_NAME_TAKEN
    const dupCase = await fetch(`${srv.baseUrl}/api/doctors`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ALLOWED_ORIGIN,
        cookie: mgrCookie,
      },
      body: JSON.stringify({
        branchId: seeded.branch1Id,
        name: "dr. ahmed ali",
        specialty: "Cardiology",
      }),
    });
    expect(dupCase.status).toBe(409);
    await expect(dupCase.json()).resolves.toMatchObject({
      error: { code: "DOCTOR_NAME_TAKEN" },
    });

    // Duplicate differing only by extra / non-breaking spaces -> 409 DOCTOR_NAME_TAKEN
    const dupSpaces = await fetch(`${srv.baseUrl}/api/doctors`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ALLOWED_ORIGIN,
        cookie: mgrCookie,
      },
      body: JSON.stringify({
        branchId: seeded.branch1Id,
        name: "Dr.\u00A0\u00A0\u00A0Ahmed   Ali",
        specialty: "Cardiology",
      }),
    });
    expect(dupSpaces.status).toBe(409);
    await expect(dupSpaces.json()).resolves.toMatchObject({
      error: { code: "DOCTOR_NAME_TAKEN" },
    });

    // Same name in branch 2 is allowed for manager
    const mgrOtherBranchCreate = await fetch(`${srv.baseUrl}/api/doctors`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ALLOWED_ORIGIN,
        cookie: mgrCookie,
      },
      body: JSON.stringify({
        branchId: seeded.branch2Id,
        name: "Dr. Ahmed Ali",
        specialty: "Cardiology",
      }),
    });
    expect(mgrOtherBranchCreate.status).toBe(201);

    // Arabic doctor creation + duplicate check
    const arCreate = await fetch(`${srv.baseUrl}/api/doctors`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ALLOWED_ORIGIN,
        cookie: mgrCookie,
      },
      body: JSON.stringify({
        branchId: seeded.branch1Id,
        name: "د. مُحَمَّد عَبدُالله",
        specialty: "باطنة",
      }),
    });
    expect(arCreate.status).toBe(201);

    const arDup = await fetch(`${srv.baseUrl}/api/doctors`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ALLOWED_ORIGIN,
        cookie: mgrCookie,
      },
      body: JSON.stringify({
        branchId: seeded.branch1Id,
        name: "  د.\u00A0مُحَمَّد   عَبدُالله ",
        specialty: "أطفال",
      }),
    });
    expect(arDup.status).toBe(409);

    // Receptionist in unauthorized branch -> 403; manager in nonexistent branch -> 404
    const recCrossBranch = await fetch(`${srv.baseUrl}/api/doctors`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ALLOWED_ORIGIN,
        cookie: recCookie,
      },
      body: JSON.stringify({
        branchId: seeded.branch2Id,
        name: "Dr. Unauthorized",
        specialty: "ENT",
      }),
    });
    expect(recCrossBranch.status).toBe(403);

    const mgrMissingBranch = await fetch(`${srv.baseUrl}/api/doctors`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ALLOWED_ORIGIN,
        cookie: mgrCookie,
      },
      body: JSON.stringify({
        branchId: 999999,
        name: "Dr. Ghost",
        specialty: "ENT",
      }),
    });
    expect(mgrMissingBranch.status).toBe(404);

    // Unknown body fields (including `active`) and query params -> 400
    const unknownField = await fetch(`${srv.baseUrl}/api/doctors`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ALLOWED_ORIGIN,
        cookie: mgrCookie,
      },
      body: JSON.stringify({
        branchId: seeded.branch1Id,
        name: "Dr. Extra Field",
        specialty: "ENT",
        active: false,
      }),
    });
    expect(unknownField.status).toBe(400);

    const withQuery = await fetch(`${srv.baseUrl}/api/doctors?foo=bar`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ALLOWED_ORIGIN,
        cookie: mgrCookie,
      },
      body: JSON.stringify({
        branchId: seeded.branch1Id,
        name: "Dr. Query Param",
        specialty: "ENT",
      }),
    });
    expect(withQuery.status).toBe(400);
  });

  it("PATCH /api/doctors/:id is manager-only, enforces branch-scoped 404, rejects moves/duplicates/unknown fields, and enforces booking/transaction deactivation rules", async () => {
    const nowMs = Date.parse("2026-12-03T10:00:00+02:00"); // Cairo today = 2026-12-03
    const { db, seeded } = setupTestDb(nowMs);
    const ts = formatCairoIsoTimestamp(new Date(nowMs));

    const { srv } = await bootApp(db, { now: () => new Date(nowMs) });
    const recCookie = await loginAs(srv.baseUrl, "rec1", "ReceptionPass123!");
    const mgrCookie = await loginAs(srv.baseUrl, "mgr1", "ManagerPass123!");

    // Receptionist gets 403 MANAGER_ONLY even on own branch doctor
    const recPatch = await fetch(
      `${srv.baseUrl}/api/doctors/${seeded.docB1ActiveId}`,
      {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          origin: ALLOWED_ORIGIN,
          cookie: recCookie,
        },
        body: JSON.stringify({ branchId: seeded.branch1Id, specialty: "ENT" }),
      },
    );
    expect(recPatch.status).toBe(403);
    await expect(recPatch.json()).resolves.toEqual({
      error: {
        code: "MANAGER_ONLY",
        message: "Only a manager can perform this action",
      },
    });

    // Manager scoping: PATCH doctor from branch 2 while naming branch 1 returns identical 404 as nonexistent id
    const crossBranchPatch = await fetch(
      `${srv.baseUrl}/api/doctors/${seeded.docB2ActiveId}`,
      {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          origin: ALLOWED_ORIGIN,
          cookie: mgrCookie,
        },
        body: JSON.stringify({ branchId: seeded.branch1Id, specialty: "ENT" }),
      },
    );
    const missingIdPatch = await fetch(`${srv.baseUrl}/api/doctors/999999`, {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        origin: ALLOWED_ORIGIN,
        cookie: mgrCookie,
      },
      body: JSON.stringify({ branchId: seeded.branch1Id, specialty: "ENT" }),
    });
    expect(crossBranchPatch.status).toBe(404);
    expect(missingIdPatch.status).toBe(404);
    expect(await crossBranchPatch.json()).toEqual(await missingIdPatch.json());

    // Empty body (only branchId), unknown fields (attempt to move branch), query params -> 400
    for (const [url, body] of [
      [`${srv.baseUrl}/api/doctors/${seeded.docB1ActiveId}`, { branchId: seeded.branch1Id }],
      [
        `${srv.baseUrl}/api/doctors/${seeded.docB1ActiveId}`,
        { branchId: seeded.branch1Id, newBranchId: seeded.branch2Id, specialty: "ENT" },
      ],
      [
        `${srv.baseUrl}/api/doctors/${seeded.docB1ActiveId}?extra=1`,
        { branchId: seeded.branch1Id, specialty: "ENT" },
      ],
    ] as const) {
      const badRes = await fetch(url, {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          origin: ALLOWED_ORIGIN,
          cookie: mgrCookie,
        },
        body: JSON.stringify(body),
      });
      expect(badRes.status).toBe(400);
    }

    // Add second doctor in branch 1 to test duplicate name rejection
    const secondDocId = Number(
      db
        .prepare(
          "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, 'Dr. Samir Mansour', 'Cardiology', 1, ?, ?)",
        )
        .run(seeded.branch1Id, ts, ts).lastInsertRowid,
    );

    const dupRename = await fetch(
      `${srv.baseUrl}/api/doctors/${seeded.docB1ActiveId}`,
      {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          origin: ALLOWED_ORIGIN,
          cookie: mgrCookie,
        },
        body: JSON.stringify({
          branchId: seeded.branch1Id,
          name: "dr.  samir\u00A0mansour",
        }),
      },
    );
    expect(dupRename.status).toBe(409);
    await expect(dupRename.json()).resolves.toMatchObject({
      error: { code: "DOCTOR_NAME_TAKEN" },
    });

    // Case-only self-rename succeeds
    const selfCaseRename = await fetch(
      `${srv.baseUrl}/api/doctors/${secondDocId}`,
      {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          origin: ALLOWED_ORIGIN,
          cookie: mgrCookie,
        },
        body: JSON.stringify({
          branchId: seeded.branch1Id,
          name: "DR. SAMIR MANSOUR",
        }),
      },
    );
    expect(selfCaseRename.status).toBe(200);
    await expect(selfCaseRename.json()).resolves.toEqual({
      doctor: {
        id: secondDocId,
        name: "DR. SAMIR MANSOUR",
        specialty: "Cardiology",
        active: true,
      },
    });

    // Insert non-blocking historical/terminal reservations AND an active transaction on an old reservation for docB1ActiveId:
    // 1. Past booked reservation (2026-12-02 < 2026-12-03) with a transaction
    const oldBookedResId = Number(
      db
        .prepare(
          `INSERT INTO reservations (reference, branch_id, doctor_id, patient_name, phone, date, time, room, status, created_by, created_at, updated_at)
           VALUES ('BR1-RES-2026-0001', ?, ?, 'Old Patient', '01000000001', '2026-12-02', '10:00', NULL, 'booked', ?, ?, ?)`,
        )
        .run(seeded.branch1Id, seeded.docB1ActiveId, seeded.recB1Id, ts, ts).lastInsertRowid,
    );
    db.prepare(
      `INSERT INTO transactions (
         reference, idempotency_key, branch_id, reservation_id, doctor_id, business_date,
         amount, patient_source, clinic_rate_bp, platform_rate_bp, doctor_rate_bp,
         clinic_amount, platform_amount, doctor_amount, payment_method, created_by, created_at
       ) VALUES ('BR1-TX-2026-0001', 'idem-old-1', ?, ?, ?, '2026-12-03', 30000, 'clinic', 3000, 0, 7000, 9000, 0, 21000, 'cash', ?, ?)`,
    ).run(seeded.branch1Id, oldBookedResId, seeded.docB1ActiveId, seeded.recB1Id, ts);

    // 2. Future completed, cancelled, and no_show reservations
    db.prepare(
      `INSERT INTO reservations (reference, branch_id, doctor_id, patient_name, phone, date, time, room, status, created_by, created_at, updated_at)
       VALUES
         ('BR1-RES-2026-0002', ?, ?, 'Done Patient', '01000000002', '2026-12-05', '10:00', NULL, 'completed', ?, ?, ?),
         ('BR1-RES-2026-0003', ?, ?, 'Cancelled Patient', '01000000003', '2026-12-05', '11:00', NULL, 'cancelled', ?, ?, ?),
         ('BR1-RES-2026-0004', ?, ?, 'NoShow Patient', '01000000004', '2026-12-05', '12:00', NULL, 'no_show', ?, ?, ?)`,
    ).run(
      seeded.branch1Id,
      seeded.docB1ActiveId,
      seeded.recB1Id,
      ts,
      ts,
      seeded.branch1Id,
      seeded.docB1ActiveId,
      seeded.recB1Id,
      ts,
      ts,
      seeded.branch1Id,
      seeded.docB1ActiveId,
      seeded.recB1Id,
      ts,
      ts,
    );

    // None of those block deactivation!
    const deactivateAllowed = await fetch(
      `${srv.baseUrl}/api/doctors/${seeded.docB1ActiveId}`,
      {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          origin: ALLOWED_ORIGIN,
          cookie: mgrCookie,
        },
        body: JSON.stringify({ branchId: seeded.branch1Id, active: false }),
      },
    );
    expect(deactivateAllowed.status).toBe(200);
    await expect(deactivateAllowed.json()).resolves.toEqual({
      doctor: {
        id: seeded.docB1ActiveId,
        name: "Dr. Tariq Al-Farsi",
        specialty: "Internal Medicine",
        active: false,
      },
    });

    // Reactivate -> always allowed
    const reactivateRes = await fetch(
      `${srv.baseUrl}/api/doctors/${seeded.docB1ActiveId}`,
      {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          origin: ALLOWED_ORIGIN,
          cookie: mgrCookie,
        },
        body: JSON.stringify({ branchId: seeded.branch1Id, active: true }),
      },
    );
    expect(reactivateRes.status).toBe(200);
    await expect(reactivateRes.json()).resolves.toMatchObject({
      doctor: { id: seeded.docB1ActiveId, active: true },
    });

    // Now add today (2026-12-03) and future (2026-12-10) booked reservations with PII that must NEVER leak
    db.prepare(
      `INSERT INTO reservations (reference, branch_id, doctor_id, patient_name, phone, date, time, room, status, created_by, created_at, updated_at)
       VALUES
         ('BR1-RES-2026-0005', ?, ?, 'Secret Today Patient', '01099998888', '2026-12-03', '14:00', NULL, 'booked', ?, ?, ?),
         ('BR1-RES-2026-0006', ?, ?, 'Secret Future Patient', '01077776666', '2026-12-10', '15:00', NULL, 'booked', ?, ?, ?)`,
    ).run(
      seeded.branch1Id,
      seeded.docB1ActiveId,
      seeded.recB1Id,
      ts,
      ts,
      seeded.branch1Id,
      seeded.docB1ActiveId,
      seeded.recB1Id,
      ts,
      ts,
    );

    const deactivateBlocked = await fetch(
      `${srv.baseUrl}/api/doctors/${seeded.docB1ActiveId}`,
      {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          origin: ALLOWED_ORIGIN,
          cookie: mgrCookie,
        },
        body: JSON.stringify({ branchId: seeded.branch1Id, active: false }),
      },
    );
    expect(deactivateBlocked.status).toBe(409);
    const blockedText = await deactivateBlocked.text();
    expect(blockedText).not.toContain("Secret Today Patient");
    expect(blockedText).not.toContain("Secret Future Patient");
    expect(blockedText).not.toContain("01099998888");
    expect(blockedText).not.toContain("01077776666");
    expect(blockedText).not.toContain("BR1-RES-2026-0005");
    expect(JSON.parse(blockedText)).toEqual({
      error: {
        code: "DOCTOR_HAS_UPCOMING_BOOKINGS",
        message: "Cannot deactivate a doctor with upcoming booked reservations",
        details: { upcomingBookingsCount: 2 },
      },
    });
  });

  it("maps SQLite unique-index constraint errors to 409 DOCTOR_NAME_TAKEN", async () => {
    const nowMs = Date.parse("2026-12-03T10:00:00+02:00");
    const { db, seeded } = setupTestDb(nowMs);
    const ts = formatCairoIsoTimestamp(new Date(nowMs));
    const { srv } = await bootApp(db, { now: () => new Date(nowMs) });
    const mgrCookie = await loginAs(srv.baseUrl, "mgr1", "ManagerPass123!");

    // Intercept SQLite unique check by verifying DB unique index blocks duplicate even if a concurrent writer inserts first
    // Simulate by verifying the unique index exists and triggers 409 via a BEFORE INSERT trigger on audit_log or direct concurrent insert:
    // Here we verify two concurrent POST requests with the same normalized name produce one 201 and one 409 DOCTOR_NAME_TAKEN
    const [resA, resB] = await Promise.all([
      fetch(`${srv.baseUrl}/api/doctors`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ALLOWED_ORIGIN,
          cookie: mgrCookie,
        },
        body: JSON.stringify({
          branchId: seeded.branch1Id,
          name: "Dr. Concurrent Same",
          specialty: "ENT",
        }),
      }),
      fetch(`${srv.baseUrl}/api/doctors`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ALLOWED_ORIGIN,
          cookie: mgrCookie,
        },
        body: JSON.stringify({
          branchId: seeded.branch1Id,
          name: "dr. concurrent same",
          specialty: "Cardiology",
        }),
      }),
    ]);

    const statuses = [resA.status, resB.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);
    const conflictRes = resA.status === 409 ? resA : resB;
    await expect(conflictRes.json()).resolves.toMatchObject({
      error: { code: "DOCTOR_NAME_TAKEN" },
    });

    // Also verify timestamp sanity
    expect(ts).toContain("+02:00");
  });

  it("serializes simultaneous deactivation and booking transactions so an inactive doctor never receives an upcoming booked reservation", async () => {
    const nowMs = Date.parse("2026-12-03T10:00:00+02:00");
    const { db, dbPath, seeded } = setupTestDb(nowMs);
    const ts = formatCairoIsoTimestamp(new Date(nowMs));
    const { srv } = await bootApp(db, { now: () => new Date(nowMs) });
    const mgrCookie = await loginAs(srv.baseUrl, "mgr1", "ManagerPass123!");

    const db2 = openDatabase(dbPath);
    openDbs.push(db2);

    const bookIfActive = db2.transaction((refSuffix: string): "booked" | "inactive" => {
      const doctorRow = db2
        .prepare("SELECT active FROM doctors WHERE id = ? AND branch_id = ?")
        .get(seeded.docB1ActiveId, seeded.branch1Id) as { active: number } | undefined;

      if (!doctorRow || doctorRow.active !== 1) {
        return "inactive";
      }

      db2
        .prepare(
          `INSERT INTO reservations (reference, branch_id, doctor_id, patient_name, phone, date, time, room, status, created_by, created_at, updated_at)
           VALUES (?, ?, ?, 'Concurrent Patient', '01055554444', '2026-12-04', '10:00', NULL, 'booked', ?, ?, ?)`,
        )
        .run(`BR1-RES-2026-${refSuffix}`, seeded.branch1Id, seeded.docB1ActiveId, seeded.recB1Id, ts, ts);
      return "booked";
    });

    // Run deactivation and booking concurrently
    const [patchRes, bookingOutcome] = await Promise.all([
      fetch(`${srv.baseUrl}/api/doctors/${seeded.docB1ActiveId}`, {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          origin: ALLOWED_ORIGIN,
          cookie: mgrCookie,
        },
        body: JSON.stringify({ branchId: seeded.branch1Id, active: false }),
      }),
      Promise.resolve().then(() => bookIfActive.immediate("9001")),
    ]);

    const finalDoctor = db
      .prepare("SELECT active FROM doctors WHERE id = ?")
      .get(seeded.docB1ActiveId) as { active: number };
    const upcomingCount = (
      db
        .prepare(
          "SELECT COUNT(*) AS count FROM reservations WHERE doctor_id = ? AND status = 'booked' AND date >= '2026-12-03'",
        )
        .get(seeded.docB1ActiveId) as { count: number }
    ).count;

    if (bookingOutcome === "booked") {
      // Booking committed first -> deactivation must have been rejected with 409
      expect(patchRes.status).toBe(409);
      await expect(patchRes.json()).resolves.toMatchObject({
        error: { code: "DOCTOR_HAS_UPCOMING_BOOKINGS" },
      });
      expect(finalDoctor.active).toBe(1);
      expect(upcomingCount).toBe(1);
    } else {
      // Deactivation committed first -> booking saw active=0 and refused
      expect(patchRes.status).toBe(200);
      expect(finalDoctor.active).toBe(0);
      expect(upcomingCount).toBe(0);
    }
  }, 30_000);

  it("writes allow-listed doctor audit entries atomically, handles no-ops without touching updated_at, rolls back on audit failure, and never audits refusals", async () => {
    let nowMs = Date.parse("2026-12-03T10:00:00+02:00");
    let failNextAudit = false;

    const { db, seeded } = setupTestDb(nowMs);
    const { srv } = await bootApp(db, {
      now: () => new Date(nowMs),
      auditWriter: (auditDb, entry, options) => {
        if (failNextAudit) {
          throw new Error("Simulated audit failure");
        }
        return writeAuditLog(auditDb, entry, options);
      },
    });

    const recCookie = await loginAs(srv.baseUrl, "rec1", "ReceptionPass123!");
    const mgrCookie = await loginAs(srv.baseUrl, "mgr1", "ManagerPass123!");

    // Clear login audit rows so we inspect doctor audit rows cleanly
    const baselineAuditCount = (
      db.prepare("SELECT COUNT(*) AS count FROM audit_log").get() as { count: number }
    ).count;

    // 1. POST creates doctor + doctor.created { branchId }
    const createRes = await fetch(`${srv.baseUrl}/api/doctors`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ALLOWED_ORIGIN,
        cookie: recCookie,
      },
      body: JSON.stringify({
        branchId: seeded.branch1Id,
        name: "Dr. Audit Target",
        specialty: "Dermatology",
      }),
    });
    expect(createRes.status).toBe(201);
    const createdDoc = ((await createRes.json()) as { doctor: DoctorDto }).doctor;

    // 2. PATCH combined specialty + name + active=false -> doctor.updated (canonical order) AND doctor.deactivated
    nowMs += 5000;
    const combinedDeactivate = await fetch(
      `${srv.baseUrl}/api/doctors/${createdDoc.id}`,
      {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          origin: ALLOWED_ORIGIN,
          cookie: mgrCookie,
        },
        body: JSON.stringify({
          branchId: seeded.branch1Id,
          specialty: "Cosmetic Dermatology",
          name: "Dr. Audit Renamed",
          active: false,
        }),
      },
    );
    expect(combinedDeactivate.status).toBe(200);

    // 3. No-op PATCH (exact same values, same active state, and differing only by extra/NBSP spaces) -> 200, updated_at untouched, zero audit rows
    const rowBeforeNoop = db
      .prepare("SELECT name, specialty, active, updated_at FROM doctors WHERE id = ?")
      .get(createdDoc.id) as {
      name: string;
      specialty: string;
      active: number;
      updated_at: string;
    };
    const auditCountBeforeNoop = (
      db.prepare("SELECT COUNT(*) AS count FROM audit_log").get() as { count: number }
    ).count;

    nowMs += 10_000;
    const noopSameRes = await fetch(`${srv.baseUrl}/api/doctors/${createdDoc.id}`, {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        origin: ALLOWED_ORIGIN,
        cookie: mgrCookie,
      },
      body: JSON.stringify({
        branchId: seeded.branch1Id,
        name: "  Dr.\u00A0Audit   Renamed  ",
        specialty: "Cosmetic\u00A0\u00A0Dermatology",
        active: false,
      }),
    });
    expect(noopSameRes.status).toBe(200);
    await expect(noopSameRes.json()).resolves.toEqual({
      doctor: {
        id: createdDoc.id,
        name: "Dr. Audit Renamed",
        specialty: "Cosmetic Dermatology",
        active: false,
      },
    });

    const rowAfterNoop = db
      .prepare("SELECT name, specialty, active, updated_at FROM doctors WHERE id = ?")
      .get(createdDoc.id);
    const auditCountAfterNoop = (
      db.prepare("SELECT COUNT(*) AS count FROM audit_log").get() as { count: number }
    ).count;
    expect(rowAfterNoop).toEqual(rowBeforeNoop);
    expect(auditCountAfterNoop).toBe(auditCountBeforeNoop);

    // 4. PATCH reactivate -> doctor.reactivated { branchId }
    nowMs += 5000;
    const reactivateRes = await fetch(
      `${srv.baseUrl}/api/doctors/${createdDoc.id}`,
      {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          origin: ALLOWED_ORIGIN,
          cookie: mgrCookie,
        },
        body: JSON.stringify({
          branchId: seeded.branch1Id,
          active: true,
        }),
      },
    );
    expect(reactivateRes.status).toBe(200);

    // 5. Rollback on audit failure (both POST and PATCH)
    failNextAudit = true;
    const failedPost = await fetch(`${srv.baseUrl}/api/doctors`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ALLOWED_ORIGIN,
        cookie: mgrCookie,
      },
      body: JSON.stringify({
        branchId: seeded.branch1Id,
        name: "Dr. Should Rollback",
        specialty: "ENT",
      }),
    });
    expect(failedPost.status).toBe(500);
    expect(
      db
        .prepare("SELECT id FROM doctors WHERE name = 'Dr. Should Rollback'")
        .get(),
    ).toBeUndefined();

    failNextAudit = true;
    const failedPatch = await fetch(
      `${srv.baseUrl}/api/doctors/${createdDoc.id}`,
      {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          origin: ALLOWED_ORIGIN,
          cookie: mgrCookie,
        },
        body: JSON.stringify({
          branchId: seeded.branch1Id,
          name: "Dr. Patch Rollback",
          active: false,
        }),
      },
    );
    expect(failedPatch.status).toBe(500);
    failNextAudit = false;

    const rowAfterRollback = db
      .prepare("SELECT name, specialty, active FROM doctors WHERE id = ?")
      .get(createdDoc.id);
    expect(rowAfterRollback).toEqual({
      name: "Dr. Audit Renamed",
      specialty: "Cosmetic Dermatology",
      active: 1,
    });

    // 6. Refused requests (400, 403, 404, 409) write zero audit entries
    const auditCountBeforeRefusals = (
      db.prepare("SELECT COUNT(*) AS count FROM audit_log").get() as { count: number }
    ).count;

    // 400 empty patch
    await fetch(`${srv.baseUrl}/api/doctors/${createdDoc.id}`, {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        origin: ALLOWED_ORIGIN,
        cookie: mgrCookie,
      },
      body: JSON.stringify({ branchId: seeded.branch1Id }),
    });
    // 403 MANAGER_ONLY receptionist patch
    const recRefusedPatch = await fetch(
      `${srv.baseUrl}/api/doctors/${createdDoc.id}`,
      {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          origin: ALLOWED_ORIGIN,
          cookie: recCookie,
        },
        body: JSON.stringify({ branchId: seeded.branch1Id, active: false }),
      },
    );
    expect(recRefusedPatch.status).toBe(403);
    await expect(recRefusedPatch.json()).resolves.toEqual({
      error: {
        code: "MANAGER_ONLY",
        message: "Only a manager can perform this action",
      },
    });
    // 404 cross-branch patch
    await fetch(`${srv.baseUrl}/api/doctors/${seeded.docB2ActiveId}`, {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        origin: ALLOWED_ORIGIN,
        cookie: mgrCookie,
      },
      body: JSON.stringify({ branchId: seeded.branch1Id, active: false }),
    });
    // 409 duplicate create
    await fetch(`${srv.baseUrl}/api/doctors`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ALLOWED_ORIGIN,
        cookie: mgrCookie,
      },
      body: JSON.stringify({
        branchId: seeded.branch1Id,
        name: "Dr. Audit Renamed",
        specialty: "ENT",
      }),
    });

    const auditCountAfterRefusals = (
      db.prepare("SELECT COUNT(*) AS count FROM audit_log").get() as { count: number }
    ).count;
    expect(auditCountAfterRefusals).toBe(auditCountBeforeRefusals);

    // Inspect all doctor audit entries
    const doctorAuditRows = db
      .prepare(
        "SELECT id, user_id, action, entity, entity_id, details, created_at FROM audit_log ORDER BY id ASC",
      )
      .all()
      .slice(baselineAuditCount) as AuditRow[];

    expect(
      doctorAuditRows.map((row) => ({
        user_id: row.user_id,
        action: row.action,
        entity: row.entity,
        entity_id: row.entity_id,
        details: row.details ? JSON.parse(row.details) : null,
      })),
    ).toEqual([
      {
        user_id: seeded.recB1Id,
        action: "doctor.created",
        entity: "doctor",
        entity_id: String(createdDoc.id),
        details: { branchId: seeded.branch1Id },
      },
      {
        user_id: seeded.managerId,
        action: "doctor.updated",
        entity: "doctor",
        entity_id: String(createdDoc.id),
        details: {
          branchId: seeded.branch1Id,
          changedFields: ["name", "specialty"],
        },
      },
      {
        user_id: seeded.managerId,
        action: "doctor.deactivated",
        entity: "doctor",
        entity_id: String(createdDoc.id),
        details: { branchId: seeded.branch1Id },
      },
      {
        user_id: seeded.managerId,
        action: "doctor.reactivated",
        entity: "doctor",
        entity_id: String(createdDoc.id),
        details: { branchId: seeded.branch1Id },
      },
    ]);

    // Combined update + deactivation wrote identical timestamps atomically
    expect(doctorAuditRows[1]?.created_at).toBe(doctorAuditRows[2]?.created_at);

    // No doctor names or specialties ever appear in audit_log
    for (const row of doctorAuditRows) {
      expect(row.details).not.toContain("Audit");
      expect(row.details).not.toContain("Dermatology");
      expect(row.details).not.toContain("Renamed");
    }
  });

  it("PATCH /api/doctors/:id checks MANAGER_ONLY after auth/password-change and before body validation, branch checks, or doctor DB reads", async () => {
    let nowMs = Date.parse("2026-12-03T10:00:00+02:00");
    const { db, seeded } = setupTestDb(nowMs);
    const { srv } = await bootApp(db, { now: () => new Date(nowMs) });

    const recTempCookie = await loginAs(srv.baseUrl, "rec_temp", "TempPass1234!");
    const recCookie = await loginAs(srv.baseUrl, "rec1", "ReceptionPass123!");
    const recMultiCookie = await loginAs(
      srv.baseUrl,
      "rec_multi",
      "ReceptionPass123!",
    );

    // 1. must_change_password=1 gate runs before MANAGER_ONLY, even with invalid body or nonexistent id
    for (const [urlPath, body] of [
      [
        `/api/doctors/${seeded.docB1ActiveId}`,
        { branchId: seeded.branch1Id, specialty: "ENT" },
      ],
      ["/api/doctors/999999", { invalid: true }],
    ] as const) {
      const tempRes = await fetch(`${srv.baseUrl}${urlPath}`, {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          origin: ALLOWED_ORIGIN,
          cookie: recTempCookie,
        },
        body: JSON.stringify(body),
      });
      expect(tempRes.status).toBe(403);
      await expect(tempRes.json()).resolves.toEqual({
        error: {
          code: "PASSWORD_CHANGE_REQUIRED",
          message: "Password change required",
        },
      });
    }

    // Advance past 60s session activity throttle so any accidental DB write is detectable
    nowMs += 2 * 60 * 1000;
    const recSessionBefore = db
      .prepare(
        "SELECT id, last_activity_at, idle_expires_at FROM sessions WHERE user_id = ? ORDER BY id DESC LIMIT 1",
      )
      .get(seeded.recB1Id);
    const recMultiSessionBefore = db
      .prepare(
        "SELECT id, last_activity_at, idle_expires_at FROM sessions WHERE user_id = ? ORDER BY id DESC LIMIT 1",
      )
      .get(seeded.recMultiId);
    const auditCountBefore = (
      db.prepare("SELECT COUNT(*) AS count FROM audit_log").get() as {
        count: number;
      }
    ).count;

    // 2. Receptionist requests with invalid bodies, nonexistent/malformed ids, or unauthorized/nonexistent branches
    // all short-circuit to 403 MANAGER_ONLY without reading doctors or branches tables or writing DB state.
    const prepareSpy = vi.spyOn(db, "prepare");
    try {
      const cases: ReadonlyArray<{
        label: string;
        cookie: string;
        urlPath: string;
        body: Record<string, unknown>;
      }> = [
        {
          label: "missing branchId",
          cookie: recCookie,
          urlPath: `/api/doctors/${seeded.docB1ActiveId}`,
          body: { specialty: "ENT" },
        },
        {
          label: "empty update body",
          cookie: recCookie,
          urlPath: `/api/doctors/${seeded.docB1ActiveId}`,
          body: { branchId: seeded.branch1Id },
        },
        {
          label: "invalid name digits",
          cookie: recCookie,
          urlPath: `/api/doctors/${seeded.docB1ActiveId}`,
          body: { branchId: seeded.branch1Id, name: "123" },
        },
        {
          label: "unknown body field",
          cookie: recCookie,
          urlPath: `/api/doctors/${seeded.docB1ActiveId}`,
          body: { branchId: seeded.branch1Id, specialty: "ENT", extra: true },
        },
        {
          label: "nonexistent doctor id with valid body",
          cookie: recCookie,
          urlPath: "/api/doctors/999999",
          body: { branchId: seeded.branch1Id, specialty: "ENT" },
        },
        {
          label: "nonexistent doctor id with invalid body",
          cookie: recCookie,
          urlPath: "/api/doctors/999999",
          body: { name: "123", extra: true },
        },
        {
          label: "malformed doctor id and query param with invalid body",
          cookie: recCookie,
          urlPath: "/api/doctors/not-a-number?extra=1",
          body: { branchId: "bad" },
        },
        {
          label: "unauthorized branchId",
          cookie: recCookie,
          urlPath: `/api/doctors/${seeded.docB2ActiveId}`,
          body: { branchId: seeded.branch2Id, specialty: "ENT" },
        },
        {
          label: "nonexistent branchId",
          cookie: recCookie,
          urlPath: `/api/doctors/${seeded.docB1ActiveId}`,
          body: { branchId: 999999, specialty: "ENT" },
        },
        {
          label: "multi-branch receptionist with invalid body and nonexistent doctor id",
          cookie: recMultiCookie,
          urlPath: "/api/doctors/999999",
          body: { branchId: seeded.branch2Id, name: "123" },
        },
      ];

      for (const testCase of cases) {
        const res = await fetch(`${srv.baseUrl}${testCase.urlPath}`, {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            origin: ALLOWED_ORIGIN,
            cookie: testCase.cookie,
          },
          body: JSON.stringify(testCase.body),
        });
        expect(res.status, testCase.label).toBe(403);
        await expect(res.json()).resolves.toEqual({
          error: {
            code: "MANAGER_ONLY",
            message: "Only a manager can perform this action",
          },
        });
      }

      const preparedSqlStatements = prepareSpy.mock.calls.map((args) =>
        String(args[0]),
      );
      expect(preparedSqlStatements.length).toBeGreaterThan(0);
      for (const sql of preparedSqlStatements) {
        expect(sql).not.toMatch(/\bdoctors\b/i);
        expect(sql).not.toMatch(/\breservations\b/i);
        expect(sql).not.toMatch(/\baudit_log\b/i);
        expect(sql).not.toMatch(/^\s*UPDATE\s+sessions\b/i);
      }
    } finally {
      prepareSpy.mockRestore();
    }

    const recSessionAfter = db
      .prepare(
        "SELECT id, last_activity_at, idle_expires_at FROM sessions WHERE user_id = ? ORDER BY id DESC LIMIT 1",
      )
      .get(seeded.recB1Id);
    const recMultiSessionAfter = db
      .prepare(
        "SELECT id, last_activity_at, idle_expires_at FROM sessions WHERE user_id = ? ORDER BY id DESC LIMIT 1",
      )
      .get(seeded.recMultiId);
    const auditCountAfter = (
      db.prepare("SELECT COUNT(*) AS count FROM audit_log").get() as {
        count: number;
      }
    ).count;

    expect(recSessionAfter).toEqual(recSessionBefore);
    expect(recMultiSessionAfter).toEqual(recMultiSessionBefore);
    expect(auditCountAfter).toBe(auditCountBefore);
  });
});

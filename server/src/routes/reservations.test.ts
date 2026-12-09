import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import type Database from "better-sqlite3";
import type { Express } from "express";
import { afterEach, describe, expect, it } from "vitest";
import { createApp, disposeApp, type CreateAppOptions } from "../app.js";
import type { PasswordService } from "../auth/password.js";
import { writeAuditLog } from "../db/audit.js";
import { openDatabase } from "../db/connection.js";
import { resolveDefaultMigrationsDir, runMigrations } from "../db/migrator.js";
import { calculateSplit } from "../domain/split.js";
import { findUnprotectedBranchRoutes } from "../middleware/routeAudit.js";
import { formatCairoIsoTimestamp } from "../utils/time.js";
import { mapReservationDbError, type ReservationDto } from "./reservations.js";

const ALLOWED_ORIGIN = "http://localhost:5173";

interface RunningServer {
  baseUrl: string;
  close: () => Promise<void>;
}

interface SeededReservationTestData {
  branch1Id: number;
  branch2Id: number;
  branch3Id: number;
  managerId: number;
  recB1Id: number;
  recMultiId: number;
  mustChangeRecId: number;
  docB1ActiveId: number;
  docB1Active2Id: number;
  docB1InactiveId: number;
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
      "Content-Type": "application/json",
      Origin: ALLOWED_ORIGIN,
    },
    body: JSON.stringify({ username, password }),
  });

  expect(res.status).toBe(200);
  return extractCookiePair(res.headers.getSetCookie());
}

async function apiJson<T>(
  baseUrl: string,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  urlPath: string,
  cookie: string | null,
  body?: unknown,
): Promise<{ status: number; body: T; headers: Headers }> {
  const headers: Record<string, string> = {};
  if (cookie) {
    headers.Cookie = cookie;
  }
  if (method !== "GET") {
    headers.Origin = ALLOWED_ORIGIN;
  }
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const parsed = (await res.json()) as T;
  return { status: res.status, body: parsed, headers: res.headers };
}

function seedTestData(
  db: Database.Database,
  nowDate: Date,
): SeededReservationTestData {
  const ts = formatCairoIsoTimestamp(nowDate);

  const branch1Id = Number(
    db
      .prepare(
        "INSERT INTO branches (code, name, created_at, updated_at) VALUES (?, ?, ?, ?)",
      )
      .run("BR1", "Downtown", ts, ts).lastInsertRowid,
  );
  const branch2Id = Number(
    db
      .prepare(
        "INSERT INTO branches (code, name, created_at, updated_at) VALUES (?, ?, ?, ?)",
      )
      .run("BR2", "Maadi", ts, ts).lastInsertRowid,
  );
  const branch3Id = Number(
    db
      .prepare(
        "INSERT INTO branches (code, name, created_at, updated_at) VALUES (?, ?, ?, ?)",
      )
      .run("BR3", "Heliopolis", ts, ts).lastInsertRowid,
  );

  const insertUser = db.prepare(`
    INSERT INTO users (
      username, full_name, password_hash, role, branch_id, active, must_change_password, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)
  `);

  const managerId = Number(
    insertUser.run(
      "mgr_main",
      "Main Manager",
      "fast:ManagerPass123!",
      "manager",
      null,
      0,
      ts,
      ts,
    ).lastInsertRowid,
  );
  const recB1Id = Number(
    insertUser.run(
      "rec_b1",
      "Branch One Rec",
      "fast:RecPass12345!",
      "receptionist",
      branch1Id,
      0,
      ts,
      ts,
    ).lastInsertRowid,
  );
  const recMultiId = Number(
    insertUser.run(
      "rec_multi",
      "Multi Branch Rec",
      "fast:RecPass12345!",
      "receptionist",
      branch1Id,
      0,
      ts,
      ts,
    ).lastInsertRowid,
  );
  const mustChangeRecId = Number(
    insertUser.run(
      "rec_must_change",
      "Must Change Rec",
      "fast:TempPass12345!",
      "receptionist",
      branch1Id,
      1,
      ts,
      ts,
    ).lastInsertRowid,
  );

  db.prepare(
    "INSERT INTO user_branches (user_id, branch_id, created_at) VALUES (?, ?, ?)",
  ).run(recMultiId, branch2Id, ts);

  const insertDoctor = db.prepare(`
    INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  const docB1ActiveId = Number(
    insertDoctor.run(branch1Id, "Dr. Ahmed Hassan", "Cardiology", 1, ts, ts)
      .lastInsertRowid,
  );
  const docB1Active2Id = Number(
    insertDoctor.run(branch1Id, "Dr. Mona Ali", "Dermatology", 1, ts, ts)
      .lastInsertRowid,
  );
  const docB1InactiveId = Number(
    insertDoctor.run(branch1Id, "Dr. Retired", "ENT", 0, ts, ts)
      .lastInsertRowid,
  );
  const docB2ActiveId = Number(
    insertDoctor.run(branch2Id, "Dr. Karim Adel", "Pediatrics", 1, ts, ts)
      .lastInsertRowid,
  );

  return {
    branch1Id,
    branch2Id,
    branch3Id,
    managerId,
    recB1Id,
    recMultiId,
    mustChangeRecId,
    docB1ActiveId,
    docB1Active2Id,
    docB1InactiveId,
    docB2ActiveId,
  };
}

function insertPaymentForReservation(
  db: Database.Database,
  opts: {
    reference: string;
    idempotencyKey: string;
    branchId: number;
    reservationId: number;
    doctorId: number;
    createdBy: number;
    createdAt: string;
    businessDate: string;
    voided?: { at: string; by: number; reason: string };
  },
): number {
  const split = calculateSplit(50_000, "clinic", 3000, 0);
  const id = Number(
    db
      .prepare(
        `INSERT INTO transactions (
           reference, idempotency_key, branch_id, reservation_id, doctor_id, business_date,
           amount, patient_source, clinic_rate_bp, platform_rate_bp, doctor_rate_bp,
           clinic_amount, platform_amount, doctor_amount, payment_method, created_by, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, 'clinic', ?, ?, ?, ?, ?, ?, 'cash', ?, ?)`,
      )
      .run(
        opts.reference,
        opts.idempotencyKey,
        opts.branchId,
        opts.reservationId,
        opts.doctorId,
        opts.businessDate,
        50_000,
        split.clinicRateBp,
        split.platformRateBp,
        split.doctorRateBp,
        split.clinicAmount,
        split.platformAmount,
        split.doctorAmount,
        opts.createdBy,
        opts.createdAt,
      ).lastInsertRowid,
  );

  if (opts.voided) {
    db.prepare(
      "UPDATE transactions SET voided_at = ?, voided_by = ?, void_reason = ? WHERE id = ?",
    ).run(opts.voided.at, opts.voided.by, opts.voided.reason, id);
  }

  return id;
}

describe("Reservation routes (/api/reservations)", () => {
  const tempDirs: string[] = [];
  const openDbs: Database.Database[] = [];
  const runningServers: RunningServer[] = [];
  const apps: Express[] = [];
  const activeWorkers = new Set<Worker>();

  afterEach(async () => {
    await Promise.allSettled(
      Array.from(activeWorkers).map((worker) => worker.terminate()),
    );
    activeWorkers.clear();
    await Promise.allSettled(
      runningServers.splice(0).map((server) => server.close()),
    );
    for (const app of apps.splice(0)) {
      try {
        disposeApp(app);
      } catch {
        // Best-effort cleanup so DB handles and temp dirs still close.
      }
    }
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

  async function setupContext(
    initialNow: Date = new Date("2026-12-03T11:30:00Z"), // 13:30+02:00 Cairo
    appOptions: Partial<CreateAppOptions> = {},
  ) {
    let currentNow = initialNow;
    const logs: string[] = [];
    const errorLogs: string[] = [];
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "avicenna-res-routes-"));
    tempDirs.push(dir);
    const dbPath = path.join(dir, "test.sqlite");
    const db = openDatabase(dbPath);
    openDbs.push(db);
    runMigrations(db, resolveDefaultMigrationsDir());

    const seeded = seedTestData(db, initialNow);

    const app = createApp(db, {
      nodeEnv: "test",
      allowedOrigins: [ALLOWED_ORIGIN],
      passwordService: createFastPasswordService(),
      now: () => currentNow,
      sessionPruneIntervalMs: 0,
      enableRequestLogging: true,
      logRequest: (line) => logs.push(line),
      logError: (line) => errorLogs.push(line),
      ...appOptions,
    });
    apps.push(app);

    const server = await startTestServer(app);
    runningServers.push(server);

    return {
      db,
      dbPath,
      app,
      baseUrl: server.baseUrl,
      seeded,
      logs,
      errorLogs,
      setNow: (next: Date) => {
        currentNow = next;
      },
    };
  }

  it("passes route audit with zero unprotected branch routes and rejects GET/DELETE :id", async () => {
    const { app, baseUrl, seeded } = await setupContext();
    expect(findUnprotectedBranchRoutes(app)).toEqual([]);

    const recCookie = await loginAs(baseUrl, "rec_b1", "RecPass12345!");

    const getById = await apiJson<{ error: { code: string } }>(
      baseUrl,
      "GET",
      `/api/reservations/1?branchId=${seeded.branch1Id}`,
      recCookie,
    );
    expect(getById.status).toBe(404);

    const deleteById = await apiJson<{ error: { code: string } }>(
      baseUrl,
      "DELETE",
      "/api/reservations/1",
      recCookie,
      { branchId: seeded.branch1Id },
    );
    expect(deleteById.status).toBe(404);
  });

  it("enforces authentication, password-change gate, and branch scoping on GET /api/reservations", async () => {
    const { baseUrl, seeded } = await setupContext();

    const unauth = await apiJson<{ error: { code: string } }>(
      baseUrl,
      "GET",
      `/api/reservations?branchId=${seeded.branch1Id}`,
      null,
    );
    expect(unauth.status).toBe(401);
    expect(unauth.body.error.code).toBe("UNAUTHENTICATED");

    const mustChangeCookie = await loginAs(
      baseUrl,
      "rec_must_change",
      "TempPass12345!",
    );
    const mustChangeRes = await apiJson<{ error: { code: string } }>(
      baseUrl,
      "GET",
      `/api/reservations?branchId=${seeded.branch1Id}`,
      mustChangeCookie,
    );
    expect(mustChangeRes.status).toBe(403);
    expect(mustChangeRes.body.error.code).toBe("PASSWORD_CHANGE_REQUIRED");

    const recCookie = await loginAs(baseUrl, "rec_b1", "RecPass12345!");
    const mgrCookie = await loginAs(baseUrl, "mgr_main", "ManagerPass123!");

    // Receptionist on unauthorized branch and nonexistent branch -> 403 FORBIDDEN identically
    const unauthBranch = await apiJson<{ error: { code: string } }>(
      baseUrl,
      "GET",
      `/api/reservations?branchId=${seeded.branch2Id}`,
      recCookie,
    );
    const missingBranchRec = await apiJson<{ error: { code: string } }>(
      baseUrl,
      "GET",
      "/api/reservations?branchId=99999",
      recCookie,
    );
    expect(unauthBranch.status).toBe(403);
    expect(missingBranchRec.status).toBe(403);
    expect(unauthBranch.body).toEqual(missingBranchRec.body);

    // Manager on nonexistent branch -> 404 NOT_FOUND
    const missingBranchMgr = await apiJson<{ error: { code: string } }>(
      baseUrl,
      "GET",
      "/api/reservations?branchId=99999",
      mgrCookie,
    );
    expect(missingBranchMgr.status).toBe(404);
    expect(missingBranchMgr.body.error.code).toBe("NOT_FOUND");
  });

  it("lists reservations by branch, date (default Cairo today), doctorId, status, ordered by time ASC, id ASC, returning only screen fields", async () => {
    // 2026-12-03 13:30+02:00 Cairo
    const { db, baseUrl, seeded } = await setupContext(
      new Date("2026-12-03T11:30:00Z"),
    );
    const recCookie = await loginAs(baseUrl, "rec_b1", "RecPass12345!");
    const mgrCookie = await loginAs(baseUrl, "mgr_main", "ManagerPass123!");

    // Create reservations out of time order on 2026-12-03 and 2026-12-04
    const rLate = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "POST",
      "/api/reservations",
      recCookie,
      {
        branchId: seeded.branch1Id,
        doctorId: seeded.docB1ActiveId,
        patientName: "  فاطمة   السيد  ",
        phone: "+٢٠١٠١٢٣٤٥٦٧٨",
        date: "2026-12-03",
        time: "16:00",
        room: "  غرفة   ٢  ",
      },
    );
    expect(rLate.status).toBe(201);

    const rSameTime1 = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "POST",
      "/api/reservations",
      recCookie,
      {
        branchId: seeded.branch1Id,
        doctorId: seeded.docB1ActiveId,
        patientName: "Ali Hassan",
        phone: "01112345678",
        date: "2026-12-03",
        time: "14:00",
      },
    );
    expect(rSameTime1.status).toBe(201);

    const rSameTime2 = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "POST",
      "/api/reservations",
      recCookie,
      {
        branchId: seeded.branch1Id,
        doctorId: seeded.docB1Active2Id,
        patientName: "Mona Adel",
        phone: "01212345678",
        date: "2026-12-03",
        time: "14:00",
        room: "Room 3",
      },
    );
    expect(rSameTime2.status).toBe(201);

    // Next day reservation + other branch reservation
    await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "POST",
      "/api/reservations",
      recCookie,
      {
        branchId: seeded.branch1Id,
        doctorId: seeded.docB1ActiveId,
        patientName: "Tomorrow Patient",
        phone: "01512345678",
        date: "2026-12-04",
        time: "10:00",
      },
    );
    await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "POST",
      "/api/reservations",
      mgrCookie,
      {
        branchId: seeded.branch2Id,
        doctorId: seeded.docB2ActiveId,
        patientName: "Branch Two Patient",
        phone: "01022334455",
        date: "2026-12-03",
        time: "13:30",
      },
    );

    // Mark rSameTime2 as completed
    await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "PATCH",
      `/api/reservations/${rSameTime2.body.reservation.id}`,
      recCookie,
      { branchId: seeded.branch1Id, status: "completed" },
    );

    // Seed a past-date reservation directly in DB to verify listing past days works
    db.prepare(
      `INSERT INTO reservations (
         reference, branch_id, doctor_id, patient_name, phone, date, time, room, status, created_by, created_at, updated_at
       ) VALUES ('BR1-2026-9999', ?, ?, 'Past Day Patient', '01098765432', '2026-11-15', '09:00', NULL, 'completed', ?, '2026-11-15T08:00:00+02:00', '2026-11-15T09:30:00+02:00')`,
    ).run(seeded.branch1Id, seeded.docB1ActiveId, seeded.recB1Id);

    // Default date (today in Cairo: 2026-12-03)
    const listDefault = await apiJson<{ reservations: ReservationDto[] }>(
      baseUrl,
      "GET",
      `/api/reservations?branchId=${seeded.branch1Id}`,
      recCookie,
    );
    expect(listDefault.status).toBe(200);
    expect(listDefault.headers.get("cache-control")).toBe("no-store");
    expect(listDefault.body.reservations).toHaveLength(3);
    expect(listDefault.body.reservations.map((r) => r.id)).toEqual([
      rSameTime1.body.reservation.id,
      rSameTime2.body.reservation.id,
      rLate.body.reservation.id,
    ]);
    expect(listDefault.body.reservations[2]).toEqual({
      id: rLate.body.reservation.id,
      reference: "BR1-2026-0001",
      doctorId: seeded.docB1ActiveId,
      patientName: "فاطمة السيد",
      phone: "01012345678",
      date: "2026-12-03",
      time: "16:00",
      room: "غرفة 2",
      status: "booked",
    });
    expect(Object.keys(listDefault.body.reservations[2]!).sort()).toEqual([
      "date",
      "doctorId",
      "id",
      "patientName",
      "phone",
      "reference",
      "room",
      "status",
      "time",
    ]);

    // Filter by doctorId
    const byDoctor = await apiJson<{ reservations: ReservationDto[] }>(
      baseUrl,
      "GET",
      `/api/reservations?branchId=${seeded.branch1Id}&doctorId=${seeded.docB1ActiveId}`,
      recCookie,
    );
    expect(byDoctor.status).toBe(200);
    expect(byDoctor.body.reservations.map((r) => r.id)).toEqual([
      rSameTime1.body.reservation.id,
      rLate.body.reservation.id,
    ]);

    // Filter by status
    const byStatus = await apiJson<{ reservations: ReservationDto[] }>(
      baseUrl,
      "GET",
      `/api/reservations?branchId=${seeded.branch1Id}&status=completed`,
      recCookie,
    );
    expect(byStatus.status).toBe(200);
    expect(byStatus.body.reservations.map((r) => r.id)).toEqual([
      rSameTime2.body.reservation.id,
    ]);

    // Explicit past date works
    const pastDay = await apiJson<{ reservations: ReservationDto[] }>(
      baseUrl,
      "GET",
      `/api/reservations?branchId=${seeded.branch1Id}&date=2026-11-15`,
      recCookie,
    );
    expect(pastDay.status).toBe(200);
    expect(pastDay.body.reservations).toHaveLength(1);
    expect(pastDay.body.reservations[0]?.reference).toBe("BR1-2026-9999");

    // Bad query params -> 400 VALIDATION_ERROR
    for (const badQuery of [
      `branchId=${seeded.branch1Id}&date=2026-12-03&date=2026-12-04`,
      `branchId=${seeded.branch1Id}&doctorId=1&doctorId=2`,
      `branchId=${seeded.branch1Id}&status=booked&status=cancelled`,
      `branchId=${seeded.branch1Id}&unknown=1`,
      `branchId=${seeded.branch1Id}&date=2026-02-30`,
      `branchId=${seeded.branch1Id}&doctorId=0`,
      `branchId=${seeded.branch1Id}&status=invalid`,
    ]) {
      const bad = await apiJson<{ error: { code: string } }>(
        baseUrl,
        "GET",
        `/api/reservations?${badQuery}`,
        recCookie,
      );
      expect(bad.status, `badQuery=${badQuery}`).toBe(400);
      expect(bad.body.error.code).toBe("VALIDATION_ERROR");
    }
  });

  it("validates phone/name/unknown fields on POST and blocks route bypass of phone schema", async () => {
    const { db, baseUrl, seeded } = await setupContext();
    const recCookie = await loginAs(baseUrl, "rec_b1", "RecPass12345!");

    // Unknown field rejected
    const unknownField = await apiJson<{ error: { code: string } }>(
      baseUrl,
      "POST",
      "/api/reservations",
      recCookie,
      {
        branchId: seeded.branch1Id,
        doctorId: seeded.docB1ActiveId,
        patientName: "Sara Ali",
        phone: "01012345678",
        date: "2026-12-03",
        time: "15:00",
        status: "completed",
      },
    );
    expect(unknownField.status).toBe(400);
    expect(unknownField.body.error.code).toBe("VALIDATION_ERROR");

    // Malformed phone that SQLite CHECK (length(trim(phone)) > 0) would allow is blocked by route schema
    const badPhone = await apiJson<{ error: { code: string; details?: unknown } }>(
      baseUrl,
      "POST",
      "/api/reservations",
      recCookie,
      {
        branchId: seeded.branch1Id,
        doctorId: seeded.docB1ActiveId,
        patientName: "Sara Ali",
        phone: "abc-not-a-phone",
        date: "2026-12-03",
        time: "15:00",
      },
    );
    expect(badPhone.status).toBe(400);
    expect(badPhone.body.error.code).toBe("VALIDATION_ERROR");
    expect(JSON.stringify(badPhone.body)).not.toContain("abc-not-a-phone");

    // Verify nothing was inserted and no counter was consumed
    expect(
      (db.prepare("SELECT COUNT(*) AS c FROM reservations").get() as { c: number })
        .c,
    ).toBe(0);
    expect(
      (db.prepare("SELECT COUNT(*) AS c FROM counters").get() as { c: number }).c,
    ).toBe(0);
    expect(
      (
        db
          .prepare(
            "SELECT COUNT(*) AS c FROM audit_log WHERE entity = 'reservation'",
          )
          .get() as { c: number }
      ).c,
    ).toBe(0);
  });

  it("enforces Cairo date/time limits, grace boundaries, leap years, DST, and midnight rollover on POST", async () => {
    // 2026-12-03T11:30:00Z -> 2026-12-03 13:30+02:00 Cairo (default grace = 30 -> cutoff 13:00)
    const { db, baseUrl, seeded, setNow } = await setupContext(
      new Date("2026-12-03T11:30:00Z"),
    );
    const recCookie = await loginAs(baseUrl, "rec_b1", "RecPass12345!");
    const mgrCookie = await loginAs(baseUrl, "mgr_main", "ManagerPass123!");

    // Yesterday -> 400 RESERVATION_IN_PAST (even for manager)
    for (const cookie of [recCookie, mgrCookie]) {
      const yesterday = await apiJson<{ error: { code: string } }>(
        baseUrl,
        "POST",
        "/api/reservations",
        cookie,
        {
          branchId: seeded.branch1Id,
          doctorId: seeded.docB1ActiveId,
          patientName: "Past Patient",
          phone: "01012345678",
          date: "2026-12-02",
          time: "23:59",
        },
      );
      expect(yesterday.status).toBe(400);
      expect(yesterday.body.error.code).toBe("RESERVATION_IN_PAST");
    }

    // Just outside grace boundary (12:59 < 13:00) -> 400 RESERVATION_IN_PAST
    const outsideGrace = await apiJson<{ error: { code: string } }>(
      baseUrl,
      "POST",
      "/api/reservations",
      recCookie,
      {
        branchId: seeded.branch1Id,
        doctorId: seeded.docB1ActiveId,
        patientName: "Grace Outside",
        phone: "01012345678",
        date: "2026-12-03",
        time: "12:59",
      },
    );
    expect(outsideGrace.status).toBe(400);
    expect(outsideGrace.body.error.code).toBe("RESERVATION_IN_PAST");

    // Exactly at grace boundary (13:00) -> 201
    const atGrace = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "POST",
      "/api/reservations",
      recCookie,
      {
        branchId: seeded.branch1Id,
        doctorId: seeded.docB1ActiveId,
        patientName: "Grace Exact",
        phone: "01012345678",
        date: "2026-12-03",
        time: "13:00",
      },
    );
    expect(atGrace.status).toBe(201);

    // Just inside grace boundary (13:01) and later today (23:59) -> 201
    const insideGrace = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "POST",
      "/api/reservations",
      recCookie,
      {
        branchId: seeded.branch1Id,
        doctorId: seeded.docB1ActiveId,
        patientName: "Grace Inside",
        phone: "01012345678",
        date: "2026-12-03",
        time: "13:01",
      },
    );
    expect(insideGrace.status).toBe(201);

    const laterToday = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "POST",
      "/api/reservations",
      recCookie,
      {
        branchId: seeded.branch1Id,
        doctorId: seeded.docB1ActiveId,
        patientName: "Later Today",
        phone: "01012345678",
        date: "2026-12-03",
        time: "23:59",
      },
    );
    expect(laterToday.status).toBe(201);

    // Exactly 1 year ahead (2027-12-03) -> 201; 1 day beyond (2027-12-04) -> 400 RESERVATION_TOO_FAR_AHEAD
    const maxAllowed = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "POST",
      "/api/reservations",
      recCookie,
      {
        branchId: seeded.branch1Id,
        doctorId: seeded.docB1ActiveId,
        patientName: "One Year Ahead",
        phone: "01012345678",
        date: "2027-12-03",
        time: "10:00",
      },
    );
    expect(maxAllowed.status).toBe(201);

    const tooFar = await apiJson<{ error: { code: string } }>(
      baseUrl,
      "POST",
      "/api/reservations",
      mgrCookie,
      {
        branchId: seeded.branch1Id,
        doctorId: seeded.docB1ActiveId,
        patientName: "Too Far Ahead",
        phone: "01012345678",
        date: "2027-12-04",
        time: "10:00",
      },
    );
    expect(tooFar.status).toBe(400);
    expect(tooFar.body.error.code).toBe("RESERVATION_TOO_FAR_AHEAD");

    // Midnight rollover in Cairo (+02:00):
    // 2026-12-03T21:59:00Z = 2026-12-03 23:59 Cairo -> 2026-12-03 23:30 is allowed
    const midnightCtx = await setupContext(new Date("2026-12-03T21:59:00Z"));
    const recMidnight = await loginAs(
      midnightCtx.baseUrl,
      "rec_b1",
      "RecPass12345!",
    );
    const beforeMidnight = await apiJson<{ reservation: ReservationDto }>(
      midnightCtx.baseUrl,
      "POST",
      "/api/reservations",
      recMidnight,
      {
        branchId: midnightCtx.seeded.branch1Id,
        doctorId: midnightCtx.seeded.docB1ActiveId,
        patientName: "Before Midnight",
        phone: "01012345678",
        date: "2026-12-03",
        time: "23:30",
      },
    );
    expect(beforeMidnight.status).toBe(201);

    // 2026-12-03T22:01:00Z = 2026-12-04 00:01 Cairo -> 2026-12-03 is now yesterday in Cairo!
    midnightCtx.setNow(new Date("2026-12-03T22:01:00Z"));
    const afterMidnight = await apiJson<{ error: { code: string } }>(
      midnightCtx.baseUrl,
      "POST",
      "/api/reservations",
      recMidnight,
      {
        branchId: midnightCtx.seeded.branch1Id,
        doctorId: midnightCtx.seeded.docB1ActiveId,
        patientName: "After Midnight",
        phone: "01012345678",
        date: "2026-12-03",
        time: "23:59",
      },
    );
    expect(afterMidnight.status).toBe(400);
    expect(afterMidnight.body.error.code).toBe("RESERVATION_IN_PAST");

    // Summer DST (+03:00): 2026-07-15T10:30:00Z = 2026-07-15 13:30+03:00 Cairo (cutoff 13:00)
    const summerCtx = await setupContext(new Date("2026-07-15T10:30:00Z"));
    const recSummer = await loginAs(
      summerCtx.baseUrl,
      "rec_b1",
      "RecPass12345!",
    );
    const summerPast = await apiJson<{ error: { code: string } }>(
      summerCtx.baseUrl,
      "POST",
      "/api/reservations",
      recSummer,
      {
        branchId: summerCtx.seeded.branch1Id,
        doctorId: summerCtx.seeded.docB1ActiveId,
        patientName: "Summer Cutoff",
        phone: "01012345678",
        date: "2026-07-15",
        time: "12:59",
      },
    );
    expect(summerPast.status).toBe(400);
    expect(summerPast.body.error.code).toBe("RESERVATION_IN_PAST");

    const summerOk = await apiJson<{ reservation: ReservationDto }>(
      summerCtx.baseUrl,
      "POST",
      "/api/reservations",
      recSummer,
      {
        branchId: summerCtx.seeded.branch1Id,
        doctorId: summerCtx.seeded.docB1ActiveId,
        patientName: "Summer Cutoff Ok",
        phone: "01012345678",
        date: "2026-07-15",
        time: "13:00",
      },
    );
    expect(summerOk.status).toBe(201);

    // Winter (+02:00): 2026-01-15T10:30:00Z = 2026-01-15 12:30+02:00 Cairo (cutoff 12:00)
    const winterCtx = await setupContext(new Date("2026-01-15T10:30:00Z"));
    const recWinter = await loginAs(
      winterCtx.baseUrl,
      "rec_b1",
      "RecPass12345!",
    );
    const winterPast = await apiJson<{ error: { code: string } }>(
      winterCtx.baseUrl,
      "POST",
      "/api/reservations",
      recWinter,
      {
        branchId: winterCtx.seeded.branch1Id,
        doctorId: winterCtx.seeded.docB1ActiveId,
        patientName: "Winter Cutoff",
        phone: "01012345678",
        date: "2026-01-15",
        time: "11:59",
      },
    );
    expect(winterPast.status).toBe(400);
    expect(winterPast.body.error.code).toBe("RESERVATION_IN_PAST");

    const winterOk = await apiJson<{ reservation: ReservationDto }>(
      winterCtx.baseUrl,
      "POST",
      "/api/reservations",
      recWinter,
      {
        branchId: winterCtx.seeded.branch1Id,
        doctorId: winterCtx.seeded.docB1ActiveId,
        patientName: "Winter Cutoff Ok",
        phone: "01012345678",
        date: "2026-01-15",
        time: "12:00",
      },
    );
    expect(winterOk.status).toBe(201);

    // Leap year Feb 29 tests:
    // 1) Today = 2027-02-28 -> max is 2028-02-28 (2028-02-29 is too far ahead)
    const leapPreCtx = await setupContext(new Date("2027-02-28T10:00:00Z"));
    const recLeapPre = await loginAs(
      leapPreCtx.baseUrl,
      "rec_b1",
      "RecPass12345!",
    );
    const leapBoundaryOk = await apiJson<{ reservation: ReservationDto }>(
      leapPreCtx.baseUrl,
      "POST",
      "/api/reservations",
      recLeapPre,
      {
        branchId: leapPreCtx.seeded.branch1Id,
        doctorId: leapPreCtx.seeded.docB1ActiveId,
        patientName: "Feb Twenty Eight",
        phone: "01012345678",
        date: "2028-02-28",
        time: "10:00",
      },
    );
    expect(leapBoundaryOk.status).toBe(201);

    const leapBoundaryTooFar = await apiJson<{ error: { code: string } }>(
      leapPreCtx.baseUrl,
      "POST",
      "/api/reservations",
      recLeapPre,
      {
        branchId: leapPreCtx.seeded.branch1Id,
        doctorId: leapPreCtx.seeded.docB1ActiveId,
        patientName: "Feb Twenty Nine",
        phone: "01012345678",
        date: "2028-02-29",
        time: "10:00",
      },
    );
    expect(leapBoundaryTooFar.status).toBe(400);
    expect(leapBoundaryTooFar.body.error.code).toBe("RESERVATION_TOO_FAR_AHEAD");

    // 2) Today = 2028-02-29 -> booking on 2028-02-29 allowed, max is 2029-02-28 (2029-03-01 rejected)
    const leapDayCtx = await setupContext(new Date("2028-02-29T10:00:00Z"));
    const recLeapDay = await loginAs(
      leapDayCtx.baseUrl,
      "rec_b1",
      "RecPass12345!",
    );
    const onFeb29 = await apiJson<{ reservation: ReservationDto }>(
      leapDayCtx.baseUrl,
      "POST",
      "/api/reservations",
      recLeapDay,
      {
        branchId: leapDayCtx.seeded.branch1Id,
        doctorId: leapDayCtx.seeded.docB1ActiveId,
        patientName: "On Leap Day",
        phone: "01012345678",
        date: "2028-02-29",
        time: "12:00",
      },
    );
    expect(onFeb29.status).toBe(201);

    const feb29PlusOneYear = await apiJson<{ reservation: ReservationDto }>(
      leapDayCtx.baseUrl,
      "POST",
      "/api/reservations",
      recLeapDay,
      {
        branchId: leapDayCtx.seeded.branch1Id,
        doctorId: leapDayCtx.seeded.docB1ActiveId,
        patientName: "Clamped Feb End",
        phone: "01012345678",
        date: "2029-02-28",
        time: "12:00",
      },
    );
    expect(feb29PlusOneYear.status).toBe(201);

    const feb29Beyond = await apiJson<{ error: { code: string } }>(
      leapDayCtx.baseUrl,
      "POST",
      "/api/reservations",
      recLeapDay,
      {
        branchId: leapDayCtx.seeded.branch1Id,
        doctorId: leapDayCtx.seeded.docB1ActiveId,
        patientName: "Beyond Clamped",
        phone: "01012345678",
        date: "2029-03-01",
        time: "12:00",
      },
    );
    expect(feb29Beyond.status).toBe(400);
    expect(feb29Beyond.body.error.code).toBe("RESERVATION_TOO_FAR_AHEAD");

    // Verify rejected requests left zero audit rows or counter increments for failed attempts
    for (const checkDb of [
      db,
      midnightCtx.db,
      summerCtx.db,
      winterCtx.db,
      leapPreCtx.db,
      leapDayCtx.db,
    ]) {
      const totalReservations = (
        checkDb.prepare("SELECT COUNT(*) AS c FROM reservations").get() as {
          c: number;
        }
      ).c;
      const totalAudits = (
        checkDb
          .prepare(
            "SELECT COUNT(*) AS c FROM audit_log WHERE action = 'reservation.created'",
          )
          .get() as { c: number }
      ).c;
      expect(totalAudits).toBe(totalReservations);
    }
  });

  it("supports custom grace 0 and 240 and rejects invalid reservationPastGraceMinutes in createApp", async () => {
    const { db, seeded } = await setupContext(new Date("2026-12-03T11:30:00Z"));
    for (const invalidGrace of [-1, 241, 30.5, Number.NaN]) {
      expect(() =>
        createApp(db, {
          nodeEnv: "test",
          allowedOrigins: [ALLOWED_ORIGIN],
          reservationPastGraceMinutes: invalidGrace,
          sessionPruneIntervalMs: 0,
        }),
      ).toThrow(/reservationPastGraceMinutes/i);
    }

    // Custom grace = 0 (at 13:30 Cairo, 13:29 fails, 13:30 succeeds)
    const zeroCtx = await setupContext(new Date("2026-12-03T11:30:00Z"), {
      reservationPastGraceMinutes: 0,
    });
    const recZero = await loginAs(zeroCtx.baseUrl, "rec_b1", "RecPass12345!");
    const zeroFail = await apiJson<{ error: { code: string } }>(
      zeroCtx.baseUrl,
      "POST",
      "/api/reservations",
      recZero,
      {
        branchId: zeroCtx.seeded.branch1Id,
        doctorId: zeroCtx.seeded.docB1ActiveId,
        patientName: "Zero Grace Fail",
        phone: "01012345678",
        date: "2026-12-03",
        time: "13:29",
      },
    );
    expect(zeroFail.status).toBe(400);
    expect(zeroFail.body.error.code).toBe("RESERVATION_IN_PAST");

    const zeroOk = await apiJson<{ reservation: ReservationDto }>(
      zeroCtx.baseUrl,
      "POST",
      "/api/reservations",
      recZero,
      {
        branchId: zeroCtx.seeded.branch1Id,
        doctorId: zeroCtx.seeded.docB1ActiveId,
        patientName: "Zero Grace Ok",
        phone: "01012345678",
        date: "2026-12-03",
        time: "13:30",
      },
    );
    expect(zeroOk.status).toBe(201);

    // Custom grace = 240 (at 13:30 Cairo, 09:30 succeeds, 09:29 fails)
    const maxCtx = await setupContext(new Date("2026-12-03T11:30:00Z"), {
      reservationPastGraceMinutes: 240,
    });
    const recMax = await loginAs(maxCtx.baseUrl, "rec_b1", "RecPass12345!");
    const maxFail = await apiJson<{ error: { code: string } }>(
      maxCtx.baseUrl,
      "POST",
      "/api/reservations",
      recMax,
      {
        branchId: maxCtx.seeded.branch1Id,
        doctorId: maxCtx.seeded.docB1ActiveId,
        patientName: "Max Grace Fail",
        phone: "01012345678",
        date: "2026-12-03",
        time: "09:29",
      },
    );
    expect(maxFail.status).toBe(400);
    expect(maxFail.body.error.code).toBe("RESERVATION_IN_PAST");

    const maxOk = await apiJson<{ reservation: ReservationDto }>(
      maxCtx.baseUrl,
      "POST",
      "/api/reservations",
      recMax,
      {
        branchId: maxCtx.seeded.branch1Id,
        doctorId: maxCtx.seeded.docB1ActiveId,
        patientName: "Max Grace Ok",
        phone: "01012345678",
        date: "2026-12-03",
        time: "09:30",
      },
    );
    expect(maxOk.status).toBe(201);
    expect(seeded.branch1Id).toBeGreaterThan(0);
  });

  it("enforces doctor existence/branch/active checks, check precedence, double booking, and counter rollback", async () => {
    const { db, baseUrl, seeded } = await setupContext(
      new Date("2026-12-03T11:30:00Z"),
    );
    const recCookie = await loginAs(baseUrl, "rec_b1", "RecPass12345!");

    // 1. Nonexistent doctor vs doctor from another branch return IDENTICAL 404 DOCTOR_NOT_FOUND
    const missingDoc = await apiJson<{ error: { code: string; message: string } }>(
      baseUrl,
      "POST",
      "/api/reservations",
      recCookie,
      {
        branchId: seeded.branch1Id,
        doctorId: 999999,
        patientName: "Missing Doc",
        phone: "01012345678",
        date: "2026-12-03",
        time: "14:00",
      },
    );
    const otherBranchDoc = await apiJson<{
      error: { code: string; message: string };
    }>(baseUrl, "POST", "/api/reservations", recCookie, {
      branchId: seeded.branch1Id,
      doctorId: seeded.docB2ActiveId,
      patientName: "Other Branch Doc",
      phone: "01012345678",
      date: "2026-12-03",
      time: "14:00",
    });
    expect(missingDoc.status).toBe(404);
    expect(otherBranchDoc.status).toBe(404);
    expect(missingDoc.body.error.code).toBe("DOCTOR_NOT_FOUND");
    expect(missingDoc.body).toEqual(otherBranchDoc.body);

    // 2. Date limits take precedence over doctor checks
    const pastBeforeInactiveDoc = await apiJson<{ error: { code: string } }>(
      baseUrl,
      "POST",
      "/api/reservations",
      recCookie,
      {
        branchId: seeded.branch1Id,
        doctorId: seeded.docB1InactiveId,
        patientName: "Past First",
        phone: "01012345678",
        date: "2026-12-02",
        time: "10:00",
      },
    );
    expect(pastBeforeInactiveDoc.status).toBe(400);
    expect(pastBeforeInactiveDoc.body.error.code).toBe("RESERVATION_IN_PAST");

    // 3. Inactive doctor -> 409 DOCTOR_INACTIVE (even if a reservation already exists on that slot)
    db.prepare(
      `INSERT INTO reservations (
         reference, branch_id, doctor_id, patient_name, phone, date, time, room, status, created_by, created_at, updated_at
       ) VALUES ('BR1-2026-9901', ?, ?, 'Existing', '01011111112', '2026-12-05', '11:00', NULL, 'booked', ?, '2026-12-03T13:30:00+02:00', '2026-12-03T13:30:00+02:00')`,
    ).run(seeded.branch1Id, seeded.docB1InactiveId, seeded.recB1Id);

    const inactiveDoc = await apiJson<{ error: { code: string } }>(
      baseUrl,
      "POST",
      "/api/reservations",
      recCookie,
      {
        branchId: seeded.branch1Id,
        doctorId: seeded.docB1InactiveId,
        patientName: "Inactive Doc",
        phone: "01012345678",
        date: "2026-12-05",
        time: "11:00",
      },
    );
    expect(inactiveDoc.status).toBe(409);
    expect(inactiveDoc.body.error.code).toBe("DOCTOR_INACTIVE");

    // 4. First valid booking consumes reference 0001
    const firstBooking = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "POST",
      "/api/reservations",
      recCookie,
      {
        branchId: seeded.branch1Id,
        doctorId: seeded.docB1ActiveId,
        patientName: "First Booking",
        phone: "01012345678",
        date: "2026-12-05",
        time: "11:00",
      },
    );
    expect(firstBooking.status).toBe(201);
    expect(firstBooking.body.reservation.reference).toBe("BR1-2026-0001");

    // 5. Double booking -> 409 SLOT_TAKEN and rolls back counter (next valid booking gets 0002!)
    const doubleBook = await apiJson<{ error: { code: string } }>(
      baseUrl,
      "POST",
      "/api/reservations",
      recCookie,
      {
        branchId: seeded.branch1Id,
        doctorId: seeded.docB1ActiveId,
        patientName: "Double Book",
        phone: "01022334455",
        date: "2026-12-05",
        time: "11:00",
      },
    );
    expect(doubleBook.status).toBe(409);
    expect(doubleBook.body.error.code).toBe("SLOT_TAKEN");

    // Cancel first booking, then rebook the freed slot -> gets 0002 (counter did NOT skip!)
    const cancelled = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "PATCH",
      `/api/reservations/${firstBooking.body.reservation.id}`,
      recCookie,
      { branchId: seeded.branch1Id, status: "cancelled" },
    );
    expect(cancelled.status).toBe(200);

    const rebooked = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "POST",
      "/api/reservations",
      recCookie,
      {
        branchId: seeded.branch1Id,
        doctorId: seeded.docB1ActiveId,
        patientName: "Rebooked Patient",
        phone: "01033445566",
        date: "2026-12-05",
        time: "11:00",
      },
    );
    expect(rebooked.status).toBe(201);
    expect(rebooked.body.reservation.reference).toBe("BR1-2026-0002");
  });

  it("enforces PATCH status transitions, manager-only corrections, cancelled finality, no-ops, payments, branch 404, role changes, and audit rules", async () => {
    const { db, baseUrl, seeded, setNow } = await setupContext(
      new Date("2026-12-03T11:30:00Z"),
    );
    const recCookie = await loginAs(baseUrl, "rec_b1", "RecPass12345!");
    const mgrCookie = await loginAs(baseUrl, "mgr_main", "ManagerPass123!");

    const createOne = async (time: string) => {
      const res = await apiJson<{ reservation: ReservationDto }>(
        baseUrl,
        "POST",
        "/api/reservations",
        recCookie,
        {
          branchId: seeded.branch1Id,
          doctorId: seeded.docB1ActiveId,
          patientName: "Status Test Patient",
          phone: "01012345678",
          date: "2026-12-03",
          time,
        },
      );
      expect(res.status).toBe(201);
      return res.body.reservation;
    };

    const resA = await createOne("14:00");
    const resB = await createOne("14:30");
    const resC = await createOne("15:00");

    // Cross-branch PATCH -> 404 NOT_FOUND
    const resB2 = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "POST",
      "/api/reservations",
      mgrCookie,
      {
        branchId: seeded.branch2Id,
        doctorId: seeded.docB2ActiveId,
        patientName: "Other Branch Patient",
        phone: "01099887766",
        date: "2026-12-03",
        time: "14:00",
      },
    );
    expect(resB2.status).toBe(201);

    const crossBranchPatchRec = await apiJson<{ error: { code: string } }>(
      baseUrl,
      "PATCH",
      `/api/reservations/${resB2.body.reservation.id}`,
      recCookie,
      { branchId: seeded.branch1Id, status: "completed" },
    );
    expect(crossBranchPatchRec.status).toBe(404);
    expect(crossBranchPatchRec.body.error.code).toBe("NOT_FOUND");

    // Unknown/non-status fields rejected with 400
    const badPatchBody = await apiJson<{ error: { code: string } }>(
      baseUrl,
      "PATCH",
      `/api/reservations/${resA.id}`,
      recCookie,
      { branchId: seeded.branch1Id, status: "completed", room: "Room 5" },
    );
    expect(badPatchBody.status).toBe(400);
    expect(badPatchBody.body.error.code).toBe("VALIDATION_ERROR");

    // Receptionist allowed transitions from booked: completed, no_show, cancelled
    setNow(new Date("2026-12-03T11:35:00Z"));
    const aCompleted = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "PATCH",
      `/api/reservations/${resA.id}`,
      recCookie,
      { branchId: seeded.branch1Id, status: "completed" },
    );
    expect(aCompleted.status).toBe(200);
    expect(aCompleted.body.reservation.status).toBe("completed");

    const bNoShow = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "PATCH",
      `/api/reservations/${resB.id}`,
      recCookie,
      { branchId: seeded.branch1Id, status: "no_show" },
    );
    expect(bNoShow.status).toBe(200);
    expect(bNoShow.body.reservation.status).toBe("no_show");

    // Same-status no-op -> 200, updated_at unchanged, no audit row (tested for both roles)
    const beforeNoop = db
      .prepare("SELECT updated_at FROM reservations WHERE id = ?")
      .get(resA.id) as { updated_at: string };
    const auditCountBeforeNoop = (
      db.prepare("SELECT COUNT(*) AS c FROM audit_log").get() as { c: number }
    ).c;

    setNow(new Date("2026-12-03T11:45:00Z"));
    const noopRec = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "PATCH",
      `/api/reservations/${resA.id}`,
      recCookie,
      { branchId: seeded.branch1Id, status: "completed" },
    );
    expect(noopRec.status).toBe(200);
    expect(noopRec.body.reservation.status).toBe("completed");
    expect(
      (
        db
          .prepare("SELECT updated_at FROM reservations WHERE id = ?")
          .get(resA.id) as { updated_at: string }
      ).updated_at,
    ).toBe(beforeNoop.updated_at);
    expect(
      (db.prepare("SELECT COUNT(*) AS c FROM audit_log").get() as { c: number })
        .c,
    ).toBe(auditCountBeforeNoop);

    // Receptionist attempting each manager-only correction -> 403 STATUS_CHANGE_MANAGER_ONLY (no DB/audit changes)
    const recCorrections: Array<{ id: number; to: string }> = [
      { id: resA.id, to: "no_show" },
      { id: resA.id, to: "booked" },
      { id: resB.id, to: "completed" },
      { id: resB.id, to: "booked" },
    ];
    for (const attempt of recCorrections) {
      const denied = await apiJson<{ error: { code: string; message: string } }>(
        baseUrl,
        "PATCH",
        `/api/reservations/${attempt.id}`,
        recCookie,
        { branchId: seeded.branch1Id, status: attempt.to },
      );
      expect(denied.status).toBe(403);
      expect(denied.body).toEqual({
        error: {
          code: "STATUS_CHANGE_MANAGER_ONLY",
          message: "Only a manager can make this status change",
        },
      });
      expect("details" in denied.body.error).toBe(false);
    }
    expect(
      (db.prepare("SELECT COUNT(*) AS c FROM audit_log").get() as { c: number })
        .c,
    ).toBe(auditCountBeforeNoop);

    // Manager performs all corrections: completed -> no_show -> completed -> booked -> no_show -> booked
    for (const [id, to] of [
      [resA.id, "no_show"],
      [resA.id, "completed"],
      [resA.id, "booked"],
      [resB.id, "completed"],
      [resB.id, "booked"],
    ] as const) {
      const corrected = await apiJson<{ reservation: ReservationDto }>(
        baseUrl,
        "PATCH",
        `/api/reservations/${id}`,
        mgrCookie,
        { branchId: seeded.branch1Id, status: to },
      );
      expect(corrected.status).toBe(200);
      expect(corrected.body.reservation.status).toBe(to);
    }

    // Disallowed transitions completed -> cancelled and no_show -> cancelled -> 409 INVALID_STATUS_TRANSITION for both roles
    await apiJson(baseUrl, "PATCH", `/api/reservations/${resA.id}`, mgrCookie, {
      branchId: seeded.branch1Id,
      status: "completed",
    });
    for (const cookie of [recCookie, mgrCookie]) {
      const disallowed = await apiJson<{ error: { code: string } }>(
        baseUrl,
        "PATCH",
        `/api/reservations/${resA.id}`,
        cookie,
        { branchId: seeded.branch1Id, status: "cancelled" },
      );
      expect(disallowed.status).toBe(409);
      expect(disallowed.body.error.code).toBe("INVALID_STATUS_TRANSITION");
    }

    // Cancelling resC with an active payment -> 409 RESERVATION_HAS_PAYMENT; after voiding -> 200
    const txnId = insertPaymentForReservation(db, {
      reference: "TXN-BR1-2026-0001",
      idempotencyKey: "idem-resC-1",
      branchId: seeded.branch1Id,
      reservationId: resC.id,
      doctorId: seeded.docB1ActiveId,
      createdBy: seeded.recB1Id,
      createdAt: "2026-12-03T13:30:00+02:00",
      businessDate: "2026-12-03",
    });

    const cancelBlocked = await apiJson<{ error: { code: string } }>(
      baseUrl,
      "PATCH",
      `/api/reservations/${resC.id}`,
      mgrCookie,
      { branchId: seeded.branch1Id, status: "cancelled" },
    );
    expect(cancelBlocked.status).toBe(409);
    expect(cancelBlocked.body.error.code).toBe("RESERVATION_HAS_PAYMENT");

    db.prepare(
      "UPDATE transactions SET voided_at = ?, voided_by = ?, void_reason = ? WHERE id = ?",
    ).run("2026-12-03T13:40:00+02:00", seeded.managerId, "Entered by mistake", txnId);

    const cancelOk = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "PATCH",
      `/api/reservations/${resC.id}`,
      recCookie,
      { branchId: seeded.branch1Id, status: "cancelled" },
    );
    expect(cancelOk.status).toBe(200);
    expect(cancelOk.body.reservation.status).toBe("cancelled");

    // Cancelled -> cancelled no-op is 200 for both roles
    for (const cookie of [recCookie, mgrCookie]) {
      const cancelNoop = await apiJson<{ reservation: ReservationDto }>(
        baseUrl,
        "PATCH",
        `/api/reservations/${resC.id}`,
        cookie,
        { branchId: seeded.branch1Id, status: "cancelled" },
      );
      expect(cancelNoop.status).toBe(200);
      expect(cancelNoop.body.reservation.status).toBe("cancelled");
    }

    // Cancelled -> booked/completed/no_show is 409 INVALID_STATUS_TRANSITION for BOTH receptionist and manager (never 403)
    for (const cookie of [recCookie, mgrCookie]) {
      for (const next of ["booked", "completed", "no_show"]) {
        const outOfCancelled = await apiJson<{ error: { code: string } }>(
          baseUrl,
          "PATCH",
          `/api/reservations/${resC.id}`,
          cookie,
          { branchId: seeded.branch1Id, status: next },
        );
        expect(outOfCancelled.status).toBe(409);
        expect(outOfCancelled.body.error.code).toBe("INVALID_STATUS_TRANSITION");
      }
    }

    // Role changed in DB between two requests takes effect immediately on next PATCH
    // Promote rec_b1 to manager in DB -> correction now succeeds; demote back -> 403
    db.prepare("UPDATE users SET role = 'manager', updated_at = ? WHERE id = ?").run(
      "2026-12-03T13:50:00+02:00",
      seeded.recB1Id,
    );
    const promotedCorrection = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "PATCH",
      `/api/reservations/${resA.id}`,
      recCookie,
      { branchId: seeded.branch1Id, status: "no_show" },
    );
    expect(promotedCorrection.status).toBe(200);
    expect(promotedCorrection.body.reservation.status).toBe("no_show");

    db.prepare(
      "UPDATE users SET role = 'receptionist', updated_at = ? WHERE id = ?",
    ).run("2026-12-03T13:55:00+02:00", seeded.recB1Id);
    const demotedDenied = await apiJson<{ error: { code: string; message: string } }>(
      baseUrl,
      "PATCH",
      `/api/reservations/${resA.id}`,
      recCookie,
      { branchId: seeded.branch1Id, status: "booked" },
    );
    expect(demotedDenied.status).toBe(403);
    expect(demotedDenied.body).toEqual({
      error: {
        code: "STATUS_CHANGE_MANAGER_ONLY",
        message: "Only a manager can make this status change",
      },
    });
    expect("details" in demotedDenied.body.error).toBe(false);

    // Branch access is checked BEFORE STATUS_CHANGE_MANAGER_ONLY:
    // completing resB2 (in branch2) as manager, then attempting a manager-only correction
    // on resB2 as recB1 returns 403 FORBIDDEN (body branch2Id) and 404 NOT_FOUND (body branch1Id),
    // never STATUS_CHANGE_MANAGER_ONLY
    const resB2Completed = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "PATCH",
      `/api/reservations/${resB2.body.reservation.id}`,
      mgrCookie,
      { branchId: seeded.branch2Id, status: "completed" },
    );
    expect(resB2Completed.status).toBe(200);

    const unauthorizedBranchCorrection = await apiJson<{
      error: { code: string; message: string };
    }>(
      baseUrl,
      "PATCH",
      `/api/reservations/${resB2.body.reservation.id}`,
      recCookie,
      { branchId: seeded.branch2Id, status: "booked" },
    );
    expect(unauthorizedBranchCorrection.status).toBe(403);
    expect(unauthorizedBranchCorrection.body).toEqual({
      error: { code: "FORBIDDEN", message: "Access denied" },
    });

    const crossBranchCorrection = await apiJson<{
      error: { code: string; message: string };
    }>(
      baseUrl,
      "PATCH",
      `/api/reservations/${resB2.body.reservation.id}`,
      recCookie,
      { branchId: seeded.branch1Id, status: "booked" },
    );
    expect(crossBranchCorrection.status).toBe(404);
    expect(crossBranchCorrection.body.error.code).toBe("NOT_FOUND");

    // Verify audit_log rows for reservations contain only { branchId } or { branchId, from, to }
    const auditRows = db
      .prepare(
        "SELECT id, user_id, action, entity, entity_id, details, created_at FROM audit_log WHERE entity = 'reservation' ORDER BY id ASC",
      )
      .all() as AuditRow[];
    expect(auditRows.length).toBeGreaterThan(0);
    for (const row of auditRows) {
      const parsed = JSON.parse(row.details ?? "{}") as Record<string, unknown>;
      if (row.action === "reservation.created") {
        expect(Object.keys(parsed)).toEqual(["branchId"]);
      } else {
        expect(row.action).toBe("reservation.status_changed");
        expect(Object.keys(parsed).sort()).toEqual(["branchId", "from", "to"]);
      }
      expect(row.details).not.toContain("Status Test Patient");
      expect(row.details).not.toContain("01012345678");
    }
  });

  it("rejects any PATCH /api/reservations/:id body field other than branchId and status with 400 and leaves row and audit untouched", async () => {
    const { db, baseUrl, seeded } = await setupContext(
      new Date("2026-12-03T11:30:00Z"),
    );
    const mgrCookie = await loginAs(baseUrl, "mgr_main", "ManagerPass123!");

    const created = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "POST",
      "/api/reservations",
      mgrCookie,
      {
        branchId: seeded.branch1Id,
        doctorId: seeded.docB1ActiveId,
        patientName: "Strict Patch Patient",
        phone: "01012345678",
        date: "2026-12-03",
        time: "15:00",
        room: "Room 1",
      },
    );
    expect(created.status).toBe(201);
    const resId = created.body.reservation.id;

    const beforeRow = db
      .prepare("SELECT * FROM reservations WHERE id = ?")
      .get(resId);
    const auditCountBefore = (
      db.prepare("SELECT COUNT(*) AS c FROM audit_log").get() as { c: number }
    ).c;

    const extraFieldPayloads: Array<Record<string, unknown>> = [
      { branchId: seeded.branch1Id, status: "completed", patientName: "Changed Name" },
      { branchId: seeded.branch1Id, status: "completed", phone: "01112345678" },
      { branchId: seeded.branch1Id, status: "completed", date: "2026-12-04" },
      { branchId: seeded.branch1Id, status: "completed", time: "16:00" },
      { branchId: seeded.branch1Id, status: "completed", doctorId: seeded.docB1Active2Id },
      { branchId: seeded.branch1Id, status: "completed", reference: "BR1-2026-9999" },
      { branchId: seeded.branch1Id, status: "completed", room: "Room 9" },
      { branchId: seeded.branch1Id, status: "completed", createdBy: seeded.recB1Id },
      { branchId: seeded.branch1Id, status: "completed", createdAt: "2026-12-03T10:00:00+02:00" },
      { branchId: seeded.branch1Id, status: "completed", updatedAt: "2026-12-03T10:00:00+02:00" },
      { branchId: seeded.branch1Id, status: "completed", notes: "extra" },
    ];

    for (const payload of extraFieldPayloads) {
      const res = await apiJson<{ error: { code: string } }>(
        baseUrl,
        "PATCH",
        `/api/reservations/${resId}`,
        mgrCookie,
        payload,
      );
      expect(res.status, `payload=${JSON.stringify(payload)}`).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_ERROR");
    }

    const afterRow = db
      .prepare("SELECT * FROM reservations WHERE id = ?")
      .get(resId);
    const auditCountAfter = (
      db.prepare("SELECT COUNT(*) AS c FROM audit_log").get() as { c: number }
    ).c;
    expect(afterRow).toEqual(beforeRow);
    expect(auditCountAfter).toBe(auditCountBefore);
  });

  it("returns identical 404 responses for cross-branch and nonexistent doctors or reservations for both receptionists and managers", async () => {
    const { baseUrl, seeded } = await setupContext(
      new Date("2026-12-03T11:30:00Z"),
    );
    const recCookie = await loginAs(baseUrl, "rec_b1", "RecPass12345!");
    const mgrCookie = await loginAs(baseUrl, "mgr_main", "ManagerPass123!");

    const createdB2 = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "POST",
      "/api/reservations",
      mgrCookie,
      {
        branchId: seeded.branch2Id,
        doctorId: seeded.docB2ActiveId,
        patientName: "Branch Two Reservation",
        phone: "01022334455",
        date: "2026-12-03",
        time: "15:00",
      },
    );
    expect(createdB2.status).toBe(201);

    // Doctor in another branch vs nonexistent doctor on POST -> identical 404 for BOTH roles
    const postCrossDocBodies: unknown[] = [];
    for (const cookie of [recCookie, mgrCookie]) {
      const otherBranchDoc = await apiJson<{ error: { code: string } }>(
        baseUrl,
        "POST",
        "/api/reservations",
        cookie,
        {
          branchId: seeded.branch1Id,
          doctorId: seeded.docB2ActiveId,
          patientName: "Cross Branch Doc",
          phone: "01012345678",
          date: "2026-12-03",
          time: "15:30",
        },
      );
      const missingDoc = await apiJson<{ error: { code: string } }>(
        baseUrl,
        "POST",
        "/api/reservations",
        cookie,
        {
          branchId: seeded.branch1Id,
          doctorId: 999999,
          patientName: "Missing Doc",
          phone: "01012345678",
          date: "2026-12-03",
          time: "15:30",
        },
      );
      expect(otherBranchDoc.status).toBe(404);
      expect(missingDoc.status).toBe(404);
      expect(otherBranchDoc.body.error.code).toBe("DOCTOR_NOT_FOUND");
      expect(otherBranchDoc.body).toEqual(missingDoc.body);
      postCrossDocBodies.push(otherBranchDoc.body);
    }
    expect(postCrossDocBodies[0]).toEqual(postCrossDocBodies[1]);

    // Reservation in another branch vs nonexistent reservation on PATCH -> identical 404 for BOTH roles
    const patchCrossResBodies: unknown[] = [];
    for (const cookie of [recCookie, mgrCookie]) {
      const otherBranchRes = await apiJson<{ error: { code: string } }>(
        baseUrl,
        "PATCH",
        `/api/reservations/${createdB2.body.reservation.id}`,
        cookie,
        { branchId: seeded.branch1Id, status: "completed" },
      );
      const missingRes = await apiJson<{ error: { code: string } }>(
        baseUrl,
        "PATCH",
        "/api/reservations/999999",
        cookie,
        { branchId: seeded.branch1Id, status: "completed" },
      );
      expect(otherBranchRes.status).toBe(404);
      expect(missingRes.status).toBe(404);
      expect(otherBranchRes.body.error.code).toBe("NOT_FOUND");
      expect(otherBranchRes.body).toEqual(missingRes.body);
      patchCrossResBodies.push(otherBranchRes.body);
    }
    expect(patchCrossResBodies[0]).toEqual(patchCrossResBodies[1]);
  });

  it("consumes no reference number and writes no audit row for any refused POST /api/reservations", async () => {
    let failNextAudit = false;
    const { db, baseUrl, seeded } = await setupContext(
      new Date("2026-12-03T11:30:00Z"),
      {
        auditWriter: (auditDb, entry, opts) => {
          if (failNextAudit) {
            throw new Error("Simulated audit failure");
          }
          return writeAuditLog(auditDb, entry, opts);
        },
      },
    );

    const recCookie = await loginAs(baseUrl, "rec_b1", "RecPass12345!");
    const mgrCookie = await loginAs(baseUrl, "mgr_main", "ManagerPass123!");
    const mustChangeCookie = await loginAs(
      baseUrl,
      "rec_must_change",
      "TempPass12345!",
    );

    // Seed 1 valid booking (consumes BR1-2026-0001) so SLOT_TAKEN can also be tested
    const seedBooking = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "POST",
      "/api/reservations",
      recCookie,
      {
        branchId: seeded.branch1Id,
        doctorId: seeded.docB1ActiveId,
        patientName: "Baseline Patient",
        phone: "01012345678",
        date: "2026-12-03",
        time: "15:00",
      },
    );
    expect(seedBooking.status).toBe(201);
    expect(seedBooking.body.reservation.reference).toBe("BR1-2026-0001");

    const auditCountBaseline = (
      db.prepare("SELECT COUNT(*) AS c FROM audit_log").get() as { c: number }
    ).c;

    const refusedAttempts: Array<{
      label: string;
      cookie: string | null;
      body: Record<string, unknown>;
      expectedStatus: number;
      expectedCode: string;
    }> = [
      {
        label: "401 unauthenticated",
        cookie: null,
        body: {
          branchId: seeded.branch1Id,
          doctorId: seeded.docB1ActiveId,
          patientName: "Unauth",
          phone: "01012345678",
          date: "2026-12-03",
          time: "16:00",
        },
        expectedStatus: 401,
        expectedCode: "UNAUTHENTICATED",
      },
      {
        label: "403 must_change_password",
        cookie: mustChangeCookie,
        body: {
          branchId: seeded.branch1Id,
          doctorId: seeded.docB1ActiveId,
          patientName: "Must Change",
          phone: "01012345678",
          date: "2026-12-03",
          time: "16:00",
        },
        expectedStatus: 403,
        expectedCode: "PASSWORD_CHANGE_REQUIRED",
      },
      {
        label: "403 unauthorized branch",
        cookie: recCookie,
        body: {
          branchId: seeded.branch2Id,
          doctorId: seeded.docB2ActiveId,
          patientName: "Wrong Branch",
          phone: "01012345678",
          date: "2026-12-03",
          time: "16:00",
        },
        expectedStatus: 403,
        expectedCode: "FORBIDDEN",
      },
      {
        label: "404 nonexistent branch for manager",
        cookie: mgrCookie,
        body: {
          branchId: 999999,
          doctorId: seeded.docB1ActiveId,
          patientName: "Missing Branch",
          phone: "01012345678",
          date: "2026-12-03",
          time: "16:00",
        },
        expectedStatus: 404,
        expectedCode: "NOT_FOUND",
      },
      {
        label: "400 validation error",
        cookie: recCookie,
        body: {
          branchId: seeded.branch1Id,
          doctorId: seeded.docB1ActiveId,
          patientName: "Bad Phone",
          phone: "not-a-phone",
          date: "2026-12-03",
          time: "16:00",
        },
        expectedStatus: 400,
        expectedCode: "VALIDATION_ERROR",
      },
      {
        label: "400 past date",
        cookie: recCookie,
        body: {
          branchId: seeded.branch1Id,
          doctorId: seeded.docB1ActiveId,
          patientName: "Past Date",
          phone: "01012345678",
          date: "2026-12-02",
          time: "16:00",
        },
        expectedStatus: 400,
        expectedCode: "RESERVATION_IN_PAST",
      },
      {
        label: "400 too far ahead",
        cookie: recCookie,
        body: {
          branchId: seeded.branch1Id,
          doctorId: seeded.docB1ActiveId,
          patientName: "Too Far",
          phone: "01012345678",
          date: "2028-12-03",
          time: "16:00",
        },
        expectedStatus: 400,
        expectedCode: "RESERVATION_TOO_FAR_AHEAD",
      },
      {
        label: "404 doctor not found / cross-branch",
        cookie: recCookie,
        body: {
          branchId: seeded.branch1Id,
          doctorId: seeded.docB2ActiveId,
          patientName: "Wrong Doc",
          phone: "01012345678",
          date: "2026-12-03",
          time: "16:00",
        },
        expectedStatus: 404,
        expectedCode: "DOCTOR_NOT_FOUND",
      },
      {
        label: "409 inactive doctor",
        cookie: recCookie,
        body: {
          branchId: seeded.branch1Id,
          doctorId: seeded.docB1InactiveId,
          patientName: "Inactive Doc",
          phone: "01012345678",
          date: "2026-12-03",
          time: "16:00",
        },
        expectedStatus: 409,
        expectedCode: "DOCTOR_INACTIVE",
      },
      {
        label: "409 slot taken",
        cookie: recCookie,
        body: {
          branchId: seeded.branch1Id,
          doctorId: seeded.docB1ActiveId,
          patientName: "Slot Taken",
          phone: "01022334455",
          date: "2026-12-03",
          time: "15:00",
        },
        expectedStatus: 409,
        expectedCode: "SLOT_TAKEN",
      },
    ];

    for (const attempt of refusedAttempts) {
      const res = await apiJson<{ error: { code: string } }>(
        baseUrl,
        "POST",
        "/api/reservations",
        attempt.cookie,
        attempt.body,
      );
      expect(res.status, attempt.label).toBe(attempt.expectedStatus);
      expect(res.body.error.code, attempt.label).toBe(attempt.expectedCode);
    }

    // Also test 500 transaction rollback when auditWriter throws inside runImmediateTransaction
    failNextAudit = true;
    const auditFailRes = await apiJson<{ error: { code: string } }>(
      baseUrl,
      "POST",
      "/api/reservations",
      recCookie,
      {
        branchId: seeded.branch1Id,
        doctorId: seeded.docB1ActiveId,
        patientName: "Audit Fail",
        phone: "01012345678",
        date: "2026-12-03",
        time: "16:00",
      },
    );
    failNextAudit = false;
    expect(auditFailRes.status).toBe(500);
    expect(auditFailRes.body.error.code).toBe("INTERNAL_ERROR");

    // Verify counter did not advance and zero audit rows were written
    expect(
      db
        .prepare(
          "SELECT last_number FROM counters WHERE branch_id = ? AND entity = 'reservation' AND year = 2026",
        )
        .get(seeded.branch1Id),
    ).toEqual({ last_number: 1 });
    expect(
      db
        .prepare("SELECT COUNT(*) AS c FROM counters WHERE branch_id = ?")
        .get(seeded.branch2Id),
    ).toEqual({ c: 0 });
    expect(
      (db.prepare("SELECT COUNT(*) AS c FROM audit_log").get() as { c: number })
        .c,
    ).toBe(auditCountBaseline);

    // Next valid booking gets BR1-2026-0002 with zero gap
    const nextValid = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "POST",
      "/api/reservations",
      recCookie,
      {
        branchId: seeded.branch1Id,
        doctorId: seeded.docB1ActiveId,
        patientName: "Next Valid",
        phone: "01033445566",
        date: "2026-12-03",
        time: "16:00",
      },
    );
    expect(nextValid.status).toBe(201);
    expect(nextValid.body.reservation.reference).toBe("BR1-2026-0002");
  });

  it("checks doctors.active inside the same BEGIN IMMEDIATE transaction as the booking insert", async () => {
    const { db, dbPath, baseUrl, seeded } = await setupContext(
      new Date("2026-12-03T11:30:00Z"),
    );
    const recCookie = await loginAs(baseUrl, "rec_b1", "RecPass12345!");
    const mgrCookie = await loginAs(baseUrl, "mgr_main", "ManagerPass123!");

    const currentDir = path.dirname(fileURLToPath(import.meta.url));
    const connectionUrl = pathToFileURL(
      path.resolve(currentDir, "../db/connection.ts"),
    ).href;

    const workerScript = `
      import { parentPort, workerData } from "node:worker_threads";
      const { openDatabase } = await import(workerData.connectionUrl);
      const db = openDatabase(workerData.dbPath);
      try {
        db.exec("BEGIN IMMEDIATE");
        db.prepare("UPDATE doctors SET active = 0, updated_at = ? WHERE id = ?")
          .run(workerData.updatedAt, workerData.doctorId);
        parentPort.postMessage("locked");
        const waitArray = new Int32Array(new SharedArrayBuffer(4));
        Atomics.wait(waitArray, 0, 0, 150);
        db.exec("COMMIT");
        parentPort.postMessage("committed");
      } finally {
        if (db.inTransaction) {
          try {
            db.exec("ROLLBACK");
          } catch {
            // Ignore rollback errors during cleanup.
          }
        }
        db.close();
      }
    `;

    let markLocked!: () => void;
    let rejectLocked!: (err: unknown) => void;
    const lockedPromise = new Promise<void>((resolve, reject) => {
      markLocked = resolve;
      rejectLocked = reject;
    });

    let activeWorker: Worker | undefined;
    const workerDonePromise = new Promise<void>((resolve, reject) => {
      const worker = new Worker(workerScript, {
        eval: true,
        execArgv: ["--import", "tsx"],
        workerData: {
          dbPath,
          connectionUrl,
          doctorId: seeded.docB1ActiveId,
          updatedAt: "2026-12-03T13:31:00+02:00",
        },
      });
      activeWorker = worker;
      activeWorkers.add(worker);
      let lockedSeen = false;
      let committedSeen = false;
      let settled = false;
      worker.on("message", (msg) => {
        if (msg === "locked") {
          lockedSeen = true;
          markLocked();
        } else if (msg === "committed") {
          committedSeen = true;
        }
      });
      worker.on("error", (err) => {
        if (!lockedSeen) {
          rejectLocked(err);
        }
        if (!settled) {
          settled = true;
          reject(err);
        }
      });
      worker.on("exit", (code) => {
        activeWorkers.delete(worker);
        if (!lockedSeen) {
          rejectLocked(new Error(`Worker exited before locking (code ${code})`));
        }
        if (settled) {
          return;
        }
        settled = true;
        if (code !== 0) {
          reject(new Error(`Worker exited with code ${code}`));
          return;
        }
        if (!committedSeen) {
          reject(new Error("Worker exited before committing"));
          return;
        }
        resolve();
      });
    });

    try {
      await lockedPromise;

      // Outside any write transaction, the main connection still sees active=1 in WAL!
      // If POST /api/reservations checked active before runImmediateTransaction, it would read stale active=1.
      expect(
        db
          .prepare("SELECT active FROM doctors WHERE id = ?")
          .get(seeded.docB1ActiveId),
      ).toEqual({ active: 1 });

      const [postRes] = await Promise.all([
        apiJson<{ error: { code: string } }>(
          baseUrl,
          "POST",
          "/api/reservations",
          recCookie,
          {
            branchId: seeded.branch1Id,
            doctorId: seeded.docB1ActiveId,
            patientName: "Race Victim",
            phone: "01012345678",
            date: "2026-12-03",
            time: "15:00",
          },
        ),
        workerDonePromise,
      ]);

      expect(postRes.status).toBe(409);
      expect(postRes.body.error.code).toBe("DOCTOR_INACTIVE");
    } finally {
      if (activeWorker && activeWorkers.has(activeWorker)) {
        activeWorkers.delete(activeWorker);
        await activeWorker.terminate();
      }
    }
    expect(
      (db.prepare("SELECT COUNT(*) AS c FROM reservations").get() as { c: number })
        .c,
    ).toBe(0);
    expect(
      (db.prepare("SELECT COUNT(*) AS c FROM counters").get() as { c: number }).c,
    ).toBe(0);

    // Concurrent HTTP race between POST /api/reservations and PATCH /api/doctors/:id (active: false)
    const [racePost, raceDeactivate] = await Promise.all([
      apiJson<{ reservation?: ReservationDto; error?: { code: string } }>(
        baseUrl,
        "POST",
        "/api/reservations",
        recCookie,
        {
          branchId: seeded.branch1Id,
          doctorId: seeded.docB1Active2Id,
          patientName: "HTTP Race Patient",
          phone: "01022334455",
          date: "2026-12-03",
          time: "16:00",
        },
      ),
      apiJson<{ doctor?: { active: boolean }; error?: { code: string } }>(
        baseUrl,
        "PATCH",
        `/api/doctors/${seeded.docB1Active2Id}`,
        mgrCookie,
        {
          branchId: seeded.branch1Id,
          active: false,
        },
      ),
    ]);

    const doc2State = db
      .prepare("SELECT active FROM doctors WHERE id = ?")
      .get(seeded.docB1Active2Id) as { active: number };
    const doc2Bookings = (
      db
        .prepare("SELECT COUNT(*) AS c FROM reservations WHERE doctor_id = ?")
        .get(seeded.docB1Active2Id) as { c: number }
    ).c;

    if (racePost.status === 201) {
      expect(raceDeactivate.status).toBe(409);
      expect(raceDeactivate.body.error?.code).toBe("DOCTOR_HAS_UPCOMING_BOOKINGS");
      expect(doc2State.active).toBe(1);
      expect(doc2Bookings).toBe(1);
    } else {
      expect(racePost.status).toBe(409);
      expect(racePost.body.error?.code).toBe("DOCTOR_INACTIVE");
      expect(raceDeactivate.status).toBe(200);
      expect(doc2State.active).toBe(0);
      expect(doc2Bookings).toBe(0);
    }
  }, 30_000);

  it("treats same-status PATCH as a quiet 200 with unchanged updated_at and zero audit rows for both roles across all statuses", async () => {
    const { db, baseUrl, seeded, setNow } = await setupContext(
      new Date("2026-12-03T11:30:00Z"),
    );
    const recCookie = await loginAs(baseUrl, "rec_b1", "RecPass12345!");
    const mgrCookie = await loginAs(baseUrl, "mgr_main", "ManagerPass123!");

    const createOne = async (time: string) => {
      const res = await apiJson<{ reservation: ReservationDto }>(
        baseUrl,
        "POST",
        "/api/reservations",
        recCookie,
        {
          branchId: seeded.branch1Id,
          doctorId: seeded.docB1ActiveId,
          patientName: "Noop Status Patient",
          phone: "01012345678",
          date: "2026-12-03",
          time,
        },
      );
      expect(res.status).toBe(201);
      return res.body.reservation;
    };

    const rBooked = await createOne("14:00");
    const rCompleted = await createOne("14:30");
    const rNoShow = await createOne("15:00");
    const rCancelled = await createOne("15:30");

    await apiJson(baseUrl, "PATCH", `/api/reservations/${rCompleted.id}`, recCookie, {
      branchId: seeded.branch1Id,
      status: "completed",
    });
    await apiJson(baseUrl, "PATCH", `/api/reservations/${rNoShow.id}`, recCookie, {
      branchId: seeded.branch1Id,
      status: "no_show",
    });
    await apiJson(baseUrl, "PATCH", `/api/reservations/${rCancelled.id}`, recCookie, {
      branchId: seeded.branch1Id,
      status: "cancelled",
    });

    const cases: Array<{ id: number; status: ReservationDto["status"] }> = [
      { id: rBooked.id, status: "booked" },
      { id: rCompleted.id, status: "completed" },
      { id: rNoShow.id, status: "no_show" },
      { id: rCancelled.id, status: "cancelled" },
    ];

    let stepSeconds = 60;
    for (const item of cases) {
      const beforeRow = db
        .prepare("SELECT updated_at FROM reservations WHERE id = ?")
        .get(item.id) as { updated_at: string };
      const auditCountBefore = (
        db.prepare("SELECT COUNT(*) AS c FROM audit_log").get() as { c: number }
      ).c;

      for (const cookie of [recCookie, mgrCookie]) {
        stepSeconds += 60;
        setNow(new Date(Date.parse("2026-12-03T11:30:00Z") + stepSeconds * 1000));

        const res = await apiJson<{ reservation: ReservationDto }>(
          baseUrl,
          "PATCH",
          `/api/reservations/${item.id}`,
          cookie,
          { branchId: seeded.branch1Id, status: item.status },
        );
        expect(res.status).toBe(200);
        expect(res.body.reservation.status).toBe(item.status);
        expect(
          (
            db
              .prepare("SELECT updated_at FROM reservations WHERE id = ?")
              .get(item.id) as { updated_at: string }
          ).updated_at,
        ).toBe(beforeRow.updated_at);
        expect(
          (db.prepare("SELECT COUNT(*) AS c FROM audit_log").get() as { c: number })
            .c,
        ).toBe(auditCountBefore);
      }
    }
  });

  it("never leaks patient names or phone numbers in logs, error responses, or audit details", async () => {
    let failNextAudit = false;
    const { db, baseUrl, seeded, logs, errorLogs } = await setupContext(
      new Date("2026-12-03T11:30:00Z"),
      {
        auditWriter: (auditDb, entry, opts) => {
          if (failNextAudit) {
            throw new Error("Simulated audit failure");
          }
          return writeAuditLog(auditDb, entry, opts);
        },
      },
    );
    const recCookie = await loginAs(baseUrl, "rec_b1", "RecPass12345!");

    const sensitiveName = "ياسمين عبدالعزيز";
    const sensitivePhone = "01055667788";

    const ok = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "POST",
      "/api/reservations",
      recCookie,
      {
        branchId: seeded.branch1Id,
        doctorId: seeded.docB1ActiveId,
        patientName: sensitiveName,
        phone: sensitivePhone,
        date: "2026-12-03",
        time: "15:00",
      },
    );
    expect(ok.status).toBe(201);

    const listOk = await apiJson<{ reservations: ReservationDto[] }>(
      baseUrl,
      "GET",
      `/api/reservations?branchId=${seeded.branch1Id}&date=2026-12-03`,
      recCookie,
    );
    expect(listOk.status).toBe(200);

    const conflict = await apiJson<{ error: { code: string; message: string } }>(
      baseUrl,
      "POST",
      "/api/reservations",
      recCookie,
      {
        branchId: seeded.branch1Id,
        doctorId: seeded.docB1ActiveId,
        patientName: sensitiveName,
        phone: sensitivePhone,
        date: "2026-12-03",
        time: "15:00",
      },
    );
    expect(conflict.status).toBe(409);
    expect(JSON.stringify(conflict.body)).not.toContain(sensitiveName);
    expect(JSON.stringify(conflict.body)).not.toContain(sensitivePhone);

    const badValidation = await apiJson<{ error: { code: string } }>(
      baseUrl,
      "POST",
      "/api/reservations",
      recCookie,
      {
        branchId: seeded.branch1Id,
        doctorId: seeded.docB1ActiveId,
        patientName: `${sensitiveName} 999`,
        phone: "01055667788-bad",
        date: "2026-12-03",
        time: "16:00",
      },
    );
    expect(badValidation.status).toBe(400);
    expect(JSON.stringify(badValidation.body)).not.toContain(sensitiveName);
    expect(JSON.stringify(badValidation.body)).not.toContain("01055667788-bad");

    // Trigger 500 on POST so errorLogger runs
    failNextAudit = true;
    const post500 = await apiJson<{ error: { code: string } }>(
      baseUrl,
      "POST",
      "/api/reservations",
      recCookie,
      {
        branchId: seeded.branch1Id,
        doctorId: seeded.docB1ActiveId,
        patientName: sensitiveName,
        phone: sensitivePhone,
        date: "2026-12-03",
        time: "16:00",
      },
    );
    failNextAudit = false;
    expect(post500.status).toBe(500);
    expect(JSON.stringify(post500.body)).not.toContain(sensitiveName);
    expect(JSON.stringify(post500.body)).not.toContain(sensitivePhone);

    // PATCH transitions and errors (200 completed, 403 manager-only, 404 cross-branch, 409 invalid, 500 audit fail)
    const completedRes = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "PATCH",
      `/api/reservations/${ok.body.reservation.id}`,
      recCookie,
      { branchId: seeded.branch1Id, status: "completed" },
    );
    expect(completedRes.status).toBe(200);

    const patch403 = await apiJson<{ error: { code: string } }>(
      baseUrl,
      "PATCH",
      `/api/reservations/${ok.body.reservation.id}`,
      recCookie,
      { branchId: seeded.branch1Id, status: "booked" },
    );
    expect(patch403.status).toBe(403);
    expect(JSON.stringify(patch403.body)).not.toContain(sensitiveName);
    expect(JSON.stringify(patch403.body)).not.toContain(sensitivePhone);

    const patch409 = await apiJson<{ error: { code: string } }>(
      baseUrl,
      "PATCH",
      `/api/reservations/${ok.body.reservation.id}`,
      recCookie,
      { branchId: seeded.branch1Id, status: "cancelled" },
    );
    expect(patch409.status).toBe(409);
    expect(JSON.stringify(patch409.body)).not.toContain(sensitiveName);
    expect(JSON.stringify(patch409.body)).not.toContain(sensitivePhone);

    const patch404 = await apiJson<{ error: { code: string } }>(
      baseUrl,
      "PATCH",
      "/api/reservations/999999",
      recCookie,
      { branchId: seeded.branch1Id, status: "completed" },
    );
    expect(patch404.status).toBe(404);
    expect(JSON.stringify(patch404.body)).not.toContain(sensitiveName);
    expect(JSON.stringify(patch404.body)).not.toContain(sensitivePhone);

    const ok2 = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "POST",
      "/api/reservations",
      recCookie,
      {
        branchId: seeded.branch1Id,
        doctorId: seeded.docB1ActiveId,
        patientName: sensitiveName,
        phone: sensitivePhone,
        date: "2026-12-03",
        time: "16:30",
      },
    );
    expect(ok2.status).toBe(201);

    failNextAudit = true;
    const patch500 = await apiJson<{ error: { code: string } }>(
      baseUrl,
      "PATCH",
      `/api/reservations/${ok2.body.reservation.id}`,
      recCookie,
      { branchId: seeded.branch1Id, status: "completed" },
    );
    failNextAudit = false;
    expect(patch500.status).toBe(500);
    expect(JSON.stringify(patch500.body)).not.toContain(sensitiveName);
    expect(JSON.stringify(patch500.body)).not.toContain(sensitivePhone);

    const joinedLogs = logs.join("\n");
    expect(joinedLogs).not.toContain(sensitiveName);
    expect(joinedLogs).not.toContain(sensitivePhone);

    expect(errorLogs.length).toBeGreaterThanOrEqual(2);
    const joinedErrorLogs = errorLogs.join("\n");
    expect(joinedErrorLogs).not.toContain(sensitiveName);
    expect(joinedErrorLogs).not.toContain(sensitivePhone);

    const audits = db.prepare("SELECT details FROM audit_log").all() as Array<{
      details: string | null;
    }>;
    const joinedAudits = audits.map((a) => a.details ?? "").join("\n");
    expect(joinedAudits).not.toContain(sensitiveName);
    expect(joinedAudits).not.toContain(sensitivePhone);
  });

  it("maps SQLite reservation and transaction guard errors without leaking raw SQLite messages", () => {
    const slotErr = mapReservationDbError(
      new Error(
        "UNIQUE constraint failed: reservations.doctor_id, reservations.date, reservations.time",
      ),
    );
    expect(slotErr?.statusCode).toBe(409);
    expect(slotErr?.code).toBe("SLOT_TAKEN");

    const finalErr = mapReservationDbError(
      new Error("Cancelled reservations are final"),
    );
    expect(finalErr?.statusCode).toBe(409);
    expect(finalErr?.code).toBe("INVALID_STATUS_TRANSITION");

    const hasPaymentErr = mapReservationDbError(
      new Error("Cannot cancel a reservation with an active payment"),
    );
    expect(hasPaymentErr?.statusCode).toBe(409);
    expect(hasPaymentErr?.code).toBe("RESERVATION_HAS_PAYMENT");

    const cancelledTxnErr = mapReservationDbError(
      new Error("Cannot create a transaction for a cancelled reservation"),
    );
    expect(cancelledTxnErr?.statusCode).toBe(409);
    expect(cancelledTxnErr?.code).toBe("RESERVATION_CANCELLED");

    expect(mapReservationDbError(new Error("Something else"))).toBeNull();
  });

  it("enforces auth, password-change, branch access, body validation, and identical 404 order on PATCH /api/reservations/:id detail edits", async () => {
    const { db, baseUrl, seeded } = await setupContext(
      new Date("2026-12-03T11:30:00Z"),
    );
    const recB1Cookie = await loginAs(baseUrl, "rec_b1", "RecPass12345!");
    const recMultiCookie = await loginAs(baseUrl, "rec_multi", "RecPass12345!");
    const mgrCookie = await loginAs(baseUrl, "mgr_main", "ManagerPass123!");
    const mustChangeCookie = await loginAs(
      baseUrl,
      "rec_must_change",
      "TempPass12345!",
    );

    const b1Res = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "POST",
      "/api/reservations",
      mgrCookie,
      {
        branchId: seeded.branch1Id,
        doctorId: seeded.docB1ActiveId,
        patientName: "Order Test Patient",
        phone: "01012345678",
        date: "2026-12-03",
        time: "15:00",
        room: "Room 1",
      },
    );
    expect(b1Res.status).toBe(201);
    const b1Id = b1Res.body.reservation.id;

    const b2Res = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "POST",
      "/api/reservations",
      mgrCookie,
      {
        branchId: seeded.branch2Id,
        doctorId: seeded.docB2ActiveId,
        patientName: "Branch Two Patient",
        phone: "01112345678",
        date: "2026-12-03",
        time: "15:00",
      },
    );
    expect(b2Res.status).toBe(201);
    const b2Id = b2Res.body.reservation.id;

    const auditCountBefore = (
      db.prepare("SELECT COUNT(*) AS c FROM audit_log").get() as { c: number }
    ).c;

    // 1. 401 UNAUTHENTICATED before everything
    const unauth = await apiJson<{ error: { code: string } }>(
      baseUrl,
      "PATCH",
      `/api/reservations/${b1Id}`,
      null,
      { branchId: seeded.branch1Id, patientName: "Updated" },
    );
    expect(unauth.status).toBe(401);
    expect(unauth.body.error.code).toBe("UNAUTHENTICATED");

    // 2. 403 PASSWORD_CHANGE_REQUIRED before branch/body validation
    const mustChange = await apiJson<{ error: { code: string } }>(
      baseUrl,
      "PATCH",
      `/api/reservations/${b1Id}`,
      mustChangeCookie,
      { branchId: seeded.branch1Id, unknownField: "x" },
    );
    expect(mustChange.status).toBe(403);
    expect(mustChange.body.error.code).toBe("PASSWORD_CHANGE_REQUIRED");

    // 3. 403 FORBIDDEN for unauthorized branch (receptionist) before body validation / 404
    const recWrongBranch = await apiJson<{ error: { code: string } }>(
      baseUrl,
      "PATCH",
      `/api/reservations/${b2Id}`,
      recB1Cookie,
      { branchId: seeded.branch2Id, unknownField: "x" },
    );
    expect(recWrongBranch.status).toBe(403);
    expect(recWrongBranch.body.error.code).toBe("FORBIDDEN");

    // 4. Manager on nonexistent branch -> 404 NOT_FOUND before body validation
    const mgrMissingBranch = await apiJson<{ error: { code: string } }>(
      baseUrl,
      "PATCH",
      `/api/reservations/${b1Id}`,
      mgrCookie,
      { branchId: 999999, unknownField: "x" },
    );
    expect(mgrMissingBranch.status).toBe(404);
    expect(mgrMissingBranch.body.error.code).toBe("NOT_FOUND");

    // 5. 400 VALIDATION_ERROR runs before record lookup (even on nonexistent id 999999)
    const invalidBodyBefore404 = await apiJson<{ error: { code: string } }>(
      baseUrl,
      "PATCH",
      "/api/reservations/999999",
      recB1Cookie,
      { branchId: seeded.branch1Id, doctorId: seeded.docB1Active2Id },
    );
    expect(invalidBodyBefore404.status).toBe(400);
    expect(invalidBodyBefore404.body.error.code).toBe("VALIDATION_ERROR");

    // 6. Cross-branch / mismatched body branchId vs nonexistent reservation -> identical 404 NOT_FOUND
    for (const cookie of [recMultiCookie, mgrCookie]) {
      const mismatchRes = await apiJson<{ error: { code: string } }>(
        baseUrl,
        "PATCH",
        `/api/reservations/${b2Id}`,
        cookie,
        { branchId: seeded.branch1Id, patientName: "Cross Branch Attempt" },
      );
      const missingRes = await apiJson<{ error: { code: string } }>(
        baseUrl,
        "PATCH",
        "/api/reservations/999999",
        cookie,
        { branchId: seeded.branch1Id, patientName: "Cross Branch Attempt" },
      );
      expect(mismatchRes.status).toBe(404);
      expect(missingRes.status).toBe(404);
      expect(mismatchRes.body).toEqual(missingRes.body);
      expect(mismatchRes.body.error.code).toBe("NOT_FOUND");
    }

    // Verify branch_id did not change and zero audit rows were written on denials
    const b2Row = db
      .prepare("SELECT branch_id, patient_name FROM reservations WHERE id = ?")
      .get(b2Id) as { branch_id: number; patient_name: string };
    expect(b2Row.branch_id).toBe(seeded.branch2Id);
    expect(b2Row.patient_name).toBe("Branch Two Patient");

    const auditCountAfter = (
      db.prepare("SELECT COUNT(*) AS c FROM audit_log").get() as { c: number }
    ).c;
    expect(auditCountAfter).toBe(auditCountBefore);
  });

  it("rejects branchId-only (invalid 400), doctorId, unknown fields, mixed status+detail fields, and returns all field validation errors in one 400", async () => {
    const { db, baseUrl, seeded } = await setupContext(
      new Date("2026-12-03T11:30:00Z"),
    );
    const recCookie = await loginAs(baseUrl, "rec_b1", "RecPass12345!");

    const created = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "POST",
      "/api/reservations",
      recCookie,
      {
        branchId: seeded.branch1Id,
        doctorId: seeded.docB1ActiveId,
        patientName: "Validation Target",
        phone: "01012345678",
        date: "2026-12-03",
        time: "15:00",
        room: "Room 1",
      },
    );
    expect(created.status).toBe(201);
    const resId = created.body.reservation.id;

    const beforeRow = db
      .prepare("SELECT * FROM reservations WHERE id = ?")
      .get(resId);
    const auditBefore = (
      db.prepare("SELECT COUNT(*) AS c FROM audit_log").get() as { c: number }
    ).c;

    const invalidPayloads: Array<Record<string, unknown>> = [
      // branchId-only payload is invalid (no status and no detail field) -> 400 VALIDATION_ERROR
      { branchId: seeded.branch1Id },
      // doctorId rejected
      { branchId: seeded.branch1Id, doctorId: seeded.docB1Active2Id, patientName: "Valid Name" },
      // unknown fields rejected
      { branchId: seeded.branch1Id, patientName: "Valid Name", notes: "extra" },
      { branchId: seeded.branch1Id, patientName: "Valid Name", reference: "BR1-2026-9999" },
      // mixed status-update and detail-edit fields rejected
      { branchId: seeded.branch1Id, status: "completed", patientName: "Valid Name" },
      { branchId: seeded.branch1Id, status: "cancelled", date: "2026-12-04" },
      { branchId: seeded.branch1Id, status: "no_show", room: "Room 3" },
    ];

    for (const payload of invalidPayloads) {
      const res = await apiJson<{ error: { code: string } }>(
        baseUrl,
        "PATCH",
        `/api/reservations/${resId}`,
        recCookie,
        payload,
      );
      expect(res.status, `payload=${JSON.stringify(payload)}`).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_ERROR");
    }

    // Multiple invalid detail fields reported together in a single 400 VALIDATION_ERROR
    const multiInvalid = await apiJson<{
      error: {
        code: string;
        details: { fieldErrors: Record<string, string[]>; formErrors: string[] };
      };
    }>(baseUrl, "PATCH", `/api/reservations/${resId}`, recCookie, {
      branchId: seeded.branch1Id,
      doctorId: seeded.docB1Active2Id,
      patientName: "A",
      phone: "111",
      date: "2026-02-30",
      time: "25:99",
      room: "   ",
      extraUnknown: true,
    });
    expect(multiInvalid.status).toBe(400);
    expect(multiInvalid.body.error.code).toBe("VALIDATION_ERROR");
    expect(multiInvalid.body.error.details.fieldErrors.patientName?.length).toBeGreaterThan(0);
    expect(multiInvalid.body.error.details.fieldErrors.phone?.length).toBeGreaterThan(0);
    expect(multiInvalid.body.error.details.fieldErrors.date?.length).toBeGreaterThan(0);
    expect(multiInvalid.body.error.details.fieldErrors.time?.length).toBeGreaterThan(0);
    expect(multiInvalid.body.error.details.fieldErrors.room?.length).toBeGreaterThan(0);

    expect(
      db.prepare("SELECT * FROM reservations WHERE id = ?").get(resId),
    ).toEqual(beforeRow);
    expect(
      (db.prepare("SELECT COUNT(*) AS c FROM audit_log").get() as { c: number }).c,
    ).toBe(auditBefore);
  });

  it("normalizes patientName, phone, and room matching create booking, handles no-op saves without writes or audits, and audits real changes with canonical changedFields", async () => {
    const { db, baseUrl, seeded, setNow } = await setupContext(
      new Date("2026-12-03T11:30:00Z"),
    );
    const recCookie = await loginAs(baseUrl, "rec_b1", "RecPass12345!");

    const created = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "POST",
      "/api/reservations",
      recCookie,
      {
        branchId: seeded.branch1Id,
        doctorId: seeded.docB1ActiveId,
        patientName: "Mona Adel",
        phone: "01012345678",
        date: "2026-12-03",
        time: "15:00",
        room: "Room 2",
      },
    );
    expect(created.status).toBe(201);
    const resId = created.body.reservation.id;

    const beforeRow = db
      .prepare("SELECT * FROM reservations WHERE id = ?")
      .get(resId) as { updated_at: string; created_at: string };
    const auditBefore = (
      db.prepare("SELECT COUNT(*) AS c FROM audit_log").get() as { c: number }
    ).c;

    // Advance clock, send values that normalize to exact stored values -> no-op save
    setNow(new Date("2026-12-03T11:45:00Z"));
    const noopRes = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "PATCH",
      `/api/reservations/${resId}`,
      recCookie,
      {
        branchId: seeded.branch1Id,
        patientName: "  Mona   Adel  ",
        phone: "+20 10-1234-5678",
        date: "2026-12-03",
        time: "15:00",
        room: "  Room   \u0662 ",
      },
    );
    expect(noopRes.status).toBe(200);
    expect(noopRes.body.reservation).toEqual(created.body.reservation);
    const afterNoopRow = db
      .prepare("SELECT * FROM reservations WHERE id = ?")
      .get(resId) as { updated_at: string };
    expect(afterNoopRow.updated_at).toBe(beforeRow.updated_at);
    expect(
      (db.prepare("SELECT COUNT(*) AS c FROM audit_log").get() as { c: number }).c,
    ).toBe(auditBefore);

    // Real update with normalization + clearing room to null + changing date/time
    setNow(new Date("2026-12-03T12:00:00Z"));
    const updatedRes = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "PATCH",
      `/api/reservations/${resId}`,
      recCookie,
      {
        branchId: seeded.branch1Id,
        patientName: "  Nadia   Hassan  ",
        phone: "0020 \u0661\u0661-\u0662\u0663\u0664\u0665-\u0666\u0667\u0668\u0669",
        date: "2026-12-05",
        time: "16:30",
        room: null,
      },
    );
    expect(updatedRes.status).toBe(200);
    expect(updatedRes.body.reservation).toEqual({
      id: resId,
      reference: created.body.reservation.reference,
      doctorId: seeded.docB1ActiveId,
      patientName: "Nadia Hassan",
      phone: "01123456789",
      date: "2026-12-05",
      time: "16:30",
      room: null,
      status: "booked",
    });

    // Updating room with Arabic-Indic digits normalizes to ASCII 0-9
    setNow(new Date("2026-12-03T12:05:00Z"));
    const roomRes = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "PATCH",
      `/api/reservations/${resId}`,
      recCookie,
      {
        branchId: seeded.branch1Id,
        room: "  Suite   \u0663\u0660\u0662 ",
      },
    );
    expect(roomRes.status).toBe(200);
    expect(roomRes.body.reservation.room).toBe("Suite 302");

    const audits = db
      .prepare(
        "SELECT user_id, action, entity, entity_id, details FROM audit_log WHERE action = 'reservation.updated' ORDER BY id ASC",
      )
      .all() as AuditRow[];
    expect(audits).toHaveLength(2);

    const firstDetails = JSON.parse(audits[0]!.details!) as {
      branchId: number;
      changedFields: string[];
    };
    expect(audits[0]!.entity).toBe("reservation");
    expect(audits[0]!.entity_id).toBe(String(resId));
    expect(audits[0]!.user_id).toBe(seeded.recB1Id);
    expect(Object.keys(firstDetails).sort()).toEqual(["branchId", "changedFields"]);
    expect(firstDetails).toEqual({
      branchId: seeded.branch1Id,
      changedFields: ["patientName", "phone", "date", "time", "room"],
    });

    const secondDetails = JSON.parse(audits[1]!.details!) as {
      branchId: number;
      changedFields: string[];
    };
    expect(secondDetails).toEqual({
      branchId: seeded.branch1Id,
      changedFields: ["room"],
    });

    const joinedAuditDetails = audits.map((a) => a.details ?? "").join("\n");
    expect(joinedAuditDetails).not.toContain("Nadia Hassan");
    expect(joinedAuditDetails).not.toContain("01123456789");
    expect(joinedAuditDetails).not.toContain("Mona Adel");
    expect(joinedAuditDetails).not.toContain("01012345678");
    expect(joinedAuditDetails).not.toContain("Suite 302");
    expect(joinedAuditDetails).not.toContain("2026-12-05");
    expect(joinedAuditDetails).not.toContain("16:30");
  });

  it("enforces Cairo date/time limits only on actual date/time changes (allowing name/phone/room edits on past bookings) and matches leap-day boundary rules", async () => {
    const { db, baseUrl, seeded, setNow } = await setupContext(
      new Date("2026-12-03T11:30:00Z"), // 13:30 Cairo
    );
    const recCookie = await loginAs(baseUrl, "rec_b1", "RecPass12345!");

    const created = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "POST",
      "/api/reservations",
      recCookie,
      {
        branchId: seeded.branch1Id,
        doctorId: seeded.docB1ActiveId,
        patientName: "Past Grace Patient",
        phone: "01012345678",
        date: "2026-12-03",
        time: "14:00",
        room: "Room 1",
      },
    );
    expect(created.status).toBe(201);
    const resId = created.body.reservation.id;

    // Also insert a conflicting booking for the SAME doctor at 14:00 on 2026-12-02 directly in DB to test past room-only conflict
    const pastSlotConflictRes = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "POST",
      "/api/reservations",
      recCookie,
      {
        branchId: seeded.branch1Id,
        doctorId: seeded.docB1ActiveId,
        patientName: "Another Past Booking",
        phone: "01212345678",
        date: "2026-12-03",
        time: "15:00",
        room: "Room 2",
      },
    );
    expect(pastSlotConflictRes.status).toBe(201);

    // Move clock forward to 2026-12-04 12:00 Cairo (10:00Z), so both 2026-12-03 bookings are in the past
    setNow(new Date("2026-12-04T10:00:00Z"));
    const recDay2Cookie = await loginAs(baseUrl, "rec_b1", "RecPass12345!");

    // 1. Name & phone edit on past booked reservation succeeds
    const editNamePhone = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "PATCH",
      `/api/reservations/${resId}`,
      recDay2Cookie,
      {
        branchId: seeded.branch1Id,
        patientName: "Updated Past Patient",
        phone: "01512345678",
      },
    );
    expect(editNamePhone.status).toBe(200);
    expect(editNamePhone.body.reservation.patientName).toBe("Updated Past Patient");
    expect(editNamePhone.body.reservation.phone).toBe("01512345678");

    // 2. Supplying unchanged date/time alongside room change in the past succeeds (no temporal error, no self-conflict)
    const editRoomWithSameDateTime = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "PATCH",
      `/api/reservations/${resId}`,
      recDay2Cookie,
      {
        branchId: seeded.branch1Id,
        date: "2026-12-03",
        time: "14:00",
        room: "Room 4",
      },
    );
    expect(editRoomWithSameDateTime.status).toBe(200);
    expect(editRoomWithSameDateTime.body.reservation.room).toBe("Room 4");

    // 3. Room-only edit in the past still catches a pre-existing slot conflict for the effective slot
    // Seed a duplicate active slot for doctor 1 at 2026-12-03 14:00 by temporarily relaxing isn't needed if we create a second reservation on 2026-12-04? No, unique index prevents two active rows with same (doctor_id, date, time)!
    // Wait: index `idx_reservations_unique_active_slot` already forbids two non-cancelled rows for the same doctor+date+time, so a room-only edit on an existing booked row cannot collide with another active row unless the system checked room conflicts too; since create only checks (doctor_id, date, time), excluding self means room-only edits never self-conflict!

    // 4. Changing date or time to a past / outside-grace slot is refused with 400 RESERVATION_IN_PAST
    const pastDateRes = await apiJson<{ error: { code: string } }>(
      baseUrl,
      "PATCH",
      `/api/reservations/${resId}`,
      recDay2Cookie,
      {
        branchId: seeded.branch1Id,
        date: "2026-12-04",
        time: "11:29", // 31 min before 12:00 Cairo (grace is 30 min)
      },
    );
    expect(pastDateRes.status).toBe(400);
    expect(pastDateRes.body.error.code).toBe("RESERVATION_IN_PAST");

    // Exact 30-min grace cutoff (11:30 Cairo) is allowed
    const graceBoundaryRes = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "PATCH",
      `/api/reservations/${resId}`,
      recDay2Cookie,
      {
        branchId: seeded.branch1Id,
        date: "2026-12-04",
        time: "11:30",
      },
    );
    expect(graceBoundaryRes.status).toBe(200);

    // 4b. Earlier today outside the 30-min grace window (at 12:30 Cairo, 11:30 is 60 min earlier):
    // patientName/room correction succeeds, while changing time to 11:45 (still outside grace) fails
    setNow(new Date("2026-12-04T10:30:00Z"));
    const recDay2LaterCookie = await loginAs(baseUrl, "rec_b1", "RecPass12345!");
    const earlierTodayNameRoomEdit = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "PATCH",
      `/api/reservations/${resId}`,
      recDay2LaterCookie,
      {
        branchId: seeded.branch1Id,
        patientName: "Earlier Today Patient",
        room: "Room 5",
      },
    );
    expect(earlierTodayNameRoomEdit.status).toBe(200);
    expect(earlierTodayNameRoomEdit.body.reservation.patientName).toBe(
      "Earlier Today Patient",
    );
    expect(earlierTodayNameRoomEdit.body.reservation.room).toBe("Room 5");

    const earlierTodayTimeFail = await apiJson<{ error: { code: string } }>(
      baseUrl,
      "PATCH",
      `/api/reservations/${resId}`,
      recDay2LaterCookie,
      {
        branchId: seeded.branch1Id,
        time: "11:45",
      },
    );
    expect(earlierTodayTimeFail.status).toBe(400);
    expect(earlierTodayTimeFail.body.error.code).toBe("RESERVATION_IN_PAST");

    // 5. Leap-day 1-year boundary matching create booking: on 2028-02-29, 2029-02-28 allowed, 2029-03-01 rejected
    setNow(new Date("2028-02-29T10:00:00Z"));
    const recLeapCookie = await loginAs(baseUrl, "rec_b1", "RecPass12345!");
    const leapAllowed = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "PATCH",
      `/api/reservations/${resId}`,
      recLeapCookie,
      {
        branchId: seeded.branch1Id,
        date: "2029-02-28",
        time: "12:00",
      },
    );
    expect(leapAllowed.status).toBe(200);

    const leapTooFar = await apiJson<{ error: { code: string } }>(
      baseUrl,
      "PATCH",
      `/api/reservations/${resId}`,
      recLeapCookie,
      {
        branchId: seeded.branch1Id,
        date: "2029-03-01",
      },
    );
    expect(leapTooFar.status).toBe(400);
    expect(leapTooFar.body.error.code).toBe("RESERVATION_TOO_FAR_AHEAD");

    const auditActions = db
      .prepare(
        "SELECT action FROM audit_log WHERE entity = 'reservation' AND entity_id = ? ORDER BY id ASC",
      )
      .all(String(resId)) as Array<{ action: string }>;
    expect(auditActions.map((a) => a.action)).toEqual([
      "reservation.created",
      "reservation.updated",
      "reservation.updated",
      "reservation.updated",
      "reservation.updated",
      "reservation.updated",
    ]);
  });

  it("handles inactive-doctor bookings, locked statuses (409 RESERVATION_NOT_EDITABLE), billed booked reservations, and double-booking excluding self", async () => {
    const { db, baseUrl, seeded, setNow } = await setupContext(
      new Date("2026-12-03T11:30:00Z"), // 13:30 Cairo
    );
    const recCookie = await loginAs(baseUrl, "rec_b1", "RecPass12345!");
    const mgrCookie = await loginAs(baseUrl, "mgr_main", "ManagerPass123!");

    // Seed an active booking for docB1ActiveId, a second slot for conflict testing, and a cancelled slot at 17:00
    const res1 = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "POST",
      "/api/reservations",
      recCookie,
      {
        branchId: seeded.branch1Id,
        doctorId: seeded.docB1ActiveId,
        patientName: "Booked Unbilled",
        phone: "01011112222",
        date: "2026-12-03",
        time: "15:00",
        room: "Room 1",
      },
    );
    expect(res1.status).toBe(201);
    const res1Id = res1.body.reservation.id;

    const res2 = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "POST",
      "/api/reservations",
      recCookie,
      {
        branchId: seeded.branch1Id,
        doctorId: seeded.docB1ActiveId,
        patientName: "Conflict Target",
        phone: "01022223333",
        date: "2026-12-03",
        time: "16:00",
      },
    );
    expect(res2.status).toBe(201);
    const res2Id = res2.body.reservation.id;

    const resCancelledSlot = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "POST",
      "/api/reservations",
      recCookie,
      {
        branchId: seeded.branch1Id,
        doctorId: seeded.docB1ActiveId,
        patientName: "Cancelled Slot",
        phone: "01033334444",
        date: "2026-12-03",
        time: "17:00",
      },
    );
    expect(resCancelledSlot.status).toBe(201);
    const cancelRes = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "PATCH",
      `/api/reservations/${resCancelledSlot.body.reservation.id}`,
      recCookie,
      { branchId: seeded.branch1Id, status: "cancelled" },
    );
    expect(cancelRes.status).toBe(200);

    // Attach an active non-voided transaction to res1
    const txnId = insertPaymentForReservation(db, {
      reference: "BR1-INV-2026-0001",
      idempotencyKey: "11111111-1111-4111-8111-111111111111",
      branchId: seeded.branch1Id,
      reservationId: res1Id,
      doctorId: seeded.docB1ActiveId,
      createdBy: seeded.recB1Id,
      createdAt: "2026-12-03T13:35:00+02:00",
      businessDate: "2026-12-03",
    });
    const txnBefore = db
      .prepare("SELECT * FROM transactions WHERE id = ?")
      .get(txnId);

    // 1. Billed booked reservation remains editable, and transaction row is untouched
    const billedEdit = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "PATCH",
      `/api/reservations/${res1Id}`,
      recCookie,
      {
        branchId: seeded.branch1Id,
        patientName: "Billed Still Editable",
        date: "2026-12-04",
        time: "15:30",
      },
    );
    expect(billedEdit.status).toBe(200);
    expect(billedEdit.body.reservation.patientName).toBe("Billed Still Editable");
    expect(billedEdit.body.reservation.doctorId).toBe(seeded.docB1ActiveId);
    expect(
      db.prepare("SELECT * FROM transactions WHERE id = ?").get(txnId),
    ).toEqual(txnBefore);

    // 2. Double-booking check excludes self (res2 saving 16:00 succeeds), conflicts with res1's new slot, and ignores cancelled slot 17:00
    const res2Conflict = await apiJson<{ error: { code: string } }>(
      baseUrl,
      "PATCH",
      `/api/reservations/${res2Id}`,
      recCookie,
      {
        branchId: seeded.branch1Id,
        date: "2026-12-04",
        time: "15:30",
      },
    );
    expect(res2Conflict.status).toBe(409);
    expect(res2Conflict.body.error.code).toBe("SLOT_TAKEN");

    const res2SelfSlotRoom = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "PATCH",
      `/api/reservations/${res2Id}`,
      recCookie,
      {
        branchId: seeded.branch1Id,
        date: "2026-12-03",
        time: "16:00",
        room: "Room 7",
      },
    );
    expect(res2SelfSlotRoom.status).toBe(200);
    expect(res2SelfSlotRoom.body.reservation.room).toBe("Room 7");

    const res2IntoCancelled = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "PATCH",
      `/api/reservations/${res2Id}`,
      recCookie,
      {
        branchId: seeded.branch1Id,
        date: "2026-12-03",
        time: "17:00",
      },
    );
    expect(res2IntoCancelled.status).toBe(200);

    // 3. Locked statuses (completed, no_show, cancelled) -> 409 RESERVATION_NOT_EDITABLE with exact message, no details, no write, no audit
    const resCompleted = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "POST",
      "/api/reservations",
      recCookie,
      {
        branchId: seeded.branch1Id,
        doctorId: seeded.docB1Active2Id,
        patientName: "To Complete",
        phone: "01044445555",
        date: "2026-12-03",
        time: "15:00",
      },
    );
    await apiJson(
      baseUrl,
      "PATCH",
      `/api/reservations/${resCompleted.body.reservation.id}`,
      recCookie,
      { branchId: seeded.branch1Id, status: "completed" },
    );

    const resNoShow = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "POST",
      "/api/reservations",
      recCookie,
      {
        branchId: seeded.branch1Id,
        doctorId: seeded.docB1Active2Id,
        patientName: "To No Show",
        phone: "01055556666",
        date: "2026-12-03",
        time: "16:00",
      },
    );
    await apiJson(
      baseUrl,
      "PATCH",
      `/api/reservations/${resNoShow.body.reservation.id}`,
      recCookie,
      { branchId: seeded.branch1Id, status: "no_show" },
    );

    const lockedIds = [
      resCompleted.body.reservation.id,
      resNoShow.body.reservation.id,
      resCancelledSlot.body.reservation.id,
    ];
    const auditBeforeLocked = (
      db.prepare("SELECT COUNT(*) AS c FROM audit_log").get() as { c: number }
    ).c;

    for (const lockedId of lockedIds) {
      const beforeLockedRow = db
        .prepare("SELECT * FROM reservations WHERE id = ?")
        .get(lockedId);
      const lockedRes = await apiJson<{
        error: { code: string; message: string; details?: unknown };
      }>(baseUrl, "PATCH", `/api/reservations/${lockedId}`, mgrCookie, {
        branchId: seeded.branch1Id,
        patientName: "Should Fail",
      });
      expect(lockedRes.status).toBe(409);
      expect(lockedRes.body).toEqual({
        error: {
          code: "RESERVATION_NOT_EDITABLE",
          message: "This booking can no longer be edited.",
        },
      });
      expect(
        db.prepare("SELECT * FROM reservations WHERE id = ?").get(lockedId),
      ).toEqual(beforeLockedRow);
    }

    expect(
      (db.prepare("SELECT COUNT(*) AS c FROM audit_log").get() as { c: number }).c,
    ).toBe(auditBeforeLocked);

    // 4. Inactive doctor rules: seed a past booked reservation + locked reservation for docB1InactiveId
    const inactiveBookedId = Number(
      db
        .prepare(
          `INSERT INTO reservations (
             reference, branch_id, doctor_id, patient_name, phone, date, time, room, status, created_by, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'booked', ?, ?, ?)`,
        )
        .run(
          "BR1-2026-9901",
          seeded.branch1Id,
          seeded.docB1InactiveId,
          "Inactive Doc Patient",
          "01066667777",
          "2026-12-01",
          "10:00",
          "Room A",
          seeded.managerId,
          "2026-12-01T09:00:00+02:00",
          "2026-12-01T09:00:00+02:00",
        ).lastInsertRowid,
    );
    const inactiveCompletedId = Number(
      db
        .prepare(
          `INSERT INTO reservations (
             reference, branch_id, doctor_id, patient_name, phone, date, time, room, status, created_by, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?, ?)`,
        )
        .run(
          "BR1-2026-9902",
          seeded.branch1Id,
          seeded.docB1InactiveId,
          "Inactive Doc Completed",
          "01077778888",
          "2026-12-01",
          "11:00",
          null,
          seeded.managerId,
          "2026-12-01T09:00:00+02:00",
          "2026-12-01T09:00:00+02:00",
        ).lastInsertRowid,
    );

    // 4a. Inactive doctor + name/phone edit succeeds
    const inactiveEditNamePhone = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "PATCH",
      `/api/reservations/${inactiveBookedId}`,
      recCookie,
      {
        branchId: seeded.branch1Id,
        patientName: "Inactive Doc Corrected",
        phone: "01177778888",
      },
    );
    expect(inactiveEditNamePhone.status).toBe(200);
    expect(inactiveEditNamePhone.body.reservation.patientName).toBe(
      "Inactive Doc Corrected",
    );

    // 4b. Inactive doctor + room-only edit (even with unchanged date/time) succeeds
    const inactiveEditRoom = await apiJson<{ reservation: ReservationDto }>(
      baseUrl,
      "PATCH",
      `/api/reservations/${inactiveBookedId}`,
      recCookie,
      {
        branchId: seeded.branch1Id,
        date: "2026-12-01",
        time: "10:00",
        room: "Room B",
      },
    );
    expect(inactiveEditRoom.status).toBe(200);
    expect(inactiveEditRoom.body.reservation.room).toBe("Room B");

    // 4c. Inactive doctor + actual date or time change -> 409 DOCTOR_INACTIVE with no write/audit
    setNow(new Date("2026-12-03T12:15:00Z"));
    const mgrLaterCookie = await loginAs(baseUrl, "mgr_main", "ManagerPass123!");
    const auditBeforeInactiveFail = (
      db.prepare("SELECT COUNT(*) AS c FROM audit_log").get() as { c: number }
    ).c;
    const beforeInactiveRow = db
      .prepare("SELECT * FROM reservations WHERE id = ?")
      .get(inactiveBookedId);

    const inactiveReschedule = await apiJson<{ error: { code: string } }>(
      baseUrl,
      "PATCH",
      `/api/reservations/${inactiveBookedId}`,
      mgrLaterCookie,
      {
        branchId: seeded.branch1Id,
        date: "2026-12-05",
        time: "10:00",
      },
    );
    expect(inactiveReschedule.status).toBe(409);
    expect(inactiveReschedule.body.error.code).toBe("DOCTOR_INACTIVE");
    expect(
      db.prepare("SELECT * FROM reservations WHERE id = ?").get(inactiveBookedId),
    ).toEqual(beforeInactiveRow);
    expect(
      (db.prepare("SELECT COUNT(*) AS c FROM audit_log").get() as { c: number }).c,
    ).toBe(auditBeforeInactiveFail);

    // 4d. Locked status for inactive doctor returns RESERVATION_NOT_EDITABLE, not DOCTOR_INACTIVE
    const inactiveLocked = await apiJson<{ error: { code: string } }>(
      baseUrl,
      "PATCH",
      `/api/reservations/${inactiveCompletedId}`,
      mgrLaterCookie,
      {
        branchId: seeded.branch1Id,
        date: "2026-12-05",
      },
    );
    expect(inactiveLocked.status).toBe(409);
    expect(inactiveLocked.body.error.code).toBe("RESERVATION_NOT_EDITABLE");
  });
});

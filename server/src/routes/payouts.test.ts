import crypto from "node:crypto";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type Database from "better-sqlite3";
import type { Express } from "express";
import { afterEach, describe, expect, it } from "vitest";
import { createApp, disposeApp, type CreateAppOptions } from "../app.js";
import type { PasswordService } from "../auth/password.js";
import {
  generateTransactionReference,
  insertTransaction,
  voidTransaction,
} from "../db/bills.js";
import { openDatabase } from "../db/connection.js";
import { resolveDefaultMigrationsDir, runMigrations } from "../db/migrator.js";
import {
  generateReservationReference,
  insertReservation,
} from "../db/reservations.js";
import { runImmediateTransaction } from "../db/transactions.js";
import { findUnprotectedBranchRoutes } from "../middleware/routeAudit.js";
import type {
  CreatePayoutResponse,
  DoctorPayoutBalanceDto,
  ListPayoutsResponse,
  ManagerPayoutListItemDto,
  ReceptionistPayoutListItemDto,
  ReversePayoutResponse,
} from "./payouts.js";

const ALLOWED_ORIGIN = "http://localhost:5173";

interface RunningServer {
  baseUrl: string;
  close: () => Promise<void>;
}

interface SeededPayoutTestData {
  branch1Id: number;
  branch2Id: number;
  managerId: number;
  recB1Id: number;
  recB1PeerId: number;
  recMultiId: number;
  mustChangeRecId: number;
  docB1ActiveId: number;
  docB1AlphaId: number;
  docB1InactiveId: number;
  docB2ActiveId: number;
  docB2InactiveId: number;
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

interface ErrorResponseBody {
  error: {
    code: string;
    message: string;
    details?: Record<string, unknown>;
  };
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
  method: string,
  urlPath: string,
  cookie?: string,
  body?: unknown,
): Promise<{ status: number; headers: Headers; body: T; rawText: string }> {
  const headers: Record<string, string> = {};
  if (cookie) {
    headers.cookie = cookie;
  }
  if (method !== "GET" && method !== "HEAD") {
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

  const rawText = await res.text();
  return {
    status: res.status,
    headers: res.headers,
    body: JSON.parse(rawText) as T,
    rawText,
  };
}

describe("Doctor payouts API (/api/payouts)", () => {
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
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  function setupTestEnv(
    initialNow = new Date("2026-12-06T12:00:00.000Z"),
    appOptions: Partial<CreateAppOptions> = {},
  ): {
    db: Database.Database;
    dbPath: string;
    seed: SeededPayoutTestData;
    setNow: (next: Date) => void;
    requestLogs: string[];
    warnLogs: string[];
    errorLogs: string[];
    start: () => Promise<RunningServer>;
  } {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "avicenna-payouts-api-"));
    tempDirs.push(dir);
    const dbPath = path.join(dir, "test.sqlite");
    const db = openDatabase(dbPath);
    openDbs.push(db);
    runMigrations(db, resolveDefaultMigrationsDir());

    const createdAt = "2026-11-01T10:00:00+02:00";
    const branch1Id = Number(
      db
        .prepare(
          "INSERT INTO branches (code, name, created_at, updated_at) VALUES ('BR1', 'Downtown', ?, ?)",
        )
        .run(createdAt, createdAt).lastInsertRowid,
    );
    const branch2Id = Number(
      db
        .prepare(
          "INSERT INTO branches (code, name, created_at, updated_at) VALUES ('MAI', 'Maadi', ?, ?)",
        )
        .run(createdAt, createdAt).lastInsertRowid,
    );

    const insertUser = db.prepare(
      `INSERT INTO users (
         username, full_name, password_hash, role, branch_id, active, must_change_password, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)`,
    );

    const managerId = Number(
      insertUser.run(
        "mgr",
        "Dr. Manager",
        "fast:ManagerPass123",
        "manager",
        null,
        0,
        createdAt,
        createdAt,
      ).lastInsertRowid,
    );
    const recB1Id = Number(
      insertUser.run(
        "rec_b1",
        "Rec B1",
        "fast:RecPass12345",
        "receptionist",
        branch1Id,
        0,
        createdAt,
        createdAt,
      ).lastInsertRowid,
    );
    const recB1PeerId = Number(
      insertUser.run(
        "rec_b1_peer",
        "Rec B1 Peer",
        "fast:RecPass12345",
        "receptionist",
        branch1Id,
        0,
        createdAt,
        createdAt,
      ).lastInsertRowid,
    );
    const recMultiId = Number(
      insertUser.run(
        "rec_multi",
        "Rec Multi",
        "fast:RecPass12345",
        "receptionist",
        branch1Id,
        0,
        createdAt,
        createdAt,
      ).lastInsertRowid,
    );
    const mustChangeRecId = Number(
      insertUser.run(
        "rec_temp",
        "Rec Temp",
        "fast:RecPass12345",
        "receptionist",
        branch1Id,
        1,
        createdAt,
        createdAt,
      ).lastInsertRowid,
    );

    db.prepare(
      "INSERT OR IGNORE INTO user_branches (user_id, branch_id, created_at) VALUES (?, ?, ?)",
    ).run(recMultiId, branch2Id, createdAt);

    const insertDoctor = db.prepare(
      `INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    const docB1ActiveId = Number(
      insertDoctor.run(
        branch1Id,
        "Dr. Ziad",
        "Cardiology",
        1,
        createdAt,
        createdAt,
      ).lastInsertRowid,
    );
    const docB1AlphaId = Number(
      insertDoctor.run(
        branch1Id,
        "dr. alpha",
        "Dermatology",
        1,
        createdAt,
        createdAt,
      ).lastInsertRowid,
    );
    const docB1InactiveId = Number(
      insertDoctor.run(
        branch1Id,
        "Dr. Mona Inactive",
        "Pediatrics",
        0,
        createdAt,
        createdAt,
      ).lastInsertRowid,
    );
    const docB2ActiveId = Number(
      insertDoctor.run(
        branch2Id,
        "Dr. Other Branch",
        "Orthopedics",
        1,
        createdAt,
        createdAt,
      ).lastInsertRowid,
    );
    const docB2InactiveId = Number(
      insertDoctor.run(
        branch2Id,
        "Dr. Other Inactive",
        "ENT",
        0,
        createdAt,
        createdAt,
      ).lastInsertRowid,
    );

    let currentNow = initialNow;
    const requestLogs: string[] = [];
    const warnLogs: string[] = [];
    const errorLogs: string[] = [];

    const app = createApp(db, {
      nodeEnv: "development",
      allowedOrigins: [ALLOWED_ORIGIN],
      passwordService: createFastPasswordService(),
      now: () => currentNow,
      enableRequestLogging: true,
      logRequest: (line) => requestLogs.push(line),
      logWarn: (line) => warnLogs.push(line),
      logError: (line) => errorLogs.push(line),
      sessionPruneIntervalMs: 0,
      ...appOptions,
    });
    apps.push(app);
    expect(findUnprotectedBranchRoutes(app)).toEqual([]);

    return {
      db,
      dbPath,
      seed: {
        branch1Id,
        branch2Id,
        managerId,
        recB1Id,
        recB1PeerId,
        recMultiId,
        mustChangeRecId,
        docB1ActiveId,
        docB1AlphaId,
        docB1InactiveId,
        docB2ActiveId,
        docB2InactiveId,
      },
      setNow: (next: Date) => {
        currentNow = next;
      },
      requestLogs,
      warnLogs,
      errorLogs,
      start: async () => {
        const srv = await startTestServer(app);
        servers.push(srv);
        return srv;
      },
    };
  }

  function insertBill(
    db: Database.Database,
    params: {
      branchId: number;
      doctorId: number;
      createdBy: number;
      amount: number;
      clinicRateBp?: number;
      at: Date;
      reservationId?: number | null;
    },
  ): { id: number; reference: string } {
    return runImmediateTransaction(db, () => {
      const ref = generateTransactionReference(db, {
        branchId: params.branchId,
        now: () => params.at,
      });
      return insertTransaction(db, ref, {
        branchId: params.branchId,
        idempotencyKey: crypto.randomUUID(),
        doctorId: params.doctorId,
        reservationId: params.reservationId ?? null,
        amount: params.amount,
        patientSource: "clinic",
        clinicRateBp: params.clinicRateBp ?? 2000, // 80% to doctor
        platformRateBp: 0,
        paymentMethod: "cash",
        createdBy: params.createdBy,
      });
    });
  }

  it("computes balances from non-voided bills and non-reversed payouts, supports partial payouts, handles negative outstanding after void, and enforces PAYOUT_EXCEEDS_BALANCE", async () => {
    const day = new Date("2026-12-06T12:00:00.000Z"); // 2026-12-06 in Cairo
    const env = setupTestEnv(day);
    const srv = await env.start();
    const recCookie = await loginAs(srv.baseUrl, "rec_b1", "RecPass12345");
    const mgrCookie = await loginAs(srv.baseUrl, "mgr", "ManagerPass123");

    // Seed a reservation with secret patient PII to verify payout endpoints never leak patient data
    const secretPatientName = "Secret Patient Hoda";
    const secretPhone = "01099887766";
    const resId = runImmediateTransaction(env.db, () => {
      const rRef = generateReservationReference(env.db, {
        branchId: env.seed.branch1Id,
        now: () => day,
      });
      return insertReservation(env.db, rRef, {
        branchId: env.seed.branch1Id,
        doctorId: env.seed.docB1ActiveId,
        patientName: secretPatientName,
        phone: secretPhone,
        date: "2026-12-06",
        time: "14:00",
        room: "Room 9",
        createdBy: env.seed.recB1Id,
      }).id;
    });

    // Bills in branch 1 on 2026-12-06:
    // - docB1ActiveId: 1000 (doctor 800) + 500 (doctor 400) = 1200 owed
    // - docB1AlphaId: 1000 (doctor 800), then voided -> 0 owed
    // - docB1InactiveId: 500 (doctor 400) -> 400 owed
    // - branch 2 docB2ActiveId: 2000 (doctor 1600) -> must never appear in branch 1
    const bill1 = insertBill(env.db, {
      branchId: env.seed.branch1Id,
      doctorId: env.seed.docB1ActiveId,
      createdBy: env.seed.recB1Id,
      amount: 1000,
      at: day,
      reservationId: resId,
    });
    insertBill(env.db, {
      branchId: env.seed.branch1Id,
      doctorId: env.seed.docB1ActiveId,
      createdBy: env.seed.recB1Id,
      amount: 500,
      at: day,
    });
    const billAlpha = insertBill(env.db, {
      branchId: env.seed.branch1Id,
      doctorId: env.seed.docB1AlphaId,
      createdBy: env.seed.recB1Id,
      amount: 1000,
      at: day,
    });
    runImmediateTransaction(env.db, () => {
      voidTransaction(env.db, {
        id: billAlpha.id,
        branchId: env.seed.branch1Id,
        voidedAt: "2026-12-06T14:05:00+02:00",
        voidedBy: env.seed.managerId,
        voidReason: "Voided before payout",
      });
    });
    insertBill(env.db, {
      branchId: env.seed.branch1Id,
      doctorId: env.seed.docB1InactiveId,
      createdBy: env.seed.recB1Id,
      amount: 500,
      at: day,
    });
    insertBill(env.db, {
      branchId: env.seed.branch2Id,
      doctorId: env.seed.docB2ActiveId,
      createdBy: env.seed.managerId,
      amount: 2000,
      at: day,
    });

    // Attempting payout for docB1AlphaId (nothing owed because only bill was voided) -> 409 PAYOUT_EXCEEDS_BALANCE { outstandingAmount: 0 }
    const zeroOwedRes = await apiJson<ErrorResponseBody>(
      srv.baseUrl,
      "POST",
      "/api/payouts",
      recCookie,
      {
        branchId: env.seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: env.seed.docB1AlphaId,
        forDate: "2026-12-06",
        amount: 100,
        method: "cash",
      },
    );
    expect(zeroOwedRes.status).toBe(409);
    expect(zeroOwedRes.headers.get("cache-control")).toBe("no-store");
    expect(zeroOwedRes.body.error).toEqual({
      code: "PAYOUT_EXCEEDS_BALANCE",
      message: expect.any(String),
      details: { outstandingAmount: 0 },
    });

    // Attempting payout above balance for docB1ActiveId (1201 > 1200) -> 409 { outstandingAmount: 1200 }
    const overBalanceRes = await apiJson<ErrorResponseBody>(
      srv.baseUrl,
      "POST",
      "/api/payouts",
      recCookie,
      {
        branchId: env.seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: env.seed.docB1ActiveId,
        forDate: "2026-12-06",
        amount: 1201,
        method: "cash",
      },
    );
    expect(overBalanceRes.status).toBe(409);
    expect(overBalanceRes.body.error).toEqual({
      code: "PAYOUT_EXCEEDS_BALANCE",
      message: expect.any(String),
      details: { outstandingAmount: 1200 },
    });

    // Partial payout for docB1ActiveId (700) -> 201 BR1-PAY-2026-0001 (no counter gap from 409s!)
    const pay1 = await apiJson<CreatePayoutResponse>(
      srv.baseUrl,
      "POST",
      "/api/payouts",
      recCookie,
      {
        branchId: env.seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: env.seed.docB1ActiveId,
        forDate: "2026-12-06",
        amount: 700,
        method: "cash",
      },
    );
    expect(pay1.status).toBe(201);
    expect(pay1.headers.get("cache-control")).toBe("no-store");
    expect(pay1.body.payout).toEqual({
      id: expect.any(Number),
      reference: "BR1-PAY-2026-0001",
      doctorId: env.seed.docB1ActiveId,
      forDate: "2026-12-06",
      amount: 700,
      method: "cash",
      createdAt: "2026-12-06T14:00:00+02:00",
    });
    expect(Object.keys(pay1.body.payout).sort()).toEqual([
      "amount",
      "createdAt",
      "doctorId",
      "forDate",
      "id",
      "method",
      "reference",
    ]);

    // Attempting 501 (> remaining 500) -> 409 { outstandingAmount: 500 }
    const overRemRes = await apiJson<ErrorResponseBody>(
      srv.baseUrl,
      "POST",
      "/api/payouts",
      recCookie,
      {
        branchId: env.seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: env.seed.docB1ActiveId,
        forDate: "2026-12-06",
        amount: 501,
        method: "bank_transfer",
      },
    );
    expect(overRemRes.status).toBe(409);
    expect(overRemRes.body.error.details).toEqual({ outstandingAmount: 500 });

    // Remaining partial payout (300) -> 201 BR1-PAY-2026-0002 (outstanding = 200)
    const pay2 = await apiJson<CreatePayoutResponse>(
      srv.baseUrl,
      "POST",
      "/api/payouts",
      recCookie,
      {
        branchId: env.seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: env.seed.docB1ActiveId,
        forDate: "2026-12-06",
        amount: 300,
        method: "bank_transfer",
      },
    );
    expect(pay2.status).toBe(201);
    expect(pay2.body.payout.reference).toBe("BR1-PAY-2026-0002");

    // GET /api/payouts (receptionist vs manager):
    // Ordered by doctorName COLLATE NOCASE ASC, doctorId ASC ("Dr. Mona Inactive" before "Dr. Ziad"; docB1AlphaId omitted since 0 owed & 0 payouts)
    const getRec = await apiJson<ListPayoutsResponse>(
      srv.baseUrl,
      "GET",
      `/api/payouts?branchId=${env.seed.branch1Id}`,
      recCookie,
    );
    expect(getRec.status).toBe(200);
    expect(getRec.headers.get("cache-control")).toBe("no-store");
    expect(getRec.body.balances).toEqual<DoctorPayoutBalanceDto[]>([
      {
        doctorId: env.seed.docB1InactiveId,
        doctorName: "Dr. Mona Inactive",
        active: false,
        owedAmount: 400,
        paidAmount: 0,
        outstandingAmount: 400,
      },
      {
        doctorId: env.seed.docB1ActiveId,
        doctorName: "Dr. Ziad",
        active: true,
        owedAmount: 1200,
        paidAmount: 1000,
        outstandingAmount: 200,
      },
    ]);
    // Payouts newest first, exact keys for receptionist (no reversalReason, no creator, no idempotencyKey)
    expect(getRec.body.payouts).toHaveLength(2);
    expect(getRec.body.payouts[0]?.id).toBe(pay2.body.payout.id);
    expect(getRec.body.payouts[1]?.id).toBe(pay1.body.payout.id);
    for (const item of getRec.body.payouts as ReceptionistPayoutListItemDto[]) {
      expect(Object.keys(item).sort()).toEqual([
        "amount",
        "createdAt",
        "doctorActive",
        "doctorId",
        "doctorName",
        "forDate",
        "id",
        "method",
        "reference",
        "reversed",
        "reversedAt",
      ]);
      expect(item.doctorName).toBe("Dr. Ziad");
      expect(item.doctorActive).toBe(true);
      expect("reversalReason" in item).toBe(false);
    }
    expect(getRec.rawText).not.toContain(secretPatientName);
    expect(getRec.rawText).not.toContain(secretPhone);
    expect(getRec.rawText).not.toContain("Dr. Other Branch");

    // Now void bill1 (800 doctor_amount): owed drops from 1200 to 400, paid stays 1000 -> outstanding becomes -600!
    // No automatic payout reversal occurs.
    runImmediateTransaction(env.db, () => {
      voidTransaction(env.db, {
        id: bill1.id,
        branchId: env.seed.branch1Id,
        voidedAt: "2026-12-06T14:30:00+02:00",
        voidedBy: env.seed.managerId,
        voidReason: "Bill cancelled after payout",
      });
    });

    const getAfterVoid = await apiJson<ListPayoutsResponse>(
      srv.baseUrl,
      "GET",
      `/api/payouts?branchId=${env.seed.branch1Id}&date=2026-12-06`,
      mgrCookie,
    );
    expect(getAfterVoid.status).toBe(200);
    expect(getAfterVoid.body.balances).toEqual<DoctorPayoutBalanceDto[]>([
      {
        doctorId: env.seed.docB1InactiveId,
        doctorName: "Dr. Mona Inactive",
        active: false,
        owedAmount: 400,
        paidAmount: 0,
        outstandingAmount: 400,
      },
      {
        doctorId: env.seed.docB1ActiveId,
        doctorName: "Dr. Ziad",
        active: true,
        owedAmount: 400,
        paidAmount: 1000,
        outstandingAmount: -600,
      },
    ]);
    for (const item of getAfterVoid.body.payouts as ManagerPayoutListItemDto[]) {
      expect(Object.keys(item).sort()).toEqual([
        "amount",
        "createdAt",
        "doctorActive",
        "doctorId",
        "doctorName",
        "forDate",
        "id",
        "method",
        "reference",
        "reversalReason",
        "reversed",
        "reversedAt",
      ]);
      expect(item.doctorName).toBe("Dr. Ziad");
      expect(item.doctorActive).toBe(true);
      expect(item.reversalReason).toBeNull();
    }

    // Attempting a new payout while outstanding is negative (-600) -> 409 { outstandingAmount: -600 }
    const negRes = await apiJson<ErrorResponseBody>(
      srv.baseUrl,
      "POST",
      "/api/payouts",
      recCookie,
      {
        branchId: env.seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: env.seed.docB1ActiveId,
        forDate: "2026-12-06",
        amount: 50,
        method: "cash",
      },
    );
    expect(negRes.status).toBe(409);
    expect(negRes.body.error.details).toEqual({ outstandingAmount: -600 });
  });

  it("serializes simultaneous payouts for the same doctor and date so exactly one succeeds when together they exceed owed", async () => {
    const day = new Date("2026-12-06T12:00:00.000Z");
    const env = setupTestEnv(day);
    const srv = await env.start();
    const recCookie = await loginAs(srv.baseUrl, "rec_b1", "RecPass12345");
    const peerCookie = await loginAs(srv.baseUrl, "rec_b1_peer", "RecPass12345");

    // 1000 bill -> 800 owed to docB1ActiveId
    insertBill(env.db, {
      branchId: env.seed.branch1Id,
      doctorId: env.seed.docB1ActiveId,
      createdBy: env.seed.recB1Id,
      amount: 1000,
      at: day,
    });

    // Fire two concurrent 600 EGP payouts (total 1200 > 800)
    const [resA, resB] = await Promise.all([
      apiJson<CreatePayoutResponse | ErrorResponseBody>(
        srv.baseUrl,
        "POST",
        "/api/payouts",
        recCookie,
        {
          branchId: env.seed.branch1Id,
          idempotencyKey: crypto.randomUUID(),
          doctorId: env.seed.docB1ActiveId,
          forDate: "2026-12-06",
          amount: 600,
          method: "cash",
        },
      ),
      apiJson<CreatePayoutResponse | ErrorResponseBody>(
        srv.baseUrl,
        "POST",
        "/api/payouts",
        peerCookie,
        {
          branchId: env.seed.branch1Id,
          idempotencyKey: crypto.randomUUID(),
          doctorId: env.seed.docB1ActiveId,
          forDate: "2026-12-06",
          amount: 600,
          method: "bank_transfer",
        },
      ),
    ]);

    const statuses = [resA.status, resB.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);

    const failed = resA.status === 409 ? resA : resB;
    expect((failed.body as ErrorResponseBody).error).toEqual({
      code: "PAYOUT_EXCEEDS_BALANCE",
      message: expect.any(String),
      details: { outstandingAmount: 200 },
    });

    const totalPaidRow = env.db
      .prepare(
        "SELECT COALESCE(SUM(amount), 0) AS total_paid FROM doctor_payouts WHERE branch_id = ? AND doctor_id = ? AND for_date = ? AND reversed_at IS NULL",
      )
      .get(env.seed.branch1Id, env.seed.docB1ActiveId, "2026-12-06") as {
      total_paid: number;
    };
    expect(totalPaidRow.total_paid).toBe(600);
  });

  it("allows payouts and reversals for inactive doctors, excludes other-branch inactive doctors with 404 DOCTOR_NOT_FOUND, and never returns DOCTOR_INACTIVE", async () => {
    const day = new Date("2026-12-06T12:00:00.000Z");
    const env = setupTestEnv(day);
    const srv = await env.start();
    const recCookie = await loginAs(srv.baseUrl, "rec_b1", "RecPass12345");
    const mgrCookie = await loginAs(srv.baseUrl, "mgr", "ManagerPass123");

    // 1. Inactive doctor with nothing outstanding -> 409 PAYOUT_EXCEEDS_BALANCE (never DOCTOR_INACTIVE)
    const inactiveNoBalance = await apiJson<ErrorResponseBody>(
      srv.baseUrl,
      "POST",
      "/api/payouts",
      recCookie,
      {
        branchId: env.seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: env.seed.docB1InactiveId,
        forDate: "2026-12-06",
        amount: 100,
        method: "cash",
      },
    );
    expect(inactiveNoBalance.status).toBe(409);
    expect(inactiveNoBalance.body.error.code).toBe("PAYOUT_EXCEEDS_BALANCE");
    expect(inactiveNoBalance.body.error.code).not.toBe("DOCTOR_INACTIVE");

    // 2. Inactive doctor in another branch vs nonexistent doctor -> identical 404 DOCTOR_NOT_FOUND
    const otherBranchInactive = await apiJson<ErrorResponseBody>(
      srv.baseUrl,
      "POST",
      "/api/payouts",
      recCookie,
      {
        branchId: env.seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: env.seed.docB2InactiveId,
        forDate: "2026-12-06",
        amount: 100,
        method: "cash",
      },
    );
    const nonexistentDoc = await apiJson<ErrorResponseBody>(
      srv.baseUrl,
      "POST",
      "/api/payouts",
      recCookie,
      {
        branchId: env.seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: 999999,
        forDate: "2026-12-06",
        amount: 100,
        method: "cash",
      },
    );
    expect(otherBranchInactive.status).toBe(404);
    expect(otherBranchInactive.body).toEqual(nonexistentDoc.body);
    expect(otherBranchInactive.body.error.code).toBe("DOCTOR_NOT_FOUND");

    // 3. Inactive doctor with positive balance -> partial payout, then remainder allowed
    insertBill(env.db, {
      branchId: env.seed.branch1Id,
      doctorId: env.seed.docB1InactiveId,
      createdBy: env.seed.recB1Id,
      amount: 1000, // 800 doctor share
      at: day,
    });
    const inactivePay1 = await apiJson<CreatePayoutResponse>(
      srv.baseUrl,
      "POST",
      "/api/payouts",
      recCookie,
      {
        branchId: env.seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: env.seed.docB1InactiveId,
        forDate: "2026-12-06",
        amount: 300,
        method: "cash",
      },
    );
    expect(inactivePay1.status).toBe(201);

    const inactivePay2 = await apiJson<CreatePayoutResponse>(
      srv.baseUrl,
      "POST",
      "/api/payouts",
      recCookie,
      {
        branchId: env.seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: env.seed.docB1InactiveId,
        forDate: "2026-12-06",
        amount: 500,
        method: "bank_transfer",
      },
    );
    expect(inactivePay2.status).toBe(201);

    // 4. Reverse a payout for an inactive doctor -> allowed
    const reverseInactive = await apiJson<ReversePayoutResponse>(
      srv.baseUrl,
      "POST",
      `/api/payouts/${inactivePay2.body.payout.id}/reverse`,
      mgrCookie,
      { branchId: env.seed.branch1Id, reason: "Incorrect bank transfer amount" },
    );
    expect(reverseInactive.status).toBe(200);

    // 5. Active doctor deactivated between two payouts -> second payout still succeeds
    insertBill(env.db, {
      branchId: env.seed.branch1Id,
      doctorId: env.seed.docB1ActiveId,
      createdBy: env.seed.recB1Id,
      amount: 500, // 400 doctor share
      at: day,
    });
    const activeBeforeDeactivate = await apiJson<CreatePayoutResponse>(
      srv.baseUrl,
      "POST",
      "/api/payouts",
      recCookie,
      {
        branchId: env.seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: env.seed.docB1ActiveId,
        forDate: "2026-12-06",
        amount: 150,
        method: "cash",
      },
    );
    expect(activeBeforeDeactivate.status).toBe(201);

    env.db
      .prepare("UPDATE doctors SET active = 0 WHERE id = ?")
      .run(env.seed.docB1ActiveId);

    const afterDeactivate = await apiJson<CreatePayoutResponse>(
      srv.baseUrl,
      "POST",
      "/api/payouts",
      recCookie,
      {
        branchId: env.seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: env.seed.docB1ActiveId,
        forDate: "2026-12-06",
        amount: 250,
        method: "cash",
      },
    );
    expect(afterDeactivate.status).toBe(201);

    const listRes = await apiJson<ListPayoutsResponse>(
      srv.baseUrl,
      "GET",
      `/api/payouts?branchId=${env.seed.branch1Id}`,
      mgrCookie,
    );
    expect(listRes.status).toBe(200);
    expect(listRes.body.balances).toEqual([
      {
        doctorId: env.seed.docB1InactiveId,
        doctorName: "Dr. Mona Inactive",
        active: false,
        owedAmount: 800,
        paidAmount: 300,
        outstandingAmount: 500,
      },
      {
        doctorId: env.seed.docB1ActiveId,
        doctorName: "Dr. Ziad",
        active: false,
        owedAmount: 400,
        paidAmount: 400,
        outstandingAmount: 0,
      },
    ]);
  });

  it("enforces receptionist date window, future dates, and read-only out-of-window idempotency replays without transactions or writes", async () => {
    // 2026-12-10 23:55 Cairo (5 minutes before Cairo midnight); RECEPTIONIST_HISTORY_DAYS = 7 -> earliest allowed = 2026-12-03
    const dayDec10 = new Date("2026-12-10T21:55:00.000Z");
    const env = setupTestEnv(dayDec10, { receptionistHistoryDays: 7 });
    const srv = await env.start();
    const recCookie = await loginAs(srv.baseUrl, "rec_b1", "RecPass12345");
    const peerCookie = await loginAs(srv.baseUrl, "rec_b1_peer", "RecPass12345");
    const multiCookie = await loginAs(srv.baseUrl, "rec_multi", "RecPass12345");
    const mgrCookie = await loginAs(srv.baseUrl, "mgr", "ManagerPass123");

    // Seed bills on 2026-12-03 (oldest allowed), 2026-12-02 (outside window), and 2026-12-10 (today)
    const dec03 = new Date("2026-12-03T10:00:00.000Z");
    const dec02 = new Date("2026-12-02T10:00:00.000Z");
    insertBill(env.db, {
      branchId: env.seed.branch1Id,
      doctorId: env.seed.docB1ActiveId,
      createdBy: env.seed.recB1Id,
      amount: 1000, // 800 owed
      at: dec03,
    });
    insertBill(env.db, {
      branchId: env.seed.branch1Id,
      doctorId: env.seed.docB1ActiveId,
      createdBy: env.seed.managerId,
      amount: 1000, // 800 owed
      at: dec02,
    });
    insertBill(env.db, {
      branchId: env.seed.branch2Id,
      doctorId: env.seed.docB2ActiveId,
      createdBy: env.seed.managerId,
      amount: 1000,
      at: dec03,
    });

    // Future date -> 400 VALIDATION_ERROR for both receptionist and manager
    for (const cookie of [recCookie, mgrCookie]) {
      const getFuture = await apiJson<ErrorResponseBody>(
        srv.baseUrl,
        "GET",
        `/api/payouts?branchId=${env.seed.branch1Id}&date=2026-12-11`,
        cookie,
      );
      expect(getFuture.status).toBe(400);
      expect(getFuture.body.error.code).toBe("VALIDATION_ERROR");

      const postFuture = await apiJson<ErrorResponseBody>(
        srv.baseUrl,
        "POST",
        "/api/payouts",
        cookie,
        {
          branchId: env.seed.branch1Id,
          idempotencyKey: crypto.randomUUID(),
          doctorId: env.seed.docB1ActiveId,
          forDate: "2026-12-11",
          amount: 100,
          method: "cash",
        },
      );
      expect(postFuture.status).toBe(400);
      expect(postFuture.body.error.code).toBe("VALIDATION_ERROR");
    }

    // Oldest allowed day (2026-12-03): GET and POST succeed for receptionist; dateWindow verified
    const getOldest = await apiJson<ListPayoutsResponse>(
      srv.baseUrl,
      "GET",
      `/api/payouts?branchId=${env.seed.branch1Id}&date=2026-12-03`,
      recCookie,
    );
    expect(getOldest.status).toBe(200);
    expect(getOldest.body.dateWindow).toEqual({
      earliestDate: "2026-12-03",
      latestDate: "2026-12-10",
    });

    const retryKey = crypto.randomUUID();
    const createOnOldest = await apiJson<CreatePayoutResponse>(
      srv.baseUrl,
      "POST",
      "/api/payouts",
      recCookie,
      {
        branchId: env.seed.branch1Id,
        idempotencyKey: retryKey.toUpperCase(),
        doctorId: env.seed.docB1ActiveId,
        forDate: "2026-12-03",
        amount: 300,
        method: "cash",
      },
    );
    expect(createOnOldest.status).toBe(201);

    // Date outside window (2026-12-02) -> GET returns 403 DATE_OUT_OF_WINDOW for receptionist, 200 for manager
    const getOutsideRec = await apiJson<ErrorResponseBody>(
      srv.baseUrl,
      "GET",
      `/api/payouts?branchId=${env.seed.branch1Id}&date=2026-12-02`,
      recCookie,
    );
    expect(getOutsideRec.status).toBe(403);
    expect(getOutsideRec.body.error.code).toBe("DATE_OUT_OF_WINDOW");

    const getOutsideMgr = await apiJson<ListPayoutsResponse>(
      srv.baseUrl,
      "GET",
      `/api/payouts?branchId=${env.seed.branch1Id}&date=2026-12-02`,
      mgrCookie,
    );
    expect(getOutsideMgr.status).toBe(200);
    expect(getOutsideMgr.body.dateWindow).toEqual({
      earliestDate: null,
      latestDate: "2026-12-10",
    });

    // Manager can create payout on 2026-12-02
    const mgrOldPay = await apiJson<CreatePayoutResponse>(
      srv.baseUrl,
      "POST",
      "/api/payouts",
      mgrCookie,
      {
        branchId: env.seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: env.seed.docB1ActiveId,
        forDate: "2026-12-02",
        amount: 200,
        method: "bank_transfer",
      },
    );
    expect(mgrOldPay.status).toBe(201);

    // Advance Cairo clock past midnight to 2026-12-11: 2026-12-03 is now OUTSIDE receptionist's window!
    env.setNow(new Date("2026-12-10T22:01:00.000Z")); // 2026-12-11T00:01:00+02:00 in Cairo

    // Reverse the 2026-12-03 payout as manager first, to confirm replay STILL returns stored creation fields
    const reverseRes = await apiJson<ReversePayoutResponse>(
      srv.baseUrl,
      "POST",
      `/api/payouts/${createOnOldest.body.payout.id}/reverse`,
      mgrCookie,
      { branchId: env.seed.branch1Id, reason: "Reversed after midnight" },
    );
    expect(reverseRes.status).toBe(200);

    const auditCountBeforeReplay = (
      env.db.prepare("SELECT COUNT(*) AS c FROM audit_log").get() as { c: number }
    ).c;
    const counterBeforeReplay = env.db
      .prepare(
        "SELECT last_number FROM counters WHERE branch_id = ? AND entity = 'payout' AND year = 2026",
      )
      .get(env.seed.branch1Id) as { last_number: number };

    // Retry with same key after midnight -> 200 with stored creation fields, no new ref, no audit
    const replayAfterMidnight = await apiJson<CreatePayoutResponse>(
      srv.baseUrl,
      "POST",
      "/api/payouts",
      recCookie,
      {
        branchId: env.seed.branch1Id,
        idempotencyKey: retryKey,
        doctorId: env.seed.docB1ActiveId,
        forDate: "2026-12-03",
        amount: 300,
        method: "cash",
      },
    );
    expect(replayAfterMidnight.status).toBe(200);
    expect(replayAfterMidnight.body).toEqual(createOnOldest.body);

    expect(
      (
        env.db.prepare("SELECT COUNT(*) AS c FROM audit_log").get() as {
          c: number;
        }
      ).c,
    ).toBe(auditCountBeforeReplay);
    expect(
      env.db
        .prepare(
          "SELECT last_number FROM counters WHERE branch_id = ? AND entity = 'payout' AND year = 2026",
        )
        .get(env.seed.branch1Id),
    ).toEqual(counterBeforeReplay);

    // Unused key out-of-window -> 403 DATE_OUT_OF_WINDOW, zero transaction / zero DB changes
    const changesBeforeRefusal = (
      env.db.prepare("SELECT total_changes() AS c").get() as { c: number }
    ).c;

    // Spy on BEGIN IMMEDIATE via a temporary trigger/check: better yet, check total_changes() and sessions/audit/counters
    const recSessionBefore = env.db
      .prepare(
        "SELECT last_activity_at, idle_expires_at FROM sessions WHERE user_id = ? ORDER BY id DESC LIMIT 1",
      )
      .get(env.seed.recB1Id);

    const unusedKeyOutside = await apiJson<ErrorResponseBody>(
      srv.baseUrl,
      "POST",
      "/api/payouts",
      recCookie,
      {
        branchId: env.seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: env.seed.docB1ActiveId,
        forDate: "2026-12-03",
        amount: 100,
        method: "cash",
      },
    );
    expect(unusedKeyOutside.status).toBe(403);
    expect(unusedKeyOutside.body.error).toEqual({
      code: "DATE_OUT_OF_WINDOW",
      message: expect.any(String),
    });

    const changesAfterRefusal = (
      env.db.prepare("SELECT total_changes() AS c").get() as { c: number }
    ).c;
    expect(changesAfterRefusal).toBe(changesBeforeRefusal);
    expect(
      env.db
        .prepare(
          "SELECT last_activity_at, idle_expires_at FROM sessions WHERE user_id = ? ORDER BY id DESC LIMIT 1",
        )
        .get(env.seed.recB1Id),
    ).toEqual(recSessionBefore);

    // Proof that out-of-window lookup acquires no write lock / opens no transaction:
    // hold BEGIN IMMEDIATE on a second SQLite connection while calling both replay (200) and unused-key refusal (403)
    const lockConn = openDatabase(env.dbPath);
    openDbs.push(lockConn);
    lockConn.exec("BEGIN IMMEDIATE");
    try {
      const lockedReplay = await apiJson<CreatePayoutResponse>(
        srv.baseUrl,
        "POST",
        "/api/payouts",
        recCookie,
        {
          branchId: env.seed.branch1Id,
          idempotencyKey: retryKey,
          doctorId: env.seed.docB1ActiveId,
          forDate: "2026-12-03",
          amount: 300,
          method: "cash",
        },
      );
      expect(lockedReplay.status).toBe(200);
      expect(lockedReplay.body).toEqual(createOnOldest.body);

      const lockedRefusal = await apiJson<ErrorResponseBody>(
        srv.baseUrl,
        "POST",
        "/api/payouts",
        recCookie,
        {
          branchId: env.seed.branch1Id,
          idempotencyKey: crypto.randomUUID(),
          doctorId: env.seed.docB1ActiveId,
          forDate: "2026-12-03",
          amount: 100,
          method: "cash",
        },
      );
      expect(lockedRefusal.status).toBe(403);
      expect(lockedRefusal.body).toEqual(unusedKeyOutside.body);
    } finally {
      if (lockConn.inTransaction) {
        lockConn.exec("ROLLBACK");
      }
      lockConn.close();
    }

    // Same out-of-window retryKey by different user, different branch, or changed payload -> IDENTICAL 403 DATE_OUT_OF_WINDOW (no key leak!)
    const diffUserOutside = await apiJson<ErrorResponseBody>(
      srv.baseUrl,
      "POST",
      "/api/payouts",
      peerCookie,
      {
        branchId: env.seed.branch1Id,
        idempotencyKey: retryKey,
        doctorId: env.seed.docB1ActiveId,
        forDate: "2026-12-03",
        amount: 300,
        method: "cash",
      },
    );
    const diffBranchOutside = await apiJson<ErrorResponseBody>(
      srv.baseUrl,
      "POST",
      "/api/payouts",
      multiCookie,
      {
        branchId: env.seed.branch2Id,
        idempotencyKey: retryKey,
        doctorId: env.seed.docB2ActiveId,
        forDate: "2026-12-03",
        amount: 300,
        method: "cash",
      },
    );
    const diffAmountOutside = await apiJson<ErrorResponseBody>(
      srv.baseUrl,
      "POST",
      "/api/payouts",
      recCookie,
      {
        branchId: env.seed.branch1Id,
        idempotencyKey: retryKey,
        doctorId: env.seed.docB1ActiveId,
        forDate: "2026-12-03",
        amount: 299,
        method: "cash",
      },
    );

    expect(diffUserOutside.status).toBe(403);
    expect(diffUserOutside.body).toEqual(unusedKeyOutside.body);
    expect(diffBranchOutside.status).toBe(403);
    expect(diffBranchOutside.body).toEqual(unusedKeyOutside.body);
    expect(diffAmountOutside.status).toBe(403);
    expect(diffAmountOutside.body).toEqual(unusedKeyOutside.body);
  });

  it("handles in-window idempotency replays, IDEMPOTENCY_KEY_REUSED across users/branches/payloads, over-cap maxAmountEgp, and zero-gap refusals", async () => {
    const day = new Date("2026-12-06T12:00:00.000Z");
    const env = setupTestEnv(day, { maxTransactionAmountEgp: 5000 });
    const srv = await env.start();
    const recCookie = await loginAs(srv.baseUrl, "rec_b1", "RecPass12345");
    const peerCookie = await loginAs(srv.baseUrl, "rec_b1_peer", "RecPass12345");
    const multiCookie = await loginAs(srv.baseUrl, "rec_multi", "RecPass12345");
    const mgrCookie = await loginAs(srv.baseUrl, "mgr", "ManagerPass123");

    insertBill(env.db, {
      branchId: env.seed.branch1Id,
      doctorId: env.seed.docB1ActiveId,
      createdBy: env.seed.recB1Id,
      amount: 4000, // 3200 owed
      at: day,
    });
    insertBill(env.db, {
      branchId: env.seed.branch2Id,
      doctorId: env.seed.docB2ActiveId,
      createdBy: env.seed.managerId,
      amount: 4000, // 3200 owed
      at: day,
    });

    // Over-cap validation: preserves "amount" fieldErrors and attaches maxAmountEgp without echoing submitted amount
    const overCap = await apiJson<ErrorResponseBody>(
      srv.baseUrl,
      "POST",
      "/api/payouts",
      recCookie,
      {
        branchId: env.seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: env.seed.docB1ActiveId,
        forDate: "2026-12-06",
        amount: 5432,
        method: "cash",
      },
    );
    expect(overCap.status).toBe(400);
    expect(overCap.body.error.code).toBe("VALIDATION_ERROR");
    expect(overCap.body.error.details?.maxAmountEgp).toBe(5000);
    expect(
      (overCap.body.error.details?.fieldErrors as Record<string, unknown>)
        ?.amount,
    ).toBeDefined();
    expect(overCap.rawText).not.toContain("5432");

    // Create payout with uppercase UUID key
    const idemKey = crypto.randomUUID();
    const created = await apiJson<CreatePayoutResponse>(
      srv.baseUrl,
      "POST",
      "/api/payouts",
      recCookie,
      {
        branchId: env.seed.branch1Id,
        idempotencyKey: idemKey.toUpperCase(),
        doctorId: env.seed.docB1ActiveId,
        forDate: "2026-12-06",
        amount: 500,
        method: "cash",
      },
    );
    expect(created.status).toBe(201);
    expect(created.body.payout.reference).toBe("BR1-PAY-2026-0001");

    // Same user + branch + payload -> 200 replay with identical fields
    const replay = await apiJson<CreatePayoutResponse>(
      srv.baseUrl,
      "POST",
      "/api/payouts",
      recCookie,
      {
        branchId: env.seed.branch1Id,
        idempotencyKey: idemKey,
        doctorId: env.seed.docB1ActiveId,
        forDate: "2026-12-06",
        amount: 500,
        method: "cash",
      },
    );
    expect(replay.status).toBe(200);
    expect(replay.body).toEqual(created.body);

    // Different payload, different user, or different branch -> identical 409 IDEMPOTENCY_KEY_REUSED
    const reusedDiffPayload = await apiJson<ErrorResponseBody>(
      srv.baseUrl,
      "POST",
      "/api/payouts",
      recCookie,
      {
        branchId: env.seed.branch1Id,
        idempotencyKey: idemKey,
        doctorId: env.seed.docB1ActiveId,
        forDate: "2026-12-06",
        amount: 501,
        method: "cash",
      },
    );
    const reusedDiffUser = await apiJson<ErrorResponseBody>(
      srv.baseUrl,
      "POST",
      "/api/payouts",
      peerCookie,
      {
        branchId: env.seed.branch1Id,
        idempotencyKey: idemKey,
        doctorId: env.seed.docB1ActiveId,
        forDate: "2026-12-06",
        amount: 500,
        method: "cash",
      },
    );
    const reusedDiffBranch = await apiJson<ErrorResponseBody>(
      srv.baseUrl,
      "POST",
      "/api/payouts",
      multiCookie,
      {
        branchId: env.seed.branch2Id,
        idempotencyKey: idemKey,
        doctorId: env.seed.docB2ActiveId,
        forDate: "2026-12-06",
        amount: 500,
        method: "cash",
      },
    );

    expect(reusedDiffPayload.status).toBe(409);
    expect(reusedDiffPayload.body.error.code).toBe("IDEMPOTENCY_KEY_REUSED");
    expect(reusedDiffPayload.body.error.details).toBeUndefined();
    expect(reusedDiffUser.status).toBe(409);
    expect(reusedDiffUser.body).toEqual(reusedDiffPayload.body);
    expect(reusedDiffBranch.status).toBe(409);
    expect(reusedDiffBranch.body).toEqual(reusedDiffPayload.body);
    expect(reusedDiffPayload.rawText).not.toContain(idemKey);

    // Even after reversing, in-window replay still returns stored creation fields
    await apiJson<ReversePayoutResponse>(
      srv.baseUrl,
      "POST",
      `/api/payouts/${created.body.payout.id}/reverse`,
      mgrCookie,
      { branchId: env.seed.branch1Id, reason: "Entered wrong method" },
    );
    const replayAfterReverse = await apiJson<CreatePayoutResponse>(
      srv.baseUrl,
      "POST",
      "/api/payouts",
      recCookie,
      {
        branchId: env.seed.branch1Id,
        idempotencyKey: idemKey,
        doctorId: env.seed.docB1ActiveId,
        forDate: "2026-12-06",
        amount: 500,
        method: "cash",
      },
    );
    expect(replayAfterReverse.status).toBe(200);
    expect(replayAfterReverse.body).toEqual(created.body);

    // Next new payout has reference 0002 (zero counter gaps from refusals)
    const nextPay = await apiJson<CreatePayoutResponse>(
      srv.baseUrl,
      "POST",
      "/api/payouts",
      recCookie,
      {
        branchId: env.seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: env.seed.docB1ActiveId,
        forDate: "2026-12-06",
        amount: 400,
        method: "bank_transfer",
      },
    );
    expect(nextPay.status).toBe(201);
    expect(nextPay.body.payout.reference).toBe("BR1-PAY-2026-0002");

    // Audit rows never store idempotency keys or reversal reasons
    const audits = env.db
      .prepare("SELECT action, entity, entity_id, details FROM audit_log")
      .all() as AuditRow[];
    const payoutAudits = audits.filter((a) => a.entity === "payout");
    expect(payoutAudits.map((a) => a.action)).toEqual([
      "payout.created",
      "payout.reversed",
      "payout.created",
    ]);
    expect(JSON.parse(payoutAudits[0]!.details!)).toEqual({
      branchId: env.seed.branch1Id,
      method: "cash",
    });
    expect(JSON.parse(payoutAudits[1]!.details!)).toEqual({
      branchId: env.seed.branch1Id,
    });
    expect(JSON.stringify(audits)).not.toContain(idemKey);
    expect(JSON.stringify(audits)).not.toContain("Entered wrong method");
    expect(env.requestLogs.join("\n")).not.toContain(idemKey);
    expect(env.requestLogs.join("\n")).not.toContain("Entered wrong method");
  });

  it("enforces reversal rules: manager-only (403 MANAGER_ONLY), cross-branch 404, once only (409 PAYOUT_ALREADY_REVERSED), clock conflict (409 PAYOUT_CLOCK_CONFLICT), text validation, and re-payout after reversal", async () => {
    const tCreate = new Date("2026-12-06T12:00:00.000Z"); // 14:00+02:00 Cairo
    const env = setupTestEnv(tCreate);
    const srv = await env.start();
    const recCookie = await loginAs(srv.baseUrl, "rec_b1", "RecPass12345");
    const mgrCookie = await loginAs(srv.baseUrl, "mgr", "ManagerPass123");

    insertBill(env.db, {
      branchId: env.seed.branch1Id,
      doctorId: env.seed.docB1ActiveId,
      createdBy: env.seed.recB1Id,
      amount: 1000, // 800 owed
      at: tCreate,
    });
    insertBill(env.db, {
      branchId: env.seed.branch2Id,
      doctorId: env.seed.docB2ActiveId,
      createdBy: env.seed.managerId,
      amount: 1000, // 800 owed
      at: tCreate,
    });

    const pB1 = await apiJson<CreatePayoutResponse>(
      srv.baseUrl,
      "POST",
      "/api/payouts",
      recCookie,
      {
        branchId: env.seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: env.seed.docB1ActiveId,
        forDate: "2026-12-06",
        amount: 800,
        method: "cash",
      },
    );
    const pB2 = await apiJson<CreatePayoutResponse>(
      srv.baseUrl,
      "POST",
      "/api/payouts",
      mgrCookie,
      {
        branchId: env.seed.branch2Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: env.seed.docB2ActiveId,
        forDate: "2026-12-06",
        amount: 500,
        method: "cash",
      },
    );
    expect(pB1.status).toBe(201);
    expect(pB2.status).toBe(201);

    const auditBeforeDenials = (
      env.db.prepare("SELECT COUNT(*) AS c FROM audit_log").get() as { c: number }
    ).c;

    // Receptionist gets 403 MANAGER_ONLY before any branch/record/body lookup
    const recOwn = await apiJson<ErrorResponseBody>(
      srv.baseUrl,
      "POST",
      `/api/payouts/${pB1.body.payout.id}/reverse`,
      recCookie,
      { branchId: env.seed.branch1Id, reason: "Wrong amount entered" },
    );
    const recOther = await apiJson<ErrorResponseBody>(
      srv.baseUrl,
      "POST",
      `/api/payouts/${pB2.body.payout.id}/reverse`,
      recCookie,
      { branchId: env.seed.branch2Id, reason: "Wrong amount entered" },
    );
    const recMissing = await apiJson<ErrorResponseBody>(
      srv.baseUrl,
      "POST",
      "/api/payouts/999999/reverse",
      recCookie,
      { branchId: 999999, reason: "bad" },
    );
    expect(recOwn.status).toBe(403);
    expect(recOwn.body.error.code).toBe("MANAGER_ONLY");
    expect(recOther.status).toBe(403);
    expect(recOther.body).toEqual(recOwn.body);
    expect(recMissing.status).toBe(403);
    expect(recMissing.body).toEqual(recOwn.body);
    expect(
      (env.db.prepare("SELECT COUNT(*) AS c FROM audit_log").get() as { c: number }).c,
    ).toBe(auditBeforeDenials);

    // Manager targeting cross-branch payout vs nonexistent payout -> identical 404 NOT_FOUND
    const mgrCross = await apiJson<ErrorResponseBody>(
      srv.baseUrl,
      "POST",
      `/api/payouts/${pB2.body.payout.id}/reverse`,
      mgrCookie,
      { branchId: env.seed.branch1Id, reason: "Wrong branch test" },
    );
    const mgrMissing = await apiJson<ErrorResponseBody>(
      srv.baseUrl,
      "POST",
      "/api/payouts/999999/reverse",
      mgrCookie,
      { branchId: env.seed.branch1Id, reason: "Wrong branch test" },
    );
    expect(mgrCross.status).toBe(404);
    expect(mgrCross.body.error.code).toBe("NOT_FOUND");
    expect(mgrMissing.status).toBe(404);
    expect(mgrMissing.body).toEqual(mgrCross.body);

    // Invalid reversal reason rejected without touching payout
    const badReason = await apiJson<ErrorResponseBody>(
      srv.baseUrl,
      "POST",
      `/api/payouts/${pB1.body.payout.id}/reverse`,
      mgrCookie,
      { branchId: env.seed.branch1Id, reason: "Call 01012345678" },
    );
    expect(badReason.status).toBe(400);
    expect(badReason.body.error.code).toBe("VALIDATION_ERROR");

    // Clock earlier than created_at -> 409 PAYOUT_CLOCK_CONFLICT (no details, warn log with code + gapSeconds only)
    env.setNow(new Date("2026-12-06T11:59:30.000Z")); // 30s earlier
    const clockErr = await apiJson<ErrorResponseBody>(
      srv.baseUrl,
      "POST",
      `/api/payouts/${pB1.body.payout.id}/reverse`,
      mgrCookie,
      { branchId: env.seed.branch1Id, reason: "Secret reason text" },
    );
    expect(clockErr.status).toBe(409);
    expect(clockErr.body.error).toEqual({
      code: "PAYOUT_CLOCK_CONFLICT",
      message: expect.any(String),
    });
    expect(clockErr.body.error.details).toBeUndefined();
    expect(env.warnLogs).toHaveLength(1);
    expect(env.warnLogs[0]).toBe(
      "WARN code=PAYOUT_CLOCK_CONFLICT gapSeconds=30",
    );
    expect(env.warnLogs[0]).not.toContain("Secret reason text");

    // Valid reversal -> 200 { payout: { id, reference, reversedAt } }
    env.setNow(new Date("2026-12-06T12:15:00.000Z")); // 14:15+02:00
    const revOk = await apiJson<ReversePayoutResponse>(
      srv.baseUrl,
      "POST",
      `/api/payouts/${pB1.body.payout.id}/reverse`,
      mgrCookie,
      { branchId: env.seed.branch1Id, reason: "  Paid   wrong   method  " },
    );
    expect(revOk.status).toBe(200);
    expect(revOk.headers.get("cache-control")).toBe("no-store");
    expect(revOk.body).toEqual({
      payout: {
        id: pB1.body.payout.id,
        reference: "BR1-PAY-2026-0001",
        reversedAt: "2026-12-06T14:15:00+02:00",
      },
    });
    expect(Object.keys(revOk.body.payout).sort()).toEqual([
      "id",
      "reference",
      "reversedAt",
    ]);

    // Stored normalized reason visible to manager in GET /api/payouts, hidden from receptionist
    const listMgr = await apiJson<ListPayoutsResponse>(
      srv.baseUrl,
      "GET",
      `/api/payouts?branchId=${env.seed.branch1Id}`,
      mgrCookie,
    );
    expect((listMgr.body.payouts[0] as ManagerPayoutListItemDto).reversalReason).toBe(
      "Paid wrong method",
    );
    expect(listMgr.body.balances[0]).toEqual({
      doctorId: env.seed.docB1ActiveId,
      doctorName: "Dr. Ziad",
      active: true,
      owedAmount: 800,
      paidAmount: 0,
      outstandingAmount: 800,
    });

    const listRec = await apiJson<ListPayoutsResponse>(
      srv.baseUrl,
      "GET",
      `/api/payouts?branchId=${env.seed.branch1Id}`,
      recCookie,
    );
    expect("reversalReason" in listRec.body.payouts[0]!).toBe(false);
    expect(listRec.rawText).not.toContain("Paid wrong method");

    // Reversing twice -> 409 PAYOUT_ALREADY_REVERSED with no details
    const revTwice = await apiJson<ErrorResponseBody>(
      srv.baseUrl,
      "POST",
      `/api/payouts/${pB1.body.payout.id}/reverse`,
      mgrCookie,
      { branchId: env.seed.branch1Id, reason: "Second attempt" },
    );
    expect(revTwice.status).toBe(409);
    expect(revTwice.body.error).toEqual({
      code: "PAYOUT_ALREADY_REVERSED",
      message: expect.any(String),
    });
    expect(revTwice.body.error.details).toBeUndefined();

    // Reversal did not create a new payout; receptionist can now record a new payout for the restored 800 balance
    const rePay = await apiJson<CreatePayoutResponse>(
      srv.baseUrl,
      "POST",
      "/api/payouts",
      recCookie,
      {
        branchId: env.seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: env.seed.docB1ActiveId,
        forDate: "2026-12-06",
        amount: 800,
        method: "bank_transfer",
      },
    );
    expect(rePay.status).toBe(201);
    expect(rePay.body.payout.reference).toBe("BR1-PAY-2026-0002");
  });

  it("includes doctorName and doctorActive in GET /api/payouts (even when absent from balances, inactive, or renamed) and isolates branches", async () => {
    const env = setupTestEnv(new Date("2026-12-06T10:00:00.000Z"));
    const srv = await env.start();
    const mgrCookie = await loginAs(srv.baseUrl, "mgr", "ManagerPass123");
    const recCookie = await loginAs(srv.baseUrl, "rec_b1", "RecPass12345");

    // Seed bills in Branch 1 (for active Dr. Ziad and inactive Dr. Mona Inactive) and Branch 2 (for Dr. Other Branch)
    const billAt = new Date("2026-12-06T09:00:00.000Z");
    const billZiad = insertBill(env.db, {
      branchId: env.seed.branch1Id,
      doctorId: env.seed.docB1ActiveId,
      createdBy: env.seed.recB1Id,
      amount: 1000,
      clinicRateBp: 3000, // 700 doctor
      at: billAt,
    });
    insertBill(env.db, {
      branchId: env.seed.branch1Id,
      doctorId: env.seed.docB1InactiveId,
      createdBy: env.seed.recB1Id,
      amount: 500, // 400 doctor
      at: billAt,
    });
    insertBill(env.db, {
      branchId: env.seed.branch2Id,
      doctorId: env.seed.docB2ActiveId,
      createdBy: env.seed.managerId,
      amount: 800, // 640 doctor
      at: billAt,
    });

    // Record payout for Dr. Ziad, inactive Dr. Mona, and Branch 2's Dr. Other Branch
    const payZiad = await apiJson<CreatePayoutResponse>(
      srv.baseUrl,
      "POST",
      "/api/payouts",
      recCookie,
      {
        branchId: env.seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: env.seed.docB1ActiveId,
        forDate: "2026-12-06",
        amount: 700,
        method: "cash",
      },
    );
    expect(payZiad.status).toBe(201);
    expect("doctorName" in payZiad.body.payout).toBe(false);
    expect("doctorActive" in payZiad.body.payout).toBe(false);

    const payMona = await apiJson<CreatePayoutResponse>(
      srv.baseUrl,
      "POST",
      "/api/payouts",
      recCookie,
      {
        branchId: env.seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: env.seed.docB1InactiveId,
        forDate: "2026-12-06",
        amount: 400,
        method: "bank_transfer",
      },
    );
    expect(payMona.status).toBe(201);

    const payOtherBranch = await apiJson<CreatePayoutResponse>(
      srv.baseUrl,
      "POST",
      "/api/payouts",
      mgrCookie,
      {
        branchId: env.seed.branch2Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: env.seed.docB2ActiveId,
        forDate: "2026-12-06",
        amount: 600,
        method: "cash",
      },
    );
    expect(payOtherBranch.status).toBe(201);

    // Void Dr. Ziad's only bill and reverse Dr. Ziad's only payout -> Dr. Ziad disappears from balances, stays in payouts
    env.setNow(new Date("2026-12-06T10:15:00.000Z"));
    const voidZiad = await apiJson<{ transaction: { id: number } }>(
      srv.baseUrl,
      "POST",
      `/api/transactions/${billZiad.id}/void`,
      mgrCookie,
      { branchId: env.seed.branch1Id, reason: "Voided all bills for doctor" },
    );
    expect(voidZiad.status).toBe(200);

    const revZiad = await apiJson<ReversePayoutResponse>(
      srv.baseUrl,
      "POST",
      `/api/payouts/${payZiad.body.payout.id}/reverse`,
      mgrCookie,
      { branchId: env.seed.branch1Id, reason: "Reversed after bill void" },
    );
    expect(revZiad.status).toBe(200);
    expect("doctorName" in revZiad.body.payout).toBe(false);
    expect("doctorActive" in revZiad.body.payout).toBe(false);

    // Rename Dr. Ziad via PATCH /api/doctors/:id -> old payout should show the updated name
    const renameRes = await apiJson<{ doctor: { id: number; name: string } }>(
      srv.baseUrl,
      "PATCH",
      `/api/doctors/${env.seed.docB1ActiveId}`,
      mgrCookie,
      { branchId: env.seed.branch1Id, name: "Dr. Ziad Renamed" },
    );
    expect(renameRes.status).toBe(200);
    expect(renameRes.body.doctor.name).toBe("Dr. Ziad Renamed");

    // Verify GET /api/payouts for manager and receptionist
    const mgrList = await apiJson<ListPayoutsResponse>(
      srv.baseUrl,
      "GET",
      `/api/payouts?branchId=${env.seed.branch1Id}&date=2026-12-06`,
      mgrCookie,
    );
    expect(mgrList.status).toBe(200);
    expect(mgrList.body.balances).toEqual([
      {
        doctorId: env.seed.docB1InactiveId,
        doctorName: "Dr. Mona Inactive",
        active: false,
        owedAmount: 400,
        paidAmount: 400,
        outstandingAmount: 0,
      },
    ]);
    expect(mgrList.body.balances.some((b) => b.doctorId === env.seed.docB1ActiveId)).toBe(false);
    expect(mgrList.body.payouts).toHaveLength(2);
    expect(mgrList.rawText).not.toContain("Dr. Other Branch");

    const mgrMonaPayout = mgrList.body.payouts[0] as ManagerPayoutListItemDto;
    const mgrZiadPayout = mgrList.body.payouts[1] as ManagerPayoutListItemDto;
    expect(Object.keys(mgrMonaPayout).sort()).toEqual([
      "amount",
      "createdAt",
      "doctorActive",
      "doctorId",
      "doctorName",
      "forDate",
      "id",
      "method",
      "reference",
      "reversalReason",
      "reversed",
      "reversedAt",
    ]);
    expect(mgrMonaPayout.doctorName).toBe("Dr. Mona Inactive");
    expect(mgrMonaPayout.doctorActive).toBe(false);
    expect(mgrMonaPayout.reversalReason).toBeNull();

    expect(mgrZiadPayout.doctorName).toBe("Dr. Ziad Renamed");
    expect(mgrZiadPayout.doctorActive).toBe(true);
    expect(mgrZiadPayout.reversed).toBe(true);
    expect(mgrZiadPayout.reversalReason).toBe("Reversed after bill void");

    const recList = await apiJson<ListPayoutsResponse>(
      srv.baseUrl,
      "GET",
      `/api/payouts?branchId=${env.seed.branch1Id}&date=2026-12-06`,
      recCookie,
    );
    expect(recList.status).toBe(200);
    expect(recList.body.payouts).toHaveLength(2);
    expect(recList.rawText).not.toContain("Reversed after bill void");
    expect(recList.rawText).not.toContain("Dr. Other Branch");

    const recMonaPayout = recList.body.payouts[0] as ReceptionistPayoutListItemDto;
    const recZiadPayout = recList.body.payouts[1] as ReceptionistPayoutListItemDto;
    for (const item of [recMonaPayout, recZiadPayout]) {
      expect(Object.keys(item).sort()).toEqual([
        "amount",
        "createdAt",
        "doctorActive",
        "doctorId",
        "doctorName",
        "forDate",
        "id",
        "method",
        "reference",
        "reversed",
        "reversedAt",
      ]);
      expect("reversalReason" in item).toBe(false);
    }
    expect(recMonaPayout.doctorName).toBe("Dr. Mona Inactive");
    expect(recMonaPayout.doctorActive).toBe(false);
    expect(recZiadPayout.doctorName).toBe("Dr. Ziad Renamed");
    expect(recZiadPayout.doctorActive).toBe(true);
  });
});

import crypto from "node:crypto";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import type Database from "better-sqlite3";
import express, { type Express } from "express";
import { afterEach, describe, expect, it } from "vitest";
import { createApp, disposeApp, type CreateAppOptions } from "../app.js";
import type { PasswordService } from "../auth/password.js";
import { insertTransaction } from "../db/bills.js";
import { openDatabase } from "../db/connection.js";
import { resolveDefaultMigrationsDir, runMigrations } from "../db/migrator.js";
import { generateReservationReference, insertReservation } from "../db/reservations.js";
import { runImmediateTransaction } from "../db/transactions.js";
import { createErrorHandler } from "../middleware/errorHandler.js";
import { findUnprotectedBranchRoutes } from "../middleware/routeAudit.js";
import { formatCairoIsoTimestamp } from "../utils/time.js";
import {
  createTransactionsRouter,
  type CreateTransactionResponse,
} from "./transactions.js";

const ALLOWED_ORIGIN = "http://localhost:5173";

interface RunningServer {
  baseUrl: string;
  close: () => Promise<void>;
}

interface SeededTransactionTestData {
  branch1Id: number;
  branch2Id: number;
  branch3Id: number;
  managerId: number;
  recB1Id: number;
  recB1PeerId: number;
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
): SeededTransactionTestData {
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
      .run("BR2", "Westbay", ts, ts).lastInsertRowid,
  );
  const branch3Id = Number(
    db
      .prepare(
        "INSERT INTO branches (code, name, created_at, updated_at) VALUES (?, ?, ?, ?)",
      )
      .run("BR3", "Southside", ts, ts).lastInsertRowid,
  );

  const managerId = Number(
    db
      .prepare(
        `INSERT INTO users (
           username, full_name, password_hash, role, branch_id, active, must_change_password, created_at, updated_at
         ) VALUES (?, ?, ?, 'manager', NULL, 1, 0, ?, ?)`,
      )
      .run("mgr_tx", "Manager Tx", "fast:MgrPass!123", ts, ts).lastInsertRowid,
  );

  const recB1Id = Number(
    db
      .prepare(
        `INSERT INTO users (
           username, full_name, password_hash, role, branch_id, active, must_change_password, created_at, updated_at
         ) VALUES (?, ?, ?, 'receptionist', ?, 1, 0, ?, ?)`,
      )
      .run("rec_b1", "Receptionist B1", "fast:RecPass!123", branch1Id, ts, ts)
      .lastInsertRowid,
  );

  const recB1PeerId = Number(
    db
      .prepare(
        `INSERT INTO users (
           username, full_name, password_hash, role, branch_id, active, must_change_password, created_at, updated_at
         ) VALUES (?, ?, ?, 'receptionist', ?, 1, 0, ?, ?)`,
      )
      .run(
        "rec_b1_peer",
        "Receptionist B1 Peer",
        "fast:RecPass!123",
        branch1Id,
        ts,
        ts,
      ).lastInsertRowid,
  );

  const recMultiId = Number(
    db
      .prepare(
        `INSERT INTO users (
           username, full_name, password_hash, role, branch_id, active, must_change_password, created_at, updated_at
         ) VALUES (?, ?, ?, 'receptionist', ?, 1, 0, ?, ?)`,
      )
      .run(
        "rec_multi",
        "Receptionist Multi",
        "fast:RecPass!123",
        branch1Id,
        ts,
        ts,
      ).lastInsertRowid,
  );

  db.prepare(
    "INSERT INTO user_branches (user_id, branch_id, created_at) VALUES (?, ?, ?)",
  ).run(recMultiId, branch2Id, ts);

  const mustChangeRecId = Number(
    db
      .prepare(
        `INSERT INTO users (
           username, full_name, password_hash, role, branch_id, active, must_change_password, created_at, updated_at
         ) VALUES (?, ?, ?, 'receptionist', ?, 1, 1, ?, ?)`,
      )
      .run(
        "rec_must_change",
        "Must Change",
        "fast:RecPass!123",
        branch1Id,
        ts,
        ts,
      ).lastInsertRowid,
  );

  const docB1ActiveId = Number(
    db
      .prepare(
        `INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at)
         VALUES (?, ?, ?, 1, ?, ?)`,
      )
      .run(branch1Id, "Dr. Ahmed Ali", "Cardiology", ts, ts).lastInsertRowid,
  );
  const docB1Active2Id = Number(
    db
      .prepare(
        `INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at)
         VALUES (?, ?, ?, 1, ?, ?)`,
      )
      .run(branch1Id, "Dr. Mona Adel", "Dermatology", ts, ts).lastInsertRowid,
  );
  const docB1InactiveId = Number(
    db
      .prepare(
        `INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at)
         VALUES (?, ?, ?, 0, ?, ?)`,
      )
      .run(branch1Id, "Dr. Retired", "ENT", ts, ts).lastInsertRowid,
  );
  const docB2ActiveId = Number(
    db
      .prepare(
        `INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at)
         VALUES (?, ?, ?, 1, ?, ?)`,
      )
      .run(branch2Id, "Dr. Karim Nabil", "Pediatrics", ts, ts).lastInsertRowid,
  );

  return {
    branch1Id,
    branch2Id,
    branch3Id,
    managerId,
    recB1Id,
    recB1PeerId,
    recMultiId,
    mustChangeRecId,
    docB1ActiveId,
    docB1Active2Id,
    docB1InactiveId,
    docB2ActiveId,
  };
}

function createReservationInDb(
  db: Database.Database,
  params: {
    branchId: number;
    doctorId: number;
    createdBy: number;
    date: string;
    time: string;
    status?: "booked" | "completed" | "cancelled" | "no_show";
    nowDate?: Date;
  },
): { id: number; reference: string; updatedAt: string } {
  const nowDate = params.nowDate ?? new Date("2026-12-03T10:00:00Z");
  const inserted = runImmediateTransaction(db, () => {
    const gen = generateReservationReference(db, {
      branchId: params.branchId,
      now: () => nowDate,
    });
    return insertReservation(db, gen, {
      branchId: params.branchId,
      doctorId: params.doctorId,
      patientName: "Secret Patient Name",
      phone: "01012345678",
      date: params.date,
      time: params.time,
      room: "Room 1",
      createdBy: params.createdBy,
    });
  });

  if (params.status && params.status !== "booked") {
    const laterTs = formatCairoIsoTimestamp(
      new Date(nowDate.getTime() + 60_000),
    );
    db.prepare(
      "UPDATE reservations SET status = ?, updated_at = ? WHERE id = ?",
    ).run(params.status, laterTs, inserted.id);
  }

  const row = db
    .prepare("SELECT updated_at FROM reservations WHERE id = ?")
    .get(inserted.id) as { updated_at: string };

  return { id: inserted.id, reference: inserted.reference, updatedAt: row.updated_at };
}

function getTransactionCounter(
  db: Database.Database,
  branchId: number,
  year = 2026,
): number {
  const row = db
    .prepare(
      `SELECT last_number FROM counters
       WHERE branch_id = ? AND entity = 'transaction' AND year = ?`,
    )
    .get(branchId, year) as { last_number: number } | undefined;
  return row?.last_number ?? 0;
}

describe("POST /api/transactions bill-creation API", () => {
  const tempDirs: string[] = [];
  const openDbs: Database.Database[] = [];
  const runningServers: RunningServer[] = [];
  const appsToDispose: Express[] = [];

  afterEach(async () => {
    for (const server of runningServers.splice(0)) {
      await server.close();
    }
    for (const app of appsToDispose.splice(0)) {
      disposeApp(app);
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

  async function setupAppFixture(options?: {
    now?: () => Date;
    maxTransactionAmountEgp?: number;
    enableRequestLogging?: boolean;
    logRequest?: (line: string) => void;
    logError?: (line: string) => void;
    extraApiRoutes?: CreateAppOptions["extraApiRoutes"];
  }) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "avicenna-tx-routes-"));
    tempDirs.push(dir);
    const dbPath = path.join(dir, "tx.sqlite");
    const db = openDatabase(dbPath);
    openDbs.push(db);
    runMigrations(db, resolveDefaultMigrationsDir());

    let currentNow = new Date("2026-12-03T12:00:00Z");
    const nowFn = options?.now ?? (() => currentNow);
    const seed = seedTestData(db, nowFn());

    const app = createApp(db, {
      nodeEnv: "test",
      allowedOrigins: [ALLOWED_ORIGIN],
      passwordService: createFastPasswordService(),
      now: nowFn,
      sessionPruneIntervalMs: 0,
      maxTransactionAmountEgp: options?.maxTransactionAmountEgp,
      enableRequestLogging: options?.enableRequestLogging,
      logRequest: options?.logRequest,
      logError: options?.logError,
      extraApiRoutes: options?.extraApiRoutes,
    });
    appsToDispose.push(app);
    const server = await startTestServer(app);
    runningServers.push(server);

    return {
      dbPath,
      db,
      app,
      baseUrl: server.baseUrl,
      seed,
      setNow: (d: Date) => {
        currentNow = d;
      },
    };
  }

  it("enforces auth, password-change gate, branch access, route-audit coverage, and Cache-Control: no-store", async () => {
    const { app, baseUrl, seed, db } = await setupAppFixture();
    expect(findUnprotectedBranchRoutes(app)).toEqual([]);

    const recCookie = await loginAs(baseUrl, "rec_b1", "RecPass!123");
    const mustChangeCookie = await loginAs(
      baseUrl,
      "rec_must_change",
      "RecPass!123",
    );
    const mgrCookie = await loginAs(baseUrl, "mgr_tx", "MgrPass!123");

    const basePayload = {
      branchId: seed.branch1Id,
      idempotencyKey: crypto.randomUUID(),
      doctorId: seed.docB1ActiveId,
      amount: 500,
      patientSource: "clinic",
      clinicRateBp: 3000,
      paymentMethod: "cash",
    };

    // 401 unauthenticated
    const unauth = await apiJson<ErrorResponseBody>(
      baseUrl,
      "POST",
      "/api/transactions",
      null,
      basePayload,
    );
    expect(unauth.status).toBe(401);
    expect(unauth.body.error.code).toBe("UNAUTHENTICATED");

    // 403 must_change_password
    const mustChange = await apiJson<ErrorResponseBody>(
      baseUrl,
      "POST",
      "/api/transactions",
      mustChangeCookie,
      basePayload,
    );
    expect(mustChange.status).toBe(403);
    expect(mustChange.body.error.code).toBe("PASSWORD_CHANGE_REQUIRED");

    // 403 for receptionist on unauthorized branch AND nonexistent branch identically
    const recUnauthorized = await apiJson<ErrorResponseBody>(
      baseUrl,
      "POST",
      "/api/transactions",
      recCookie,
      { ...basePayload, branchId: seed.branch2Id },
    );
    const recNonexistent = await apiJson<ErrorResponseBody>(
      baseUrl,
      "POST",
      "/api/transactions",
      recCookie,
      { ...basePayload, branchId: 999999 },
    );
    expect(recUnauthorized.status).toBe(403);
    expect(recUnauthorized.body.error.code).toBe("FORBIDDEN");
    expect(recNonexistent.status).toBe(403);
    expect(recNonexistent.body).toEqual(recUnauthorized.body);

    // 404 for manager on nonexistent branch
    const mgrNonexistent = await apiJson<ErrorResponseBody>(
      baseUrl,
      "POST",
      "/api/transactions",
      mgrCookie,
      { ...basePayload, branchId: 999999 },
    );
    expect(mgrNonexistent.status).toBe(404);
    expect(mgrNonexistent.body.error.code).toBe("NOT_FOUND");

    // Authorized request returns 201 and Cache-Control: no-store
    const created = await apiJson<CreateTransactionResponse>(
      baseUrl,
      "POST",
      "/api/transactions",
      recCookie,
      basePayload,
    );
    expect(created.status).toBe(201);
    expect(created.headers.get("cache-control")).toBe("no-store");
    expect(getTransactionCounter(db, seed.branch1Id)).toBe(1);
    expect(getTransactionCounter(db, seed.branch2Id)).toBe(0);
  });

  it("supports every patient source and payment method, rounding rules (ties, 100% clinic, Vezeeta fee), and unusual receptionist rates", async () => {
    const { baseUrl, seed } = await setupAppFixture();
    const recCookie = await loginAs(baseUrl, "rec_b1", "RecPass!123");

    // 1. All patient sources and payment methods
    const combos = [
      {
        patientSource: "doctor_referral",
        paymentMethod: "cash",
        amount: 400,
        clinicRateBp: 2500,
        platformRateBp: 0,
        expected: { clinicAmount: 100, platformAmount: 0, doctorAmount: 300, doctorRateBp: 7500 },
      },
      {
        patientSource: "clinic",
        paymentMethod: "card",
        amount: 400,
        clinicRateBp: 5000,
        platformRateBp: 0,
        expected: { clinicAmount: 200, platformAmount: 0, doctorAmount: 200, doctorRateBp: 5000 },
      },
      {
        patientSource: "vezeeta",
        paymentMethod: "insurance",
        amount: 1000,
        clinicRateBp: 3000,
        platformRateBp: 1500,
        expected: { clinicAmount: 300, platformAmount: 150, doctorAmount: 550, doctorRateBp: 5500 },
      },
      {
        patientSource: "clinic",
        paymentMethod: "bank_transfer",
        amount: 1,
        clinicRateBp: 5000, // tie: 0.5 -> rounds half-up to 1, doctor 0
        platformRateBp: 0,
        expected: { clinicAmount: 1, platformAmount: 0, doctorAmount: 0, doctorRateBp: 5000 },
      },
      {
        patientSource: "vezeeta",
        paymentMethod: "cash",
        amount: 101,
        clinicRateBp: 5000, // tie: 50.5 -> 51
        platformRateBp: 5000, // tie: 50.5 -> capped at 101 - 51 = 50, doctor 0
        expected: { clinicAmount: 51, platformAmount: 50, doctorAmount: 0, doctorRateBp: 0 },
      },
      {
        patientSource: "clinic",
        paymentMethod: "cash",
        amount: 777,
        clinicRateBp: 10_000, // 100% clinic share
        platformRateBp: 0,
        expected: { clinicAmount: 777, platformAmount: 0, doctorAmount: 0, doctorRateBp: 0 },
      },
      {
        patientSource: "doctor_referral",
        paymentMethod: "card",
        amount: 777,
        clinicRateBp: 0, // 0% clinic share (unusual rate for receptionist)
        platformRateBp: 0,
        expected: { clinicAmount: 0, platformAmount: 0, doctorAmount: 777, doctorRateBp: 10_000 },
      },
      {
        patientSource: "clinic",
        paymentMethod: "cash",
        amount: 999,
        clinicRateBp: 1337, // unusual 13.37% for receptionist
        platformRateBp: 0,
        expected: { clinicAmount: 134, platformAmount: 0, doctorAmount: 865, doctorRateBp: 8663 },
      },
    ] as const;

    for (const c of combos) {
      const res = await apiJson<CreateTransactionResponse>(
        baseUrl,
        "POST",
        "/api/transactions",
        recCookie,
        {
          branchId: seed.branch1Id,
          idempotencyKey: crypto.randomUUID(),
          doctorId: seed.docB1ActiveId,
          amount: c.amount,
          patientSource: c.patientSource,
          clinicRateBp: c.clinicRateBp,
          platformRateBp: c.platformRateBp,
          paymentMethod: c.paymentMethod,
        },
      );
      expect(res.status).toBe(201);
      const tx = res.body.transaction;
      expect(tx.patientSource).toBe(c.patientSource);
      expect(tx.paymentMethod).toBe(c.paymentMethod);
      expect(tx.clinicAmount).toBe(c.expected.clinicAmount);
      expect(tx.platformAmount).toBe(c.expected.platformAmount);
      expect(tx.doctorAmount).toBe(c.expected.doctorAmount);
      expect(tx.doctorRateBp).toBe(c.expected.doctorRateBp);
      expect(tx.clinicAmount + tx.platformAmount + tx.doctorAmount).toBe(c.amount);
    }
  });

  it("enforces configurable MAX_TRANSACTION_AMOUNT_EGP cap and rejects invalid inputs without consuming references or audits", async () => {
    const customCap = 5_000;
    const { baseUrl, seed, db } = await setupAppFixture({
      maxTransactionAmountEgp: customCap,
    });
    const recCookie = await loginAs(baseUrl, "rec_b1", "RecPass!123");

    const auditCountBefore = (
      db.prepare("SELECT COUNT(*) AS c FROM audit_log").get() as { c: number }
    ).c;

    // Exact cap allowed with largest rate
    const atCap = await apiJson<CreateTransactionResponse>(
      baseUrl,
      "POST",
      "/api/transactions",
      recCookie,
      {
        branchId: seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: seed.docB1ActiveId,
        amount: customCap,
        patientSource: "vezeeta",
        clinicRateBp: 10_000,
        platformRateBp: 0,
        paymentMethod: "cash",
      },
    );
    expect(atCap.status).toBe(201);
    expect(atCap.body.transaction.clinicAmount).toBe(customCap);
    expect(getTransactionCounter(db, seed.branch1Id)).toBe(1);

    const rejectedBodies: unknown[] = [
      // Over cap
      {
        branchId: seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: seed.docB1ActiveId,
        amount: customCap + 1,
        patientSource: "clinic",
        clinicRateBp: 3000,
        paymentMethod: "cash",
      },
      // Decimal amount
      {
        branchId: seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: seed.docB1ActiveId,
        amount: 250.5,
        patientSource: "clinic",
        clinicRateBp: 3000,
        paymentMethod: "cash",
      },
      // Platform rate on non-Vezeeta
      {
        branchId: seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: seed.docB1ActiveId,
        amount: 500,
        patientSource: "clinic",
        clinicRateBp: 3000,
        platformRateBp: 500,
        paymentMethod: "cash",
      },
      {
        branchId: seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: seed.docB1ActiveId,
        amount: 500,
        patientSource: "doctor_referral",
        clinicRateBp: 3000,
        platformRateBp: 1,
        paymentMethod: "cash",
      },
      // Client-supplied split fields and doctorRateBp
      {
        branchId: seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: seed.docB1ActiveId,
        amount: 500,
        patientSource: "clinic",
        clinicRateBp: 3000,
        doctorRateBp: 7000,
        paymentMethod: "cash",
      },
      {
        branchId: seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: seed.docB1ActiveId,
        amount: 500,
        patientSource: "clinic",
        clinicRateBp: 3000,
        clinicAmount: 150,
        platformAmount: 0,
        doctorAmount: 350,
        paymentMethod: "cash",
      },
      // Unknown field
      {
        branchId: seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: seed.docB1ActiveId,
        amount: 500,
        patientSource: "clinic",
        clinicRateBp: 3000,
        paymentMethod: "cash",
        notes: "extra",
      },
      // confirmDuplicate: true without reservationId
      {
        branchId: seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: seed.docB1ActiveId,
        amount: 500,
        patientSource: "clinic",
        clinicRateBp: 3000,
        paymentMethod: "cash",
        confirmDuplicate: true,
      },
      // Invalid UUID forms
      {
        branchId: seed.branch1Id,
        idempotencyKey: "00000000-0000-0000-0000-000000000000",
        doctorId: seed.docB1ActiveId,
        amount: 500,
        patientSource: "clinic",
        clinicRateBp: 3000,
        paymentMethod: "cash",
      },
      {
        branchId: seed.branch1Id,
        idempotencyKey: `{${crypto.randomUUID()}}`,
        doctorId: seed.docB1ActiveId,
        amount: 500,
        patientSource: "clinic",
        clinicRateBp: 3000,
        paymentMethod: "cash",
      },
      {
        branchId: seed.branch1Id,
        idempotencyKey: `urn:uuid:${crypto.randomUUID()}`,
        doctorId: seed.docB1ActiveId,
        amount: 500,
        patientSource: "clinic",
        clinicRateBp: 3000,
        paymentMethod: "cash",
      },
      {
        branchId: seed.branch1Id,
        idempotencyKey: crypto.randomUUID().replace(/-/g, ""),
        doctorId: seed.docB1ActiveId,
        amount: 500,
        patientSource: "clinic",
        clinicRateBp: 3000,
        paymentMethod: "cash",
      },
      {
        branchId: seed.branch1Id,
        idempotencyKey: ` ${crypto.randomUUID()} `,
        doctorId: seed.docB1ActiveId,
        amount: 500,
        patientSource: "clinic",
        clinicRateBp: 3000,
        paymentMethod: "cash",
      },
    ];

    for (const body of rejectedBodies) {
      const res = await apiJson<ErrorResponseBody>(
        baseUrl,
        "POST",
        "/api/transactions",
        recCookie,
        body,
      );
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_ERROR");
    }

    // Counter remained at 1 (only the valid at-cap bill), only 1 new audit row
    expect(getTransactionCounter(db, seed.branch1Id)).toBe(1);
    const auditCountAfter = (
      db.prepare("SELECT COUNT(*) AS c FROM audit_log").get() as { c: number }
    ).c;
    expect(auditCountAfter).toBe(auditCountBefore + 1);
  });

  it("enforces exact 18-key response contract for reservation-linked and walk-in bills without leaking sensitive fields", async () => {
    const { baseUrl, seed, db } = await setupAppFixture();
    const recCookie = await loginAs(baseUrl, "rec_b1", "RecPass!123");

    const resBooked = createReservationInDb(db, {
      branchId: seed.branch1Id,
      doctorId: seed.docB1ActiveId,
      createdBy: seed.recB1Id,
      date: "2026-12-10",
      time: "11:00",
      status: "booked",
    });

    const walkInKey = crypto.randomUUID();
    const walkInRes = await apiJson<CreateTransactionResponse>(
      baseUrl,
      "POST",
      "/api/transactions",
      recCookie,
      {
        branchId: seed.branch1Id,
        idempotencyKey: walkInKey,
        doctorId: seed.docB1ActiveId,
        amount: 350,
        patientSource: "clinic",
        clinicRateBp: 4000,
        paymentMethod: "cash",
      },
    );
    expect(walkInRes.status).toBe(201);
    expect(Object.keys(walkInRes.body)).toEqual(["transaction"]);
    const expectedKeys = [
      "id",
      "reference",
      "branchId",
      "doctorId",
      "reservationId",
      "businessDate",
      "amount",
      "clinicAmount",
      "platformAmount",
      "doctorAmount",
      "clinicRateBp",
      "platformRateBp",
      "doctorRateBp",
      "patientSource",
      "paymentMethod",
      "createdAt",
      "reservationStatus",
      "reservationDate",
    ].sort();
    expect(Object.keys(walkInRes.body.transaction).sort()).toEqual(expectedKeys);
    expect(walkInRes.body.transaction.reservationId).toBeNull();
    expect(walkInRes.body.transaction.reservationStatus).toBeNull();
    expect(walkInRes.body.transaction.reservationDate).toBeNull();
    expect(JSON.stringify(walkInRes.body)).not.toContain(walkInKey);
    expect(JSON.stringify(walkInRes.body)).not.toContain("voided");

    const linkedKey = crypto.randomUUID();
    const linkedRes = await apiJson<CreateTransactionResponse>(
      baseUrl,
      "POST",
      "/api/transactions",
      recCookie,
      {
        branchId: seed.branch1Id,
        idempotencyKey: linkedKey,
        doctorId: seed.docB1ActiveId,
        reservationId: resBooked.id,
        amount: 600,
        patientSource: "vezeeta",
        clinicRateBp: 2500,
        platformRateBp: 1500,
        paymentMethod: "card",
      },
    );
    expect(linkedRes.status).toBe(201);
    expect(Object.keys(linkedRes.body.transaction).sort()).toEqual(expectedKeys);
    expect(linkedRes.body.transaction.reservationId).toBe(resBooked.id);
    expect(linkedRes.body.transaction.reservationStatus).toBe("booked");
    expect(linkedRes.body.transaction.reservationDate).toBe("2026-12-10");
    const serialized = JSON.stringify(linkedRes.body);
    expect(serialized).not.toContain("Secret Patient Name");
    expect(serialized).not.toContain("01012345678");
    expect(serialized).not.toContain("Room 1");
    expect(serialized).not.toContain(linkedKey);
    expect(serialized).not.toContain("createdBy");
  });

  it("handles doctor branch/active rules and reservation statuses, duplicates, voiding, and cancellation", async () => {
    const { baseUrl, seed, db } = await setupAppFixture();
    const recCookie = await loginAs(baseUrl, "rec_b1", "RecPass!123");
    const mgrCookie = await loginAs(baseUrl, "mgr_tx", "MgrPass!123");

    // Doctor from another branch vs nonexistent doctor -> identical 404 DOCTOR_NOT_FOUND
    const crossBranchDoc = await apiJson<ErrorResponseBody>(
      baseUrl,
      "POST",
      "/api/transactions",
      recCookie,
      {
        branchId: seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: seed.docB2ActiveId,
        amount: 200,
        patientSource: "clinic",
        clinicRateBp: 3000,
        paymentMethod: "cash",
      },
    );
    const missingDoc = await apiJson<ErrorResponseBody>(
      baseUrl,
      "POST",
      "/api/transactions",
      recCookie,
      {
        branchId: seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: 999999,
        amount: 200,
        patientSource: "clinic",
        clinicRateBp: 3000,
        paymentMethod: "cash",
      },
    );
    expect(crossBranchDoc.status).toBe(404);
    expect(crossBranchDoc.body.error.code).toBe("DOCTOR_NOT_FOUND");
    expect(missingDoc.status).toBe(404);
    expect(missingDoc.body).toEqual(crossBranchDoc.body);

    // Inactive doctor without reservation -> 409 DOCTOR_INACTIVE
    const inactiveWalkIn = await apiJson<ErrorResponseBody>(
      baseUrl,
      "POST",
      "/api/transactions",
      recCookie,
      {
        branchId: seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: seed.docB1InactiveId,
        amount: 200,
        patientSource: "clinic",
        clinicRateBp: 3000,
        paymentMethod: "cash",
      },
    );
    expect(inactiveWalkIn.status).toBe(409);
    expect(inactiveWalkIn.body.error.code).toBe("DOCTOR_INACTIVE");

    // Inactive doctor WITH existing reservation for that doctor -> 201
    const inactiveDocRes = createReservationInDb(db, {
      branchId: seed.branch1Id,
      doctorId: seed.docB1InactiveId,
      createdBy: seed.recB1Id,
      date: "2026-12-03",
      time: "10:00",
      status: "completed",
    });
    const inactiveWithRes = await apiJson<CreateTransactionResponse>(
      baseUrl,
      "POST",
      "/api/transactions",
      recCookie,
      {
        branchId: seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: seed.docB1InactiveId,
        reservationId: inactiveDocRes.id,
        amount: 200,
        patientSource: "clinic",
        clinicRateBp: 3000,
        paymentMethod: "cash",
      },
    );
    expect(inactiveWithRes.status).toBe(201);
    expect(inactiveWithRes.body.transaction.reservationStatus).toBe("completed");

    // Inactive doctor with reservation for DIFFERENT doctor -> 400 VALIDATION_ERROR (doctorId)
    const otherDocRes = createReservationInDb(db, {
      branchId: seed.branch1Id,
      doctorId: seed.docB1ActiveId,
      createdBy: seed.recB1Id,
      date: "2026-12-03",
      time: "11:00",
      status: "booked",
    });
    const inactiveMismatch = await apiJson<ErrorResponseBody>(
      baseUrl,
      "POST",
      "/api/transactions",
      recCookie,
      {
        branchId: seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: seed.docB1InactiveId,
        reservationId: otherDocRes.id,
        amount: 200,
        patientSource: "clinic",
        clinicRateBp: 3000,
        paymentMethod: "cash",
      },
    );
    expect(inactiveMismatch.status).toBe(400);
    expect(inactiveMismatch.body.error.code).toBe("VALIDATION_ERROR");
    const fieldErrors = (
      inactiveMismatch.body.error.details as { fieldErrors?: Record<string, string[]> }
    ).fieldErrors;
    expect(fieldErrors?.doctorId).toBeDefined();
    expect(JSON.stringify(inactiveMismatch.body)).not.toContain("Dr. Ahmed");
    expect(JSON.stringify(inactiveMismatch.body)).not.toContain(
      String(seed.docB1ActiveId),
    );

    // Inactive doctor with cancelled reservation -> 409 RESERVATION_CANCELLED
    const inactiveCancelledRes = createReservationInDb(db, {
      branchId: seed.branch1Id,
      doctorId: seed.docB1InactiveId,
      createdBy: seed.recB1Id,
      date: "2026-12-03",
      time: "12:00",
      status: "cancelled",
    });
    const inactiveCancelled = await apiJson<ErrorResponseBody>(
      baseUrl,
      "POST",
      "/api/transactions",
      recCookie,
      {
        branchId: seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: seed.docB1InactiveId,
        reservationId: inactiveCancelledRes.id,
        amount: 200,
        patientSource: "clinic",
        clinicRateBp: 3000,
        paymentMethod: "cash",
      },
    );
    expect(inactiveCancelled.status).toBe(409);
    expect(inactiveCancelled.body.error.code).toBe("RESERVATION_CANCELLED");

    // Cross-branch / nonexistent reservation -> identical 404 NOT_FOUND
    const b2Res = createReservationInDb(db, {
      branchId: seed.branch2Id,
      doctorId: seed.docB2ActiveId,
      createdBy: seed.recMultiId,
      date: "2026-12-04",
      time: "10:00",
      status: "booked",
    });
    const crossResBill = await apiJson<ErrorResponseBody>(
      baseUrl,
      "POST",
      "/api/transactions",
      mgrCookie,
      {
        branchId: seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: seed.docB1ActiveId,
        reservationId: b2Res.id,
        amount: 200,
        patientSource: "clinic",
        clinicRateBp: 3000,
        paymentMethod: "cash",
      },
    );
    const missingResBill = await apiJson<ErrorResponseBody>(
      baseUrl,
      "POST",
      "/api/transactions",
      mgrCookie,
      {
        branchId: seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: seed.docB1ActiveId,
        reservationId: 999999,
        amount: 200,
        patientSource: "clinic",
        clinicRateBp: 3000,
        paymentMethod: "cash",
      },
    );
    expect(crossResBill.status).toBe(404);
    expect(crossResBill.body.error.code).toBe("NOT_FOUND");
    expect(missingResBill.status).toBe(404);
    expect(missingResBill.body).toEqual(crossResBill.body);

    // Billing booked (including future-dated), completed, and no_show leaves reservation unchanged and writes no reservation audit rows
    const futureBooked = createReservationInDb(db, {
      branchId: seed.branch1Id,
      doctorId: seed.docB1ActiveId,
      createdBy: seed.recB1Id,
      date: "2027-01-15",
      time: "14:00",
      status: "booked",
    });
    const completedRes = createReservationInDb(db, {
      branchId: seed.branch1Id,
      doctorId: seed.docB1Active2Id,
      createdBy: seed.recB1Id,
      date: "2026-12-03",
      time: "09:00",
      status: "completed",
    });
    const noShowRes = createReservationInDb(db, {
      branchId: seed.branch1Id,
      doctorId: seed.docB1Active2Id,
      createdBy: seed.recB1Id,
      date: "2026-12-03",
      time: "09:30",
      status: "no_show",
    });

    for (const [resInfo, docId, expectedStatus] of [
      [futureBooked, seed.docB1ActiveId, "booked"],
      [completedRes, seed.docB1Active2Id, "completed"],
      [noShowRes, seed.docB1Active2Id, "no_show"],
    ] as const) {
      const auditResBefore = (
        db
          .prepare(
            "SELECT COUNT(*) AS c FROM audit_log WHERE entity = 'reservation'",
          )
          .get() as { c: number }
      ).c;

      const billRes = await apiJson<CreateTransactionResponse>(
        baseUrl,
        "POST",
        "/api/transactions",
        recCookie,
        {
          branchId: seed.branch1Id,
          idempotencyKey: crypto.randomUUID(),
          doctorId: docId,
          reservationId: resInfo.id,
          amount: 300,
          patientSource: "clinic",
          clinicRateBp: 3000,
          paymentMethod: "cash",
        },
      );
      expect(billRes.status).toBe(201);
      expect(billRes.body.transaction.reservationStatus).toBe(expectedStatus);

      const afterRow = db
        .prepare("SELECT status, updated_at FROM reservations WHERE id = ?")
        .get(resInfo.id) as { status: string; updated_at: string };
      expect(afterRow.status).toBe(expectedStatus);
      expect(afterRow.updated_at).toBe(resInfo.updatedAt);

      const auditResAfter = (
        db
          .prepare(
            "SELECT COUNT(*) AS c FROM audit_log WHERE entity = 'reservation'",
          )
          .get() as { c: number }
      ).c;
      expect(auditResAfter).toBe(auditResBefore);
    }

    // Duplicate bill without confirmDuplicate -> 409 RESERVATION_ALREADY_BILLED
    const dupBlocked = await apiJson<ErrorResponseBody>(
      baseUrl,
      "POST",
      "/api/transactions",
      recCookie,
      {
        branchId: seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: seed.docB1ActiveId,
        reservationId: futureBooked.id,
        amount: 150,
        patientSource: "clinic",
        clinicRateBp: 3000,
        paymentMethod: "card",
      },
    );
    expect(dupBlocked.status).toBe(409);
    expect(dupBlocked.body.error.code).toBe("RESERVATION_ALREADY_BILLED");
    expect(dupBlocked.body.error.details).toEqual({
      existingTransactionCount: 1,
    });
    expect(JSON.stringify(dupBlocked.body)).not.toContain("BR1-INV-");
    expect(JSON.stringify(dupBlocked.body)).not.toContain("Secret Patient Name");

    // Duplicate bill WITH confirmDuplicate: true -> 201
    const dupConfirmed = await apiJson<CreateTransactionResponse>(
      baseUrl,
      "POST",
      "/api/transactions",
      recCookie,
      {
        branchId: seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: seed.docB1ActiveId,
        reservationId: futureBooked.id,
        amount: 150,
        patientSource: "clinic",
        clinicRateBp: 3000,
        paymentMethod: "card",
        confirmDuplicate: true,
      },
    );
    expect(dupConfirmed.status).toBe(201);

    // Void all bills for futureBooked, then verify:
    // (a) new bill does NOT trigger RESERVATION_ALREADY_BILLED, and
    // (b) voiding all bills allows cancelling the reservation via PATCH /api/reservations/:id
    db.prepare(
      `UPDATE transactions
       SET voided_at = '2026-12-03T15:00:00+02:00', voided_by = ?, void_reason = 'Mistake'
       WHERE reservation_id = ?`,
    ).run(seed.managerId, futureBooked.id);

    const cancelAfterVoid = await apiJson<{ reservation: { status: string } }>(
      baseUrl,
      "PATCH",
      `/api/reservations/${futureBooked.id}`,
      recCookie,
      { branchId: seed.branch1Id, status: "cancelled" },
    );
    expect(cancelAfterVoid.status).toBe(200);
    expect(cancelAfterVoid.body.reservation.status).toBe("cancelled");

    // Cancelled reservation cannot be billed (409 RESERVATION_CANCELLED)
    const billCancelled = await apiJson<ErrorResponseBody>(
      baseUrl,
      "POST",
      "/api/transactions",
      recCookie,
      {
        branchId: seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: seed.docB1ActiveId,
        reservationId: futureBooked.id,
        amount: 100,
        patientSource: "clinic",
        clinicRateBp: 3000,
        paymentMethod: "cash",
      },
    );
    expect(billCancelled.status).toBe(409);
    expect(billCancelled.body.error.code).toBe("RESERVATION_CANCELLED");

    // Also test voided bill does NOT block a subsequent non-confirmDuplicate bill
    const resVoidedOnly = createReservationInDb(db, {
      branchId: seed.branch1Id,
      doctorId: seed.docB1ActiveId,
      createdBy: seed.recB1Id,
      date: "2026-12-12",
      time: "15:00",
      status: "booked",
    });
    const firstBill = await apiJson<CreateTransactionResponse>(
      baseUrl,
      "POST",
      "/api/transactions",
      recCookie,
      {
        branchId: seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: seed.docB1ActiveId,
        reservationId: resVoidedOnly.id,
        amount: 250,
        patientSource: "clinic",
        clinicRateBp: 3000,
        paymentMethod: "cash",
      },
    );
    expect(firstBill.status).toBe(201);
    db.prepare(
      `UPDATE transactions
       SET voided_at = '2026-12-03T15:00:00+02:00', voided_by = ?, void_reason = 'Voided'
       WHERE id = ?`,
    ).run(seed.managerId, firstBill.body.transaction.id);

    const rebillAfterVoid = await apiJson<CreateTransactionResponse>(
      baseUrl,
      "POST",
      "/api/transactions",
      recCookie,
      {
        branchId: seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: seed.docB1ActiveId,
        reservationId: resVoidedOnly.id,
        amount: 250,
        patientSource: "clinic",
        clinicRateBp: 3000,
        paymentMethod: "cash",
      },
    );
    expect(rebillAfterVoid.status).toBe(201);
  });

  it("handles idempotent retries, case normalization, changed payloads, cross-branch/cross-user conflicts, reservation status updates on replay, audit safety, and zero key leaks", async () => {
    const requestLogs: string[] = [];
    const errorLogs: string[] = [];
    const { baseUrl, seed, db, setNow } = await setupAppFixture({
      enableRequestLogging: true,
      logRequest: (line) => requestLogs.push(line),
      logError: (line) => errorLogs.push(line),
    });

    const recB1Cookie = await loginAs(baseUrl, "rec_b1", "RecPass!123");
    const recB1PeerCookie = await loginAs(baseUrl, "rec_b1_peer", "RecPass!123");
    const recMultiCookie = await loginAs(baseUrl, "rec_multi", "RecPass!123");

    const resBooked = createReservationInDb(db, {
      branchId: seed.branch1Id,
      doctorId: seed.docB1ActiveId,
      createdBy: seed.recB1Id,
      date: "2026-12-10",
      time: "10:00",
      status: "booked",
    });

    const rawUpperKey = "550E8400-E29B-41D4-A716-4466554400AA";
    const lowerKey = rawUpperKey.toLowerCase();

    const basePayload = {
      branchId: seed.branch1Id,
      idempotencyKey: rawUpperKey,
      doctorId: seed.docB1ActiveId,
      reservationId: resBooked.id,
      amount: 450,
      patientSource: "clinic" as const,
      clinicRateBp: 3000,
      paymentMethod: "cash" as const,
    };

    const created = await apiJson<CreateTransactionResponse>(
      baseUrl,
      "POST",
      "/api/transactions",
      recB1Cookie,
      basePayload,
    );
    expect(created.status).toBe(201);
    const createdTx = created.body.transaction;

    // Stored lowercase in SQLite
    const storedKeyRow = db
      .prepare("SELECT idempotency_key FROM transactions WHERE id = ?")
      .get(createdTx.id) as { idempotency_key: string };
    expect(storedKeyRow.idempotency_key).toBe(lowerKey);

    // Advance clock within session idle timeout and change reservation status booked -> completed
    setNow(new Date("2026-12-03T12:10:00Z"));
    const statusPatch = await apiJson<{ reservation: { status: string } }>(
      baseUrl,
      "PATCH",
      `/api/reservations/${resBooked.id}`,
      recB1Cookie,
      { branchId: seed.branch1Id, status: "completed" },
    );
    expect(statusPatch.status).toBe(200);

    // Retry with lowercase key and confirmDuplicate changed -> 200 replay with identical stored fields & createdAt, fresh reservationStatus
    const replay = await apiJson<CreateTransactionResponse>(
      baseUrl,
      "POST",
      "/api/transactions",
      recB1Cookie,
      {
        ...basePayload,
        idempotencyKey: lowerKey,
        confirmDuplicate: true,
      },
    );
    expect(replay.status).toBe(200);
    expect(replay.body.transaction).toEqual({
      ...createdTx,
      reservationStatus: "completed",
    });
    expect(replay.body.transaction.createdAt).toBe(createdTx.createdAt);
    expect(getTransactionCounter(db, seed.branch1Id)).toBe(1);

    // Only one transaction.created audit row exists
    const txAudits = db
      .prepare("SELECT * FROM audit_log WHERE action = 'transaction.created'")
      .all() as AuditRow[];
    expect(txAudits).toHaveLength(1);
    expect(JSON.parse(txAudits[0]!.details!)).toEqual({
      branchId: seed.branch1Id,
      patientSource: "clinic",
      paymentMethod: "cash",
    });

    // Changed amount -> 409 IDEMPOTENCY_KEY_REUSED
    const changedAmount = await apiJson<ErrorResponseBody>(
      baseUrl,
      "POST",
      "/api/transactions",
      recB1Cookie,
      { ...basePayload, idempotencyKey: lowerKey, amount: 451 },
    );
    expect(changedAmount.status).toBe(409);
    expect(changedAmount.body.error.code).toBe("IDEMPOTENCY_KEY_REUSED");
    expect(changedAmount.body.error.details).toBeUndefined();

    // Branch B submitting Branch A's key -> identical 409 IDEMPOTENCY_KEY_REUSED
    const otherBranch = await apiJson<ErrorResponseBody>(
      baseUrl,
      "POST",
      "/api/transactions",
      recMultiCookie,
      {
        ...basePayload,
        branchId: seed.branch2Id,
        doctorId: seed.docB2ActiveId,
        reservationId: null,
        idempotencyKey: lowerKey,
      },
    );
    expect(otherBranch.status).toBe(409);
    expect(otherBranch.body).toEqual(changedAmount.body);

    // Different user in same branch submitting same key -> identical 409 IDEMPOTENCY_KEY_REUSED
    const otherUserSameBranch = await apiJson<ErrorResponseBody>(
      baseUrl,
      "POST",
      "/api/transactions",
      recB1PeerCookie,
      { ...basePayload, idempotencyKey: lowerKey },
    );
    expect(otherUserSameBranch.status).toBe(409);
    expect(otherUserSameBranch.body).toEqual(changedAmount.body);

    // Counter and audit log untouched by all 409s
    expect(getTransactionCounter(db, seed.branch1Id)).toBe(1);
    expect(getTransactionCounter(db, seed.branch2Id)).toBe(0);
    expect(
      db
        .prepare("SELECT COUNT(*) AS c FROM audit_log WHERE action = 'transaction.created'")
        .get(),
    ).toEqual({ c: 1 });

    // Also test invalid UUID error log/response leaks nothing
    const badKey = "BAD-UUID-SECRET-KEY-9999";
    const badUuidRes = await apiJson<ErrorResponseBody>(
      baseUrl,
      "POST",
      "/api/transactions",
      recB1Cookie,
      { ...basePayload, idempotencyKey: badKey },
    );
    expect(badUuidRes.status).toBe(400);

    const allAuditsText = JSON.stringify(
      db.prepare("SELECT * FROM audit_log").all(),
    );
    const allLogsText = [...requestLogs, ...errorLogs].join("\n");
    const allErrorsText = JSON.stringify([
      changedAmount.body,
      otherBranch.body,
      otherUserSameBranch.body,
      badUuidRes.body,
    ]);

    for (const secretKey of [rawUpperKey, lowerKey, badKey]) {
      expect(allAuditsText.toLowerCase()).not.toContain(secretKey.toLowerCase());
      expect(allLogsText.toLowerCase()).not.toContain(secretKey.toLowerCase());
      expect(allErrorsText.toLowerCase()).not.toContain(secretKey.toLowerCase());
    }
  });

  it("handles two simultaneous identical HTTP requests (one 201, one 200 replay), simultaneous bills, and Dec 31 midnight Cairo year", async () => {
    const { baseUrl, seed, db, setNow } = await setupAppFixture();
    const recCookie = await loginAs(baseUrl, "rec_b1", "RecPass!123");

    // Two simultaneous identical HTTP requests
    const sameKey = crypto.randomUUID();
    const samePayload = {
      branchId: seed.branch1Id,
      idempotencyKey: sameKey,
      doctorId: seed.docB1ActiveId,
      amount: 500,
      patientSource: "clinic",
      clinicRateBp: 3000,
      paymentMethod: "cash",
    };

    const [r1, r2] = await Promise.all([
      apiJson<CreateTransactionResponse>(
        baseUrl,
        "POST",
        "/api/transactions",
        recCookie,
        samePayload,
      ),
      apiJson<CreateTransactionResponse>(
        baseUrl,
        "POST",
        "/api/transactions",
        recCookie,
        samePayload,
      ),
    ]);

    expect([r1.status, r2.status].sort()).toEqual([200, 201]);
    expect(r1.body.transaction).toEqual(r2.body.transaction);
    expect(getTransactionCounter(db, seed.branch1Id)).toBe(1);
    expect(
      db
        .prepare("SELECT COUNT(*) AS c FROM audit_log WHERE action = 'transaction.created'")
        .get(),
    ).toEqual({ c: 1 });

    // Many simultaneous distinct HTTP bills get unique consecutive references
    const batch = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        apiJson<CreateTransactionResponse>(
          baseUrl,
          "POST",
          "/api/transactions",
          recCookie,
          {
            branchId: seed.branch1Id,
            idempotencyKey: crypto.randomUUID(),
            doctorId: seed.docB1ActiveId,
            amount: 100 + i,
            patientSource: "clinic",
            clinicRateBp: 3000,
            paymentMethod: "cash",
          },
        ),
      ),
    );
    expect(batch.every((res) => res.status === 201)).toBe(true);
    const refs = batch.map((res) => res.body.transaction.reference).sort();
    expect(refs).toEqual(
      Array.from(
        { length: 20 },
        (_, i) => `BR1-INV-2026-${String(i + 2).padStart(4, "0")}`,
      ),
    );

    // Reference year around midnight on 31 December (Africa/Cairo UTC+2 in winter)
    setNow(new Date("2026-12-31T21:55:00Z"));
    const dec31Cookie = await loginAs(baseUrl, "rec_b1", "RecPass!123");

    setNow(new Date("2026-12-31T21:59:59Z")); // 2026-12-31T23:59:59+02:00
    const dec31 = await apiJson<CreateTransactionResponse>(
      baseUrl,
      "POST",
      "/api/transactions",
      dec31Cookie,
      {
        branchId: seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: seed.docB1ActiveId,
        amount: 200,
        patientSource: "clinic",
        clinicRateBp: 3000,
        paymentMethod: "cash",
      },
    );
    expect(dec31.status).toBe(201);
    expect(dec31.body.transaction.reference).toBe("BR1-INV-2026-0022");
    expect(dec31.body.transaction.businessDate).toBe("2026-12-31");
    expect(dec31.body.transaction.createdAt).toBe("2026-12-31T23:59:59+02:00");

    setNow(new Date("2026-12-31T22:00:00Z")); // 2027-01-01T00:00:00+02:00
    const jan1 = await apiJson<CreateTransactionResponse>(
      baseUrl,
      "POST",
      "/api/transactions",
      dec31Cookie,
      {
        branchId: seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: seed.docB1ActiveId,
        amount: 200,
        patientSource: "clinic",
        clinicRateBp: 3000,
        paymentMethod: "cash",
      },
    );
    expect(jan1.status).toBe(201);
    expect(jan1.body.transaction.reference).toBe("BR1-INV-2027-0001");
    expect(jan1.body.transaction.businessDate).toBe("2027-01-01");
    expect(jan1.body.transaction.createdAt).toBe("2027-01-01T00:00:00+02:00");
  });

  it("handles the unique-constraint idempotency backstop (replay and 409) without consuming counter numbers", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "avicenna-tx-backstop-"));
    tempDirs.push(dir);
    const dbPath = path.join(dir, "backstop.sqlite");
    const db = openDatabase(dbPath);
    openDbs.push(db);
    runMigrations(db, resolveDefaultMigrationsDir());
    const nowDate = new Date("2026-12-03T12:00:00Z");
    const seed = seedTestData(db, nowDate);

    // Skip the upfront idempotency SELECT once so the real SQLite constraint fires inside
    // runImmediateTransaction, exercising counter rollback and the post-rollback backstop handler.

    let skipFirstKeySelect = false;
    const proxiedDb = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === "prepare") {
          return (sql: string) => {
            const stmt = target.prepare(sql);
            if (
              skipFirstKeySelect &&
              sql.includes("FROM transactions") &&
              sql.includes("WHERE idempotency_key = ?")
            ) {
              skipFirstKeySelect = false;
              return new Proxy(stmt, {
                get(sTarget, sProp, sReceiver) {
                  if (sProp === "get") {
                    return () => undefined;
                  }
                  return Reflect.get(sTarget, sProp, sReceiver);
                },
              });
            }
            return stmt;
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.auth = {
        user: {
          id: seed.recB1Id,
          username: "rec_b1",
          fullName: "Receptionist B1",
          role: "receptionist",
          defaultBranchId: seed.branch1Id,
          mustChangePassword: false,
        },
        session: {
          id: 1,
          userId: seed.recB1Id,
          createdAt: formatCairoIsoTimestamp(nowDate),
          lastActivityAt: formatCairoIsoTimestamp(nowDate),
          idleExpiresAt: formatCairoIsoTimestamp(new Date(nowDate.getTime() + 60_000)),
          absoluteExpiresAt: formatCairoIsoTimestamp(new Date(nowDate.getTime() + 60_000)),
        },
        allowedBranches: [{ id: seed.branch1Id, code: "BR1", name: "Downtown" }],
        allowedBranchIds: new Set([seed.branch1Id]),
      };
      next();
    });
    app.use(
      "/api/transactions",
      createTransactionsRouter({
        db: proxiedDb,
        now: () => nowDate,
        insertTransactionFn: insertTransaction,
      }),
    );
    app.use(createErrorHandler());
    const server = await startTestServer(app);
    runningServers.push(server);

    const key = crypto.randomUUID();
    const payload = {
      branchId: seed.branch1Id,
      idempotencyKey: key,
      doctorId: seed.docB1ActiveId,
      amount: 300,
      patientSource: "clinic",
      clinicRateBp: 3000,
      paymentMethod: "cash",
    };

    // Create initial winning bill (counter -> 1)
    const first = await apiJson<CreateTransactionResponse>(
      server.baseUrl,
      "POST",
      "/api/transactions",
      null,
      payload,
    );
    expect(first.status).toBe(201);
    expect(getTransactionCounter(db, seed.branch1Id)).toBe(1);

    // Backstop replay path: skip upfront SELECT so real SQLite constraint fires, rolls back counter, and returns 200
    skipFirstKeySelect = true;
    const backstopReplay = await apiJson<CreateTransactionResponse>(
      server.baseUrl,
      "POST",
      "/api/transactions",
      null,
      payload,
    );
    expect(backstopReplay.status).toBe(200);
    expect(backstopReplay.body.transaction).toEqual(first.body.transaction);
    expect(getTransactionCounter(db, seed.branch1Id)).toBe(1);

    // Backstop 409 path: changed payload hits real SQLite constraint, rolls back counter, and returns 409 IDEMPOTENCY_KEY_REUSED
    skipFirstKeySelect = true;
    const backstopConflict = await apiJson<ErrorResponseBody>(
      server.baseUrl,
      "POST",
      "/api/transactions",
      null,
      { ...payload, amount: 999 },
    );
    expect(backstopConflict.status).toBe(409);
    expect(backstopConflict.body.error.code).toBe("IDEMPOTENCY_KEY_REUSED");
    expect(getTransactionCounter(db, seed.branch1Id)).toBe(1);
  });

  it("races billing and reservation cancellation across two SQLite connections so exactly one succeeds", async () => {
    const { dbPath, db, baseUrl, seed } = await setupAppFixture();
    const recCookie = await loginAs(baseUrl, "rec_b1", "RecPass!123");

    const currentDir = path.dirname(fileURLToPath(import.meta.url));
    const connectionUrl = pathToFileURL(
      path.join(currentDir, "../db/connection.ts"),
    ).href;
    const cancelWorkerScript = `
      import { parentPort, workerData } from "node:worker_threads";
      const { openDatabase } = await import(workerData.connectionUrl);
      const db = openDatabase(workerData.dbPath);
      try {
        try {
          db.prepare("UPDATE reservations SET status = 'cancelled', updated_at = ? WHERE id = ?")
            .run(workerData.updatedAt, workerData.reservationId);
          parentPort.postMessage({ ok: true });
        } catch (err) {
          parentPort.postMessage({ ok: false, message: err instanceof Error ? err.message : String(err) });
        }
      } finally {
        db.close();
      }
    `;

    let observedBillFirst = false;
    let observedCancelFirst = false;

    for (let attempt = 0; attempt < 15 && (!observedBillFirst || !observedCancelFirst); attempt += 1) {
      const hour = String(8 + Math.floor(attempt / 2)).padStart(2, "0");
      const minute = attempt % 2 === 0 ? "00" : "30";
      const resRow = createReservationInDb(db, {
        branchId: seed.branch1Id,
        doctorId: seed.docB1ActiveId,
        createdBy: seed.recB1Id,
        date: "2026-12-20",
        time: `${hour}:${minute}`,
        status: "booked",
      });

      const workerPromise = new Promise<{ ok: boolean; message?: string }>(
        (resolve, reject) => {
          const worker = new Worker(cancelWorkerScript, {
            eval: true,
            execArgv: ["--import", "tsx"],
            workerData: {
              dbPath,
              connectionUrl,
              reservationId: resRow.id,
              updatedAt: "2026-12-03T15:00:00+02:00",
            },
          });
          worker.on("message", resolve);
          worker.on("error", reject);
          worker.on("exit", (code) => {
            if (code !== 0) {
              reject(new Error(`Worker exited with code ${code}`));
            }
          });
        },
      );

      const billPromise = apiJson<CreateTransactionResponse | ErrorResponseBody>(
        baseUrl,
        "POST",
        "/api/transactions",
        recCookie,
        {
          branchId: seed.branch1Id,
          idempotencyKey: crypto.randomUUID(),
          doctorId: seed.docB1ActiveId,
          reservationId: resRow.id,
          amount: 250,
          patientSource: "clinic",
          clinicRateBp: 3000,
          paymentMethod: "cash",
        },
      );

      const [cancelOutcome, billOutcome] = await Promise.all([
        workerPromise,
        billPromise,
      ]);

      // Exactly one of cancel vs bill succeeds
      if (billOutcome.status === 201) {
        expect(cancelOutcome.ok).toBe(false);
        expect(cancelOutcome.message).toMatch(/active payment/i);
        observedBillFirst = true;
      } else {
        expect(billOutcome.status).toBe(409);
        expect((billOutcome.body as ErrorResponseBody).error.code).toBe(
          "RESERVATION_CANCELLED",
        );
        expect(cancelOutcome.ok).toBe(true);
        observedCancelFirst = true;
      }
    }

    expect(observedBillFirst || observedCancelFirst).toBe(true);
  });
});

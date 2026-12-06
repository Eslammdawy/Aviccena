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
import {
  generateTransactionReference,
  insertTransaction,
  voidTransaction,
} from "../db/bills.js";
import { openDatabase } from "../db/connection.js";
import { resolveDefaultMigrationsDir, runMigrations } from "../db/migrator.js";
import { generateReservationReference, insertReservation } from "../db/reservations.js";
import { runImmediateTransaction } from "../db/transactions.js";
import { createErrorHandler } from "../middleware/errorHandler.js";
import { findUnprotectedBranchRoutes } from "../middleware/routeAudit.js";
import { PAYMENT_METHODS } from "../schemas/transactions.js";
import { formatCairoIsoTimestamp } from "../utils/time.js";
import {
  createTransactionsRouter,
  type CreateTransactionResponse,
  type ListTransactionsResponse,
  type ManagerTransactionListItemDto,
  type PaymentMethod,
  type ReceptionistTransactionListItemDto,
  type TransactionsSummaryDto,
  type VoidTransactionResponse,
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
  const activeWorkers = new Set<Worker>();

  afterEach(async () => {
    await Promise.allSettled(
      Array.from(activeWorkers).map((worker) => worker.terminate()),
    );
    activeWorkers.clear();
    await Promise.allSettled(
      runningServers.splice(0).map((server) => server.close()),
    );
    for (const app of appsToDispose.splice(0)) {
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

  async function setupAppFixture(options?: {
    now?: () => Date;
    maxTransactionAmountEgp?: number;
    enableRequestLogging?: boolean;
    logRequest?: (line: string) => void;
    logError?: (line: string) => void;
    logWarn?: (line: string) => void;
    auditWriter?: CreateAppOptions["auditWriter"];
    sessionConfig?: CreateAppOptions["sessionConfig"];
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
      logWarn: options?.logWarn,
      auditWriter: options?.auditWriter,
      sessionConfig: options?.sessionConfig,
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

  it("includes structured details.maxAmountEgp on over-cap amount errors without echoing the submitted amount", async () => {
    const customCap = 500_000;
    const submittedAmount = 1_234_567;
    const { baseUrl, seed } = await setupAppFixture({
      maxTransactionAmountEgp: customCap,
    });
    const recCookie = await loginAs(baseUrl, "rec_b1", "RecPass!123");

    const res = await apiJson<ErrorResponseBody>(
      baseUrl,
      "POST",
      "/api/transactions",
      recCookie,
      {
        branchId: seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: seed.docB1ActiveId,
        amount: submittedAmount,
        patientSource: "clinic",
        clinicRateBp: 3000,
        paymentMethod: "cash",
      },
    );

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
    expect(res.body.error.details?.maxAmountEgp).toBe(customCap);
    const fieldErrors = res.body.error.details?.fieldErrors as
      | Record<string, string[]>
      | undefined;
    expect(fieldErrors?.amount?.length).toBeGreaterThan(0);
    const serialized = JSON.stringify(res.body);
    expect(serialized).not.toContain(String(submittedAmount));
    expect(serialized).not.toContain("1,234,567");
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

      let activeWorker: Worker | undefined;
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
          activeWorker = worker;
          activeWorkers.add(worker);
          let payload: { ok: boolean; message?: string } | undefined;
          let settled = false;
          worker.on("message", (msg: { ok: boolean; message?: string }) => {
            payload = msg;
          });
          worker.on("error", (err) => {
            if (!settled) {
              settled = true;
              reject(err);
            }
          });
          worker.on("exit", (code) => {
            activeWorkers.delete(worker);
            if (settled) {
              return;
            }
            settled = true;
            if (code !== 0) {
              reject(new Error(`Worker exited with code ${code}`));
              return;
            }
            if (payload === undefined) {
              reject(new Error("Worker exited without sending outcome"));
              return;
            }
            resolve(payload);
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

      let cancelOutcome: { ok: boolean; message?: string };
      let billOutcome: Awaited<typeof billPromise>;
      try {
        [cancelOutcome, billOutcome] = await Promise.all([
          workerPromise,
          billPromise,
        ]);
      } finally {
        if (activeWorker && activeWorkers.has(activeWorker)) {
          activeWorkers.delete(activeWorker);
          await activeWorker.terminate();
        }
      }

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
  }, 30_000);

  it("consumes zero reference numbers and writes zero audit rows across all POST /api/transactions refusals and rollbacks, and never logs or audits patient data", async () => {
    const requestLogs: string[] = [];
    const errorLogs: string[] = [];
    let failNextTxAudit = false;

    const { writeAuditLog } = await import("../db/audit.js");
    const { baseUrl, seed, db } = await setupAppFixture({
      enableRequestLogging: true,
      logRequest: (line) => requestLogs.push(line),
      logError: (line) => errorLogs.push(line),
      auditWriter: (dbArg, entry, opts) => {
        if (failNextTxAudit && entry.action === "transaction.created") {
          failNextTxAudit = false;
          throw new Error("Simulated audit failure");
        }
        return writeAuditLog(dbArg, entry, opts);
      },
    });

    const recCookie = await loginAs(baseUrl, "rec_b1", "RecPass!123");
    const mustChangeCookie = await loginAs(
      baseUrl,
      "rec_must_change",
      "RecPass!123",
    );
    const mgrCookie = await loginAs(baseUrl, "mgr_tx", "MgrPass!123");

    // Seed distinctive patient data on reservations in branch 1 and branch 2
    const distinctivePatient = {
      name: "Patient Zayd Al-Mansoor",
      phone: "01599887766",
      room: "Suite 909",
    };

    const insertCustomReservation = (params: {
      branchId: number;
      doctorId: number;
      createdBy: number;
      date: string;
      time: string;
      status?: "booked" | "completed" | "cancelled" | "no_show";
    }) => {
      const nowDate = new Date("2026-12-03T10:00:00Z");
      const created = runImmediateTransaction(db, () => {
        const gen = generateReservationReference(db, {
          branchId: params.branchId,
          now: () => nowDate,
        });
        return insertReservation(db, gen, {
          branchId: params.branchId,
          doctorId: params.doctorId,
          patientName: distinctivePatient.name,
          phone: distinctivePatient.phone,
          date: params.date,
          time: params.time,
          room: distinctivePatient.room,
          createdBy: params.createdBy,
        });
      });
      if (params.status && params.status !== "booked") {
        db.prepare(
          "UPDATE reservations SET status = ?, updated_at = ? WHERE id = ?",
        ).run(params.status, "2026-12-03T12:05:00+02:00", created.id);
      }
      return created;
    };

    const bookedRes = insertCustomReservation({
      branchId: seed.branch1Id,
      doctorId: seed.docB1ActiveId,
      createdBy: seed.recB1Id,
      date: "2026-12-18",
      time: "10:00",
      status: "booked",
    });
    const cancelledRes = insertCustomReservation({
      branchId: seed.branch1Id,
      doctorId: seed.docB1ActiveId,
      createdBy: seed.recB1Id,
      date: "2026-12-18",
      time: "10:30",
      status: "cancelled",
    });
    const otherBranchRes = insertCustomReservation({
      branchId: seed.branch2Id,
      doctorId: seed.docB2ActiveId,
      createdBy: seed.recMultiId,
      date: "2026-12-18",
      time: "11:00",
      status: "booked",
    });

    // Baseline successful bill for bookedRes -> BR1-INV-2026-0001
    const baselineKey = crypto.randomUUID();
    const baselineRes = await apiJson<CreateTransactionResponse>(
      baseUrl,
      "POST",
      "/api/transactions",
      recCookie,
      {
        branchId: seed.branch1Id,
        idempotencyKey: baselineKey,
        doctorId: seed.docB1ActiveId,
        reservationId: bookedRes.id,
        amount: 400,
        patientSource: "clinic",
        clinicRateBp: 3000,
        paymentMethod: "cash",
      },
    );
    expect(baselineRes.status).toBe(201);
    expect(baselineRes.body.transaction.reference).toBe("BR1-INV-2026-0001");

    // Replay of baseline bill -> 200, counter stays 1, audit unchanged
    const baselineReplay = await apiJson<CreateTransactionResponse>(
      baseUrl,
      "POST",
      "/api/transactions",
      recCookie,
      {
        branchId: seed.branch1Id,
        idempotencyKey: baselineKey,
        doctorId: seed.docB1ActiveId,
        reservationId: bookedRes.id,
        amount: 400,
        patientSource: "clinic",
        clinicRateBp: 3000,
        paymentMethod: "cash",
      },
    );
    expect(baselineReplay.status).toBe(200);

    const auditCountBaseline = (
      db.prepare("SELECT COUNT(*) AS c FROM audit_log").get() as { c: number }
    ).c;
    expect(getTransactionCounter(db, seed.branch1Id)).toBe(1);
    expect(getTransactionCounter(db, seed.branch2Id)).toBe(0);

    const refusalCases: Array<{
      name: string;
      cookie: string | null;
      body: Record<string, unknown>;
      expectedStatus: number;
      expectedCode: string;
    }> = [
      {
        name: "401 UNAUTHENTICATED",
        cookie: null,
        body: {
          branchId: seed.branch1Id,
          idempotencyKey: crypto.randomUUID(),
          doctorId: seed.docB1ActiveId,
          reservationId: bookedRes.id,
          amount: 200,
          patientSource: "clinic",
          clinicRateBp: 3000,
          paymentMethod: "cash",
        },
        expectedStatus: 401,
        expectedCode: "UNAUTHENTICATED",
      },
      {
        name: "403 PASSWORD_CHANGE_REQUIRED",
        cookie: mustChangeCookie,
        body: {
          branchId: seed.branch1Id,
          idempotencyKey: crypto.randomUUID(),
          doctorId: seed.docB1ActiveId,
          reservationId: bookedRes.id,
          amount: 200,
          patientSource: "clinic",
          clinicRateBp: 3000,
          paymentMethod: "cash",
        },
        expectedStatus: 403,
        expectedCode: "PASSWORD_CHANGE_REQUIRED",
      },
      {
        name: "403 FORBIDDEN (unauthorized branch)",
        cookie: recCookie,
        body: {
          branchId: seed.branch2Id,
          idempotencyKey: crypto.randomUUID(),
          doctorId: seed.docB2ActiveId,
          reservationId: otherBranchRes.id,
          amount: 200,
          patientSource: "clinic",
          clinicRateBp: 3000,
          paymentMethod: "cash",
        },
        expectedStatus: 403,
        expectedCode: "FORBIDDEN",
      },
      {
        name: "404 NOT_FOUND (manager nonexistent branch)",
        cookie: mgrCookie,
        body: {
          branchId: 999999,
          idempotencyKey: crypto.randomUUID(),
          doctorId: seed.docB1ActiveId,
          amount: 200,
          patientSource: "clinic",
          clinicRateBp: 3000,
          paymentMethod: "cash",
        },
        expectedStatus: 404,
        expectedCode: "NOT_FOUND",
      },
      {
        name: "404 DOCTOR_NOT_FOUND (missing)",
        cookie: recCookie,
        body: {
          branchId: seed.branch1Id,
          idempotencyKey: crypto.randomUUID(),
          doctorId: 999999,
          amount: 200,
          patientSource: "clinic",
          clinicRateBp: 3000,
          paymentMethod: "cash",
        },
        expectedStatus: 404,
        expectedCode: "DOCTOR_NOT_FOUND",
      },
      {
        name: "404 DOCTOR_NOT_FOUND (cross-branch)",
        cookie: recCookie,
        body: {
          branchId: seed.branch1Id,
          idempotencyKey: crypto.randomUUID(),
          doctorId: seed.docB2ActiveId,
          amount: 200,
          patientSource: "clinic",
          clinicRateBp: 3000,
          paymentMethod: "cash",
        },
        expectedStatus: 404,
        expectedCode: "DOCTOR_NOT_FOUND",
      },
      {
        name: "409 DOCTOR_INACTIVE (walk-in)",
        cookie: recCookie,
        body: {
          branchId: seed.branch1Id,
          idempotencyKey: crypto.randomUUID(),
          doctorId: seed.docB1InactiveId,
          amount: 200,
          patientSource: "clinic",
          clinicRateBp: 3000,
          paymentMethod: "cash",
        },
        expectedStatus: 409,
        expectedCode: "DOCTOR_INACTIVE",
      },
      {
        name: "404 NOT_FOUND (nonexistent reservation)",
        cookie: recCookie,
        body: {
          branchId: seed.branch1Id,
          idempotencyKey: crypto.randomUUID(),
          doctorId: seed.docB1ActiveId,
          reservationId: 999999,
          amount: 200,
          patientSource: "clinic",
          clinicRateBp: 3000,
          paymentMethod: "cash",
        },
        expectedStatus: 404,
        expectedCode: "NOT_FOUND",
      },
      {
        name: "404 NOT_FOUND (cross-branch reservation)",
        cookie: mgrCookie,
        body: {
          branchId: seed.branch1Id,
          idempotencyKey: crypto.randomUUID(),
          doctorId: seed.docB1ActiveId,
          reservationId: otherBranchRes.id,
          amount: 200,
          patientSource: "clinic",
          clinicRateBp: 3000,
          paymentMethod: "cash",
        },
        expectedStatus: 404,
        expectedCode: "NOT_FOUND",
      },
      {
        name: "400 VALIDATION_ERROR (doctor mismatch)",
        cookie: recCookie,
        body: {
          branchId: seed.branch1Id,
          idempotencyKey: crypto.randomUUID(),
          doctorId: seed.docB1Active2Id,
          reservationId: bookedRes.id,
          amount: 200,
          patientSource: "clinic",
          clinicRateBp: 3000,
          paymentMethod: "cash",
        },
        expectedStatus: 400,
        expectedCode: "VALIDATION_ERROR",
      },
      {
        name: "409 RESERVATION_CANCELLED",
        cookie: recCookie,
        body: {
          branchId: seed.branch1Id,
          idempotencyKey: crypto.randomUUID(),
          doctorId: seed.docB1ActiveId,
          reservationId: cancelledRes.id,
          amount: 200,
          patientSource: "clinic",
          clinicRateBp: 3000,
          paymentMethod: "cash",
        },
        expectedStatus: 409,
        expectedCode: "RESERVATION_CANCELLED",
      },
      {
        name: "409 RESERVATION_ALREADY_BILLED",
        cookie: recCookie,
        body: {
          branchId: seed.branch1Id,
          idempotencyKey: crypto.randomUUID(),
          doctorId: seed.docB1ActiveId,
          reservationId: bookedRes.id,
          amount: 200,
          patientSource: "clinic",
          clinicRateBp: 3000,
          paymentMethod: "cash",
        },
        expectedStatus: 409,
        expectedCode: "RESERVATION_ALREADY_BILLED",
      },
    ];

    const capturedErrorBodies: ErrorResponseBody[] = [];
    for (const tc of refusalCases) {
      const res = await apiJson<ErrorResponseBody>(
        baseUrl,
        "POST",
        "/api/transactions",
        tc.cookie,
        tc.body,
      );
      expect(res.status, tc.name).toBe(tc.expectedStatus);
      expect(res.body.error.code, tc.name).toBe(tc.expectedCode);
      capturedErrorBodies.push(res.body);

      expect(getTransactionCounter(db, seed.branch1Id), tc.name).toBe(1);
      expect(getTransactionCounter(db, seed.branch2Id), tc.name).toBe(0);
      expect(
        (db.prepare("SELECT COUNT(*) AS c FROM audit_log").get() as { c: number }).c,
        tc.name,
      ).toBe(auditCountBaseline);
    }

    // Forced audit-write failure rolls back bill AND counter
    failNextTxAudit = true;
    const auditFailRes = await apiJson<ErrorResponseBody>(
      baseUrl,
      "POST",
      "/api/transactions",
      recCookie,
      {
        branchId: seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: seed.docB1ActiveId,
        reservationId: bookedRes.id,
        confirmDuplicate: true,
        amount: 200,
        patientSource: "clinic",
        clinicRateBp: 3000,
        paymentMethod: "cash",
      },
    );
    expect(auditFailRes.status).toBe(500);
    expect(auditFailRes.body.error.code).toBe("INTERNAL_ERROR");
    capturedErrorBodies.push(auditFailRes.body);
    expect(getTransactionCounter(db, seed.branch1Id)).toBe(1);
    expect(
      (db.prepare("SELECT COUNT(*) AS c FROM audit_log").get() as { c: number }).c,
    ).toBe(auditCountBaseline);
    expect(
      db.prepare("SELECT COUNT(*) AS c FROM transactions").get() as { c: number },
    ).toEqual({ c: 1 });

    // Next successful bill receives BR1-INV-2026-0002 with no gap
    const nextValid = await apiJson<CreateTransactionResponse>(
      baseUrl,
      "POST",
      "/api/transactions",
      recCookie,
      {
        branchId: seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: seed.docB1ActiveId,
        reservationId: bookedRes.id,
        confirmDuplicate: true,
        amount: 250,
        patientSource: "clinic",
        clinicRateBp: 3000,
        paymentMethod: "card",
      },
    );
    expect(nextValid.status).toBe(201);
    expect(nextValid.body.transaction.reference).toBe("BR1-INV-2026-0002");

    // Verify no patient data (name, phone, room) leaked into request logs, error logs, audit_log, or error responses
    const allAuditsText = JSON.stringify(
      db.prepare("SELECT * FROM audit_log").all(),
    );
    const allLogsText = [...requestLogs, ...errorLogs].join("\n");
    const allErrorsText = JSON.stringify(capturedErrorBodies);
    const allResponsesText = JSON.stringify([
      baselineRes.body,
      baselineReplay.body,
      nextValid.body,
    ]);

    for (const pii of [
      distinctivePatient.name,
      distinctivePatient.phone,
      distinctivePatient.room,
    ]) {
      expect(allAuditsText).not.toContain(pii);
      expect(allLogsText).not.toContain(pii);
      expect(allErrorsText).not.toContain(pii);
      expect(allResponsesText).not.toContain(pii);
    }
  });
});

describe("POST /api/transactions/:id/void bill-voiding API", () => {
  const tempDirs: string[] = [];
  const openDbs: Database.Database[] = [];
  const runningServers: RunningServer[] = [];
  const appsToDispose: Express[] = [];
  const activeWorkers = new Set<Worker>();

  afterEach(async () => {
    await Promise.allSettled(
      Array.from(activeWorkers).map((worker) => worker.terminate()),
    );
    activeWorkers.clear();
    await Promise.allSettled(
      runningServers.splice(0).map((server) => server.close()),
    );
    for (const app of appsToDispose.splice(0)) {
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

  async function setupVoidFixture(options?: {
    now?: () => Date;
    enableRequestLogging?: boolean;
    logRequest?: (line: string) => void;
    logError?: (line: string) => void;
    logWarn?: (line: string) => void;
    sessionConfig?: CreateAppOptions["sessionConfig"];
  }) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "avicenna-tx-void-"));
    tempDirs.push(dir);
    const dbPath = path.join(dir, "void.sqlite");
    const db = openDatabase(dbPath);
    openDbs.push(db);
    runMigrations(db, resolveDefaultMigrationsDir());

    let currentNow = new Date("2026-12-03T12:00:00Z");
    const nowFn = options?.now ?? (() => currentNow);
    const seed = seedTestData(db, nowFn());

    // Add a second active manager for concurrent-void testing
    const ts = formatCairoIsoTimestamp(nowFn());
    const manager2Id = Number(
      db
        .prepare(
          `INSERT INTO users (
             username, full_name, password_hash, role, branch_id, active, must_change_password, created_at, updated_at
           ) VALUES (?, ?, ?, 'manager', NULL, 1, 0, ?, ?)`,
        )
        .run("mgr_tx_2", "Manager Tx Two", "fast:MgrPass!123", ts, ts)
        .lastInsertRowid,
    );

    const app = createApp(db, {
      nodeEnv: "test",
      allowedOrigins: [ALLOWED_ORIGIN],
      passwordService: createFastPasswordService(),
      now: nowFn,
      sessionPruneIntervalMs: 0,
      enableRequestLogging: options?.enableRequestLogging,
      logRequest: options?.logRequest,
      logError: options?.logError,
      logWarn: options?.logWarn,
      sessionConfig: options?.sessionConfig,
    });
    appsToDispose.push(app);
    const server = await startTestServer(app);
    runningServers.push(server);

    return {
      dbPath,
      db,
      app,
      baseUrl: server.baseUrl,
      seed: { ...seed, manager2Id },
      setNow: (d: Date) => {
        currentNow = d;
      },
    };
  }

  async function createBillViaApi(
    baseUrl: string,
    cookie: string,
    params: {
      branchId: number;
      doctorId: number;
      reservationId?: number | null;
      amount?: number;
    },
  ) {
    const res = await apiJson<CreateTransactionResponse>(
      baseUrl,
      "POST",
      "/api/transactions",
      cookie,
      {
        branchId: params.branchId,
        idempotencyKey: crypto.randomUUID(),
        doctorId: params.doctorId,
        reservationId: params.reservationId ?? null,
        amount: params.amount ?? 500,
        patientSource: "clinic",
        clinicRateBp: 3000,
        paymentMethod: "cash",
      },
    );
    expect(res.status).toBe(201);
    return res.body.transaction;
  }

  it("enforces auth gates, receptionist 403 before lookup, cross-branch 404 parity, manager voiding own/other bill, totals exclusion, and Cache-Control: no-store", async () => {
    const { app, baseUrl, seed, db, setNow } = await setupVoidFixture({
      sessionConfig: { activityUpdateThrottleMs: 0 },
    });
    expect(findUnprotectedBranchRoutes(app)).toEqual([]);

    const recB1Cookie = await loginAs(baseUrl, "rec_b1", "RecPass!123");
    const recMultiCookie = await loginAs(baseUrl, "rec_multi", "RecPass!123");
    const mustChangeCookie = await loginAs(
      baseUrl,
      "rec_must_change",
      "RecPass!123",
    );
    const mgrCookie = await loginAs(baseUrl, "mgr_tx", "MgrPass!123");

    const recBillB1 = await createBillViaApi(baseUrl, recB1Cookie, {
      branchId: seed.branch1Id,
      doctorId: seed.docB1ActiveId,
      amount: 500,
    });
    const recBillB2 = await createBillViaApi(baseUrl, recMultiCookie, {
      branchId: seed.branch2Id,
      doctorId: seed.docB2ActiveId,
      amount: 350,
    });
    const mgrOwnBill = await createBillViaApi(baseUrl, mgrCookie, {
      branchId: seed.branch1Id,
      doctorId: seed.docB1ActiveId,
      amount: 250,
    });

    // 401 unauthenticated
    const unauth = await apiJson<ErrorResponseBody>(
      baseUrl,
      "POST",
      `/api/transactions/${recBillB1.id}/void`,
      null,
      { branchId: seed.branch1Id, reason: "Wrong amount entered" },
    );
    expect(unauth.status).toBe(401);
    expect(unauth.body.error.code).toBe("UNAUTHENTICATED");

    // 403 must_change_password
    const mustChange = await apiJson<ErrorResponseBody>(
      baseUrl,
      "POST",
      `/api/transactions/${recBillB1.id}/void`,
      mustChangeCookie,
      { branchId: seed.branch1Id, reason: "Wrong amount entered" },
    );
    expect(mustChange.status).toBe(403);
    expect(mustChange.body.error.code).toBe("PASSWORD_CHANGE_REQUIRED");

    // Receptionist gets 403 MANAGER_ONLY BEFORE any branch/record/body lookup
    const recVoidOwnBranch = await apiJson<ErrorResponseBody>(
      baseUrl,
      "POST",
      `/api/transactions/${recBillB1.id}/void`,
      recB1Cookie,
      { branchId: seed.branch1Id, reason: "Wrong amount entered" },
    );
    const recVoidCrossBranch = await apiJson<ErrorResponseBody>(
      baseUrl,
      "POST",
      `/api/transactions/${recBillB2.id}/void`,
      recB1Cookie,
      { branchId: seed.branch2Id, reason: "Wrong amount entered" },
    );
    const recVoidMissing = await apiJson<ErrorResponseBody>(
      baseUrl,
      "POST",
      `/api/transactions/999999/void`,
      recB1Cookie,
      { branchId: 999999, reason: "bad" },
    );
    expect(recVoidOwnBranch.status).toBe(403);
    expect(recVoidOwnBranch.body.error.code).toBe("MANAGER_ONLY");
    expect(recVoidCrossBranch.status).toBe(403);
    expect(recVoidCrossBranch.body).toEqual(recVoidOwnBranch.body);
    expect(recVoidMissing.status).toBe(403);
    expect(recVoidMissing.body).toEqual(recVoidOwnBranch.body);

    // Query params and unknown fields rejected
    const withQuery = await apiJson<ErrorResponseBody>(
      baseUrl,
      "POST",
      `/api/transactions/${recBillB1.id}/void?extra=1`,
      mgrCookie,
      { branchId: seed.branch1Id, reason: "Wrong amount entered" },
    );
    expect(withQuery.status).toBe(400);
    expect(withQuery.body.error.code).toBe("VALIDATION_ERROR");

    const withUnknownField = await apiJson<ErrorResponseBody>(
      baseUrl,
      "POST",
      `/api/transactions/${recBillB1.id}/void`,
      mgrCookie,
      {
        branchId: seed.branch1Id,
        reason: "Wrong amount entered",
        voidedBy: 99,
      },
    );
    expect(withUnknownField.status).toBe(400);
    expect(withUnknownField.body.error.code).toBe("VALIDATION_ERROR");

    // Manager targeting a bill in another branch vs nonexistent bill -> identical 404 NOT_FOUND, no session slide, no audit
    const mgrSessionBefore = db
      .prepare(
        "SELECT last_activity_at, idle_expires_at FROM sessions WHERE user_id = ? ORDER BY id DESC LIMIT 1",
      )
      .get(seed.managerId) as {
      last_activity_at: string;
      idle_expires_at: string;
    };
    const auditCountBefore = (
      db.prepare("SELECT COUNT(*) AS c FROM audit_log").get() as { c: number }
    ).c;

    setNow(new Date("2026-12-03T12:05:00Z"));
    const crossBranchBill = await apiJson<ErrorResponseBody>(
      baseUrl,
      "POST",
      `/api/transactions/${recBillB2.id}/void`,
      mgrCookie,
      { branchId: seed.branch1Id, reason: "Wrong amount entered" },
    );
    const nonexistentBill = await apiJson<ErrorResponseBody>(
      baseUrl,
      "POST",
      `/api/transactions/999999/void`,
      mgrCookie,
      { branchId: seed.branch1Id, reason: "Wrong amount entered" },
    );
    expect(crossBranchBill.status).toBe(404);
    expect(crossBranchBill.body.error.code).toBe("NOT_FOUND");
    expect(crossBranchBill.body.error.details).toBeUndefined();
    expect(nonexistentBill.status).toBe(404);
    expect(nonexistentBill.body).toEqual(crossBranchBill.body);

    const mgrSessionAfterDenial = db
      .prepare(
        "SELECT last_activity_at, idle_expires_at FROM sessions WHERE user_id = ? ORDER BY id DESC LIMIT 1",
      )
      .get(seed.managerId) as {
      last_activity_at: string;
      idle_expires_at: string;
    };
    expect(mgrSessionAfterDenial).toEqual(mgrSessionBefore);
    expect(
      (db.prepare("SELECT COUNT(*) AS c FROM audit_log").get() as { c: number })
        .c,
    ).toBe(auditCountBefore);

    // Manager voids receptionist's bill -> 200, Cache-Control: no-store, exact 3 keys, totals exclude voided bill
    setNow(new Date("2026-12-03T12:06:00Z"));
    const voidRes = await apiJson<VoidTransactionResponse>(
      baseUrl,
      "POST",
      `/api/transactions/${recBillB1.id}/void`,
      mgrCookie,
      {
        branchId: seed.branch1Id,
        reason: "  Wrong\u00A0\u00A0amount – charged 500 instead of 250  ",
      },
    );
    expect(voidRes.status).toBe(200);
    expect(voidRes.headers.get("cache-control")).toBe("no-store");
    expect(Object.keys(voidRes.body)).toEqual(["transaction"]);
    expect(Object.keys(voidRes.body.transaction).sort()).toEqual([
      "id",
      "reference",
      "voidedAt",
    ]);
    expect(voidRes.body.transaction).toEqual({
      id: recBillB1.id,
      reference: recBillB1.reference,
      voidedAt: "2026-12-03T14:06:00+02:00",
    });

    const voidedRow = db
      .prepare(
        `SELECT voided_at, voided_by, void_reason, amount
         FROM transactions WHERE id = ?`,
      )
      .get(recBillB1.id) as {
      voided_at: string;
      voided_by: number;
      void_reason: string;
      amount: number;
    };
    expect(voidedRow.voided_at).toBe("2026-12-03T14:06:00+02:00");
    expect(voidedRow.voided_by).toBe(seed.managerId);
    expect(voidedRow.void_reason).toBe(
      "Wrong amount – charged 500 instead of 250",
    );

    // Bill remains in history, excluded from active revenue totals
    const totals = db
      .prepare(
        `SELECT
           COUNT(*) AS total_count,
           COALESCE(SUM(CASE WHEN voided_at IS NULL THEN amount ELSE 0 END), 0) AS active_total
         FROM transactions
         WHERE branch_id = ?`,
      )
      .get(seed.branch1Id) as { total_count: number; active_total: number };
    expect(totals).toEqual({ total_count: 2, active_total: 250 });

    // Audit entry exact keys & timestamp
    const voidAudits = db
      .prepare("SELECT * FROM audit_log WHERE action = 'transaction.voided'")
      .all() as AuditRow[];
    expect(voidAudits).toHaveLength(1);
    expect(voidAudits[0]).toMatchObject({
      user_id: seed.managerId,
      action: "transaction.voided",
      entity: "transaction",
      entity_id: String(recBillB1.id),
      created_at: "2026-12-03T14:06:00+02:00",
    });
    const parsedDetails = JSON.parse(voidAudits[0]!.details!) as Record<
      string,
      unknown
    >;
    expect(Object.keys(parsedDetails)).toEqual(["branchId"]);
    expect(parsedDetails).toEqual({ branchId: seed.branch1Id });

    // Manager may void a bill they created themselves
    setNow(new Date("2026-12-03T12:07:00Z"));
    const selfVoidRes = await apiJson<VoidTransactionResponse>(
      baseUrl,
      "POST",
      `/api/transactions/${mgrOwnBill.id}/void`,
      mgrCookie,
      {
        branchId: seed.branch1Id,
        reason: "خطأ في طريقة الدفع — سيتم الإصدار مرة أخرى",
      },
    );
    expect(selfVoidRes.status).toBe(200);
    expect(selfVoidRes.body.transaction).toEqual({
      id: mgrOwnBill.id,
      reference: mgrOwnBill.reference,
      voidedAt: "2026-12-03T14:07:00+02:00",
    });
  });

  it("returns 409 ALREADY_VOIDED with no details/audit/session-slide and resolves two simultaneous voids cleanly", async () => {
    const { dbPath, baseUrl, seed, db, setNow } = await setupVoidFixture({
      sessionConfig: { activityUpdateThrottleMs: 0 },
    });

    const recCookie = await loginAs(baseUrl, "rec_b1", "RecPass!123");
    const mgr1Cookie = await loginAs(baseUrl, "mgr_tx", "MgrPass!123");
    const mgr2Cookie = await loginAs(baseUrl, "mgr_tx_2", "MgrPass!123");

    const bill1 = await createBillViaApi(baseUrl, recCookie, {
      branchId: seed.branch1Id,
      doctorId: seed.docB1ActiveId,
    });
    const bill2 = await createBillViaApi(baseUrl, recCookie, {
      branchId: seed.branch1Id,
      doctorId: seed.docB1ActiveId,
    });

    // First void succeeds
    setNow(new Date("2026-12-03T12:05:00Z"));
    const firstVoid = await apiJson<VoidTransactionResponse>(
      baseUrl,
      "POST",
      `/api/transactions/${bill1.id}/void`,
      mgr1Cookie,
      { branchId: seed.branch1Id, reason: "Entered wrong doctor" },
    );
    expect(firstVoid.status).toBe(200);

    const sessionBeforeRepeat = db
      .prepare(
        "SELECT last_activity_at, idle_expires_at FROM sessions WHERE user_id = ? ORDER BY id DESC LIMIT 1",
      )
      .get(seed.manager2Id) as {
      last_activity_at: string;
      idle_expires_at: string;
    };

    // Second void on already-voided bill -> 409 ALREADY_VOIDED, no details, no audit, original fields untouched, no session slide
    setNow(new Date("2026-12-03T12:08:00Z"));
    const repeatVoid = await apiJson<ErrorResponseBody>(
      baseUrl,
      "POST",
      `/api/transactions/${bill1.id}/void`,
      mgr2Cookie,
      { branchId: seed.branch1Id, reason: "Second manager trying again" },
    );
    expect(repeatVoid.status).toBe(409);
    expect(repeatVoid.body.error.code).toBe("ALREADY_VOIDED");
    expect(Object.keys(repeatVoid.body.error).sort()).toEqual([
      "code",
      "message",
    ]);
    expect(repeatVoid.body.error.details).toBeUndefined();
    const repeatSerialized = JSON.stringify(repeatVoid.body);
    expect(repeatSerialized).not.toContain("Entered wrong doctor");
    expect(repeatSerialized).not.toContain("Second manager");
    expect(repeatSerialized).not.toContain(bill1.reference);
    expect(repeatSerialized).not.toContain(firstVoid.body.transaction.voidedAt);

    expect(
      db
        .prepare(
          "SELECT COUNT(*) AS c FROM audit_log WHERE action = 'transaction.voided' AND entity_id = ?",
        )
        .get(String(bill1.id)),
    ).toEqual({ c: 1 });
    expect(
      db
        .prepare("SELECT voided_by, void_reason FROM transactions WHERE id = ?")
        .get(bill1.id),
    ).toEqual({
      voided_by: seed.managerId,
      void_reason: "Entered wrong doctor",
    });
    expect(
      db
        .prepare(
          "SELECT last_activity_at, idle_expires_at FROM sessions WHERE user_id = ? ORDER BY id DESC LIMIT 1",
        )
        .get(seed.manager2Id),
    ).toEqual(sessionBeforeRepeat);

    // Two simultaneous HTTP voids by two managers -> exactly one 200 and one 409 ALREADY_VOIDED
    const [r1, r2] = await Promise.all([
      apiJson<VoidTransactionResponse | ErrorResponseBody>(
        baseUrl,
        "POST",
        `/api/transactions/${bill2.id}/void`,
        mgr1Cookie,
        { branchId: seed.branch1Id, reason: "Manager one simultaneous void" },
      ),
      apiJson<VoidTransactionResponse | ErrorResponseBody>(
        baseUrl,
        "POST",
        `/api/transactions/${bill2.id}/void`,
        mgr2Cookie,
        { branchId: seed.branch1Id, reason: "Manager two simultaneous void" },
      ),
    ]);

    expect([r1.status, r2.status].sort()).toEqual([200, 409]);
    const winner = r1.status === 200 ? r1 : r2;
    const loser = r1.status === 409 ? r1 : r2;
    expect((loser.body as ErrorResponseBody).error.code).toBe("ALREADY_VOIDED");
    expect((loser.body as ErrorResponseBody).error.details).toBeUndefined();

    const bill2Audits = db
      .prepare(
        "SELECT * FROM audit_log WHERE action = 'transaction.voided' AND entity_id = ?",
      )
      .all(String(bill2.id)) as AuditRow[];
    expect(bill2Audits).toHaveLength(1);

    const winnerUserId = winner === r1 ? seed.managerId : seed.manager2Id;
    expect(bill2Audits[0]!.user_id).toBe(winnerUserId);

    // Cross-connection SQLite worker race on bill3
    const bill3 = await createBillViaApi(baseUrl, recCookie, {
      branchId: seed.branch1Id,
      doctorId: seed.docB1ActiveId,
    });
    const currentDir = path.dirname(fileURLToPath(import.meta.url));
    const connectionUrl = pathToFileURL(
      path.join(currentDir, "../db/connection.ts"),
    ).href;
    const voidWorkerScript = `
      import { parentPort, workerData } from "node:worker_threads";
      const { openDatabase } = await import(workerData.connectionUrl);
      const db = openDatabase(workerData.dbPath);
      try {
        try {
          db.prepare(
            "UPDATE transactions SET voided_at = ?, voided_by = ?, void_reason = ? WHERE id = ?"
          ).run(workerData.voidedAt, workerData.voidedBy, "Worker void reason", workerData.txId);
          parentPort.postMessage({ ok: true });
        } catch (err) {
          parentPort.postMessage({ ok: false, message: err instanceof Error ? err.message : String(err) });
        }
      } finally {
        db.close();
      }
    `;

    let activeWorker: Worker | undefined;
    const workerPromise = new Promise<{ ok: boolean; message?: string }>(
      (resolve, reject) => {
        const worker = new Worker(voidWorkerScript, {
          eval: true,
          execArgv: ["--import", "tsx"],
          workerData: {
            dbPath,
            connectionUrl,
            txId: bill3.id,
            voidedAt: "2026-12-03T14:08:00+02:00",
            voidedBy: seed.manager2Id,
          },
        });
        activeWorker = worker;
        activeWorkers.add(worker);
        let payload: { ok: boolean; message?: string } | undefined;
        let settled = false;
        worker.on("message", (msg: { ok: boolean; message?: string }) => {
          payload = msg;
        });
        worker.on("error", (err) => {
          if (!settled) {
            settled = true;
            reject(err);
          }
        });
        worker.on("exit", (code) => {
          activeWorkers.delete(worker);
          if (settled) {
            return;
          }
          settled = true;
          if (code !== 0) {
            reject(new Error(`Worker exited with code ${code}`));
            return;
          }
          if (payload === undefined) {
            reject(new Error("Worker exited without sending outcome"));
            return;
          }
          resolve(payload);
        });
      },
    );

    const httpVoidPromise = apiJson<VoidTransactionResponse | ErrorResponseBody>(
      baseUrl,
      "POST",
      `/api/transactions/${bill3.id}/void`,
      mgr1Cookie,
      { branchId: seed.branch1Id, reason: "HTTP manager void race" },
    );

    let workerOutcome: { ok: boolean; message?: string };
    let httpOutcome: Awaited<typeof httpVoidPromise>;
    try {
      [workerOutcome, httpOutcome] = await Promise.all([
        workerPromise,
        httpVoidPromise,
      ]);
    } finally {
      if (activeWorker && activeWorkers.has(activeWorker)) {
        activeWorkers.delete(activeWorker);
        await activeWorker.terminate();
      }
    }
    if (httpOutcome.status === 200) {
      expect(workerOutcome.ok).toBe(false);
      expect(workerOutcome.message).toMatch(/Voided transactions cannot be modified/i);
    } else {
      expect(httpOutcome.status).toBe(409);
      expect((httpOutcome.body as ErrorResponseBody).error.code).toBe(
        "ALREADY_VOIDED",
      );
      expect(workerOutcome.ok).toBe(true);
    }
  }, 30_000);

  it("enforces all reason rules over HTTP, keeps reason & patient data out of logs/audit/errors, and keeps reservation unchanged then cancellable", async () => {
    const requestLogs: string[] = [];
    const errorLogs: string[] = [];
    const warnLogs: string[] = [];

    const { baseUrl, seed, db, setNow } = await setupVoidFixture({
      enableRequestLogging: true,
      logRequest: (line) => requestLogs.push(line),
      logError: (line) => errorLogs.push(line),
      logWarn: (line) => warnLogs.push(line),
    });

    const recCookie = await loginAs(baseUrl, "rec_b1", "RecPass!123");
    const mgrCookie = await loginAs(baseUrl, "mgr_tx", "MgrPass!123");

    const distinctivePatient = {
      name: "Patient Nadia El-Sayed",
      phone: "01199887766",
      room: "Clinic 777",
    };

    const resRow = runImmediateTransaction(db, () => {
      const gen = generateReservationReference(db, {
        branchId: seed.branch1Id,
        now: () => new Date("2026-12-03T10:00:00Z"),
      });
      return insertReservation(db, gen, {
        branchId: seed.branch1Id,
        doctorId: seed.docB1ActiveId,
        patientName: distinctivePatient.name,
        phone: distinctivePatient.phone,
        date: "2026-12-15",
        time: "11:30",
        room: distinctivePatient.room,
        createdBy: seed.recB1Id,
      });
    });

    const resBefore = db
      .prepare("SELECT status, updated_at FROM reservations WHERE id = ?")
      .get(resRow.id) as { status: string; updated_at: string };

    const bill = await createBillViaApi(baseUrl, recCookie, {
      branchId: seed.branch1Id,
      doctorId: seed.docB1ActiveId,
      reservationId: resRow.id,
    });

    // Cannot cancel while bill is active
    const cancelBlocked = await apiJson<ErrorResponseBody>(
      baseUrl,
      "PATCH",
      `/api/reservations/${resRow.id}`,
      recCookie,
      { branchId: seed.branch1Id, status: "cancelled" },
    );
    expect(cancelBlocked.status).toBe(409);
    expect(cancelBlocked.body.error.code).toBe("RESERVATION_HAS_PAYMENT");

    // Reject invalid reasons over HTTP and confirm error path = "reason" and no reason text echoed
    const rejectedReasons = [
      "zzx", // too short (3)
      "abcd", // boundary 4
      "a".repeat(201), // boundary 201
      "12345",
      "١٢٣٤٥",
      "۱۲۳۴۵",
      "-----",
      "😀😁😂😃😄",
      "Wrong\tamount",
      "Wrong\namount",
      "Wrong\u2028amount",
      "Wrong\u202Eamount",
      "Wrong\u200Bamount",
      "Wrong amount\uD800",
      "Call 01012345",
      "اتصال ٠١٠١٢٣٤٥",
      "اتصال ۰۱۲۳۴۵۶۷",
    ];

    const capturedErrorBodies: ErrorResponseBody[] = [];
    for (const badReason of rejectedReasons) {
      const res = await apiJson<ErrorResponseBody>(
        baseUrl,
        "POST",
        `/api/transactions/${bill.id}/void`,
        mgrCookie,
        { branchId: seed.branch1Id, reason: badReason },
      );
      expect(res.status, `reason=${JSON.stringify(badReason)}`).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_ERROR");
      const fieldErrors = (
        res.body.error.details as { fieldErrors?: Record<string, string[]> }
      )?.fieldErrors;
      expect(fieldErrors?.reason).toBeDefined();
      capturedErrorBodies.push(res.body);
      expect(JSON.stringify(res.body)).not.toContain(badReason);
    }

    // Valid normalized reason stored cleanly
    const validRawReason =
      "  Wrong\u00A0\u00A0amount – charged 500 instead of 250  ";
    const expectedStoredReason = "Wrong amount – charged 500 instead of 250";
    setNow(new Date("2026-12-03T12:05:00Z"));
    const voidSuccess = await apiJson<VoidTransactionResponse>(
      baseUrl,
      "POST",
      `/api/transactions/${bill.id}/void`,
      mgrCookie,
      { branchId: seed.branch1Id, reason: validRawReason },
    );
    expect(voidSuccess.status).toBe(200);

    const storedReason = (
      db
        .prepare("SELECT void_reason FROM transactions WHERE id = ?")
        .get(bill.id) as { void_reason: string }
    ).void_reason;
    expect(storedReason).toBe(expectedStoredReason);

    // Reservation status & updated_at unchanged, zero reservation status audit rows
    const resAfterVoid = db
      .prepare("SELECT status, updated_at FROM reservations WHERE id = ?")
      .get(resRow.id) as { status: string; updated_at: string };
    expect(resAfterVoid).toEqual(resBefore);
    expect(
      db
        .prepare(
          "SELECT COUNT(*) AS c FROM audit_log WHERE entity = 'reservation'",
        )
        .get(),
    ).toEqual({ c: 0 });

    // Reservation can now be cancelled
    const cancelAfterVoid = await apiJson<{ reservation: { status: string } }>(
      baseUrl,
      "PATCH",
      `/api/reservations/${resRow.id}`,
      recCookie,
      { branchId: seed.branch1Id, status: "cancelled" },
    );
    expect(cancelAfterVoid.status).toBe(200);
    expect(cancelAfterVoid.body.reservation.status).toBe("cancelled");

    // Also verify 5-char, 200-char, 7-digit, and Arabic reasons succeed over HTTP
    const billExtra = await createBillViaApi(baseUrl, recCookie, {
      branchId: seed.branch1Id,
      doctorId: seed.docB1ActiveId,
    });
    const fiveCharRes = await apiJson<VoidTransactionResponse>(
      baseUrl,
      "POST",
      `/api/transactions/${billExtra.id}/void`,
      mgrCookie,
      { branchId: seed.branch1Id, reason: "abcde" },
    );
    expect(fiveCharRes.status).toBe(200);

    const billMax = await createBillViaApi(baseUrl, recCookie, {
      branchId: seed.branch1Id,
      doctorId: seed.docB1ActiveId,
    });
    const maxReason = `${"a".repeat(192)} 1234567`; // 200 code points, 7 digits
    const maxRes = await apiJson<VoidTransactionResponse>(
      baseUrl,
      "POST",
      `/api/transactions/${billMax.id}/void`,
      mgrCookie,
      { branchId: seed.branch1Id, reason: maxReason },
    );
    expect(maxRes.status).toBe(200);

    // Verify no reason text and no patient data appear anywhere in logs, audit_log, or responses
    const allAuditsText = JSON.stringify(
      db.prepare("SELECT * FROM audit_log").all(),
    );
    const allLogsText = [...requestLogs, ...errorLogs, ...warnLogs].join("\n");
    const allErrorsText = JSON.stringify(capturedErrorBodies);
    const allSuccessText = JSON.stringify([
      voidSuccess.body,
      fiveCharRes.body,
      maxRes.body,
    ]);

    for (const secret of [
      validRawReason,
      expectedStoredReason,
      "abcde",
      maxReason,
      ...rejectedReasons,
      distinctivePatient.name,
      distinctivePatient.phone,
      distinctivePatient.room,
    ]) {
      expect(allAuditsText).not.toContain(secret);
      expect(allLogsText).not.toContain(secret);
      expect(allErrorsText).not.toContain(secret);
      expect(allSuccessText).not.toContain(secret);
    }
  });

  it("enforces fixed-clock instant rules (same second, 1s/far earlier 409 VOID_CLOCK_CONFLICT, different UTC offset, Cairo DST fall-back) and logs warning safely", async () => {
    const warnLogs: string[] = [];
    const { baseUrl, seed, db, setNow } = await setupVoidFixture({
      logWarn: (line) => warnLogs.push(line),
      sessionConfig: { activityUpdateThrottleMs: 0 },
    });

    const recCookie = await loginAs(baseUrl, "rec_b1", "RecPass!123");
    const mgrCookie = await loginAs(baseUrl, "mgr_tx", "MgrPass!123");

    // 1. Void in the exact same second as creation -> allowed (200)
    setNow(new Date("2026-12-03T12:00:00Z"));
    const sameSecBill = await createBillViaApi(baseUrl, recCookie, {
      branchId: seed.branch1Id,
      doctorId: seed.docB1ActiveId,
    });
    const sameSecVoid = await apiJson<VoidTransactionResponse>(
      baseUrl,
      "POST",
      `/api/transactions/${sameSecBill.id}/void`,
      mgrCookie,
      { branchId: seed.branch1Id, reason: "Voided same second" },
    );
    expect(sameSecVoid.status).toBe(200);
    expect(sameSecVoid.body.transaction.voidedAt).toBe(
      "2026-12-03T14:00:00+02:00",
    );
    expect(warnLogs).toHaveLength(0);

    // 2. Void just after creation (+1s) -> allowed (200)
    const afterBill = await createBillViaApi(baseUrl, recCookie, {
      branchId: seed.branch1Id,
      doctorId: seed.docB1ActiveId,
    });
    setNow(new Date("2026-12-03T12:00:01Z"));
    const afterVoid = await apiJson<VoidTransactionResponse>(
      baseUrl,
      "POST",
      `/api/transactions/${afterBill.id}/void`,
      mgrCookie,
      { branchId: seed.branch1Id, reason: "Voided one second later" },
    );
    expect(afterVoid.status).toBe(200);
    expect(afterVoid.body.transaction.voidedAt).toBe(
      "2026-12-03T14:00:01+02:00",
    );

    // 3. Clock 1 second earlier than created_at -> 409 VOID_CLOCK_CONFLICT
    setNow(new Date("2026-12-03T12:10:00Z"));
    const skewBill = await createBillViaApi(baseUrl, recCookie, {
      branchId: seed.branch1Id,
      doctorId: seed.docB1ActiveId,
    });

    const mgrSessionBeforeSkew = db
      .prepare(
        "SELECT last_activity_at, idle_expires_at FROM sessions WHERE user_id = ? ORDER BY id DESC LIMIT 1",
      )
      .get(seed.managerId) as {
      last_activity_at: string;
      idle_expires_at: string;
    };
    const auditsBeforeSkew = (
      db.prepare("SELECT COUNT(*) AS c FROM audit_log").get() as { c: number }
    ).c;

    setNow(new Date("2026-12-03T12:09:59Z"));
    const skew1s = await apiJson<ErrorResponseBody>(
      baseUrl,
      "POST",
      `/api/transactions/${skewBill.id}/void`,
      mgrCookie,
      { branchId: seed.branch1Id, reason: "Clock skewed one second back" },
    );
    expect(skew1s.status).toBe(409);
    expect(skew1s.body.error.code).toBe("VOID_CLOCK_CONFLICT");
    expect(skew1s.body.error.details).toBeUndefined();
    expect(skew1s.body.error.message).toMatch(/try again in a moment/i);
    expect(skew1s.body.error.message.toLowerCase()).not.toContain("clock");
    expect(JSON.stringify(skew1s.body)).not.toContain(skewBill.reference);
    expect(JSON.stringify(skew1s.body)).not.toContain("2026-12-03");
    expect(JSON.stringify(skew1s.body)).not.toContain("Clock skewed");

    expect(warnLogs).toHaveLength(1);
    expect(warnLogs[0]).toBe("WARN code=VOID_CLOCK_CONFLICT gapSeconds=1");

    // Nothing changed: bill unvoided, zero audit rows, session unchanged
    expect(
      db
        .prepare(
          "SELECT voided_at, voided_by, void_reason FROM transactions WHERE id = ?",
        )
        .get(skewBill.id),
    ).toEqual({ voided_at: null, voided_by: null, void_reason: null });
    expect(
      (db.prepare("SELECT COUNT(*) AS c FROM audit_log").get() as { c: number })
        .c,
    ).toBe(auditsBeforeSkew);
    expect(
      db
        .prepare(
          "SELECT last_activity_at, idle_expires_at FROM sessions WHERE user_id = ? ORDER BY id DESC LIMIT 1",
        )
        .get(seed.managerId),
    ).toEqual(mgrSessionBeforeSkew);

    // 4. Clock far earlier (3600s) -> 409 VOID_CLOCK_CONFLICT, gapSeconds=3600
    setNow(new Date("2026-12-03T11:10:00Z"));
    const skew1h = await apiJson<ErrorResponseBody>(
      baseUrl,
      "POST",
      `/api/transactions/${skewBill.id}/void`,
      mgrCookie,
      { branchId: seed.branch1Id, reason: "Clock skewed one hour back" },
    );
    expect(skew1h.status).toBe(409);
    expect(skew1h.body.error.code).toBe("VOID_CLOCK_CONFLICT");
    expect(warnLogs).toHaveLength(2);
    expect(warnLogs[1]).toBe("WARN code=VOID_CLOCK_CONFLICT gapSeconds=3600");
    expect(
      (db.prepare("SELECT COUNT(*) AS c FROM audit_log").get() as { c: number })
        .c,
    ).toBe(auditsBeforeSkew);

    // 5. Same instant written with a different UTC offset (+03:00 vs +02:00) -> allowed (200)
    setNow(new Date("2026-12-03T12:00:00Z"));
    const diffOffsetTxId = Number(
      db
        .prepare(
          `INSERT INTO transactions (
             reference, idempotency_key, branch_id, reservation_id, doctor_id, business_date,
             amount, patient_source, clinic_rate_bp, platform_rate_bp, doctor_rate_bp,
             clinic_amount, platform_amount, doctor_amount, payment_method, created_by, created_at
           ) VALUES (?, ?, ?, NULL, ?, '2026-12-03', 300, 'clinic', 3000, 0, 7000, 90, 0, 210, 'cash', ?, '2026-12-03T15:00:00+03:00')`,
        )
        .run(
          "BR1-INV-2026-9901",
          crypto.randomUUID(),
          seed.branch1Id,
          seed.docB1ActiveId,
          seed.recB1Id,
        ).lastInsertRowid,
    );
    const diffOffsetVoid = await apiJson<VoidTransactionResponse>(
      baseUrl,
      "POST",
      `/api/transactions/${diffOffsetTxId}/void`,
      mgrCookie,
      { branchId: seed.branch1Id, reason: "Same instant different offset" },
    );
    expect(diffOffsetVoid.status).toBe(200);
    expect(diffOffsetVoid.body.transaction.voidedAt).toBe(
      "2026-12-03T14:00:00+02:00",
    );

    // 6. Cairo DST fall-back hour (2026-10-29T23:59:50+03:00 -> 2026-10-29T23:00:10+02:00) -> allowed (200)
    // Lexicographical string "23:00:10" < "23:59:50", but instant 21:00:10Z > 20:59:50Z
    setNow(new Date("2026-10-29T20:59:50Z"));
    const dstRecCookie = await loginAs(baseUrl, "rec_b1", "RecPass!123");
    const dstMgrCookie = await loginAs(baseUrl, "mgr_tx", "MgrPass!123");
    const dstBill = await createBillViaApi(baseUrl, dstRecCookie, {
      branchId: seed.branch1Id,
      doctorId: seed.docB1ActiveId,
    });
    expect(dstBill.createdAt).toBe("2026-10-29T23:59:50+03:00");

    setNow(new Date("2026-10-29T21:00:10Z"));
    const dstVoid = await apiJson<VoidTransactionResponse>(
      baseUrl,
      "POST",
      `/api/transactions/${dstBill.id}/void`,
      dstMgrCookie,
      { branchId: seed.branch1Id, reason: "DST fall back hour void" },
    );
    expect(dstVoid.status).toBe(200);
    expect(dstVoid.body.transaction.voidedAt).toBe("2026-10-29T23:00:10+02:00");
  });

  it("maps SQLite trigger errors to 409 VOID_CLOCK_CONFLICT and 409 ALREADY_VOIDED when application checks are bypassed", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "avicenna-tx-void-trig-"));
    tempDirs.push(dir);
    const dbPath = path.join(dir, "void-trigger.sqlite");
    const db = openDatabase(dbPath);
    openDbs.push(db);
    runMigrations(db, resolveDefaultMigrationsDir());

    const createdNow = new Date("2026-12-03T12:10:00Z");
    const seed = seedTestData(db, createdNow);
    const txResult = runImmediateTransaction(db, () => {
      const gen = generateTransactionReference(db, {
        branchId: seed.branch1Id,
        now: () => createdNow,
      });
      return insertTransaction(db, gen, {
        branchId: seed.branch1Id,
        idempotencyKey: crypto.randomUUID(),
        doctorId: seed.docB1ActiveId,
        amount: 300,
        patientSource: "clinic",
        clinicRateBp: 3000,
        platformRateBp: 0,
        paymentMethod: "cash",
        createdBy: seed.recB1Id,
      });
    });

    // Bypass mode: override only the fresh tx read inside runImmediateTransaction so SQLite triggers fire
    let spoofCreatedAtAsEarly = false;
    let spoofVoidedAtAsNull = false;

    const proxiedDb = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === "prepare") {
          return (sql: string) => {
            const stmt = target.prepare(sql);
            if (
              sql.includes("FROM transactions") &&
              sql.includes("created_at, voided_at") &&
              sql.includes("WHERE id = ? AND branch_id = ?")
            ) {
              return new Proxy(stmt, {
                get(sTarget, sProp, sReceiver) {
                  if (sProp === "get") {
                    return (...args: unknown[]) => {
                      const row = sTarget.get(...args) as
                        | {
                            id: number;
                            reference: string;
                            branch_id: number;
                            created_at: string;
                            voided_at: string | null;
                          }
                        | undefined;
                      if (!row) {
                        return row;
                      }
                      if (spoofCreatedAtAsEarly) {
                        spoofCreatedAtAsEarly = false;
                        return {
                          ...row,
                          created_at: "2026-12-03T10:00:00+02:00",
                        };
                      }
                      if (spoofVoidedAtAsNull) {
                        spoofVoidedAtAsNull = false;
                        return {
                          ...row,
                          voided_at: null,
                        };
                      }
                      return row;
                    };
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

    let routerNow = new Date("2026-12-03T12:09:55Z");
    const warnLogs: string[] = [];
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.auth = {
        user: {
          id: seed.managerId,
          username: "mgr_tx",
          fullName: "Manager Tx",
          role: "manager",
          defaultBranchId: null,
          mustChangePassword: false,
        },
        session: {
          id: 1,
          userId: seed.managerId,
          createdAt: formatCairoIsoTimestamp(createdNow),
          lastActivityAt: formatCairoIsoTimestamp(createdNow),
          idleExpiresAt: formatCairoIsoTimestamp(
            new Date(createdNow.getTime() + 600_000),
          ),
          absoluteExpiresAt: formatCairoIsoTimestamp(
            new Date(createdNow.getTime() + 600_000),
          ),
        },
        allowedBranches: [
          { id: seed.branch1Id, code: "BR1", name: "Downtown" },
        ],
        allowedBranchIds: new Set([seed.branch1Id]),
      };
      next();
    });
    app.use(
      "/api/transactions",
      createTransactionsRouter({
        db: proxiedDb,
        now: () => routerNow,
        logWarn: (line) => warnLogs.push(line),
      }),
    );
    app.use(createErrorHandler());
    const server = await startTestServer(app);
    runningServers.push(server);

    // 1. Trigger backstop for earlier voided_at -> 409 VOID_CLOCK_CONFLICT (never 500, no raw SQLite message, no audit)
    spoofCreatedAtAsEarly = true;
    const clockTriggerRes = await apiJson<ErrorResponseBody>(
      server.baseUrl,
      "POST",
      `/api/transactions/${txResult.id}/void`,
      null,
      { branchId: seed.branch1Id, reason: "Bypass check clock backstop" },
    );
    expect(clockTriggerRes.status).toBe(409);
    expect(clockTriggerRes.body.error.code).toBe("VOID_CLOCK_CONFLICT");
    expect(clockTriggerRes.body.error.details).toBeUndefined();
    expect(clockTriggerRes.body.error.message).not.toContain("voided_at");
    expect(warnLogs).toEqual(["WARN code=VOID_CLOCK_CONFLICT gapSeconds=5"]);
    expect(
      db
        .prepare("SELECT COUNT(*) AS c FROM audit_log WHERE action = 'transaction.voided'")
        .get(),
    ).toEqual({ c: 0 });

    // Real void succeeds
    routerNow = new Date("2026-12-03T12:10:05Z");
    const realVoid = await apiJson<VoidTransactionResponse>(
      server.baseUrl,
      "POST",
      `/api/transactions/${txResult.id}/void`,
      null,
      { branchId: seed.branch1Id, reason: "Valid void before re-void test" },
    );
    expect(realVoid.status).toBe(200);

    // 2. Trigger backstop for already-voided -> 409 ALREADY_VOIDED (never 500, no details, no new audit)
    spoofVoidedAtAsNull = true;
    const alreadyTriggerRes = await apiJson<ErrorResponseBody>(
      server.baseUrl,
      "POST",
      `/api/transactions/${txResult.id}/void`,
      null,
      { branchId: seed.branch1Id, reason: "Bypass check re-void backstop" },
    );
    expect(alreadyTriggerRes.status).toBe(409);
    expect(alreadyTriggerRes.body.error.code).toBe("ALREADY_VOIDED");
    expect(alreadyTriggerRes.body.error.details).toBeUndefined();
    expect(
      db
        .prepare("SELECT COUNT(*) AS c FROM audit_log WHERE action = 'transaction.voided'")
        .get(),
    ).toEqual({ c: 1 });
  });
});

describe("GET /api/transactions bills list and summary API", () => {
  const tempDirs: string[] = [];
  const openDbs: Database.Database[] = [];
  const runningServers: RunningServer[] = [];
  const appsToDispose: Express[] = [];

  afterEach(async () => {
    await Promise.allSettled(
      runningServers.splice(0).map((server) => server.close()),
    );
    for (const app of appsToDispose.splice(0)) {
      try {
        disposeApp(app);
      } catch {
        // Best-effort cleanup.
      }
    }
    for (const db of openDbs.splice(0)) {
      if (db.open) {
        try {
          db.close();
        } catch {
          // Best-effort cleanup.
        }
      }
    }
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  async function setupListFixture(options?: {
    now?: () => Date;
    receptionistHistoryDays?: number;
    enableRequestLogging?: boolean;
    logRequest?: (line: string) => void;
  }) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "avicenna-tx-list-"));
    tempDirs.push(dir);
    const dbPath = path.join(dir, "tx-list.sqlite");
    const db = openDatabase(dbPath);
    openDbs.push(db);
    runMigrations(db, resolveDefaultMigrationsDir(), {
      now: () => new Date("2026-11-01T10:00:00Z"),
    });

    const seed = seedTestData(db, new Date("2026-11-01T10:00:00Z"));
    const app = createApp(db, {
      nodeEnv: "test",
      allowedOrigins: [ALLOWED_ORIGIN],
      passwordService: createFastPasswordService(),
      now: options?.now ?? (() => new Date("2026-12-03T10:00:00Z")),
      receptionistHistoryDays: options?.receptionistHistoryDays,
      sessionPruneIntervalMs: 0,
      enableRequestLogging: options?.enableRequestLogging,
      logRequest: options?.logRequest,
    });
    appsToDispose.push(app);
    const server = await startTestServer(app);
    runningServers.push(server);

    return { db, seed, app, server };
  }

  function insertBillInDb(
    db: Database.Database,
    params: {
      branchId: number;
      doctorId: number;
      reservationId?: number | null;
      amount: number;
      patientSource?: "doctor_referral" | "clinic" | "vezeeta";
      clinicRateBp: number;
      platformRateBp?: number;
      paymentMethod: PaymentMethod;
      createdBy: number;
      nowDate: Date;
      voidInfo?: {
        voidedBy: number;
        voidedAtDate: Date;
        reason: string;
      };
    },
  ): { id: number; reference: string; idempotencyKey: string } {
    const idempotencyKey = crypto.randomUUID().toLowerCase();
    const inserted = runImmediateTransaction(db, () => {
      const gen = generateTransactionReference(db, {
        branchId: params.branchId,
        now: () => params.nowDate,
      });
      return insertTransaction(db, gen, {
        branchId: params.branchId,
        idempotencyKey,
        doctorId: params.doctorId,
        reservationId: params.reservationId ?? null,
        amount: params.amount,
        patientSource: params.patientSource ?? "clinic",
        clinicRateBp: params.clinicRateBp,
        platformRateBp: params.platformRateBp ?? 0,
        paymentMethod: params.paymentMethod,
        createdBy: params.createdBy,
      });
    });

    if (params.voidInfo) {
      const voidInfo = params.voidInfo;
      runImmediateTransaction(db, () => {
        voidTransaction(db, {
          id: inserted.id,
          branchId: params.branchId,
          voidedAt: formatCairoIsoTimestamp(voidInfo.voidedAtDate),
          voidedBy: voidInfo.voidedBy,
          voidReason: voidInfo.reason,
        });
      });
    }

    return {
      id: inserted.id,
      reference: inserted.reference,
      idempotencyKey,
    };
  }

  function assertSummaryIdentities(summary: TransactionsSummaryDto): void {
    expect(Object.keys(summary.byPaymentMethod)).toEqual([...PAYMENT_METHODS]);

    // Overall share sum
    expect(
      summary.clinicAmount + summary.platformAmount + summary.doctorAmount,
    ).toBe(summary.totalAmount);

    let sumMethodCount = 0;
    let sumMethodTotal = 0;
    let sumMethodClinic = 0;
    let sumMethodPlatform = 0;
    let sumMethodDoctor = 0;

    for (const method of PAYMENT_METHODS) {
      const bucket = summary.byPaymentMethod[method];
      expect(
        bucket.clinicAmount + bucket.platformAmount + bucket.doctorAmount,
      ).toBe(bucket.totalAmount);
      sumMethodCount += bucket.billCount;
      sumMethodTotal += bucket.totalAmount;
      sumMethodClinic += bucket.clinicAmount;
      sumMethodPlatform += bucket.platformAmount;
      sumMethodDoctor += bucket.doctorAmount;
    }

    expect(sumMethodCount).toBe(summary.billCount);
    expect(sumMethodTotal).toBe(summary.totalAmount);
    expect(sumMethodClinic).toBe(summary.clinicAmount);
    expect(sumMethodPlatform).toBe(summary.platformAmount);
    expect(sumMethodDoctor).toBe(summary.doctorAmount);

    let sumDoctorsCount = 0;
    let sumDoctorsTotal = 0;
    let sumDoctorsAmount = 0;
    const doctorMethodSums: Record<PaymentMethod, number> = {
      cash: 0,
      card: 0,
      insurance: 0,
      bank_transfer: 0,
    };

    for (const doc of summary.byDoctor) {
      expect(Object.keys(doc.doctorAmountByMethod)).toEqual([...PAYMENT_METHODS]);
      const docMethodTotal =
        doc.doctorAmountByMethod.cash +
        doc.doctorAmountByMethod.card +
        doc.doctorAmountByMethod.insurance +
        doc.doctorAmountByMethod.bank_transfer;
      expect(docMethodTotal).toBe(doc.doctorAmount);

      sumDoctorsCount += doc.billCount;
      sumDoctorsTotal += doc.totalAmount;
      sumDoctorsAmount += doc.doctorAmount;
      for (const method of PAYMENT_METHODS) {
        doctorMethodSums[method] += doc.doctorAmountByMethod[method];
      }
    }

    expect(sumDoctorsCount).toBe(summary.billCount);
    expect(sumDoctorsTotal).toBe(summary.totalAmount);
    expect(sumDoctorsAmount).toBe(summary.doctorAmount);

    for (const method of PAYMENT_METHODS) {
      expect(doctorMethodSums[method]).toBe(
        summary.byPaymentMethod[method].doctorAmount,
      );
    }
  }

  const RECEPTIONIST_BILL_KEYS = [
    "amount",
    "branchId",
    "businessDate",
    "clinicAmount",
    "clinicRateBp",
    "createdAt",
    "doctorAmount",
    "doctorId",
    "doctorRateBp",
    "id",
    "patientSource",
    "paymentMethod",
    "platformAmount",
    "platformRateBp",
    "reference",
    "reservationId",
    "reservationReference",
    "voided",
    "voidedAt",
  ];

  const MANAGER_BILL_KEYS = [...RECEPTIONIST_BILL_KEYS, "voidReason"].sort();

  it("enforces auth, password-change gate, branch access, no-store header, route-audit coverage, and silent denials", async () => {
    const requestLogs: string[] = [];
    const { db, seed, app, server } = await setupListFixture({
      enableRequestLogging: true,
      logRequest: (line) => requestLogs.push(line),
    });

    expect(findUnprotectedBranchRoutes(app)).toEqual([]);

    const unauthRes = await apiJson<ErrorResponseBody>(
      server.baseUrl,
      "GET",
      `/api/transactions?branchId=${seed.branch1Id}`,
      null,
    );
    expect(unauthRes.status).toBe(401);
    expect(unauthRes.body.error.code).toBe("UNAUTHENTICATED");
    expect(unauthRes.headers.get("cache-control")).toBe("no-store");

    const mustChangeCookie = await loginAs(
      server.baseUrl,
      "rec_must_change",
      "RecPass!123",
    );
    const mustChangeRes = await apiJson<ErrorResponseBody>(
      server.baseUrl,
      "GET",
      `/api/transactions?branchId=${seed.branch1Id}`,
      mustChangeCookie,
    );
    expect(mustChangeRes.status).toBe(403);
    expect(mustChangeRes.body.error.code).toBe("PASSWORD_CHANGE_REQUIRED");

    const recCookie = await loginAs(server.baseUrl, "rec_b1", "RecPass!123");
    const mgrCookie = await loginAs(server.baseUrl, "mgr_tx", "MgrPass!123");

    const beforeAuditCount = (
      db.prepare("SELECT COUNT(*) AS c FROM audit_log").get() as { c: number }
    ).c;
    const beforeSession = db
      .prepare("SELECT last_activity_at, idle_expires_at FROM sessions WHERE user_id = ?")
      .get(seed.recB1Id) as { last_activity_at: string; idle_expires_at: string };

    // Receptionist accessing unauthorized branch 2 or nonexistent branch 9999 -> 403 FORBIDDEN,
    // even when requesting an out-of-window date, date range, or includeVoided=true (branch access checked first)
    for (const forbiddenBranch of [seed.branch2Id, 9999]) {
      for (const extraParams of [
        "",
        "&date=2026-11-25",
        "&fromDate=2026-12-01&toDate=2026-12-03",
        "&includeVoided=true",
      ]) {
        const res = await apiJson<ErrorResponseBody>(
          server.baseUrl,
          "GET",
          `/api/transactions?branchId=${forbiddenBranch}${extraParams}`,
          recCookie,
        );
        expect(res.status).toBe(403);
        expect(res.body).toEqual({
          error: {
            code: "FORBIDDEN",
            message: "Access denied",
          },
        });
        expect("details" in res.body.error).toBe(false);
      }
    }

    // Receptionist requesting an older date outside the default 7-day window -> 403 DATE_OUT_OF_WINDOW
    const olderDateRes = await apiJson<ErrorResponseBody>(
      server.baseUrl,
      "GET",
      `/api/transactions?branchId=${seed.branch1Id}&date=2026-11-25`,
      recCookie,
    );
    expect(olderDateRes.status).toBe(403);
    expect(olderDateRes.body).toEqual({
      error: {
        code: "DATE_OUT_OF_WINDOW",
        message: "Date is outside the allowed history window",
      },
    });
    expect("details" in olderDateRes.body.error).toBe(false);

    // Receptionist requesting a date range or includeVoided=true -> 403 MANAGER_ONLY_OPTION
    const rangeTodayRes = await apiJson<ErrorResponseBody>(
      server.baseUrl,
      "GET",
      `/api/transactions?branchId=${seed.branch1Id}&fromDate=2026-12-03&toDate=2026-12-03`,
      recCookie,
    );
    expect(rangeTodayRes.status).toBe(403);
    expect(rangeTodayRes.body).toEqual({
      error: {
        code: "MANAGER_ONLY_OPTION",
        message: "This option is available to managers only",
      },
    });
    expect("details" in rangeTodayRes.body.error).toBe(false);

    const includeVoidedRes = await apiJson<ErrorResponseBody>(
      server.baseUrl,
      "GET",
      `/api/transactions?branchId=${seed.branch1Id}&includeVoided=true`,
      recCookie,
    );
    expect(includeVoidedRes.status).toBe(403);
    expect(includeVoidedRes.body).toEqual({
      error: {
        code: "MANAGER_ONLY_OPTION",
        message: "This option is available to managers only",
      },
    });
    expect("details" in includeVoidedRes.body.error).toBe(false);

    // Denials wrote 0 audit rows and did not slide session idle expiry
    expect(db.prepare("SELECT COUNT(*) AS c FROM audit_log").get()).toEqual({
      c: beforeAuditCount,
    });
    const afterSession = db
      .prepare("SELECT last_activity_at, idle_expires_at FROM sessions WHERE user_id = ?")
      .get(seed.recB1Id) as { last_activity_at: string; idle_expires_at: string };
    expect(afterSession).toEqual(beforeSession);
    expect(requestLogs.some((l) => l.includes("code=FORBIDDEN"))).toBe(true);
    expect(requestLogs.some((l) => l.includes("code=DATE_OUT_OF_WINDOW"))).toBe(true);
    expect(requestLogs.some((l) => l.includes("code=MANAGER_ONLY_OPTION"))).toBe(true);

    // Manager on nonexistent branch -> 404
    const missingBranchRes = await apiJson<ErrorResponseBody>(
      server.baseUrl,
      "GET",
      "/api/transactions?branchId=9999",
      mgrCookie,
    );
    expect(missingBranchRes.status).toBe(404);
    expect(missingBranchRes.body.error.code).toBe("NOT_FOUND");
  });

  it("rejects bad, unknown, and duplicate query parameters and enforces the 31-day inclusive range limit", async () => {
    const { seed, server } = await setupListFixture();
    const mgrCookie = await loginAs(server.baseUrl, "mgr_tx", "MgrPass!123");

    const badQueryStrings = [
      "", // missing branchId
      "branchId=0",
      "branchId=-1",
      "branchId=01",
      "branchId=1&branchId=2", // duplicate
      `branchId=${seed.branch1Id}&date=2026-12-01&date=2026-12-02`, // duplicate date
      `branchId=${seed.branch1Id}&fromDate=2026-12-01&fromDate=2026-12-02&toDate=2026-12-03`, // duplicate fromDate
      `branchId=${seed.branch1Id}&fromDate=2026-12-01&toDate=2026-12-02&toDate=2026-12-03`, // duplicate toDate
      `branchId=${seed.branch1Id}&doctorId=1&doctorId=2`,
      `branchId=${seed.branch1Id}&paymentMethod=cash&paymentMethod=card`,
      `branchId=${seed.branch1Id}&includeVoided=false&includeVoided=true`,
      `branchId=${seed.branch1Id}&limit=10&limit=20`,
      `branchId=${seed.branch1Id}&beforeId=1&beforeId=2`,
      `branchId=${seed.branch1Id}&unknown=foo`,
      `branchId=${seed.branch1Id}&date=2026-12-03&fromDate=2026-12-01&toDate=2026-12-03`,
      `branchId=${seed.branch1Id}&date=2026-12-03&fromDate=2026-12-01`,
      `branchId=${seed.branch1Id}&date=2026-12-03&toDate=2026-12-03`,
      `branchId=${seed.branch1Id}&fromDate=2026-12-01`,
      `branchId=${seed.branch1Id}&toDate=2026-12-03`,
      `branchId=${seed.branch1Id}&fromDate=2026-12-05&toDate=2026-12-03`,
      `branchId=${seed.branch1Id}&fromDate=2026-01-01&toDate=2026-02-01`, // 32 inclusive days
      `branchId=${seed.branch1Id}&fromDate=2026-02-01&toDate=2026-03-04`, // 32 inclusive days
      `branchId=${seed.branch1Id}&date=2026-02-29`,
      `branchId=${seed.branch1Id}&date=2026-12-3`,
      `branchId=${seed.branch1Id}&doctorId=abc`,
      `branchId=${seed.branch1Id}&paymentMethod=crypto`,
      `branchId=${seed.branch1Id}&includeVoided=yes`,
      `branchId=${seed.branch1Id}&limit=0`,
      `branchId=${seed.branch1Id}&limit=201`,
      `branchId=${seed.branch1Id}&beforeId=0`,
    ];

    for (const qs of badQueryStrings) {
      const url = qs ? `/api/transactions?${qs}` : "/api/transactions";
      const res = await apiJson<ErrorResponseBody>(
        server.baseUrl,
        "GET",
        url,
        mgrCookie,
      );
      expect(res.status, `expected 400 for ${url}`).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_ERROR");
      expect(res.headers.get("cache-control")).toBe("no-store");
    }

    // Exact 31-day boundary succeeds for manager
    const okRange = await apiJson<ListTransactionsResponse>(
      server.baseUrl,
      "GET",
      `/api/transactions?branchId=${seed.branch1Id}&fromDate=2026-01-01&toDate=2026-01-31`,
      mgrCookie,
    );
    expect(okRange.status).toBe(200);
    expect(okRange.body.transactions).toEqual([]);
    expect(okRange.body.nextBeforeId).toBeNull();
    assertSummaryIdentities(okRange.body.summary);
  });

  it("handles empty days, default Cairo date, exact key sets, no PII/idempotency leaks, and cross-branch isolation", async () => {
    const { db, seed, server } = await setupListFixture({
      now: () => new Date("2026-12-03T15:00:00Z"), // 2026-12-03 17:00 Cairo
    });

    const recCookie = await loginAs(server.baseUrl, "rec_b1", "RecPass!123");
    const mgrCookie = await loginAs(server.baseUrl, "mgr_tx", "MgrPass!123");

    // 1. Empty day check for both receptionist and manager (verifying dateWindow per role)
    for (const [role, cookie] of [
      ["receptionist", recCookie] as const,
      ["manager", mgrCookie] as const,
    ]) {
      const emptyRes = await apiJson<ListTransactionsResponse>(
        server.baseUrl,
        "GET",
        `/api/transactions?branchId=${seed.branch1Id}`,
        cookie,
      );
      expect(emptyRes.status).toBe(200);
      expect(emptyRes.headers.get("cache-control")).toBe("no-store");
      expect(emptyRes.body).toEqual({
        transactions: [],
        nextBeforeId: null,
        summary: {
          billCount: 0,
          totalAmount: 0,
          clinicAmount: 0,
          platformAmount: 0,
          doctorAmount: 0,
          voidedCount: 0,
          voidedAmount: 0,
          byPaymentMethod: {
            cash: { billCount: 0, totalAmount: 0, clinicAmount: 0, platformAmount: 0, doctorAmount: 0 },
            card: { billCount: 0, totalAmount: 0, clinicAmount: 0, platformAmount: 0, doctorAmount: 0 },
            insurance: { billCount: 0, totalAmount: 0, clinicAmount: 0, platformAmount: 0, doctorAmount: 0 },
            bank_transfer: { billCount: 0, totalAmount: 0, clinicAmount: 0, platformAmount: 0, doctorAmount: 0 },
          },
          byDoctor: [],
          appliedFilters: { doctorId: null, paymentMethod: null },
        },
        dateWindow: {
          earliestDate: role === "receptionist" ? "2026-11-26" : null,
          latestDate: "2026-12-03",
        },
      });
      expect(Object.keys(emptyRes.body.summary.byPaymentMethod)).toEqual([
        ...PAYMENT_METHODS,
      ]);
      assertSummaryIdentities(emptyRes.body.summary);
    }

    // 2. Seed reservation (with sensitive patient data) + bills on branch 1 and branch 2
    const resB1 = createReservationInDb(db, {
      branchId: seed.branch1Id,
      doctorId: seed.docB1ActiveId,
      createdBy: seed.recB1Id,
      date: "2026-12-03",
      time: "14:00",
      status: "booked",
    });

    const billTodayActive = insertBillInDb(db, {
      branchId: seed.branch1Id,
      doctorId: seed.docB1ActiveId,
      reservationId: resB1.id,
      amount: 500,
      patientSource: "vezeeta",
      clinicRateBp: 3000,
      platformRateBp: 1000,
      paymentMethod: "card",
      createdBy: seed.recB1Id,
      nowDate: new Date("2026-12-03T10:00:00Z"),
    });

    const billTodayVoided = insertBillInDb(db, {
      branchId: seed.branch1Id,
      doctorId: seed.docB1ActiveId,
      amount: 400,
      patientSource: "clinic",
      clinicRateBp: 2500,
      paymentMethod: "cash",
      createdBy: seed.recB1Id,
      nowDate: new Date("2026-12-03T11:00:00Z"),
      voidInfo: {
        voidedBy: seed.managerId,
        voidedAtDate: new Date("2026-12-03T12:00:00Z"),
        reason: "Manager-only secret void reason",
      },
    });

    // Another branch bill on the same day -> must never leak into branch 1 list or summary
    const billB2 = insertBillInDb(db, {
      branchId: seed.branch2Id,
      doctorId: seed.docB2ActiveId,
      amount: 999,
      patientSource: "clinic",
      clinicRateBp: 5000,
      paymentMethod: "cash",
      createdBy: seed.recMultiId,
      nowDate: new Date("2026-12-03T12:00:00Z"),
    });

    // Receptionist default day (and explicit date=today + includeVoided=false)
    const recDefault = await apiJson<ListTransactionsResponse>(
      server.baseUrl,
      "GET",
      `/api/transactions?branchId=${seed.branch1Id}`,
      recCookie,
    );
    expect(recDefault.status).toBe(200);
    expect(recDefault.body.transactions).toHaveLength(1);
    const recItem = recDefault.body.transactions[0] as ReceptionistTransactionListItemDto;
    expect(Object.keys(recItem).sort()).toEqual(RECEPTIONIST_BILL_KEYS);
    expect("voidReason" in recItem).toBe(false);
    expect(recItem.id).toBe(billTodayActive.id);
    expect(recItem.reservationId).toBe(resB1.id);
    expect(recItem.reservationReference).toBe(resB1.reference);
    expect(recItem.voided).toBe(false);
    expect(recItem.voidedAt).toBeNull();
    expect(recDefault.body.summary.voidedCount).toBe(1);
    expect(recDefault.body.summary.voidedAmount).toBe(400);
    expect(recDefault.body.summary.billCount).toBe(1);
    expect(recDefault.body.summary.totalAmount).toBe(500);
    assertSummaryIdentities(recDefault.body.summary);

    const recExplicitToday = await apiJson<ListTransactionsResponse>(
      server.baseUrl,
      "GET",
      `/api/transactions?branchId=${seed.branch1Id}&date=2026-12-03&includeVoided=false`,
      recCookie,
    );
    expect(recExplicitToday.status).toBe(200);
    expect(recExplicitToday.body).toEqual(recDefault.body);

    // Ensure receptionist JSON never contains voidReason, idempotency keys, patient data, or branch 2 data
    const recJson = JSON.stringify(recDefault.body);
    expect(recJson).not.toContain("voidReason");
    expect(recJson).not.toContain("Manager-only secret void reason");
    expect(recJson).not.toContain(billTodayActive.idempotencyKey);
    expect(recJson).not.toContain(billTodayVoided.idempotencyKey);
    expect(recJson).not.toContain("Secret Patient Name");
    expect(recJson).not.toContain("01012345678");
    expect(recJson).not.toContain("Room 1");
    expect(recJson).not.toContain("Dr. Karim Nabil");
    expect(recJson).not.toContain(billB2.reference);

    // Manager with includeVoided=true sees both bills with exact 20-key shape
    const mgrVoided = await apiJson<ListTransactionsResponse>(
      server.baseUrl,
      "GET",
      `/api/transactions?branchId=${seed.branch1Id}&includeVoided=true`,
      mgrCookie,
    );
    expect(mgrVoided.status).toBe(200);
    expect(mgrVoided.body.transactions).toHaveLength(2);
    expect(mgrVoided.body.transactions.map((t) => t.id)).toEqual([
      billTodayVoided.id,
      billTodayActive.id,
    ]);

    const mgrFirst = mgrVoided.body.transactions[0] as ManagerTransactionListItemDto;
    const mgrSecond = mgrVoided.body.transactions[1] as ManagerTransactionListItemDto;
    expect(Object.keys(mgrFirst).sort()).toEqual(MANAGER_BILL_KEYS);
    expect(Object.keys(mgrSecond).sort()).toEqual(MANAGER_BILL_KEYS);
    expect(mgrFirst.voided).toBe(true);
    expect(mgrFirst.voidedAt).not.toBeNull();
    expect(mgrFirst.voidReason).toBe("Manager-only secret void reason");
    expect(mgrFirst.reservationReference).toBeNull();
    expect(mgrSecond.voided).toBe(false);
    expect(mgrSecond.voidedAt).toBeNull();
    expect(mgrSecond.voidReason).toBeNull();

    // Summary is identical whether includeVoided is false or true
    expect(mgrVoided.body.summary).toEqual(recDefault.body.summary);

    const mgrJson = JSON.stringify(mgrVoided.body);
    expect(mgrJson).not.toContain(billTodayActive.idempotencyKey);
    expect(mgrJson).not.toContain(billTodayVoided.idempotencyKey);
    expect(mgrJson).not.toContain("Secret Patient Name");
    expect(mgrJson).not.toContain("01012345678");
    expect(mgrJson).not.toContain("Room 1");
    expect(mgrJson).not.toContain("Dr. Karim Nabil");
  });

  it("computes per-method, per-doctor, inactive-doctor, voided-only doctor, filter combinations, and revenue independence accurately", async () => {
    const { db, seed, server } = await setupListFixture({
      now: () => new Date("2026-12-03T15:00:00Z"),
    });

    // Add a mixed-case doctor to test COLLATE NOCASE ordering and tie-breaking
    const docZebraId = Number(
      db
        .prepare(
          `INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at)
           VALUES (?, ?, ?, 1, ?, ?)`,
        )
        .run(
          seed.branch1Id,
          "dr. alpha",
          "General",
          "2026-11-01T12:00:00+02:00",
          "2026-11-01T12:00:00+02:00",
        ).lastInsertRowid,
    );

    const resBooked = createReservationInDb(db, {
      branchId: seed.branch1Id,
      doctorId: seed.docB1InactiveId,
      createdBy: seed.recB1Id,
      date: "2026-12-03",
      time: "10:00",
      status: "booked",
    });
    // Completed reservation WITHOUT any bills -> must NOT contribute any revenue
    createReservationInDb(db, {
      branchId: seed.branch1Id,
      doctorId: seed.docB1Active2Id,
      createdBy: seed.recB1Id,
      date: "2026-12-03",
      time: "11:00",
      status: "completed",
    });

    // 1. docB1ActiveId ("Dr. Ahmed Ali"): 2 active bills (cash + card) + 1 voided bill (insurance)
    insertBillInDb(db, {
      branchId: seed.branch1Id,
      doctorId: seed.docB1ActiveId,
      amount: 301,
      patientSource: "clinic",
      clinicRateBp: 3000, // clinic=90, doctor=211
      paymentMethod: "cash",
      createdBy: seed.recB1Id,
      nowDate: new Date("2026-12-03T08:00:00Z"),
    });
    insertBillInDb(db, {
      branchId: seed.branch1Id,
      doctorId: seed.docB1ActiveId,
      amount: 500,
      patientSource: "vezeeta",
      clinicRateBp: 2500, // clinic=125
      platformRateBp: 1000, // platform=50, doctor=325
      paymentMethod: "card",
      createdBy: seed.recB1Id,
      nowDate: new Date("2026-12-03T09:00:00Z"),
    });
    insertBillInDb(db, {
      branchId: seed.branch1Id,
      doctorId: seed.docB1ActiveId,
      amount: 200,
      patientSource: "clinic",
      clinicRateBp: 2000,
      paymentMethod: "insurance",
      createdBy: seed.recB1Id,
      nowDate: new Date("2026-12-03T09:30:00Z"),
      voidInfo: {
        voidedBy: seed.managerId,
        voidedAtDate: new Date("2026-12-03T10:00:00Z"),
        reason: "Voided insurance entry",
      },
    });

    // 2. docB1InactiveId ("Dr. Retired"): 1 active bank_transfer bill on booked reservation
    insertBillInDb(db, {
      branchId: seed.branch1Id,
      doctorId: seed.docB1InactiveId,
      reservationId: resBooked.id,
      amount: 400,
      patientSource: "doctor_referral",
      clinicRateBp: 2000, // clinic=80, doctor=320
      paymentMethod: "bank_transfer",
      createdBy: seed.recB1Id,
      nowDate: new Date("2026-12-03T10:30:00Z"),
    });

    // 3. docB1Active2Id ("Dr. Mona Adel"): ONLY voided bill -> omitted from byDoctor, counted in voidedCount/voidedAmount
    insertBillInDb(db, {
      branchId: seed.branch1Id,
      doctorId: seed.docB1Active2Id,
      amount: 600,
      patientSource: "clinic",
      clinicRateBp: 3000,
      paymentMethod: "cash",
      createdBy: seed.recB1Id,
      nowDate: new Date("2026-12-03T11:00:00Z"),
      voidInfo: {
        voidedBy: seed.managerId,
        voidedAtDate: new Date("2026-12-03T11:30:00Z"),
        reason: "Voided Mona bill",
      },
    });

    // 4. docZebraId ("dr. alpha"): 1 active insurance bill -> sorts FIRST under COLLATE NOCASE
    insertBillInDb(db, {
      branchId: seed.branch1Id,
      doctorId: docZebraId,
      amount: 1000,
      patientSource: "clinic",
      clinicRateBp: 1500, // clinic=150, doctor=850
      paymentMethod: "insurance",
      createdBy: seed.recB1Id,
      nowDate: new Date("2026-12-03T12:00:00Z"),
    });

    // Branch 2 doctor bill on same day -> must never appear
    insertBillInDb(db, {
      branchId: seed.branch2Id,
      doctorId: seed.docB2ActiveId,
      amount: 777,
      patientSource: "clinic",
      clinicRateBp: 5000,
      paymentMethod: "cash",
      createdBy: seed.recMultiId,
      nowDate: new Date("2026-12-03T12:30:00Z"),
    });

    const recCookie = await loginAs(server.baseUrl, "rec_b1", "RecPass!123");
    const mgrCookie = await loginAs(server.baseUrl, "mgr_tx", "MgrPass!123");

    // A. No filters: both receptionist and manager get identical summary
    const recUnfiltered = await apiJson<ListTransactionsResponse>(
      server.baseUrl,
      "GET",
      `/api/transactions?branchId=${seed.branch1Id}`,
      recCookie,
    );
    const mgrUnfiltered = await apiJson<ListTransactionsResponse>(
      server.baseUrl,
      "GET",
      `/api/transactions?branchId=${seed.branch1Id}&includeVoided=true`,
      mgrCookie,
    );
    expect(recUnfiltered.status).toBe(200);
    expect(mgrUnfiltered.status).toBe(200);
    expect(recUnfiltered.body.summary).toEqual(mgrUnfiltered.body.summary);

    const fullSummary = recUnfiltered.body.summary;
    assertSummaryIdentities(fullSummary);
    expect(fullSummary).toEqual({
      billCount: 4,
      totalAmount: 2201,
      clinicAmount: 445,
      platformAmount: 50,
      doctorAmount: 1706,
      voidedCount: 2,
      voidedAmount: 800,
      byPaymentMethod: {
        cash: { billCount: 1, totalAmount: 301, clinicAmount: 90, platformAmount: 0, doctorAmount: 211 },
        card: { billCount: 1, totalAmount: 500, clinicAmount: 125, platformAmount: 50, doctorAmount: 325 },
        insurance: { billCount: 1, totalAmount: 1000, clinicAmount: 150, platformAmount: 0, doctorAmount: 850 },
        bank_transfer: { billCount: 1, totalAmount: 400, clinicAmount: 80, platformAmount: 0, doctorAmount: 320 },
      },
      byDoctor: [
        {
          doctorId: seed.docB1ActiveId,
          doctorName: "Dr. Ahmed Ali",
          billCount: 2,
          totalAmount: 801,
          doctorAmount: 536,
          doctorAmountByMethod: { cash: 211, card: 325, insurance: 0, bank_transfer: 0 },
        },
        {
          doctorId: docZebraId,
          doctorName: "dr. alpha",
          billCount: 1,
          totalAmount: 1000,
          doctorAmount: 850,
          doctorAmountByMethod: { cash: 0, card: 0, insurance: 850, bank_transfer: 0 },
        },
        {
          doctorId: seed.docB1InactiveId,
          doctorName: "Dr. Retired",
          billCount: 1,
          totalAmount: 400,
          doctorAmount: 320,
          doctorAmountByMethod: { cash: 0, card: 0, insurance: 0, bank_transfer: 320 },
        },
      ],
      appliedFilters: { doctorId: null, paymentMethod: null },
    });

    // B. doctorId filter only (mixed active + voided)
    const byDocRes = await apiJson<ListTransactionsResponse>(
      server.baseUrl,
      "GET",
      `/api/transactions?branchId=${seed.branch1Id}&doctorId=${seed.docB1ActiveId}`,
      recCookie,
    );
    expect(byDocRes.status).toBe(200);
    assertSummaryIdentities(byDocRes.body.summary);
    expect(byDocRes.body.summary.appliedFilters).toEqual({
      doctorId: seed.docB1ActiveId,
      paymentMethod: null,
    });
    expect(byDocRes.body.summary.billCount).toBe(2);
    expect(byDocRes.body.summary.totalAmount).toBe(801);
    expect(byDocRes.body.summary.voidedCount).toBe(1);
    expect(byDocRes.body.summary.voidedAmount).toBe(200);
    expect(byDocRes.body.summary.byDoctor.map((d) => d.doctorId)).toEqual([
      seed.docB1ActiveId,
    ]);

    // C. paymentMethod filter only (cash: 1 active for docB1ActiveId + 1 voided for docB1Active2Id)
    const byMethodRes = await apiJson<ListTransactionsResponse>(
      server.baseUrl,
      "GET",
      `/api/transactions?branchId=${seed.branch1Id}&paymentMethod=cash`,
      recCookie,
    );
    expect(byMethodRes.status).toBe(200);
    assertSummaryIdentities(byMethodRes.body.summary);
    expect(byMethodRes.body.summary.appliedFilters).toEqual({
      doctorId: null,
      paymentMethod: "cash",
    });
    expect(Object.keys(byMethodRes.body.summary.byPaymentMethod)).toEqual([
      ...PAYMENT_METHODS,
    ]);
    expect(byMethodRes.body.summary.byPaymentMethod.card.totalAmount).toBe(0);
    expect(byMethodRes.body.summary.byPaymentMethod.insurance.totalAmount).toBe(0);
    expect(byMethodRes.body.summary.byPaymentMethod.bank_transfer.totalAmount).toBe(0);
    expect(byMethodRes.body.summary.billCount).toBe(1);
    expect(byMethodRes.body.summary.totalAmount).toBe(301);
    expect(byMethodRes.body.summary.voidedCount).toBe(1);
    expect(byMethodRes.body.summary.voidedAmount).toBe(600);
    expect(byMethodRes.body.summary.byDoctor).toEqual([
      {
        doctorId: seed.docB1ActiveId,
        doctorName: "Dr. Ahmed Ali",
        billCount: 1,
        totalAmount: 301,
        doctorAmount: 211,
        doctorAmountByMethod: { cash: 211, card: 0, insurance: 0, bank_transfer: 0 },
      },
    ]);

    // D. Both doctorId and paymentMethod together
    const bothRes = await apiJson<ListTransactionsResponse>(
      server.baseUrl,
      "GET",
      `/api/transactions?branchId=${seed.branch1Id}&doctorId=${seed.docB1ActiveId}&paymentMethod=card`,
      mgrCookie,
    );
    expect(bothRes.status).toBe(200);
    assertSummaryIdentities(bothRes.body.summary);
    expect(bothRes.body.summary.appliedFilters).toEqual({
      doctorId: seed.docB1ActiveId,
      paymentMethod: "card",
    });
    expect(bothRes.body.summary.billCount).toBe(1);
    expect(bothRes.body.summary.totalAmount).toBe(500);
    expect(bothRes.body.summary.voidedCount).toBe(0);
    expect(bothRes.body.summary.voidedAmount).toBe(0);

    // E. Doctor with ONLY voided bills -> empty byDoctor, zero totals, voidedCount > 0
    const voidedOnlyDocRes = await apiJson<ListTransactionsResponse>(
      server.baseUrl,
      "GET",
      `/api/transactions?branchId=${seed.branch1Id}&doctorId=${seed.docB1Active2Id}`,
      recCookie,
    );
    expect(voidedOnlyDocRes.status).toBe(200);
    assertSummaryIdentities(voidedOnlyDocRes.body.summary);
    expect(voidedOnlyDocRes.body.transactions).toEqual([]);
    expect(voidedOnlyDocRes.body.summary.billCount).toBe(0);
    expect(voidedOnlyDocRes.body.summary.totalAmount).toBe(0);
    expect(voidedOnlyDocRes.body.summary.voidedCount).toBe(1);
    expect(voidedOnlyDocRes.body.summary.voidedAmount).toBe(600);
    expect(voidedOnlyDocRes.body.summary.byDoctor).toEqual([]);

    // F. Filter matching zero bills (valid branch 2 doctor queried against branch 1)
    const noMatchRes = await apiJson<ListTransactionsResponse>(
      server.baseUrl,
      "GET",
      `/api/transactions?branchId=${seed.branch1Id}&doctorId=${seed.docB2ActiveId}`,
      mgrCookie,
    );
    expect(noMatchRes.status).toBe(200);
    assertSummaryIdentities(noMatchRes.body.summary);
    expect(noMatchRes.body.transactions).toEqual([]);
    expect(noMatchRes.body.summary.billCount).toBe(0);
    expect(noMatchRes.body.summary.voidedCount).toBe(0);
    expect(noMatchRes.body.summary.byDoctor).toEqual([]);
    expect(noMatchRes.body.summary.appliedFilters).toEqual({
      doctorId: seed.docB2ActiveId,
      paymentMethod: null,
    });
  });

  it("supports single-method totals, manager date/range queries, pagination with beforeId/nextBeforeId without changing summary, and covering index query plans", async () => {
    const { db, seed, server } = await setupListFixture({
      now: () => new Date("2026-12-03T15:00:00Z"),
    });

    // Yesterday bills (2026-12-02) + 4 bills today (2026-12-03) + 1 older bill (2026-11-20)
    const novBill = insertBillInDb(db, {
      branchId: seed.branch1Id,
      doctorId: seed.docB1ActiveId,
      amount: 100,
      clinicRateBp: 2000,
      paymentMethod: "cash",
      createdBy: seed.recB1Id,
      nowDate: new Date("2026-11-20T10:00:00Z"),
    });

    const dec2Bill = insertBillInDb(db, {
      branchId: seed.branch1Id,
      doctorId: seed.docB1Active2Id,
      amount: 200,
      clinicRateBp: 2500,
      paymentMethod: "cash",
      createdBy: seed.recB1Id,
      nowDate: new Date("2026-12-02T10:00:00Z"),
    });

    const todayIds: number[] = [];
    for (let i = 0; i < 4; i += 1) {
      const inserted = insertBillInDb(db, {
        branchId: seed.branch1Id,
        doctorId: seed.docB1ActiveId,
        amount: 100 * (i + 1),
        clinicRateBp: 3000,
        paymentMethod: "cash",
        createdBy: seed.recB1Id,
        nowDate: new Date(`2026-12-03T1${i}:00:00Z`),
      });
      todayIds.push(inserted.id);
    }

    const recCookie = await loginAs(server.baseUrl, "rec_b1", "RecPass!123");
    const mgrCookie = await loginAs(server.baseUrl, "mgr_tx", "MgrPass!123");

    // 1. Pagination with limit=2 across 4 today bills (id DESC)
    const page1 = await apiJson<ListTransactionsResponse>(
      server.baseUrl,
      "GET",
      `/api/transactions?branchId=${seed.branch1Id}&limit=2`,
      recCookie,
    );
    expect(page1.status).toBe(200);
    expect(page1.body.transactions.map((t) => t.id)).toEqual([
      todayIds[3],
      todayIds[2],
    ]);
    expect(page1.body.nextBeforeId).toBe(todayIds[2]);
    expect(page1.body.summary.billCount).toBe(4);
    expect(page1.body.summary.totalAmount).toBe(1000);
    assertSummaryIdentities(page1.body.summary);

    // Exact remainder of 2 items -> nextBeforeId must be null, summary identical to page 1
    const page2 = await apiJson<ListTransactionsResponse>(
      server.baseUrl,
      "GET",
      `/api/transactions?branchId=${seed.branch1Id}&limit=2&beforeId=${page1.body.nextBeforeId}`,
      recCookie,
    );
    expect(page2.status).toBe(200);
    expect(page2.body.transactions.map((t) => t.id)).toEqual([
      todayIds[1],
      todayIds[0],
    ]);
    expect(page2.body.nextBeforeId).toBeNull();
    expect(page2.body.summary).toEqual(page1.body.summary);

    // 2. Manager single past date
    const mgrDec2 = await apiJson<ListTransactionsResponse>(
      server.baseUrl,
      "GET",
      `/api/transactions?branchId=${seed.branch1Id}&date=2026-12-02`,
      mgrCookie,
    );
    expect(mgrDec2.status).toBe(200);
    expect(mgrDec2.body.transactions.map((t) => t.id)).toEqual([dec2Bill.id]);
    expect(mgrDec2.body.summary.billCount).toBe(1);
    expect(mgrDec2.body.summary.totalAmount).toBe(200);
    assertSummaryIdentities(mgrDec2.body.summary);

    // 3. Manager fromDate..toDate range covering Dec 2..Dec 3 (excludes Nov 20)
    const mgrRange = await apiJson<ListTransactionsResponse>(
      server.baseUrl,
      "GET",
      `/api/transactions?branchId=${seed.branch1Id}&fromDate=2026-12-02&toDate=2026-12-03&limit=3`,
      mgrCookie,
    );
    expect(mgrRange.status).toBe(200);
    expect(mgrRange.body.transactions.map((t) => t.id)).toEqual([
      todayIds[3],
      todayIds[2],
      todayIds[1],
    ]);
    expect(mgrRange.body.nextBeforeId).toBe(todayIds[1]);
    expect(mgrRange.body.transactions.some((t) => t.id === novBill.id)).toBe(
      false,
    );
    expect(mgrRange.body.summary.billCount).toBe(5);
    expect(mgrRange.body.summary.totalAmount).toBe(1200);
    assertSummaryIdentities(mgrRange.body.summary);

    const mgrRangePage2 = await apiJson<ListTransactionsResponse>(
      server.baseUrl,
      "GET",
      `/api/transactions?branchId=${seed.branch1Id}&fromDate=2026-12-02&toDate=2026-12-03&limit=3&beforeId=${mgrRange.body.nextBeforeId}`,
      mgrCookie,
    );
    expect(mgrRangePage2.status).toBe(200);
    expect(mgrRangePage2.body.transactions.map((t) => t.id)).toEqual([
      todayIds[0],
      dec2Bill.id,
    ]);
    expect(mgrRangePage2.body.nextBeforeId).toBeNull();
    expect(mgrRangePage2.body.summary).toEqual(mgrRange.body.summary);

    // 4. Verify 009 indexes exist and SQLite query plan uses the covering summary index
    const indexRows = db
      .prepare(
        `SELECT name FROM sqlite_master
         WHERE type = 'index' AND tbl_name = 'transactions'`,
      )
      .all() as Array<{ name: string }>;
    const indexNames = indexRows.map((r) => r.name);
    expect(indexNames).toContain("idx_transactions_branch_date_summary");
    expect(indexNames).toContain("idx_transactions_branch_method_date");

    const planRows = db
      .prepare(
        `EXPLAIN QUERY PLAN
         SELECT COALESCE(SUM(CASE WHEN t.voided_at IS NULL THEN t.amount ELSE 0 END), 0)
         FROM transactions t
         WHERE t.branch_id = ? AND t.business_date = ?`,
      )
      .all(seed.branch1Id, "2026-12-03") as Array<{ detail: string }>;
    expect(
      planRows.some((r) =>
        r.detail.includes("idx_transactions_branch_date_summary"),
      ),
    ).toBe(true);
  });

  it("enforces receptionist history window (default 7 days) with full summary on earlier dates, rejects future dates (400), and validates custom settings", async () => {
    const { db, seed, server } = await setupListFixture({
      now: () => new Date("2026-12-03T15:00:00Z"),
    });

    // Seed bills on:
    // - 2026-11-25 (8 days ago: outside default 7-day window -> 403 for receptionist, 200 for manager)
    // - 2026-11-26 (7 days ago: oldest allowed date -> 200 with full summary for receptionist)
    // - 2026-11-30 (3 days ago: inside window -> 200)
    // - 2026-12-03 (today -> 200)
    const nov25Bill = insertBillInDb(db, {
      branchId: seed.branch1Id,
      doctorId: seed.docB1ActiveId,
      amount: 150,
      clinicRateBp: 2000,
      paymentMethod: "cash",
      createdBy: seed.recB1Id,
      nowDate: new Date("2026-11-25T10:00:00Z"),
    });

    const nov26ActiveCash = insertBillInDb(db, {
      branchId: seed.branch1Id,
      doctorId: seed.docB1ActiveId,
      amount: 400,
      patientSource: "clinic",
      clinicRateBp: 2500, // clinic=100, doctor=300
      paymentMethod: "cash",
      createdBy: seed.recB1Id,
      nowDate: new Date("2026-11-26T09:00:00Z"),
    });

    const nov26ActiveCard = insertBillInDb(db, {
      branchId: seed.branch1Id,
      doctorId: seed.docB1Active2Id,
      amount: 600,
      patientSource: "vezeeta",
      clinicRateBp: 3000, // clinic=180
      platformRateBp: 500, // platform=30, doctor=390
      paymentMethod: "card",
      createdBy: seed.recB1Id,
      nowDate: new Date("2026-11-26T10:00:00Z"),
    });

    const nov26Voided = insertBillInDb(db, {
      branchId: seed.branch1Id,
      doctorId: seed.docB1ActiveId,
      amount: 250,
      clinicRateBp: 2000,
      paymentMethod: "insurance",
      createdBy: seed.recB1Id,
      nowDate: new Date("2026-11-26T11:00:00Z"),
      voidInfo: {
        voidedBy: seed.managerId,
        voidedAtDate: new Date("2026-11-26T12:00:00Z"),
        reason: "Hidden from receptionist on earlier day",
      },
    });

    const nov30Active = insertBillInDb(db, {
      branchId: seed.branch1Id,
      doctorId: seed.docB1ActiveId,
      amount: 300,
      clinicRateBp: 3000,
      paymentMethod: "bank_transfer",
      createdBy: seed.recB1Id,
      nowDate: new Date("2026-11-30T10:00:00Z"),
    });

    const dec03Active = insertBillInDb(db, {
      branchId: seed.branch1Id,
      doctorId: seed.docB1ActiveId,
      amount: 200,
      clinicRateBp: 3000,
      paymentMethod: "cash",
      createdBy: seed.recB1Id,
      nowDate: new Date("2026-12-03T10:00:00Z"),
    });

    const recCookie = await loginAs(server.baseUrl, "rec_b1", "RecPass!123");
    const mgrCookie = await loginAs(server.baseUrl, "mgr_tx", "MgrPass!123");

    // 1. Today (2026-12-03) for receptionist
    const recToday = await apiJson<ListTransactionsResponse>(
      server.baseUrl,
      "GET",
      `/api/transactions?branchId=${seed.branch1Id}&date=2026-12-03`,
      recCookie,
    );
    expect(recToday.status).toBe(200);
    expect(recToday.body.transactions.map((t) => t.id)).toEqual([dec03Active.id]);
    expect(recToday.body.dateWindow).toEqual({
      earliestDate: "2026-11-26",
      latestDate: "2026-12-03",
    });
    assertSummaryIdentities(recToday.body.summary);

    // 2. Intermediate date in window (2026-11-30) for receptionist
    const recMid = await apiJson<ListTransactionsResponse>(
      server.baseUrl,
      "GET",
      `/api/transactions?branchId=${seed.branch1Id}&date=2026-11-30`,
      recCookie,
    );
    expect(recMid.status).toBe(200);
    expect(recMid.body.transactions.map((t) => t.id)).toEqual([nov30Active.id]);
    expect(recMid.body.summary.billCount).toBe(1);
    expect(recMid.body.summary.totalAmount).toBe(300);
    assertSummaryIdentities(recMid.body.summary);

    // 3. Oldest allowed date (2026-11-26) for receptionist: full summary, voided excluded from rows, no voidReason
    const recOldest = await apiJson<ListTransactionsResponse>(
      server.baseUrl,
      "GET",
      `/api/transactions?branchId=${seed.branch1Id}&date=2026-11-26`,
      recCookie,
    );
    expect(recOldest.status).toBe(200);
    expect(recOldest.body.dateWindow).toEqual({
      earliestDate: "2026-11-26",
      latestDate: "2026-12-03",
    });
    expect(recOldest.body.transactions.map((t) => t.id)).toEqual([
      nov26ActiveCard.id,
      nov26ActiveCash.id,
    ]);
    for (const item of recOldest.body.transactions) {
      expect("voidReason" in item).toBe(false);
    }
    expect(JSON.stringify(recOldest.body)).not.toContain(
      "Hidden from receptionist on earlier day",
    );
    expect(JSON.stringify(recOldest.body)).not.toContain(nov26Voided.reference);
    assertSummaryIdentities(recOldest.body.summary);
    expect(recOldest.body.summary).toEqual({
      billCount: 2,
      totalAmount: 1000,
      clinicAmount: 280,
      platformAmount: 30,
      doctorAmount: 690,
      voidedCount: 1,
      voidedAmount: 250,
      byPaymentMethod: {
        cash: { billCount: 1, totalAmount: 400, clinicAmount: 100, platformAmount: 0, doctorAmount: 300 },
        card: { billCount: 1, totalAmount: 600, clinicAmount: 180, platformAmount: 30, doctorAmount: 390 },
        insurance: { billCount: 0, totalAmount: 0, clinicAmount: 0, platformAmount: 0, doctorAmount: 0 },
        bank_transfer: { billCount: 0, totalAmount: 0, clinicAmount: 0, platformAmount: 0, doctorAmount: 0 },
      },
      byDoctor: [
        {
          doctorId: seed.docB1ActiveId,
          doctorName: "Dr. Ahmed Ali",
          billCount: 1,
          totalAmount: 400,
          doctorAmount: 300,
          doctorAmountByMethod: { cash: 300, card: 0, insurance: 0, bank_transfer: 0 },
        },
        {
          doctorId: seed.docB1Active2Id,
          doctorName: "Dr. Mona Adel",
          billCount: 1,
          totalAmount: 600,
          doctorAmount: 390,
          doctorAmountByMethod: { cash: 0, card: 390, insurance: 0, bank_transfer: 0 },
        },
      ],
      appliedFilters: { doctorId: null, paymentMethod: null },
    });

    // 4. Day before oldest allowed date (2026-11-25) -> 403 for receptionist, 200 for manager
    const beforeAudit = (
      db.prepare("SELECT COUNT(*) AS c FROM audit_log").get() as { c: number }
    ).c;
    const recTooOld = await apiJson<ErrorResponseBody>(
      server.baseUrl,
      "GET",
      `/api/transactions?branchId=${seed.branch1Id}&date=2026-11-25`,
      recCookie,
    );
    expect(recTooOld.status).toBe(403);
    expect(recTooOld.body.error.code).toBe("DATE_OUT_OF_WINDOW");

    // Receptionist using fromDate/toDate inside window OR includeVoided=true on earlier allowed date -> 403 MANAGER_ONLY_OPTION
    const recRangeInWindow = await apiJson<ErrorResponseBody>(
      server.baseUrl,
      "GET",
      `/api/transactions?branchId=${seed.branch1Id}&fromDate=2026-12-01&toDate=2026-12-03`,
      recCookie,
    );
    expect(recRangeInWindow.status).toBe(403);
    expect(recRangeInWindow.body.error.code).toBe("MANAGER_ONLY_OPTION");

    const recEarlierVoided = await apiJson<ErrorResponseBody>(
      server.baseUrl,
      "GET",
      `/api/transactions?branchId=${seed.branch1Id}&date=2026-11-26&includeVoided=true`,
      recCookie,
    );
    expect(recEarlierVoided.status).toBe(403);
    expect(recEarlierVoided.body.error.code).toBe("MANAGER_ONLY_OPTION");
    expect(db.prepare("SELECT COUNT(*) AS c FROM audit_log").get()).toEqual({
      c: beforeAudit,
    });

    // Manager on 2026-11-25 -> 200 and dateWindow.earliestDate is null
    const mgrTooOldForRec = await apiJson<ListTransactionsResponse>(
      server.baseUrl,
      "GET",
      `/api/transactions?branchId=${seed.branch1Id}&date=2026-11-25`,
      mgrCookie,
    );
    expect(mgrTooOldForRec.status).toBe(200);
    expect(mgrTooOldForRec.body.transactions.map((t) => t.id)).toEqual([
      nov25Bill.id,
    ]);
    expect(mgrTooOldForRec.body.dateWindow).toEqual({
      earliestDate: null,
      latestDate: "2026-12-03",
    });

    // 5. Future date returns 400 VALIDATION_ERROR for BOTH roles (and future ranges for manager)
    for (const cookie of [recCookie, mgrCookie]) {
      const futureRes = await apiJson<ErrorResponseBody>(
        server.baseUrl,
        "GET",
        `/api/transactions?branchId=${seed.branch1Id}&date=2026-12-04`,
        cookie,
      );
      expect(futureRes.status).toBe(400);
      expect(futureRes.body.error.code).toBe("VALIDATION_ERROR");
    }

    for (const futureRange of [
      "fromDate=2026-12-01&toDate=2026-12-04",
      "fromDate=2026-12-04&toDate=2026-12-05",
    ]) {
      const res = await apiJson<ErrorResponseBody>(
        server.baseUrl,
        "GET",
        `/api/transactions?branchId=${seed.branch1Id}&${futureRange}`,
        mgrCookie,
      );
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_ERROR");
    }

    // 6. Custom receptionistHistoryDays (e.g. 1 and 31) and manager unaffected
    for (const badDays of [0, -1, 32, 2.5, Number.NaN]) {
      expect(() =>
        createApp(db, {
          nodeEnv: "test",
          allowedOrigins: [ALLOWED_ORIGIN],
          receptionistHistoryDays: badDays,
          sessionPruneIntervalMs: 0,
        }),
      ).toThrow(/receptionistHistoryDays must be an integer between 1 and 31/);
      expect(() =>
        createTransactionsRouter({
          db,
          receptionistHistoryDays: badDays,
        }),
      ).toThrow(/receptionistHistoryDays must be an integer between 1 and 31/);
    }

    const customFixture = await setupListFixture({
      now: () => new Date("2026-12-03T15:00:00Z"),
      receptionistHistoryDays: 1,
    });
    const customRecCookie = await loginAs(
      customFixture.server.baseUrl,
      "rec_b1",
      "RecPass!123",
    );
    const customMgrCookie = await loginAs(
      customFixture.server.baseUrl,
      "mgr_tx",
      "MgrPass!123",
    );

    const customRecYesterday = await apiJson<ListTransactionsResponse>(
      customFixture.server.baseUrl,
      "GET",
      `/api/transactions?branchId=${customFixture.seed.branch1Id}&date=2026-12-02`,
      customRecCookie,
    );
    expect(customRecYesterday.status).toBe(200);
    expect(customRecYesterday.body.dateWindow).toEqual({
      earliestDate: "2026-12-02",
      latestDate: "2026-12-03",
    });

    const customRecTwoDaysAgo = await apiJson<ErrorResponseBody>(
      customFixture.server.baseUrl,
      "GET",
      `/api/transactions?branchId=${customFixture.seed.branch1Id}&date=2026-12-01`,
      customRecCookie,
    );
    expect(customRecTwoDaysAgo.status).toBe(403);
    expect(customRecTwoDaysAgo.body.error.code).toBe("DATE_OUT_OF_WINDOW");

    // Manager is unaffected by receptionistHistoryDays=1 (queries old date and 31-day past range)
    const customMgrOld = await apiJson<ListTransactionsResponse>(
      customFixture.server.baseUrl,
      "GET",
      `/api/transactions?branchId=${customFixture.seed.branch1Id}&date=2025-05-10`,
      customMgrCookie,
    );
    expect(customMgrOld.status).toBe(200);
    expect(customMgrOld.body.dateWindow).toEqual({
      earliestDate: null,
      latestDate: "2026-12-03",
    });

    const customMgrRange = await apiJson<ListTransactionsResponse>(
      customFixture.server.baseUrl,
      "GET",
      `/api/transactions?branchId=${customFixture.seed.branch1Id}&fromDate=2026-01-01&toDate=2026-01-31`,
      customMgrCookie,
    );
    expect(customMgrRange.status).toBe(200);
    expect(customMgrRange.body.dateWindow).toEqual({
      earliestDate: null,
      latestDate: "2026-12-03",
    });
  });

  it("shifts dateWindow, future-date cutoff, and receptionist history boundary strictly at Africa/Cairo midnight", async () => {
    let currentNow = new Date("2026-12-03T21:59:59Z"); // 2026-12-03T23:59:59+02:00 Cairo
    const { db, seed, server } = await setupListFixture({
      now: () => currentNow,
    });

    insertBillInDb(db, {
      branchId: seed.branch1Id,
      doctorId: seed.docB1ActiveId,
      amount: 250,
      clinicRateBp: 2000,
      paymentMethod: "cash",
      createdBy: seed.recB1Id,
      nowDate: new Date("2026-11-26T10:00:00Z"),
    });
    insertBillInDb(db, {
      branchId: seed.branch1Id,
      doctorId: seed.docB1ActiveId,
      amount: 350,
      clinicRateBp: 2000,
      paymentMethod: "card",
      createdBy: seed.recB1Id,
      nowDate: new Date("2026-12-03T22:00:00Z"), // 2026-12-04T00:00:00+02:00 Cairo!
    });

    const recCookie = await loginAs(server.baseUrl, "rec_b1", "RecPass!123");
    const mgrCookie = await loginAs(server.baseUrl, "mgr_tx", "MgrPass!123");

    // 1 second before Cairo midnight: latestDate is 2026-12-03, earliestDate is 2026-11-26
    const beforeMidnightRecNov26 = await apiJson<ListTransactionsResponse>(
      server.baseUrl,
      "GET",
      `/api/transactions?branchId=${seed.branch1Id}&date=2026-11-26`,
      recCookie,
    );
    expect(beforeMidnightRecNov26.status).toBe(200);
    expect(beforeMidnightRecNov26.body.summary.totalAmount).toBe(250);
    expect(beforeMidnightRecNov26.body.dateWindow).toEqual({
      earliestDate: "2026-11-26",
      latestDate: "2026-12-03",
    });

    for (const cookie of [recCookie, mgrCookie]) {
      const dec04TooEarly = await apiJson<ErrorResponseBody>(
        server.baseUrl,
        "GET",
        `/api/transactions?branchId=${seed.branch1Id}&date=2026-12-04`,
        cookie,
      );
      expect(dec04TooEarly.status).toBe(400);
      expect(dec04TooEarly.body.error.code).toBe("VALIDATION_ERROR");
    }

    // Advance 1 second to 2026-12-03T22:00:00Z (2026-12-04T00:00:00+02:00 in Cairo, still Dec 3 UTC)
    currentNow = new Date("2026-12-03T22:00:00Z");

    const afterMidnightRecDefault = await apiJson<ListTransactionsResponse>(
      server.baseUrl,
      "GET",
      `/api/transactions?branchId=${seed.branch1Id}`,
      recCookie,
    );
    expect(afterMidnightRecDefault.status).toBe(200);
    expect(afterMidnightRecDefault.body.dateWindow).toEqual({
      earliestDate: "2026-11-27",
      latestDate: "2026-12-04",
    });
    expect(afterMidnightRecDefault.body.summary.totalAmount).toBe(350);

    // 2026-11-26 now falls out of receptionist's 7-day window (403 DATE_OUT_OF_WINDOW), while 2026-11-27 is allowed (200)
    const afterMidnightRecNov26 = await apiJson<ErrorResponseBody>(
      server.baseUrl,
      "GET",
      `/api/transactions?branchId=${seed.branch1Id}&date=2026-11-26`,
      recCookie,
    );
    expect(afterMidnightRecNov26.status).toBe(403);
    expect(afterMidnightRecNov26.body.error.code).toBe("DATE_OUT_OF_WINDOW");

    const afterMidnightRecNov27 = await apiJson<ListTransactionsResponse>(
      server.baseUrl,
      "GET",
      `/api/transactions?branchId=${seed.branch1Id}&date=2026-11-27`,
      recCookie,
    );
    expect(afterMidnightRecNov27.status).toBe(200);

    // Manager sees updated latestDate while keeping access to 2026-11-26
    const afterMidnightMgrNov26 = await apiJson<ListTransactionsResponse>(
      server.baseUrl,
      "GET",
      `/api/transactions?branchId=${seed.branch1Id}&date=2026-11-26`,
      mgrCookie,
    );
    expect(afterMidnightMgrNov26.status).toBe(200);
    expect(afterMidnightMgrNov26.body.summary.totalAmount).toBe(250);
    expect(afterMidnightMgrNov26.body.dateWindow).toEqual({
      earliestDate: null,
      latestDate: "2026-12-04",
    });
  });
});

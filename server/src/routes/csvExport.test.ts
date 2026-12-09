import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type Database from "better-sqlite3";
import type { Express } from "express";
import { afterEach, describe, expect, it } from "vitest";
import { createApp, disposeApp, type CreateAppOptions } from "../app.js";
import type { PasswordService } from "../auth/password.js";
import {
  createSnapshotReaderFactory,
  IN_MEMORY_SNAPSHOT_ERROR_MESSAGE,
  openDatabase,
} from "../db/connection.js";
import { resolveDefaultMigrationsDir, runMigrations } from "../db/migrator.js";
import { DEFAULT_CSV_EXPORT_MAX_ROWS } from "../domain/csvExport.js";
import { formatCairoIsoTimestamp } from "../utils/time.js";
import { buildBillsCsvQueries, buildPayoutsCsvQueries } from "./reports.js";

const ALLOWED_ORIGIN = "http://localhost:5173";

interface RunningServer {
  baseUrl: string;
  port: number;
  close: () => Promise<void>;
}

interface SeededExportData {
  branch1Id: number;
  branch2Id: number;
  branch3Id: number;
  managerId: number;
  recId: number;
  tempRecId: number;
  doc1AId: number;
  doc1BInactiveId: number;
  doc2FormulaId: number;
  doc3ArabicId: number;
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
        port: address.port,
        close: async () =>
          await new Promise<void>((closeResolve, closeReject) => {
            server.closeAllConnections?.();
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

async function readResponseUtf8WithBom(res: Response): Promise<string> {
  const buf = Buffer.from(await res.arrayBuffer());
  expect(buf.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
  return buf.toString("utf8");
}

/**
 * Parses RFC 4180 CSV with strict CRLF verification.
 */
function parseStrictCrlfCsv(rawText: string): string[][] {
  expect(rawText.startsWith("\uFEFF")).toBe(true);
  const body = rawText.slice(1);
  expect(body.endsWith("\r\n")).toBe(true);

  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (body[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      expect(field.length).toBe(0);
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r") {
      expect(body[i + 1]).toBe("\n");
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      i += 1;
    } else if (ch === "\n") {
      throw new Error("Bare LF found outside quoted CSV field");
    } else {
      field += ch;
    }
  }

  expect(inQuotes).toBe(false);
  expect(field).toBe("");
  expect(row).toEqual([]);
  return rows;
}

describe("Step 5.5a manager CSV export endpoints", () => {
  const tempDirs: string[] = [];
  const openDbs: Database.Database[] = [];
  const servers: RunningServer[] = [];
  const apps: Express[] = [];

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

  function setupTestDb(
    nowMs = Date.parse("2026-12-09T10:00:00Z"),
    options: { extraBranchUnsafeCode?: boolean } = {},
  ): {
    db: Database.Database;
    dbPath: string;
    seeded: SeededExportData;
  } {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "avicenna-csv-export-"));
    tempDirs.push(tmpDir);
    const dbPath = path.join(tmpDir, "test.sqlite");
    const db = openDatabase(dbPath);
    openDbs.push(db);
    runMigrations(db, resolveDefaultMigrationsDir());

    const nowIso = formatCairoIsoTimestamp(new Date(nowMs));

    const branch1Id = Number(
      db
        .prepare(
          "INSERT INTO branches (code, name, created_at, updated_at) VALUES (?, ?, ?, ?)",
        )
        .run("br1", "North Clinic", nowIso, nowIso).lastInsertRowid,
    );
    const branch2Id = Number(
      db
        .prepare(
          "INSERT INTO branches (code, name, created_at, updated_at) VALUES (?, ?, ?, ?)",
        )
        .run("BR2", '=East "Branch", Wing\n2', nowIso, nowIso).lastInsertRowid,
    );
    const branch3Id = Number(
      db
        .prepare(
          "INSERT INTO branches (code, name, created_at, updated_at) VALUES (?, ?, ?, ?)",
        )
        .run(
          options.extraBranchUnsafeCode ? "BR3" : "BR3",
          "فرع المعادي، القاهرة",
          nowIso,
          nowIso,
        ).lastInsertRowid,
    );

    const managerId = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, active, must_change_password, created_at, updated_at)
           VALUES ('mgr_csv_secret', 'Manager Secret FullName', 'fast:ManagerPass123!', 'manager', NULL, 1, 0, ?, ?)`,
        )
        .run(nowIso, nowIso).lastInsertRowid,
    );

    const recId = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, active, must_change_password, created_at, updated_at)
           VALUES ('rec_csv_secret', 'Receptionist Secret FullName', 'fast:ReceptionPass123!', 'receptionist', ?, 1, 0, ?, ?)`,
        )
        .run(branch1Id, nowIso, nowIso).lastInsertRowid,
    );

    const tempRecId = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, active, must_change_password, created_at, updated_at)
           VALUES ('rec_csv_temp', 'Temp Rec', 'fast:TempPass123!', 'receptionist', ?, 1, 1, ?, ?)`,
        )
        .run(branch1Id, nowIso, nowIso).lastInsertRowid,
    );

    const doc1AId = Number(
      db
        .prepare(
          "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, ?, 'Cardiology', 1, ?, ?)",
        )
        .run(branch1Id, "Dr. Nadia Karim", nowIso, nowIso).lastInsertRowid,
    );
    const doc1BInactiveId = Number(
      db
        .prepare(
          "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, ?, 'Dermatology', 0, ?, ?)",
        )
        .run(branch1Id, 'Dr. "Omar", Selim', nowIso, nowIso).lastInsertRowid,
    );
    const doc2FormulaId = Number(
      db
        .prepare(
          "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, ?, 'Pediatrics', 1, ?, ?)",
        )
        .run(branch2Id, "=SUM(1,2)", nowIso, nowIso).lastInsertRowid,
    );
    const doc3ArabicId = Number(
      db
        .prepare(
          "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, ?, 'ENT', 1, ?, ?)",
        )
        .run(branch3Id, "+د. سلمى، \"نور\"", nowIso, nowIso).lastInsertRowid,
    );

    return {
      db,
      dbPath,
      seeded: {
        branch1Id,
        branch2Id,
        branch3Id,
        managerId,
        recId,
        tempRecId,
        doc1AId,
        doc1BInactiveId,
        doc2FormulaId,
        doc3ArabicId,
      },
    };
  }

  async function bootApp(
    db: Database.Database,
    options: CreateAppOptions = {},
  ): Promise<{ app: Express; srv: RunningServer }> {
    const app = createApp(db, {
      nodeEnv: "development",
      allowedOrigins: [ALLOWED_ORIGIN],
      passwordService: createFastPasswordService(),
      sessionPruneIntervalMs: 0,
      enableRequestLogging: false,
      ...options,
    });
    apps.push(app);
    const srv = await startTestServer(app);
    servers.push(srv);
    return { app, srv };
  }

  function createTrackedSnapshotFactory(db: Database.Database): {
    factory: () => Database.Database;
    getOpenCount: () => number;
    getTotalOpened: () => number;
  } {
    const baseFactory = createSnapshotReaderFactory(db);
    let openCount = 0;
    let totalOpened = 0;
    return {
      factory: () => {
        const snap = baseFactory();
        openCount += 1;
        totalOpened += 1;
        const originalClose = snap.close.bind(snap);
        let closed = false;
        snap.close = (() => {
          if (!closed) {
            closed = true;
            openCount -= 1;
          }
          return originalClose();
        }) as typeof snap.close;
        return snap;
      },
      getOpenCount: () => openCount,
      getTotalOpened: () => totalOpened,
    };
  }

  it("enforces strict auth, password-change, MANAGER_ONLY, combined 400 validation, 404 branch existence, and concurrency order with zero audit writes on refusals", async () => {
    const currentNowMs = Date.parse("2026-12-09T10:00:00Z");
    const { db, seeded } = setupTestDb(currentNowMs);
    const tracker = createTrackedSnapshotFactory(db);
    const { srv } = await bootApp(db, {
      now: () => new Date(currentNowMs),
      snapshotReaderFactory: tracker.factory,
    });

    const recCookie = await loginAs(srv.baseUrl, "rec_csv_secret", "ReceptionPass123!");
    const tempCookie = await loginAs(srv.baseUrl, "rec_csv_temp", "TempPass123!");
    const mgrCookie = await loginAs(srv.baseUrl, "mgr_csv_secret", "ManagerPass123!");

    const auditBefore = (
      db.prepare("SELECT COUNT(*) AS count FROM audit_log").get() as { count: number }
    ).count;

    for (const endpoint of ["bills.csv", "payouts.csv"]) {
      // 1. Unauthenticated -> 401
      const unauth = await fetch(
        `${srv.baseUrl}/api/reports/${endpoint}?scope=all&fromDate=2026-12-01&toDate=2026-12-09`,
      );
      expect(unauth.status).toBe(401);
      expect(unauth.headers.get("content-type")).toContain("application/json");
      expect(unauth.headers.get("cache-control")).toBe("no-store");

      // 2. must_change_password=1 -> 403 PASSWORD_CHANGE_REQUIRED
      const tempRes = await fetch(
        `${srv.baseUrl}/api/reports/${endpoint}?scope=all&fromDate=2026-12-01&toDate=2026-12-09`,
        { headers: { cookie: tempCookie } },
      );
      expect(tempRes.status).toBe(403);
      expect(((await tempRes.json()) as { error: { code: string } }).error.code).toBe(
        "PASSWORD_CHANGE_REQUIRED",
      );

      // 3. Receptionist -> 403 MANAGER_ONLY even with invalid query params or nonexistent branch
      const recInvalid = await fetch(
        `${srv.baseUrl}/api/reports/${endpoint}?branchId=99999&scope=invalid&fromDate=2099-01-01`,
        { headers: { cookie: recCookie } },
      );
      expect(recInvalid.status).toBe(403);
      expect(recInvalid.headers.get("content-type")).toContain("application/json");
      expect(((await recInvalid.json()) as { error: { code: string } }).error.code).toBe(
        "MANAGER_ONLY",
      );

      // 4. Manager combined 400 validation errors (nonexistent branch + future date + unknown param)
      const badQuery = await fetch(
        `${srv.baseUrl}/api/reports/${endpoint}?branchId=99999&fromDate=2026-12-10&toDate=2026-12-10&extra=1`,
        { headers: { cookie: mgrCookie } },
      );
      expect(badQuery.status).toBe(400);
      expect(badQuery.headers.get("content-type")).toContain("application/json");
      const badJson = (await badQuery.json()) as {
        error: { code: string; details: { formErrors: string[]; fieldErrors: Record<string, string[]> } };
      };
      expect(badJson.error.code).toBe("VALIDATION_ERROR");
      expect(badJson.error.details.formErrors.length).toBeGreaterThanOrEqual(1);
      expect(badJson.error.details.fieldErrors.fromDate).toBeDefined();

      // 4b. Both branchId and scope=all -> 400
      const bothScope = await fetch(
        `${srv.baseUrl}/api/reports/${endpoint}?branchId=${seeded.branch1Id}&scope=all&fromDate=2026-12-01&toDate=2026-12-09`,
        { headers: { cookie: mgrCookie } },
      );
      expect(bothScope.status).toBe(400);

      // 4c. Over 366 inclusive days -> 400 (2025-12-08..2026-12-09 is 367 days)
      const over366 = await fetch(
        `${srv.baseUrl}/api/reports/${endpoint}?scope=all&fromDate=2025-12-08&toDate=2026-12-09`,
        { headers: { cookie: mgrCookie } },
      );
      expect(over366.status).toBe(400);

      // 5. Nonexistent branch with valid dates -> 404 NOT_FOUND
      const notFound = await fetch(
        `${srv.baseUrl}/api/reports/${endpoint}?branchId=99999&fromDate=2026-12-01&toDate=2026-12-09`,
        { headers: { cookie: mgrCookie } },
      );
      expect(notFound.status).toBe(404);
      expect(notFound.headers.get("content-type")).toContain("application/json");
      expect(((await notFound.json()) as { error: { code: string } }).error.code).toBe(
        "NOT_FOUND",
      );
    }

    const auditAfter = (
      db.prepare("SELECT COUNT(*) AS count FROM audit_log").get() as { count: number }
    ).count;
    expect(auditAfter).toBe(auditBefore);
    expect(tracker.getTotalOpened()).toBe(0);
    expect(tracker.getOpenCount()).toBe(0);
  });

  it("exports bills.csv and payouts.csv with BOM, CRLF, exact headers, labels, rates, quoting, formula protection, and zero PII/reasons/keys", async () => {
    const currentNowMs = Date.parse("2026-12-09T10:00:00Z");
    const { db, seeded } = setupTestDb(currentNowMs);
    const tracker = createTrackedSnapshotFactory(db);
    const { srv } = await bootApp(db, {
      now: () => new Date(currentNowMs),
      snapshotReaderFactory: tracker.factory,
    });

    const mgrCookie = await loginAs(srv.baseUrl, "mgr_csv_secret", "ManagerPass123!");

    // Reservation with sensitive patient data (must NEVER appear in CSV)
    const resId = Number(
      db
        .prepare(
          `INSERT INTO reservations (reference, branch_id, doctor_id, patient_name, phone, date, time, room, status, created_by, created_at, updated_at)
           VALUES ('BR1-2026-0001', ?, ?, 'PatientSecretName', '01099887766', '2026-12-01', '10:00', 'RoomSecret9', 'completed', ?, '2026-12-01T09:00:00+02:00', '2026-12-01T09:00:00+02:00')`,
        )
        .run(seeded.branch1Id, seeded.doc1AId, seeded.recId).lastInsertRowid,
    );

    // 1) Active bill linked to reservation, branch 1 (30%, 0%, 70%)
    db.prepare(
      `INSERT INTO transactions (
        reference, idempotency_key, branch_id, reservation_id, doctor_id, business_date,
        amount, patient_source, clinic_rate_bp, platform_rate_bp, doctor_rate_bp,
        clinic_amount, platform_amount, doctor_amount, payment_method, created_by, created_at
      ) VALUES (
        'BR1-INV-2026-0001', '11111111-1111-4111-8111-111111111111', ?, ?, ?, '2026-12-01',
        1000, 'doctor_referral', 3000, 0, 7000,
        300, 0, 700, 'cash', ?, '2026-12-01T10:00:00+02:00'
      )`,
    ).run(seeded.branch1Id, resId, seeded.doc1AId, seeded.recId);

    // 2) Voided walk-in bill in branch 1 (33.33%, 0.05%, 66.62%) with sensitive void reason
    db.prepare(
      `INSERT INTO transactions (
        reference, idempotency_key, branch_id, reservation_id, doctor_id, business_date,
        amount, patient_source, clinic_rate_bp, platform_rate_bp, doctor_rate_bp,
        clinic_amount, platform_amount, doctor_amount, payment_method, created_by, created_at
      ) VALUES (
        'BR1-INV-2026-0002', '22222222-2222-4222-8222-222222222222', ?, NULL, ?, '2026-12-02',
        2000, 'vezeeta', 3333, 5, 6662,
        667, 1, 1332, 'card', ?, '2026-12-02T11:00:00+02:00'
      )`,
    ).run(seeded.branch1Id, seeded.doc1BInactiveId, seeded.recId);
    db.prepare(
      `UPDATE transactions
       SET voided_at = '2026-12-02T12:30:00+02:00', voided_by = ?, void_reason = 'VoidSecretReasonText'
       WHERE reference = 'BR1-INV-2026-0002'`,
    ).run(seeded.managerId);

    // 3) DST fall-back overlap test on 2026-10-30 (Egypt DST ends last Friday Oct: 23:30+03:00 is BEFORE 23:15+02:00!)
    // Also 100% clinic share (10000 bp) with insurance payment_method and formula doctor/branch names.
    db.prepare(
      `INSERT INTO transactions (
        reference, idempotency_key, branch_id, reservation_id, doctor_id, business_date,
        amount, patient_source, clinic_rate_bp, platform_rate_bp, doctor_rate_bp,
        clinic_amount, platform_amount, doctor_amount, payment_method, created_by, created_at
      ) VALUES (
        'BR2-INV-2026-0001', '33333333-3333-4333-8333-333333333333', ?, NULL, ?, '2026-10-30',
        500, 'clinic', 10000, 0, 0,
        500, 0, 0, 'bank_transfer', ?, '2026-10-30T23:15:00+02:00'
      )`,
    ).run(seeded.branch2Id, seeded.doc2FormulaId, seeded.recId);

    db.prepare(
      `INSERT INTO transactions (
        reference, idempotency_key, branch_id, reservation_id, doctor_id, business_date,
        amount, patient_source, clinic_rate_bp, platform_rate_bp, doctor_rate_bp,
        clinic_amount, platform_amount, doctor_amount, payment_method, created_by, created_at
      ) VALUES (
        'BR3-INV-2026-0001', '44444444-4444-4444-8444-444444444444', ?, NULL, ?, '2026-10-30',
        400, 'clinic', 2500, 0, 7500,
        100, 0, 300, 'insurance', ?, '2026-10-30T23:30:00+03:00'
      )`,
    ).run(seeded.branch3Id, seeded.doc3ArabicId, seeded.recId);

    // Out-of-range bill (must not appear)
    db.prepare(
      `INSERT INTO transactions (
        reference, idempotency_key, branch_id, reservation_id, doctor_id, business_date,
        amount, patient_source, clinic_rate_bp, platform_rate_bp, doctor_rate_bp,
        clinic_amount, platform_amount, doctor_amount, payment_method, created_by, created_at
      ) VALUES (
        'BR1-INV-2026-9999', '55555555-5555-4555-8555-555555555555', ?, NULL, ?, '2026-10-29',
        100, 'clinic', 2000, 0, 8000,
        20, 0, 80, 'cash', ?, '2026-10-29T10:00:00+03:00'
      )`,
    ).run(seeded.branch1Id, seeded.doc1AId, seeded.recId);

    // Payouts (active + reversed + formula/Arabic names)
    db.prepare(
      `INSERT INTO doctor_payouts (
        reference, idempotency_key, branch_id, doctor_id, for_date, amount, method, created_by, created_at
      ) VALUES (
        'BR1-PAY-2026-0001', '66666666-6666-4666-8666-666666666661', ?, ?, '2026-12-01', 700, 'cash', ?, '2026-12-01T15:00:00+02:00'
      )`,
    ).run(seeded.branch1Id, seeded.doc1AId, seeded.recId);

    db.prepare(
      `INSERT INTO doctor_payouts (
        reference, idempotency_key, branch_id, doctor_id, for_date, amount, method, created_by, created_at
      ) VALUES (
        'BR2-PAY-2026-0001', '66666666-6666-4666-8666-666666666662', ?, ?, '2026-12-02', 250, 'bank_transfer', ?, '2026-12-02T16:00:00+02:00'
      )`,
    ).run(seeded.branch2Id, seeded.doc2FormulaId, seeded.recId);
    db.prepare(
      `UPDATE doctor_payouts
       SET reversed_at = '2026-12-02T17:00:00+02:00', reversed_by = ?, reversal_reason = 'ReversalSecretReasonText'
       WHERE reference = 'BR2-PAY-2026-0001'`,
    ).run(seeded.managerId);

    db.prepare(
      `INSERT INTO doctor_payouts (
        reference, idempotency_key, branch_id, doctor_id, for_date, amount, method, created_by, created_at
      ) VALUES (
        'BR3-PAY-2026-0001', '66666666-6666-4666-8666-666666666663', ?, ?, '2026-12-03', 300, 'cash', ?, '2026-12-03T18:00:00+02:00'
      )`,
    ).run(seeded.branch3Id, seeded.doc3ArabicId, seeded.recId);

    // 1. All-branches bills.csv (spanning 2026-10-30..2026-12-09)
    const billsAllRes = await fetch(
      `${srv.baseUrl}/api/reports/bills.csv?scope=all&fromDate=2026-10-30&toDate=2026-12-09`,
      { headers: { cookie: mgrCookie } },
    );
    expect(billsAllRes.status).toBe(200);
    expect(billsAllRes.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(billsAllRes.headers.get("content-disposition")).toBe(
      'attachment; filename="bills_all_2026-10-30_2026-12-09.csv"',
    );
    expect(billsAllRes.headers.get("cache-control")).toBe("no-store");

    const billsBuf = Buffer.from(await billsAllRes.arrayBuffer());
    expect(billsBuf.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
    const billsText = billsBuf.toString("utf8");

    // Privacy & no-raw-enum checks
    for (const forbidden of [
      "PatientSecretName",
      "01099887766",
      "RoomSecret9",
      "VoidSecretReasonText",
      "rec_csv_secret",
      "Receptionist Secret FullName",
      "mgr_csv_secret",
      "Manager Secret FullName",
      "11111111-1111-4111-8111-111111111111",
      "22222222-2222-4222-8222-222222222222",
      "doctor_referral",
      "bank_transfer",
      "BR1-INV-2026-9999",
    ]) {
      expect(billsText).not.toContain(forbidden);
    }

    const billsRows = parseStrictCrlfCsv(billsText);
    expect(billsRows).toHaveLength(5);
    expect(billsRows[0]).toEqual([
      "Reference",
      "Branch",
      "Business date",
      "Recorded at",
      "Doctor",
      "Patient source",
      "Payment method",
      "Amount (EGP)",
      "Clinic share (EGP)",
      "Vezeeta fees (EGP)",
      "Doctor share (EGP)",
      "Clinic rate (%)",
      "Vezeeta rate (%)",
      "Doctor rate (%)",
      "Booking reference",
      "Status",
      "Voided at",
    ]);

    // 23:30+03:00 (20:30Z) precedes 23:15+02:00 (21:15Z) under unixepoch(created_at)
    expect(billsRows[1]).toEqual([
      "BR3-INV-2026-0001",
      "فرع المعادي، القاهرة",
      "2026-10-30",
      "2026-10-30T23:30:00+03:00",
      "'+د. سلمى، \"نور\"",
      "Clinic",
      "Insurance",
      "400",
      "100",
      "0",
      "300",
      "25",
      "0",
      "75",
      "",
      "Active",
      "",
    ]);
    expect(billsRows[2]).toEqual([
      "BR2-INV-2026-0001",
      '\'=East "Branch", Wing\n2',
      "2026-10-30",
      "2026-10-30T23:15:00+02:00",
      "'=SUM(1,2)",
      "Clinic",
      "Bank transfer",
      "500",
      "500",
      "0",
      "0",
      "100",
      "0",
      "0",
      "",
      "Active",
      "",
    ]);
    expect(billsRows[3]).toEqual([
      "BR1-INV-2026-0001",
      "North Clinic",
      "2026-12-01",
      "2026-12-01T10:00:00+02:00",
      "Dr. Nadia Karim",
      "Doctor referral",
      "Cash",
      "1000",
      "300",
      "0",
      "700",
      "30",
      "0",
      "70",
      "BR1-2026-0001",
      "Active",
      "",
    ]);
    expect(billsRows[4]).toEqual([
      "BR1-INV-2026-0002",
      "North Clinic",
      "2026-12-02",
      "2026-12-02T11:00:00+02:00",
      'Dr. "Omar", Selim',
      "Vezeeta",
      "Card",
      "2000",
      "667",
      "1",
      "1332",
      "33.33",
      "0.05",
      "66.62",
      "",
      "Voided",
      "2026-12-02T12:30:00+02:00",
    ]);

    // 2. Single-branch bills.csv (note lowercase 'br1' uppercased to 'BR1' in filename)
    const billsBranchRes = await fetch(
      `${srv.baseUrl}/api/reports/bills.csv?branchId=${seeded.branch1Id}&fromDate=2026-12-01&toDate=2026-12-09`,
      { headers: { cookie: mgrCookie } },
    );
    expect(billsBranchRes.status).toBe(200);
    expect(billsBranchRes.headers.get("content-disposition")).toBe(
      'attachment; filename="bills_BR1_2026-12-01_2026-12-09.csv"',
    );
    const billsBranchRows = parseStrictCrlfCsv(
      await readResponseUtf8WithBom(billsBranchRes),
    );
    expect(billsBranchRows).toHaveLength(3);
    expect(billsBranchRows[1]?.[0]).toBe("BR1-INV-2026-0001");
    expect(billsBranchRows[2]?.[0]).toBe("BR1-INV-2026-0002");

    // 3. All-branches payouts.csv
    const payoutsAllRes = await fetch(
      `${srv.baseUrl}/api/reports/payouts.csv?scope=all&fromDate=2026-12-01&toDate=2026-12-09`,
      { headers: { cookie: mgrCookie } },
    );
    expect(payoutsAllRes.status).toBe(200);
    expect(payoutsAllRes.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(payoutsAllRes.headers.get("content-disposition")).toBe(
      'attachment; filename="payouts_all_2026-12-01_2026-12-09.csv"',
    );
    const payoutsBuf = Buffer.from(await payoutsAllRes.arrayBuffer());
    expect(payoutsBuf.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
    const payoutsText = payoutsBuf.toString("utf8");

    for (const forbidden of [
      "ReversalSecretReasonText",
      "rec_csv_secret",
      "Receptionist Secret FullName",
      "mgr_csv_secret",
      "Manager Secret FullName",
      "66666666-6666-4666-8666-666666666661",
      "66666666-6666-4666-8666-666666666662",
      "bank_transfer",
    ]) {
      expect(payoutsText).not.toContain(forbidden);
    }

    const payoutsRows = parseStrictCrlfCsv(payoutsText);
    expect(payoutsRows).toHaveLength(4);
    expect(payoutsRows[0]).toEqual([
      "Reference",
      "Branch",
      "For date",
      "Recorded at",
      "Doctor",
      "Amount (EGP)",
      "Method",
      "Status",
      "Reversed at",
    ]);
    expect(payoutsRows[1]).toEqual([
      "BR1-PAY-2026-0001",
      "North Clinic",
      "2026-12-01",
      "2026-12-01T15:00:00+02:00",
      "Dr. Nadia Karim",
      "700",
      "Cash",
      "Active",
      "",
    ]);
    expect(payoutsRows[2]).toEqual([
      "BR2-PAY-2026-0001",
      '\'=East "Branch", Wing\n2',
      "2026-12-02",
      "2026-12-02T16:00:00+02:00",
      "'=SUM(1,2)",
      "250",
      "Bank transfer",
      "Reversed",
      "2026-12-02T17:00:00+02:00",
    ]);
    expect(payoutsRows[3]).toEqual([
      "BR3-PAY-2026-0001",
      "فرع المعادي، القاهرة",
      "2026-12-03",
      "2026-12-03T18:00:00+02:00",
      "'+د. سلمى، \"نور\"",
      "300",
      "Cash",
      "Active",
      "",
    ]);

    // 4. Single-branch empty payouts.csv (0 rows)
    const emptyPayoutsRes = await fetch(
      `${srv.baseUrl}/api/reports/payouts.csv?branchId=${seeded.branch2Id}&fromDate=2026-12-09&toDate=2026-12-09`,
      { headers: { cookie: mgrCookie } },
    );
    expect(emptyPayoutsRes.status).toBe(200);
    expect(emptyPayoutsRes.headers.get("content-disposition")).toBe(
      'attachment; filename="payouts_BR2_2026-12-09_2026-12-09.csv"',
    );
    const emptyRows = parseStrictCrlfCsv(
      await readResponseUtf8WithBom(emptyPayoutsRes),
    );
    expect(emptyRows).toHaveLength(1);

    // Verify exact audit_log rows for all 4 successful exports
    const auditRows = db
      .prepare(
        "SELECT user_id, action, entity, entity_id, details FROM audit_log WHERE action = 'report.exported' ORDER BY id ASC",
      )
      .all() as Array<{
      user_id: number;
      action: string;
      entity: string;
      entity_id: string | null;
      details: string;
    }>;

    expect(auditRows).toHaveLength(4);
    for (const row of auditRows) {
      expect(row.user_id).toBe(seeded.managerId);
      expect(row.entity).toBe("report");
      expect(row.entity_id).toBeNull();
    }
    expect(auditRows.map((r) => JSON.parse(r.details))).toEqual([
      { report: "bills", scope: "all", branchId: null, rowCount: 4 },
      { report: "bills", scope: "branch", branchId: seeded.branch1Id, rowCount: 2 },
      { report: "payouts", scope: "all", branchId: null, rowCount: 3 },
      { report: "payouts", scope: "branch", branchId: seeded.branch2Id, rowCount: 0 },
    ]);

    expect(tracker.getOpenCount()).toBe(0);
  });

  it("enforces the 100,000-row cap (409 EXPORT_TOO_LARGE before any CSV output or audit) and releases snapshot and slot", async () => {
    expect(DEFAULT_CSV_EXPORT_MAX_ROWS).toBe(100_000);

    const currentNowMs = Date.parse("2026-12-09T10:00:00Z");
    const { db, seeded } = setupTestDb(currentNowMs);
    const tracker = createTrackedSnapshotFactory(db);
    const { srv } = await bootApp(db, {
      now: () => new Date(currentNowMs),
      snapshotReaderFactory: tracker.factory,
      exportMaxRows: 3,
    });

    const mgrCookie = await loginAs(srv.baseUrl, "mgr_csv_secret", "ManagerPass123!");

    const insertTx = db.prepare(
      `INSERT INTO transactions (
        reference, idempotency_key, branch_id, reservation_id, doctor_id, business_date,
        amount, patient_source, clinic_rate_bp, platform_rate_bp, doctor_rate_bp,
        clinic_amount, platform_amount, doctor_amount, payment_method, created_by, created_at
      ) VALUES (?, ?, ?, NULL, ?, '2026-12-01', 100, 'clinic', 3000, 0, 7000, 30, 0, 70, 'cash', ?, '2026-12-01T10:00:00+02:00')`,
    );

    for (let i = 1; i <= 3; i += 1) {
      insertTx.run(
        `BR1-INV-2026-000${i}`,
        `aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa${i}`,
        seeded.branch1Id,
        seeded.doc1AId,
        seeded.recId,
      );
    }

    // Exactly maxRows (3) succeeds
    const okRes = await fetch(
      `${srv.baseUrl}/api/reports/bills.csv?scope=all&fromDate=2026-12-01&toDate=2026-12-09`,
      { headers: { cookie: mgrCookie } },
    );
    expect(okRes.status).toBe(200);
    expect(parseStrictCrlfCsv(await readResponseUtf8WithBom(okRes))).toHaveLength(
      4,
    );

    // 4th row pushes count to 4 > 3 -> 409 EXPORT_TOO_LARGE
    insertTx.run(
      "BR1-INV-2026-0004",
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4",
      seeded.branch1Id,
      seeded.doc1AId,
      seeded.recId,
    );

    const auditBefore = (
      db.prepare("SELECT COUNT(*) AS count FROM audit_log").get() as { count: number }
    ).count;

    const tooLargeRes = await fetch(
      `${srv.baseUrl}/api/reports/bills.csv?scope=all&fromDate=2026-12-01&toDate=2026-12-09`,
      { headers: { cookie: mgrCookie } },
    );
    expect(tooLargeRes.status).toBe(409);
    expect(tooLargeRes.headers.get("content-type")).toContain("application/json");
    const errBody = (await tooLargeRes.json()) as {
      error: { code: string; details: { maxRows: number } };
    };
    expect(errBody.error.code).toBe("EXPORT_TOO_LARGE");
    expect(errBody.error.details).toEqual({ maxRows: 3 });

    const auditAfter = (
      db.prepare("SELECT COUNT(*) AS count FROM audit_log").get() as { count: number }
    ).count;
    expect(auditAfter).toBe(auditBefore);
    expect(tracker.getOpenCount()).toBe(0);
  });

  it("isolates snapshot from concurrent bills/voids/reversals, yields between chunks, answers concurrent requests during export, and keeps main connection out of transactions", async () => {
    const currentNowMs = Date.parse("2026-12-09T10:00:00Z");
    const { db, seeded } = setupTestDb(currentNowMs);
    const tracker = createTrackedSnapshotFactory(db);

    const insertTx = db.prepare(
      `INSERT INTO transactions (
        reference, idempotency_key, branch_id, reservation_id, doctor_id, business_date,
        amount, patient_source, clinic_rate_bp, platform_rate_bp, doctor_rate_bp,
        clinic_amount, platform_amount, doctor_amount, payment_method, created_by, created_at
      ) VALUES (?, ?, ?, NULL, ?, '2026-12-01', 100, 'clinic', 3000, 0, 7000, 30, 0, 70, 'cash', ?, '2026-12-01T10:00:00+02:00')`,
    );

    const txBulk = db.transaction(() => {
      for (let i = 1; i <= 1200; i += 1) {
        const padded = String(i).padStart(4, "0");
        insertTx.run(
          `BR1-INV-2026-${padded}`,
          `bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbb${padded}`,
          seeded.branch1Id,
          seeded.doc1AId,
          seeded.recId,
        );
      }
    });
    txBulk();

    let sawMainNotInTxBetweenChunks = false;
    let concurrentRequestsResolvedBeforeExportFinished = false;
    let mutationsAppliedMidStream = false;
    let baseUrlRef = "";

    const { srv } = await bootApp(db, {
      now: () => new Date(currentNowMs),
      snapshotReaderFactory: tracker.factory,
      onBeforeExportChunk: async ({ report, chunkIndex, rowsSent }) => {
        // Main DB must NEVER be in a transaction between chunks
        expect(db.inTransaction).toBe(false);
        if (chunkIndex === 1) {
          sawMainNotInTxBetweenChunks = true;
          expect(rowsSent).toBe(500);

          // Audit entry was ALREADY written before any CSV bytes were sent
          const auditRows = db
            .prepare(
              "SELECT details FROM audit_log WHERE action = 'report.exported' ORDER BY id DESC LIMIT 1",
            )
            .all() as Array<{ details: string }>;
          expect(auditRows).toHaveLength(1);
          expect(JSON.parse(auditRows[0]!.details)).toEqual({
            report,
            scope: "all",
            branchId: null,
            rowCount: 1200,
          });

          // Mutate main DB mid-stream: create a new bill AND void row #1
          insertTx.run(
            "BR1-INV-2026-9999",
            "cccccccc-cccc-4ccc-8ccc-cccccccc9999",
            seeded.branch1Id,
            seeded.doc1AId,
            seeded.recId,
          );
          db.prepare(
            "UPDATE transactions SET voided_at = '2026-12-09T11:00:00+02:00', voided_by = ?, void_reason = 'Mid-stream void' WHERE reference = 'BR1-INV-2026-0001'",
          ).run(seeded.managerId);
          db.prepare(
            "UPDATE transactions SET voided_at = '2026-12-09T11:00:00+02:00', voided_by = ?, void_reason = 'Mid-stream void 2' WHERE reference = 'BR1-INV-2026-0900'",
          ).run(seeded.managerId);
          mutationsAppliedMidStream = true;

          // Answer concurrent requests while export is still open
          const healthRes = await fetch(`${baseUrlRef}/api/health`);
          expect(healthRes.status).toBe(200);
          const revRes = await fetch(
            `${baseUrlRef}/api/reports/revenue?scope=all&fromDate=2026-12-01&toDate=2026-12-09`,
            { headers: { cookie: mgrCookie } },
          );
          expect(revRes.status).toBe(200);
          concurrentRequestsResolvedBeforeExportFinished = true;
        }
      },
    });
    baseUrlRef = srv.baseUrl;

    const mgrCookie = await loginAs(srv.baseUrl, "mgr_csv_secret", "ManagerPass123!");

    const exportRes = await fetch(
      `${srv.baseUrl}/api/reports/bills.csv?scope=all&fromDate=2026-12-01&toDate=2026-12-09`,
      { headers: { cookie: mgrCookie } },
    );
    expect(exportRes.status).toBe(200);
    const csvRows = parseStrictCrlfCsv(await readResponseUtf8WithBom(exportRes));

    expect(sawMainNotInTxBetweenChunks).toBe(true);
    expect(mutationsAppliedMidStream).toBe(true);
    expect(concurrentRequestsResolvedBeforeExportFinished).toBe(true);

    // 1 header + 1200 snapshot rows (new bill #9999 NOT present, row #0900 still Active)
    expect(csvRows).toHaveLength(1201);
    const refs = csvRows.slice(1).map((r) => r[0]);
    expect(refs).not.toContain("BR1-INV-2026-9999");
    const row900 = csvRows[900]!;
    expect(row900[0]).toBe("BR1-INV-2026-0900");
    expect(row900[15]).toBe("Active");
    expect(row900[16]).toBe("");
    expect(tracker.getOpenCount()).toBe(0);
  });

  it("isolates payouts.csv snapshot from concurrent payout creation and reversal", async () => {
    const currentNowMs = Date.parse("2026-12-09T10:00:00Z");
    const { db, seeded } = setupTestDb(currentNowMs);
    const tracker = createTrackedSnapshotFactory(db);

    const insertPayout = db.prepare(
      `INSERT INTO doctor_payouts (
        reference, idempotency_key, branch_id, doctor_id, for_date, amount, method, created_by, created_at
      ) VALUES (?, ?, ?, ?, '2026-12-01', 100, 'cash', ?, '2026-12-01T12:00:00+02:00')`,
    );
    db.transaction(() => {
      for (let i = 1; i <= 600; i += 1) {
        const padded = String(i).padStart(4, "0");
        insertPayout.run(
          `BR1-PAY-2026-${padded}`,
          `dddddddd-dddd-4ddd-8ddd-dddddddd${padded}`,
          seeded.branch1Id,
          seeded.doc1AId,
          seeded.recId,
        );
      }
    })();

    const { srv } = await bootApp(db, {
      now: () => new Date(currentNowMs),
      snapshotReaderFactory: tracker.factory,
      onBeforeExportChunk: async ({ chunkIndex }) => {
        if (chunkIndex === 1) {
          insertPayout.run(
            "BR1-PAY-2026-9999",
            "eeeeeeee-eeee-4eee-8eee-eeeeeeee9999",
            seeded.branch1Id,
            seeded.doc1AId,
            seeded.recId,
          );
          db.prepare(
            "UPDATE doctor_payouts SET reversed_at = '2026-12-09T11:00:00+02:00', reversed_by = ?, reversal_reason = 'Mid-stream reversal' WHERE reference = 'BR1-PAY-2026-0550'",
          ).run(seeded.managerId);
        }
      },
    });

    const mgrCookie = await loginAs(srv.baseUrl, "mgr_csv_secret", "ManagerPass123!");
    const res = await fetch(
      `${srv.baseUrl}/api/reports/payouts.csv?scope=all&fromDate=2026-12-01&toDate=2026-12-09`,
      { headers: { cookie: mgrCookie } },
    );
    expect(res.status).toBe(200);
    const rows = parseStrictCrlfCsv(await readResponseUtf8WithBom(res));
    expect(rows).toHaveLength(601);
    expect(rows.map((r) => r[0])).not.toContain("BR1-PAY-2026-9999");
    expect(rows[550]![0]).toBe("BR1-PAY-2026-0550");
    expect(rows[550]![7]).toBe("Active");
    expect(rows[550]![8]).toBe("");

    const payoutAuditRows = db
      .prepare(
        "SELECT user_id, action, entity, entity_id, details FROM audit_log WHERE action = 'report.exported' ORDER BY id ASC",
      )
      .all() as Array<{
      user_id: number;
      action: string;
      entity: string;
      entity_id: string | null;
      details: string;
    }>;
    expect(payoutAuditRows).toHaveLength(1);
    expect(payoutAuditRows[0]!.user_id).toBe(seeded.managerId);
    expect(payoutAuditRows[0]!.entity).toBe("report");
    expect(payoutAuditRows[0]!.entity_id).toBeNull();
    expect(JSON.parse(payoutAuditRows[0]!.details)).toEqual({
      report: "payouts",
      scope: "all",
      branchId: null,
      rowCount: rows.length - 1,
    });
    expect(tracker.getOpenCount()).toBe(0);
  });

  it("enforces the 2-export concurrency limit (429 EXPORT_BUSY with Retry-After: 5), preserves check order, and never leaks slots across failures", async () => {
    const currentNowMs = Date.parse("2026-12-09T10:00:00Z");
    const { db, seeded } = setupTestDb(currentNowMs);
    const tracker = createTrackedSnapshotFactory(db);

    db.prepare(
      `INSERT INTO transactions (
        reference, idempotency_key, branch_id, reservation_id, doctor_id, business_date,
        amount, patient_source, clinic_rate_bp, platform_rate_bp, doctor_rate_bp,
        clinic_amount, platform_amount, doctor_amount, payment_method, created_by, created_at
      ) VALUES ('BR1-INV-2026-0001', '11111111-1111-4111-8111-111111111111', ?, NULL, ?, '2026-12-01', 100, 'clinic', 3000, 0, 7000, 30, 0, 70, 'cash', ?, '2026-12-01T10:00:00+02:00')`,
    ).run(seeded.branch1Id, seeded.doc1AId, seeded.recId);

    const gates: Array<() => void> = [];
    const enteredGate = () =>
      new Promise<void>((resolve) => {
        const check = () => {
          if (gates.length >= 2) {
            resolve();
          } else {
            setImmediate(check);
          }
        };
        check();
      });

    let holdExports = true;
    const { srv } = await bootApp(db, {
      now: () => new Date(currentNowMs),
      snapshotReaderFactory: tracker.factory,
      onBeforeExportChunk: async ({ chunkIndex }) => {
        if (holdExports && chunkIndex === 0) {
          await new Promise<void>((resolve) => {
            gates.push(resolve);
          });
        }
      },
    });

    const mgrCookie = await loginAs(srv.baseUrl, "mgr_csv_secret", "ManagerPass123!");
    const recCookie = await loginAs(srv.baseUrl, "rec_csv_secret", "ReceptionPass123!");

    const req1Promise = fetch(
      `${srv.baseUrl}/api/reports/bills.csv?scope=all&fromDate=2026-12-01&toDate=2026-12-09`,
      { headers: { cookie: mgrCookie } },
    );
    const req2Promise = fetch(
      `${srv.baseUrl}/api/reports/payouts.csv?scope=all&fromDate=2026-12-01&toDate=2026-12-09`,
      { headers: { cookie: mgrCookie } },
    );

    await enteredGate();
    expect(tracker.getOpenCount()).toBe(2);

    // While both slots are busy:
    // - Receptionist still gets 403 MANAGER_ONLY
    const recBusyRes = await fetch(
      `${srv.baseUrl}/api/reports/bills.csv?scope=all&fromDate=2026-12-01&toDate=2026-12-09`,
      { headers: { cookie: recCookie } },
    );
    expect(recBusyRes.status).toBe(403);
    expect(((await recBusyRes.json()) as { error: { code: string } }).error.code).toBe(
      "MANAGER_ONLY",
    );

    // - Malformed query still gets 400 VALIDATION_ERROR
    const badBusyRes = await fetch(
      `${srv.baseUrl}/api/reports/bills.csv?fromDate=bad`,
      { headers: { cookie: mgrCookie } },
    );
    expect(badBusyRes.status).toBe(400);

    // - Nonexistent branch still gets 404 NOT_FOUND
    const notFoundBusyRes = await fetch(
      `${srv.baseUrl}/api/reports/bills.csv?branchId=99999&fromDate=2026-12-01&toDate=2026-12-09`,
      { headers: { cookie: mgrCookie } },
    );
    expect(notFoundBusyRes.status).toBe(404);

    // - Valid 3rd export gets 429 EXPORT_BUSY with Retry-After: 5 and opens no snapshot
    const busyRes = await fetch(
      `${srv.baseUrl}/api/reports/bills.csv?scope=all&fromDate=2026-12-01&toDate=2026-12-09`,
      { headers: { cookie: mgrCookie } },
    );
    expect(busyRes.status).toBe(429);
    expect(busyRes.headers.get("retry-after")).toBe("5");
    expect(busyRes.headers.get("content-type")).toContain("application/json");
    expect(((await busyRes.json()) as { error: { code: string } }).error.code).toBe(
      "EXPORT_BUSY",
    );
    expect(tracker.getOpenCount()).toBe(2);

    // Release both exports
    holdExports = false;
    while (gates.length > 0) {
      gates.shift()?.();
    }
    const [res1, res2] = await Promise.all([req1Promise, req2Promise]);
    expect(res1.status).toBe(200);
    expect(res2.status).toBe(200);
    await res1.text();
    await res2.text();
    expect(tracker.getOpenCount()).toBe(0);

    // Verify slot is free again for subsequent exports
    const afterRes = await fetch(
      `${srv.baseUrl}/api/reports/bills.csv?scope=all&fromDate=2026-12-01&toDate=2026-12-09`,
      { headers: { cookie: mgrCookie } },
    );
    expect(afterRes.status).toBe(200);
    await afterRes.text();
    expect(tracker.getOpenCount()).toBe(0);
  });

  it("sends zero CSV bytes and releases snapshot/slot when report.exported audit write fails", async () => {
    const currentNowMs = Date.parse("2026-12-09T10:00:00Z");
    const { db } = setupTestDb(currentNowMs);
    const tracker = createTrackedSnapshotFactory(db);
    const { writeAuditLog } = await import("../db/audit.js");
    const { srv } = await bootApp(db, {
      now: () => new Date(currentNowMs),
      snapshotReaderFactory: tracker.factory,
      auditWriter: (txDb, entry, opts) => {
        if (entry.action === "report.exported") {
          throw new Error("Simulated audit failure");
        }
        return writeAuditLog(txDb, entry, opts);
      },
    });

    const mgrCookie = await loginAs(srv.baseUrl, "mgr_csv_secret", "ManagerPass123!");
    for (let i = 0; i < 4; i += 1) {
      const res = await fetch(
        `${srv.baseUrl}/api/reports/bills.csv?scope=all&fromDate=2026-12-01&toDate=2026-12-09`,
        { headers: { cookie: mgrCookie } },
      );
      expect(res.status).toBe(500);
      expect(res.headers.get("content-type")).toContain("application/json");
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe("INTERNAL_ERROR");
    }
    expect(tracker.getOpenCount()).toBe(0);
  });

  it("stops reading, closes snapshot, releases slot, and does not write report.export_aborted when client disconnects mid-stream", async () => {
    const currentNowMs = Date.parse("2026-12-09T10:00:00Z");
    const { db, seeded } = setupTestDb(currentNowMs);
    const tracker = createTrackedSnapshotFactory(db);

    const insertTx = db.prepare(
      `INSERT INTO transactions (
        reference, idempotency_key, branch_id, reservation_id, doctor_id, business_date,
        amount, patient_source, clinic_rate_bp, platform_rate_bp, doctor_rate_bp,
        clinic_amount, platform_amount, doctor_amount, payment_method, created_by, created_at
      ) VALUES (?, ?, ?, NULL, ?, '2026-12-01', 100, 'clinic', 3000, 0, 7000, 30, 0, 70, 'cash', ?, '2026-12-01T10:00:00+02:00')`,
    );
    db.transaction(() => {
      for (let i = 1; i <= 40; i += 1) {
        const padded = String(i).padStart(4, "0");
        insertTx.run(
          `BR1-INV-2026-${padded}`,
          `12121212-1212-4121-8121-12121212${padded}`,
          seeded.branch1Id,
          seeded.doc1AId,
          seeded.recId,
        );
      }
    })();

    let pauseFirstExport = true;
    let maxChunkSeen = -1;
    let releaseChunk1!: () => void;
    let chunk1Reached!: () => void;
    const chunk1Promise = new Promise<void>((resolve) => {
      chunk1Reached = resolve;
    });

    const { srv } = await bootApp(db, {
      now: () => new Date(currentNowMs),
      snapshotReaderFactory: tracker.factory,
      exportChunkSize: 10,
      onBeforeExportChunk: async ({ chunkIndex }) => {
        if (pauseFirstExport) {
          maxChunkSeen = Math.max(maxChunkSeen, chunkIndex);
          if (chunkIndex === 1) {
            chunk1Reached();
            await new Promise<void>((resolve) => {
              releaseChunk1 = resolve;
            });
          }
        }
      },
    });

    const mgrCookie = await loginAs(srv.baseUrl, "mgr_csv_secret", "ManagerPass123!");

    await new Promise<void>((resolve, reject) => {
      const req = http.request(
        {
          hostname: "127.0.0.1",
          port: srv.port,
          path: "/api/reports/bills.csv?scope=all&fromDate=2026-12-01&toDate=2026-12-09",
          method: "GET",
          headers: { cookie: mgrCookie },
        },
        (res) => {
          expect(res.statusCode).toBe(200);
          res.once("data", async () => {
            await chunk1Promise;
            req.destroy();
            await new Promise((r) => setTimeout(r, 30));
            releaseChunk1();
            resolve();
          });
        },
      );
      req.on("error", (err) => {
        // ECONNRESET after req.destroy() is expected
        if ((err as NodeJS.ErrnoException).code !== "ECONNRESET") {
          reject(err);
        }
      });
      req.end();
    });

    // Wait briefly for server close handler & finally cleanup
    await new Promise<void>((resolve) => {
      const poll = () => {
        if (tracker.getOpenCount() === 0) {
          resolve();
        } else {
          setTimeout(poll, 10);
        }
      };
      poll();
    });

    expect(maxChunkSeen).toBe(1);
    expect(tracker.getOpenCount()).toBe(0);

    const abortedCount = (
      db
        .prepare("SELECT COUNT(*) AS count FROM audit_log WHERE action = 'report.export_aborted'")
        .get() as { count: number }
    ).count;
    expect(abortedCount).toBe(0);

    // Slot was released: another export succeeds immediately
    pauseFirstExport = false;
    const afterRes = await fetch(
      `${srv.baseUrl}/api/reports/bills.csv?scope=all&fromDate=2026-12-01&toDate=2026-12-09`,
      { headers: { cookie: mgrCookie } },
    );
    expect(afterRes.status).toBe(200);
    expect(parseStrictCrlfCsv(await readResponseUtf8WithBom(afterRes))).toHaveLength(
      41,
    );
    expect(tracker.getOpenCount()).toBe(0);
  });

  it("enforces the 60-second export deadline (503 before bytes; mid-stream socket destroy, single safe warning log, and report.export_aborted audit)", async () => {
    let currentNowMs = Date.parse("2026-12-09T10:00:00Z");
    const { db, seeded } = setupTestDb(currentNowMs);
    const tracker = createTrackedSnapshotFactory(db);
    const warnLogs: string[] = [];

    const insertTx = db.prepare(
      `INSERT INTO transactions (
        reference, idempotency_key, branch_id, reservation_id, doctor_id, business_date,
        amount, patient_source, clinic_rate_bp, platform_rate_bp, doctor_rate_bp,
        clinic_amount, platform_amount, doctor_amount, payment_method, created_by, created_at
      ) VALUES (?, ?, ?, NULL, ?, '2026-12-01', 100, 'clinic', 3000, 0, 7000, 30, 0, 70, 'cash', ?, '2026-12-01T10:00:00+02:00')`,
    );
    db.transaction(() => {
      for (let i = 1; i <= 25; i += 1) {
        const padded = String(i).padStart(4, "0");
        insertTx.run(
          `BR1-INV-2026-${padded}`,
          `23232323-2323-4232-8232-23232323${padded}`,
          seeded.branch1Id,
          seeded.doc1AId,
          seeded.recId,
        );
      }
    })();

    // 1. Pre-bytes expiration -> 503 EXPORT_TIMEOUT
    let advanceInSnapshot = true;
    const { srv: preBytesSrv } = await bootApp(db, {
      now: () => new Date(currentNowMs),
      logWarn: (line) => warnLogs.push(line),
      snapshotReaderFactory: () => {
        const snap = tracker.factory();
        if (advanceInSnapshot) {
          currentNowMs += 60_000;
        }
        return snap;
      },
    });

    const mgrCookiePre = await loginAs(
      preBytesSrv.baseUrl,
      "mgr_csv_secret",
      "ManagerPass123!",
    );
    const auditBeforePre = (
      db.prepare("SELECT COUNT(*) AS count FROM audit_log").get() as { count: number }
    ).count;

    const timeoutPreRes = await fetch(
      `${preBytesSrv.baseUrl}/api/reports/bills.csv?scope=all&fromDate=2026-12-01&toDate=2026-12-09`,
      { headers: { cookie: mgrCookiePre } },
    );
    expect(timeoutPreRes.status).toBe(503);
    expect(timeoutPreRes.headers.get("content-type")).toContain("application/json");
    expect(
      ((await timeoutPreRes.json()) as { error: { code: string } }).error.code,
    ).toBe("EXPORT_TIMEOUT");
    expect(tracker.getOpenCount()).toBe(0);
    expect(
      (
        db.prepare("SELECT COUNT(*) AS count FROM audit_log").get() as { count: number }
      ).count,
    ).toBe(auditBeforePre);

    // 2. Mid-stream expiration -> destroys socket (not clean EOF), logs 1 safe warning, writes report.export_aborted
    advanceInSnapshot = false;
    const { srv: midStreamSrv } = await bootApp(db, {
      now: () => new Date(currentNowMs),
      logWarn: (line) => warnLogs.push(line),
      snapshotReaderFactory: tracker.factory,
      exportChunkSize: 10,
      onBeforeExportChunk: ({ chunkIndex }) => {
        if (chunkIndex === 1) {
          currentNowMs += 61_000;
        }
      },
    });

    const mgrCookieMid = await loginAs(
      midStreamSrv.baseUrl,
      "mgr_csv_secret",
      "ManagerPass123!",
    );

    const midTransferOutcome = await new Promise<"aborted" | "clean_end">(
      (resolve) => {
        const req = http.request(
          {
            hostname: "127.0.0.1",
            port: midStreamSrv.port,
            path: `/api/reports/bills.csv?branchId=${seeded.branch1Id}&fromDate=2026-12-01&toDate=2026-12-09`,
            method: "GET",
            headers: { cookie: mgrCookieMid },
          },
          (res) => {
            expect(res.statusCode).toBe(200);
            res.on("data", () => {
              // consume partial stream
            });
            res.on("end", () => {
              resolve(res.complete ? "clean_end" : "aborted");
            });
            res.on("close", () => {
              if (!res.complete) {
                resolve("aborted");
              }
            });
            res.on("error", () => {
              resolve("aborted");
            });
          },
        );
        req.on("error", () => {
          resolve("aborted");
        });
        req.end();
      },
    );

    expect(midTransferOutcome).toBe("aborted");
    expect(tracker.getOpenCount()).toBe(0);

    expect(warnLogs).toHaveLength(1);
    expect(warnLogs[0]).toContain("report=bills");
    expect(warnLogs[0]).toContain("elapsedSeconds=61");
    expect(warnLogs[0]).not.toContain("North Clinic");
    expect(warnLogs[0]).not.toContain("Dr. Nadia");
    expect(warnLogs[0]).not.toContain("BR1-INV");

    const abortedRows = db
      .prepare(
        "SELECT user_id, action, entity, entity_id, details FROM audit_log WHERE action = 'report.export_aborted'",
      )
      .all() as Array<{
      user_id: number;
      action: string;
      entity: string;
      entity_id: string | null;
      details: string;
    }>;
    expect(abortedRows).toHaveLength(1);
    expect(abortedRows[0]!.user_id).toBe(seeded.managerId);
    expect(abortedRows[0]!.entity).toBe("report");
    expect(abortedRows[0]!.entity_id).toBeNull();
    expect(JSON.parse(abortedRows[0]!.details)).toEqual({
      report: "bills",
      scope: "branch",
      branchId: seeded.branch1Id,
      rowsSent: 10,
    });

    // Slot is still free after timeout
    const afterTimeoutRes = await fetch(
      `${midStreamSrv.baseUrl}/api/reports/payouts.csv?scope=all&fromDate=2026-12-01&toDate=2026-12-09`,
      { headers: { cookie: mgrCookieMid } },
    );
    expect(afterTimeoutRes.status).toBe(200);
    await afterTimeoutRes.text();
    expect(tracker.getOpenCount()).toBe(0);
  });

  it("honours response stream backpressure by waiting for drain before reading the next chunk", async () => {
    const currentNowMs = Date.parse("2026-12-09T10:00:00Z");
    const { db, seeded } = setupTestDb(currentNowMs);
    const tracker = createTrackedSnapshotFactory(db);

    const insertTx = db.prepare(
      `INSERT INTO transactions (
        reference, idempotency_key, branch_id, reservation_id, doctor_id, business_date,
        amount, patient_source, clinic_rate_bp, platform_rate_bp, doctor_rate_bp,
        clinic_amount, platform_amount, doctor_amount, payment_method, created_by, created_at
      ) VALUES (?, ?, ?, NULL, ?, '2026-12-01', 100, 'clinic', 3000, 0, 7000, 30, 0, 70, 'cash', ?, '2026-12-01T10:00:00+02:00')`,
    );
    db.transaction(() => {
      for (let i = 1; i <= 15; i += 1) {
        const padded = String(i).padStart(4, "0");
        insertTx.run(
          `BR1-INV-2026-${padded}`,
          `34343434-3434-4343-8343-34343434${padded}`,
          seeded.branch1Id,
          seeded.doc1AId,
          seeded.recId,
        );
      }
    })();

    const events: string[] = [];
    let drainResolved = false;

    const { createReportsRouter } = await import("./reports.js");
    const express = (await import("express")).default;
    const standalone = express();
    standalone.use((req, res, next) => {
      req.auth = {
        user: {
          id: seeded.managerId,
          username: "mgr_csv_secret",
          fullName: "Manager Secret FullName",
          role: "manager",
          defaultBranchId: null,
          mustChangePassword: false,
        },
        session: {
          id: 1,
          userId: seeded.managerId,
          createdAt: "2026-12-09T10:00:00+02:00",
          lastActivityAt: "2026-12-09T10:00:00+02:00",
          idleExpiresAt: "2026-12-09T10:30:00+02:00",
          absoluteExpiresAt: "2026-12-09T22:00:00+02:00",
        },
        allowedBranches: [],
        allowedBranchIds: new Set([seeded.branch1Id, seeded.branch2Id, seeded.branch3Id]),
      };

      let writeCalls = 0;
      const origWrite = res.write.bind(res);
      res.write = ((chunk: unknown, ...rest: unknown[]) => {
        writeCalls += 1;
        origWrite(chunk as string, ...(rest as [BufferEncoding]));
        // Write #1 is BOM+header, Write #2 is chunk 0 -> signal backpressure
        if (writeCalls === 2) {
          events.push("backpressure:paused");
          setTimeout(() => {
            drainResolved = true;
            events.push("backpressure:drain");
            res.emit("drain");
          }, 30);
          return false;
        }
        return true;
      }) as typeof res.write;
      next();
    });
    standalone.use(
      "/api/reports",
      createReportsRouter({
        db,
        now: () => new Date(currentNowMs),
        snapshotReaderFactory: tracker.factory,
        exportChunkSize: 5,
        onBeforeExportChunk: ({ chunkIndex }) => {
          events.push(`chunk:${chunkIndex}`);
          if (chunkIndex === 1) {
            expect(drainResolved).toBe(true);
          }
        },
      }),
    );

    const srv = await startTestServer(standalone);
    servers.push(srv);

    const res = await fetch(
      `${srv.baseUrl}/api/reports/bills.csv?scope=all&fromDate=2026-12-01&toDate=2026-12-09`,
    );
    expect(res.status).toBe(200);
    expect(parseStrictCrlfCsv(await readResponseUtf8WithBom(res))).toHaveLength(16);
    expect(events.indexOf("backpressure:drain")).toBeGreaterThan(
      events.indexOf("backpressure:paused"),
    );
    expect(events.indexOf("chunk:1")).toBeGreaterThan(
      events.indexOf("backpressure:drain"),
    );
    expect(tracker.getOpenCount()).toBe(0);
  });

  it("fails cleanly with a clear error when booted on an :memory: database", async () => {
    const memDb = openDatabase(":memory:");
    openDbs.push(memDb);
    runMigrations(memDb, resolveDefaultMigrationsDir());

    const currentNowMs = Date.parse("2026-12-09T10:00:00Z");
    const nowIso = formatCairoIsoTimestamp(new Date(currentNowMs));
    memDb
      .prepare(
        `INSERT INTO users (username, full_name, password_hash, role, branch_id, active, must_change_password, created_at, updated_at)
         VALUES ('mgr_mem', 'Manager Mem', 'fast:ManagerPass123!', 'manager', NULL, 1, 0, ?, ?)`,
      )
      .run(nowIso, nowIso);

    const errorLogs: string[] = [];
    const { srv } = await bootApp(memDb, {
      now: () => new Date(currentNowMs),
      logError: (line) => errorLogs.push(line),
    });

    const mgrCookie = await loginAs(srv.baseUrl, "mgr_mem", "ManagerPass123!");
    const res = await fetch(
      `${srv.baseUrl}/api/reports/bills.csv?scope=all&fromDate=2026-12-01&toDate=2026-12-09`,
      { headers: { cookie: mgrCookie } },
    );
    expect(res.status).toBe(500);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(errorLogs.some((line) => line.includes(IN_MEMORY_SNAPSHOT_ERROR_MESSAGE))).toBe(
      true,
    );
  });

  it("uses bounded index seeks without full-scanning transactions or doctor_payouts (EXPLAIN QUERY PLAN)", () => {
    const currentNowMs = Date.parse("2026-12-09T10:00:00Z");
    const { db, seeded } = setupTestDb(currentNowMs);

    const queries = [
      buildBillsCsvQueries({
        scope: "all",
        branchId: null,
        fromDate: "2026-12-01",
        toDate: "2026-12-09",
      }),
      buildBillsCsvQueries({
        scope: "branch",
        branchId: seeded.branch1Id,
        fromDate: "2026-12-01",
        toDate: "2026-12-09",
      }),
      buildPayoutsCsvQueries({
        scope: "all",
        branchId: null,
        fromDate: "2026-12-01",
        toDate: "2026-12-09",
      }),
      buildPayoutsCsvQueries({
        scope: "branch",
        branchId: seeded.branch1Id,
        fromDate: "2026-12-01",
        toDate: "2026-12-09",
      }),
    ];

    for (const plan of queries) {
      for (const stmt of [plan.count, plan.rows]) {
        const rows = db
          .prepare(`EXPLAIN QUERY PLAN ${stmt.sql}`)
          .all(...stmt.params) as Array<{ detail: string }>;
        const details = rows.map((r) => r.detail).join("\n");
        expect(details).not.toMatch(/\bSCAN\s+(transactions|t|doctor_payouts|p)\b/);
      }
    }
  });

  it("commits report.exported with entity_id NULL and exact details keys before the very first res.write byte for both bills.csv and payouts.csv", async () => {
    const currentNowMs = Date.parse("2026-12-09T10:00:00Z");
    const { db, seeded } = setupTestDb(currentNowMs);
    const tracker = createTrackedSnapshotFactory(db);

    db.prepare(
      `INSERT INTO transactions (
        reference, idempotency_key, branch_id, reservation_id, doctor_id, business_date,
        amount, patient_source, clinic_rate_bp, platform_rate_bp, doctor_rate_bp,
        clinic_amount, platform_amount, doctor_amount, payment_method, created_by, created_at
      ) VALUES ('BR1-INV-2026-0001', '45454545-4545-4454-8454-454545454541', ?, NULL, ?, '2026-12-01', 100, 'clinic', 3000, 0, 7000, 30, 0, 70, 'cash', ?, '2026-12-01T10:00:00+02:00')`,
    ).run(seeded.branch1Id, seeded.doc1AId, seeded.recId);

    db.prepare(
      `INSERT INTO doctor_payouts (
        reference, idempotency_key, branch_id, doctor_id, for_date, amount, method, created_by, created_at
      ) VALUES ('BR1-PAY-2026-0001', '45454545-4545-4454-8454-454545454542', ?, ?, '2026-12-01', 70, 'cash', ?, '2026-12-01T11:00:00+02:00')`,
    ).run(seeded.branch1Id, seeded.doc1AId, seeded.recId);

    const seenBeforeFirstByte: Array<{
      report: string;
      rows: Array<{ entity_id: string | null; details: string; user_id: number }>;
    }> = [];

    const { createReportsRouter } = await import("./reports.js");
    const express = (await import("express")).default;
    const standalone = express();
    standalone.use((req, res, next) => {
      req.auth = {
        user: {
          id: seeded.managerId,
          username: "mgr_csv_secret",
          fullName: "Manager Secret FullName",
          role: "manager",
          defaultBranchId: null,
          mustChangePassword: false,
        },
        session: {
          id: 1,
          userId: seeded.managerId,
          createdAt: "2026-12-09T10:00:00+02:00",
          lastActivityAt: "2026-12-09T10:00:00+02:00",
          idleExpiresAt: "2026-12-09T10:30:00+02:00",
          absoluteExpiresAt: "2026-12-09T22:00:00+02:00",
        },
        allowedBranches: [],
        allowedBranchIds: new Set([seeded.branch1Id, seeded.branch2Id, seeded.branch3Id]),
      };

      let writeCount = 0;
      const origWrite = res.write.bind(res);
      res.write = ((chunk: unknown, ...rest: unknown[]) => {
        writeCount += 1;
        if (writeCount === 1) {
          const rows = db
            .prepare(
              "SELECT user_id, entity_id, details FROM audit_log WHERE action = 'report.exported' ORDER BY id ASC",
            )
            .all() as Array<{
            user_id: number;
            entity_id: string | null;
            details: string;
          }>;
          seenBeforeFirstByte.push({
            report: req.path.includes("payouts") ? "payouts" : "bills",
            rows,
          });
        }
        return origWrite(chunk as string, ...(rest as [BufferEncoding]));
      }) as typeof res.write;
      next();
    });
    standalone.use(
      "/api/reports",
      createReportsRouter({
        db,
        now: () => new Date(currentNowMs),
        snapshotReaderFactory: tracker.factory,
      }),
    );

    const srv = await startTestServer(standalone);
    servers.push(srv);

    const billsRes = await fetch(
      `${srv.baseUrl}/api/reports/bills.csv?scope=all&fromDate=2026-12-01&toDate=2026-12-09`,
    );
    expect(billsRes.status).toBe(200);
    expect(parseStrictCrlfCsv(await readResponseUtf8WithBom(billsRes))).toHaveLength(2);

    const payoutsRes = await fetch(
      `${srv.baseUrl}/api/reports/payouts.csv?branchId=${seeded.branch1Id}&fromDate=2026-12-01&toDate=2026-12-09`,
    );
    expect(payoutsRes.status).toBe(200);
    expect(parseStrictCrlfCsv(await readResponseUtf8WithBom(payoutsRes))).toHaveLength(2);

    expect(seenBeforeFirstByte).toHaveLength(2);
    expect(seenBeforeFirstByte[0]!.report).toBe("bills");
    expect(seenBeforeFirstByte[0]!.rows).toHaveLength(1);
    expect(seenBeforeFirstByte[0]!.rows[0]!.user_id).toBe(seeded.managerId);
    expect(seenBeforeFirstByte[0]!.rows[0]!.entity_id).toBeNull();
    expect(JSON.parse(seenBeforeFirstByte[0]!.rows[0]!.details)).toEqual({
      report: "bills",
      scope: "all",
      branchId: null,
      rowCount: 1,
    });

    expect(seenBeforeFirstByte[1]!.report).toBe("payouts");
    expect(seenBeforeFirstByte[1]!.rows).toHaveLength(2);
    expect(seenBeforeFirstByte[1]!.rows[1]!.user_id).toBe(seeded.managerId);
    expect(seenBeforeFirstByte[1]!.rows[1]!.entity_id).toBeNull();
    expect(JSON.parse(seenBeforeFirstByte[1]!.rows[1]!.details)).toEqual({
      report: "payouts",
      scope: "branch",
      branchId: seeded.branch1Id,
      rowCount: 1,
    });
    expect(tracker.getOpenCount()).toBe(0);
  });

  it("handles mid-stream stream error by writing one report.export_aborted entry, logging one safe warning, closing snapshot, and releasing slot", async () => {
    const currentNowMs = Date.parse("2026-12-09T10:00:00Z");
    const { db, seeded } = setupTestDb(currentNowMs);
    const tracker = createTrackedSnapshotFactory(db);
    const warnLogs: string[] = [];

    const insertTx = db.prepare(
      `INSERT INTO transactions (
        reference, idempotency_key, branch_id, reservation_id, doctor_id, business_date,
        amount, patient_source, clinic_rate_bp, platform_rate_bp, doctor_rate_bp,
        clinic_amount, platform_amount, doctor_amount, payment_method, created_by, created_at
      ) VALUES (?, ?, ?, NULL, ?, '2026-12-01', 100, 'clinic', 3000, 0, 7000, 30, 0, 70, 'cash', ?, '2026-12-01T10:00:00+02:00')`,
    );
    db.transaction(() => {
      for (let i = 1; i <= 15; i += 1) {
        const padded = String(i).padStart(4, "0");
        insertTx.run(
          `BR1-INV-2026-${padded}`,
          `56565656-5656-4565-8565-56565656${padded}`,
          seeded.branch1Id,
          seeded.doc1AId,
          seeded.recId,
        );
      }
    })();

    let activeRes: import("express").Response | null = null;
    let triggerStreamError = true;

    const { createReportsRouter } = await import("./reports.js");
    const express = (await import("express")).default;
    const standalone = express();
    standalone.use((req, res, next) => {
      activeRes = res;
      req.auth = {
        user: {
          id: seeded.managerId,
          username: "mgr_csv_secret",
          fullName: "Manager Secret FullName",
          role: "manager",
          defaultBranchId: null,
          mustChangePassword: false,
        },
        session: {
          id: 1,
          userId: seeded.managerId,
          createdAt: "2026-12-09T10:00:00+02:00",
          lastActivityAt: "2026-12-09T10:00:00+02:00",
          idleExpiresAt: "2026-12-09T10:30:00+02:00",
          absoluteExpiresAt: "2026-12-09T22:00:00+02:00",
        },
        allowedBranches: [],
        allowedBranchIds: new Set([seeded.branch1Id, seeded.branch2Id, seeded.branch3Id]),
      };
      next();
    });
    standalone.use(
      "/api/reports",
      createReportsRouter({
        db,
        now: () => new Date(currentNowMs),
        logWarn: (line) => warnLogs.push(line),
        snapshotReaderFactory: tracker.factory,
        exportChunkSize: 5,
        onBeforeExportChunk: ({ chunkIndex }) => {
          if (triggerStreamError && chunkIndex === 1) {
            triggerStreamError = false;
            activeRes?.destroy(new Error("Simulated stream failure"));
          }
        },
      }),
    );

    const srv = await startTestServer(standalone);
    servers.push(srv);

    const outcome = await new Promise<"aborted" | "clean_end">((resolve) => {
      const req = http.request(
        {
          hostname: "127.0.0.1",
          port: srv.port,
          path: "/api/reports/bills.csv?scope=all&fromDate=2026-12-01&toDate=2026-12-09",
          method: "GET",
        },
        (res) => {
          res.on("data", () => {});
          res.on("end", () => resolve(res.complete ? "clean_end" : "aborted"));
          res.on("close", () => {
            if (!res.complete) resolve("aborted");
          });
          res.on("error", () => resolve("aborted"));
        },
      );
      req.on("error", () => resolve("aborted"));
      req.end();
    });

    expect(outcome).toBe("aborted");

    await new Promise<void>((resolve) => {
      const poll = () => {
        if (tracker.getOpenCount() === 0) resolve();
        else setTimeout(poll, 10);
      };
      poll();
    });

    expect(tracker.getOpenCount()).toBe(0);
    expect(warnLogs).toHaveLength(1);
    expect(warnLogs[0]).toContain("report=bills");
    expect(warnLogs[0]).toContain("elapsedSeconds=");
    expect(warnLogs[0]).not.toContain("Simulated stream failure");
    expect(warnLogs[0]).not.toContain("Dr. Nadia");
    expect(warnLogs[0]).not.toContain("BR1-INV");

    const abortedRows = db
      .prepare(
        "SELECT user_id, entity, entity_id, details FROM audit_log WHERE action = 'report.export_aborted'",
      )
      .all() as Array<{
      user_id: number;
      entity: string;
      entity_id: string | null;
      details: string;
    }>;
    expect(abortedRows).toHaveLength(1);
    expect(abortedRows[0]!.user_id).toBe(seeded.managerId);
    expect(abortedRows[0]!.entity).toBe("report");
    expect(abortedRows[0]!.entity_id).toBeNull();
    expect(JSON.parse(abortedRows[0]!.details)).toEqual({
      report: "bills",
      scope: "all",
      branchId: null,
      rowsSent: 5,
    });

    // Follow-up export succeeds (slot released)
    const afterRes = await fetch(
      `${srv.baseUrl}/api/reports/bills.csv?scope=all&fromDate=2026-12-01&toDate=2026-12-09`,
    );
    expect(afterRes.status).toBe(200);
    expect(parseStrictCrlfCsv(await readResponseUtf8WithBom(afterRes))).toHaveLength(16);
    expect(tracker.getOpenCount()).toBe(0);
  });

  it("resolves races with first-cause-wins between deadline and stream error in both orders, and writes no audit entry on clean client disconnect", async () => {
    let currentNowMs = Date.parse("2026-12-09T10:00:00Z");
    const { db, seeded } = setupTestDb(currentNowMs);
    const tracker = createTrackedSnapshotFactory(db);
    const warnLogs: string[] = [];

    const insertTx = db.prepare(
      `INSERT INTO transactions (
        reference, idempotency_key, branch_id, reservation_id, doctor_id, business_date,
        amount, patient_source, clinic_rate_bp, platform_rate_bp, doctor_rate_bp,
        clinic_amount, platform_amount, doctor_amount, payment_method, created_by, created_at
      ) VALUES (?, ?, ?, NULL, ?, '2026-12-01', 100, 'clinic', 3000, 0, 7000, 30, 0, 70, 'cash', ?, '2026-12-01T10:00:00+02:00')`,
    );
    db.transaction(() => {
      for (let i = 1; i <= 20; i += 1) {
        const padded = String(i).padStart(4, "0");
        insertTx.run(
          `BR1-INV-2026-${padded}`,
          `67676767-6767-4676-8676-67676767${padded}`,
          seeded.branch1Id,
          seeded.doc1AId,
          seeded.recId,
        );
      }
    })();

    type RaceMode = "deadline_then_error" | "error_then_deadline" | "clean_disconnect" | "none";
    let mode: RaceMode = "deadline_then_error";
    let activeRes: import("express").Response | null = null;
    let disconnectChunk1Reached!: () => void;
    let releaseDisconnectChunk1!: () => void;
    let disconnectChunk1Promise = new Promise<void>((resolve) => {
      disconnectChunk1Reached = resolve;
    });

    const { createReportsRouter } = await import("./reports.js");
    const express = (await import("express")).default;
    const standalone = express();
    standalone.use((req, res, next) => {
      activeRes = res;
      const origDestroy = res.destroy.bind(res);
      res.destroy = ((err?: Error) => {
        // When deadline triggers destroy(), emit a late 'error' event right after
        if (mode === "deadline_then_error" && !err) {
          res.emit("error", new Error("Late error after deadline"));
        }
        return origDestroy(err);
      }) as typeof res.destroy;

      req.auth = {
        user: {
          id: seeded.managerId,
          username: "mgr_csv_secret",
          fullName: "Manager Secret FullName",
          role: "manager",
          defaultBranchId: null,
          mustChangePassword: false,
        },
        session: {
          id: 1,
          userId: seeded.managerId,
          createdAt: "2026-12-09T10:00:00+02:00",
          lastActivityAt: "2026-12-09T10:00:00+02:00",
          idleExpiresAt: "2026-12-09T10:30:00+02:00",
          absoluteExpiresAt: "2026-12-09T22:00:00+02:00",
        },
        allowedBranches: [],
        allowedBranchIds: new Set([seeded.branch1Id, seeded.branch2Id, seeded.branch3Id]),
      };
      next();
    });
    standalone.use(
      "/api/reports",
      createReportsRouter({
        db,
        now: () => new Date(currentNowMs),
        logWarn: (line) => warnLogs.push(line),
        snapshotReaderFactory: tracker.factory,
        exportChunkSize: 5,
        onBeforeExportChunk: async ({ chunkIndex }) => {
          if (chunkIndex !== 1) return;
          if (mode === "deadline_then_error") {
            currentNowMs += 61_000;
          } else if (mode === "error_then_deadline") {
            const closeEmitted = new Promise<void>((resolve) => {
              activeRes?.once("close", () => resolve());
            });
            activeRes?.destroy(new Error("Early stream error"));
            await closeEmitted;
            currentNowMs += 61_000;
          } else if (mode === "clean_disconnect") {
            disconnectChunk1Reached();
            await new Promise<void>((resolve) => {
              releaseDisconnectChunk1 = resolve;
            });
          }
        },
      }),
    );

    const srv = await startTestServer(standalone);
    servers.push(srv);

    const runAbortedRequest = () =>
      new Promise<void>((resolve) => {
        const req = http.request(
          {
            hostname: "127.0.0.1",
            port: srv.port,
            path: "/api/reports/bills.csv?scope=all&fromDate=2026-12-01&toDate=2026-12-09",
            method: "GET",
          },
          (res) => {
            res.on("data", () => {});
            res.on("end", () => resolve());
            res.on("close", () => resolve());
            res.on("error", () => resolve());
          },
        );
        req.on("error", () => resolve());
        req.end();
      });

    // Case A: deadline fires first, late error follows -> exactly 1 "timed out" abort
    mode = "deadline_then_error";
    await runAbortedRequest();
    await new Promise((r) => setTimeout(r, 20));
    expect(warnLogs).toHaveLength(1);
    expect(warnLogs[0]).toContain("timed out");
    expect(tracker.getOpenCount()).toBe(0);
    expect(
      (
        db
          .prepare("SELECT COUNT(*) AS count FROM audit_log WHERE action = 'report.export_aborted'")
          .get() as { count: number }
      ).count,
    ).toBe(1);

    // Case B: error fires first, deadline advances after -> exactly 1 "stream error" abort
    mode = "error_then_deadline";
    await runAbortedRequest();
    await new Promise((r) => setTimeout(r, 20));
    expect(warnLogs).toHaveLength(2);
    expect(warnLogs[1]).toContain("stream error");
    expect(tracker.getOpenCount()).toBe(0);
    expect(
      (
        db
          .prepare("SELECT COUNT(*) AS count FROM audit_log WHERE action = 'report.export_aborted'")
          .get() as { count: number }
      ).count,
    ).toBe(2);

    // Case C: clean client disconnect with no error -> 0 new abort entries, 0 new warnings
    mode = "clean_disconnect";
    disconnectChunk1Promise = new Promise<void>((resolve) => {
      disconnectChunk1Reached = resolve;
    });
    await new Promise<void>((resolve) => {
      const req = http.request(
        {
          hostname: "127.0.0.1",
          port: srv.port,
          path: "/api/reports/bills.csv?scope=all&fromDate=2026-12-01&toDate=2026-12-09",
          method: "GET",
        },
        (res) => {
          res.once("data", async () => {
            await disconnectChunk1Promise;
            req.destroy();
            await new Promise((r) => setTimeout(r, 30));
            releaseDisconnectChunk1();
            resolve();
          });
        },
      );
      req.on("error", () => resolve());
      req.end();
    });
    await new Promise<void>((resolve) => {
      const poll = () => {
        if (tracker.getOpenCount() === 0) resolve();
        else setTimeout(poll, 10);
      };
      poll();
    });
    expect(warnLogs).toHaveLength(2);
    expect(
      (
        db
          .prepare("SELECT COUNT(*) AS count FROM audit_log WHERE action = 'report.export_aborted'")
          .get() as { count: number }
      ).count,
    ).toBe(2);

    // Follow-up export succeeds cleanly
    mode = "none";
    const okRes = await fetch(
      `${srv.baseUrl}/api/reports/bills.csv?scope=all&fromDate=2026-12-01&toDate=2026-12-09`,
    );
    expect(okRes.status).toBe(200);
    expect(parseStrictCrlfCsv(await readResponseUtf8WithBom(okRes))).toHaveLength(21);
    expect(tracker.getOpenCount()).toBe(0);
  });

  it("swallows abort-audit write failures cleanly, logs a safe warning without data, and releases snapshot and slot", async () => {
    const currentNowMs = Date.parse("2026-12-09T10:00:00Z");
    const { db, seeded } = setupTestDb(currentNowMs);
    const tracker = createTrackedSnapshotFactory(db);
    const warnLogs: string[] = [];

    const insertTx = db.prepare(
      `INSERT INTO transactions (
        reference, idempotency_key, branch_id, reservation_id, doctor_id, business_date,
        amount, patient_source, clinic_rate_bp, platform_rate_bp, doctor_rate_bp,
        clinic_amount, platform_amount, doctor_amount, payment_method, created_by, created_at
      ) VALUES (?, ?, ?, NULL, ?, '2026-12-01', 100, 'clinic', 3000, 0, 7000, 30, 0, 70, 'cash', ?, '2026-12-01T10:00:00+02:00')`,
    );
    db.transaction(() => {
      for (let i = 1; i <= 15; i += 1) {
        const padded = String(i).padStart(4, "0");
        insertTx.run(
          `BR1-INV-2026-${padded}`,
          `78787878-7878-4787-8787-78787878${padded}`,
          seeded.branch1Id,
          seeded.doc1AId,
          seeded.recId,
        );
      }
    })();

    const { writeAuditLog } = await import("../db/audit.js");
    const { createReportsRouter } = await import("./reports.js");
    const express = (await import("express")).default;
    const standalone = express();
    let activeRes: import("express").Response | null = null;
    let shouldDestroy = true;

    standalone.use((req, res, next) => {
      activeRes = res;
      req.auth = {
        user: {
          id: seeded.managerId,
          username: "mgr_csv_secret",
          fullName: "Manager Secret FullName",
          role: "manager",
          defaultBranchId: null,
          mustChangePassword: false,
        },
        session: {
          id: 1,
          userId: seeded.managerId,
          createdAt: "2026-12-09T10:00:00+02:00",
          lastActivityAt: "2026-12-09T10:00:00+02:00",
          idleExpiresAt: "2026-12-09T10:30:00+02:00",
          absoluteExpiresAt: "2026-12-09T22:00:00+02:00",
        },
        allowedBranches: [],
        allowedBranchIds: new Set([seeded.branch1Id, seeded.branch2Id, seeded.branch3Id]),
      };
      next();
    });
    standalone.use(
      "/api/reports",
      createReportsRouter({
        db,
        now: () => new Date(currentNowMs),
        logWarn: (line) => warnLogs.push(line),
        snapshotReaderFactory: tracker.factory,
        exportChunkSize: 5,
        auditWriter: (txDb, entry, opts) => {
          if (entry.action === "report.export_aborted") {
            throw new Error("SecretDBFailureDetails");
          }
          return writeAuditLog(txDb, entry, opts);
        },
        onBeforeExportChunk: ({ chunkIndex }) => {
          if (shouldDestroy && chunkIndex === 1) {
            shouldDestroy = false;
            activeRes?.destroy(new Error("Stream failure"));
          }
        },
      }),
    );

    const srv = await startTestServer(standalone);
    servers.push(srv);

    await new Promise<void>((resolve) => {
      const req = http.request(
        {
          hostname: "127.0.0.1",
          port: srv.port,
          path: "/api/reports/bills.csv?scope=all&fromDate=2026-12-01&toDate=2026-12-09",
          method: "GET",
        },
        (res) => {
          res.on("data", () => {});
          res.on("end", () => resolve());
          res.on("close", () => resolve());
          res.on("error", () => resolve());
        },
      );
      req.on("error", () => resolve());
      req.end();
    });

    await new Promise<void>((resolve) => {
      const poll = () => {
        if (tracker.getOpenCount() === 0) resolve();
        else setTimeout(poll, 10);
      };
      poll();
    });

    expect(tracker.getOpenCount()).toBe(0);
    expect(warnLogs).toHaveLength(2);
    expect(warnLogs[0]).toContain("report=bills");
    expect(warnLogs[1]).toContain("Failed to write report.export_aborted audit entry");
    for (const line of warnLogs) {
      expect(line).not.toContain("SecretDBFailureDetails");
      expect(line).not.toContain("Dr. Nadia");
      expect(line).not.toContain("BR1-INV");
    }

    // Slot was released even though abort-audit threw
    const followUpRes = await fetch(
      `${srv.baseUrl}/api/reports/bills.csv?scope=all&fromDate=2026-12-01&toDate=2026-12-09`,
    );
    expect(followUpRes.status).toBe(200);
    expect(parseStrictCrlfCsv(await readResponseUtf8WithBom(followUpRes))).toHaveLength(16);
    expect(tracker.getOpenCount()).toBe(0);
  });

  it("releases snapshot and export slot immediately after fetch AbortController abort so a second export can start immediately", async () => {
    const currentNowMs = Date.parse("2026-12-09T10:00:00Z");
    const { db, seeded } = setupTestDb(currentNowMs);
    const tracker = createTrackedSnapshotFactory(db);

    const insertTx = db.prepare(
      `INSERT INTO transactions (
        reference, idempotency_key, branch_id, reservation_id, doctor_id, business_date,
        amount, patient_source, clinic_rate_bp, platform_rate_bp, doctor_rate_bp,
        clinic_amount, platform_amount, doctor_amount, payment_method, created_by, created_at
      ) VALUES (?, ?, ?, NULL, ?, '2026-12-01', 100, 'clinic', 3000, 0, 7000, 30, 0, 70, 'cash', ?, '2026-12-01T10:00:00+02:00')`,
    );
    const insertPayout = db.prepare(
      `INSERT INTO doctor_payouts (
        reference, idempotency_key, branch_id, doctor_id, for_date,
        amount, method, created_by, created_at
      ) VALUES (?, ?, ?, ?, '2026-12-01', 50, 'cash', ?, '2026-12-01T11:00:00+02:00')`,
    );
    db.transaction(() => {
      for (let i = 1; i <= 15; i += 1) {
        const padded = String(i).padStart(4, "0");
        insertTx.run(
          `BR1-INV-2026-${padded}`,
          `89898989-8989-4898-8898-89898989${padded}`,
          seeded.branch1Id,
          seeded.doc1AId,
          seeded.recId,
        );
        insertPayout.run(
          `BR1-PAY-2026-${padded}`,
          `90909090-9090-4909-8909-90909090${padded}`,
          seeded.branch1Id,
          seeded.doc1AId,
          seeded.recId,
        );
      }
    })();

    const { createReportsRouter } = await import("./reports.js");
    const express = (await import("express")).default;
    const standalone = express();
    let chunk1Reached!: () => void;
    let chunk1Promise = new Promise<void>((resolve) => {
      chunk1Reached = resolve;
    });
    let releaseChunk1!: () => void;
    let holdOnChunk1 = false;

    standalone.use((req, _res, next) => {
      req.auth = {
        user: {
          id: seeded.managerId,
          username: "mgr_abort_check",
          fullName: "Manager Abort",
          role: "manager",
          defaultBranchId: null,
          mustChangePassword: false,
        },
        session: {
          id: 1,
          userId: seeded.managerId,
          createdAt: "2026-12-09T10:00:00+02:00",
          lastActivityAt: "2026-12-09T10:00:00+02:00",
          idleExpiresAt: "2026-12-09T10:30:00+02:00",
          absoluteExpiresAt: "2026-12-09T22:00:00+02:00",
        },
        allowedBranches: [],
        allowedBranchIds: new Set([seeded.branch1Id, seeded.branch2Id, seeded.branch3Id]),
      };
      next();
    });
    standalone.use(
      "/api/reports",
      createReportsRouter({
        db,
        now: () => new Date(currentNowMs),
        snapshotReaderFactory: tracker.factory,
        exportMaxConcurrent: 1,
        exportChunkSize: 5,
        onBeforeExportChunk: async ({ chunkIndex }) => {
          if (holdOnChunk1 && chunkIndex === 1) {
            chunk1Reached();
            await new Promise<void>((resolve) => {
              releaseChunk1 = resolve;
            });
          }
        },
      }),
    );

    const srv = await startTestServer(standalone);
    servers.push(srv);

    for (const endpoint of ["bills.csv", "payouts.csv"] as const) {
      holdOnChunk1 = true;
      chunk1Promise = new Promise<void>((resolve) => {
        chunk1Reached = resolve;
      });
      const abortController = new AbortController();
      const abortedFetchPromise = fetch(
        `${srv.baseUrl}/api/reports/${endpoint}?scope=all&fromDate=2026-12-01&toDate=2026-12-09`,
        { signal: abortController.signal },
      )
        .then(async (res) => {
          await res.text();
        })
        .catch((err: unknown) => err);

      await chunk1Promise;
      expect(tracker.getOpenCount()).toBe(1);

      abortController.abort();
      await abortedFetchPromise;
      releaseChunk1();

      await new Promise<void>((resolve) => {
        const poll = () => {
          if (tracker.getOpenCount() === 0) resolve();
          else setTimeout(poll, 10);
        };
        poll();
      });

      holdOnChunk1 = false;
      const immediateSecond = await fetch(
        `${srv.baseUrl}/api/reports/${endpoint}?scope=all&fromDate=2026-12-01&toDate=2026-12-09`,
      );
      expect(immediateSecond.status).toBe(200);
      expect(
        parseStrictCrlfCsv(await readResponseUtf8WithBom(immediateSecond)),
      ).toHaveLength(16);
      expect(tracker.getOpenCount()).toBe(0);
    }
  });
});

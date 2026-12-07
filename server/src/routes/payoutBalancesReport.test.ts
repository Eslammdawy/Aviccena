import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type Database from "better-sqlite3";
import type { Express } from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, disposeApp, type CreateAppOptions } from "../app.js";
import type { PasswordService } from "../auth/password.js";
import { openDatabase } from "../db/connection.js";
import { resolveDefaultMigrationsDir, runMigrations } from "../db/migrator.js";
import { formatCairoIsoTimestamp } from "../utils/time.js";
import {
  buildPayoutBalancesReportQueries,
  type PayoutBalanceAmountTotalsDto,
  type PayoutBalancesReportDateRowDto,
  type PayoutBalancesReportResponse,
} from "./reports.js";

const ALLOWED_ORIGIN = "http://localhost:5173";

interface RunningServer {
  baseUrl: string;
  close: () => Promise<void>;
}

interface SeededPayoutReportData {
  branch1Id: number;
  branch2Id: number;
  branch3Id: number;
  managerId: number;
  tempManagerId: number;
  recId: number;
  tempRecId: number;
  doc1AId: number;
  doc1BInactiveId: number;
  doc1VoidedReversedOnlyId: number;
  doc1ZeroShareId: number;
  doc1NoActivityId: number;
  doc2SameNameId: number;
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

function sumTotals(
  rows: readonly PayoutBalanceAmountTotalsDto[],
): PayoutBalanceAmountTotalsDto {
  return rows.reduce<PayoutBalanceAmountTotalsDto>(
    (acc, row) => ({
      owedAmount: acc.owedAmount + row.owedAmount,
      paidAmount: acc.paidAmount + row.paidAmount,
      outstandingAmount: acc.outstandingAmount + row.outstandingAmount,
      overpaidAmount: acc.overpaidAmount + row.overpaidAmount,
    }),
    {
      owedAmount: 0,
      paidAmount: 0,
      outstandingAmount: 0,
      overpaidAmount: 0,
    },
  );
}

function assertRowIdentity(row: PayoutBalanceAmountTotalsDto): void {
  expect(Number.isSafeInteger(row.owedAmount) && row.owedAmount >= 0).toBe(
    true,
  );
  expect(Number.isSafeInteger(row.paidAmount) && row.paidAmount >= 0).toBe(
    true,
  );
  expect(
    Number.isSafeInteger(row.outstandingAmount) && row.outstandingAmount >= 0,
  ).toBe(true);
  expect(
    Number.isSafeInteger(row.overpaidAmount) && row.overpaidAmount >= 0,
  ).toBe(true);
  expect(row.owedAmount - row.paidAmount).toBe(
    row.outstandingAmount - row.overpaidAmount,
  );
}

function assertReportIdentities(report: PayoutBalancesReportResponse): void {
  assertRowIdentity(report.totals);

  for (const branch of report.byBranch) {
    assertRowIdentity(branch);
  }

  for (const doctor of report.byDoctor) {
    assertRowIdentity(doctor);
    const positiveDates: string[] = [];
    for (let i = 0; i < doctor.dates.length; i += 1) {
      const dateRow: PayoutBalancesReportDateRowDto = doctor.dates[i]!;
      expect(dateRow.balanceAmount).not.toBe(0);
      expect(dateRow.owedAmount - dateRow.paidAmount).toBe(
        dateRow.balanceAmount,
      );
      if (i > 0) {
        expect(dateRow.date > doctor.dates[i - 1]!.date).toBe(true);
      }
      if (dateRow.balanceAmount > 0) {
        positiveDates.push(dateRow.date);
      }
    }
    expect(doctor.openDateCount).toBe(positiveDates.length);
    expect(doctor.oldestOpenDate).toBe(positiveDates[0] ?? null);
  }

  const expectedTotals: PayoutBalanceAmountTotalsDto = {
    owedAmount: report.totals.owedAmount,
    paidAmount: report.totals.paidAmount,
    outstandingAmount: report.totals.outstandingAmount,
    overpaidAmount: report.totals.overpaidAmount,
  };
  expect(sumTotals(report.byBranch)).toEqual(expectedTotals);
  expect(sumTotals(report.byDoctor)).toEqual(expectedTotals);
}

function assertExactReportKeys(report: PayoutBalancesReportResponse): void {
  const amountKeys = [
    "outstandingAmount",
    "overpaidAmount",
    "owedAmount",
    "paidAmount",
  ];

  expect(Object.keys(report).sort()).toEqual([
    "byBranch",
    "byDoctor",
    "period",
    "totals",
  ]);
  expect(Object.keys(report.period).sort()).toEqual([
    "branchId",
    "fromDate",
    "scope",
    "toDate",
  ]);
  expect(Object.keys(report.totals).sort()).toEqual(amountKeys);

  for (const row of report.byBranch) {
    expect(Object.keys(row).sort()).toEqual(
      [...amountKeys, "branchCode", "branchId", "branchName"].sort(),
    );
  }

  for (const row of report.byDoctor) {
    expect(Object.keys(row).sort()).toEqual(
      [
        ...amountKeys,
        "branchCode",
        "branchId",
        "dates",
        "doctorActive",
        "doctorId",
        "doctorName",
        "oldestOpenDate",
        "openDateCount",
      ].sort(),
    );
    for (const dateRow of row.dates) {
      expect(Object.keys(dateRow).sort()).toEqual([
        "balanceAmount",
        "date",
        "owedAmount",
        "paidAmount",
      ]);
    }
  }
}

function collectKeyShape(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.length > 0 ? [collectKeyShape(value[0])] : [];
  }
  if (typeof value === "object" && value !== null) {
    const entries = Object.keys(value)
      .sort()
      .map((key) => [
        key,
        collectKeyShape((value as Record<string, unknown>)[key]),
      ]);
    return Object.fromEntries(entries);
  }
  return typeof value;
}

describe("GET /api/reports/payout-balances", () => {
  const tempDirs: string[] = [];
  const openDbs: Database.Database[] = [];
  const servers: RunningServer[] = [];
  const apps: Express[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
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
    seeded: SeededPayoutReportData;
  } {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "avicenna-pay-rep-"));
    tempDirs.push(dir);
    const db = openDatabase(path.join(dir, "payout-reports.sqlite"));
    openDbs.push(db);
    runMigrations(db, resolveDefaultMigrationsDir());

    const ts = formatCairoIsoTimestamp(new Date(nowMs));

    // Insert out of alphabetical branchCode order to verify sorting by branchCode
    const branch2Id = Number(
      db
        .prepare(
          "INSERT INTO branches (code, name, created_at, updated_at) VALUES ('BR2', 'East Clinic', ?, ?)",
        )
        .run(ts, ts).lastInsertRowid,
    );
    const branch1Id = Number(
      db
        .prepare(
          "INSERT INTO branches (code, name, created_at, updated_at) VALUES ('BR1', 'North Clinic', ?, ?)",
        )
        .run(ts, ts).lastInsertRowid,
    );
    const branch3Id = Number(
      db
        .prepare(
          "INSERT INTO branches (code, name, created_at, updated_at) VALUES ('BR3', 'West Clinic', ?, ?)",
        )
        .run(ts, ts).lastInsertRowid,
    );

    const managerId = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, active, must_change_password, created_at, updated_at)
           VALUES ('mgr_pay_rep', 'Manager Payout Reports', 'fast:ManagerPass123!', 'manager', NULL, 1, 0, ?, ?)`,
        )
        .run(ts, ts).lastInsertRowid,
    );

    const tempManagerId = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, active, must_change_password, created_at, updated_at)
           VALUES ('mgr_temp_pay_rep', 'Temp Manager', 'fast:TempPass1234!', 'manager', NULL, 1, 1, ?, ?)`,
        )
        .run(ts, ts).lastInsertRowid,
    );

    const recId = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, active, must_change_password, created_at, updated_at)
           VALUES ('rec_pay_rep', 'Reception Payout Reports', 'fast:ReceptionPass123!', 'receptionist', ?, 1, 0, ?, ?)`,
        )
        .run(branch1Id, ts, ts).lastInsertRowid,
    );

    const tempRecId = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, active, must_change_password, created_at, updated_at)
           VALUES ('rec_temp_pay_rep', 'Temp Receptionist', 'fast:TempPass1234!', 'receptionist', ?, 1, 1, ?, ?)`,
        )
        .run(branch1Id, ts, ts).lastInsertRowid,
    );

    const doc1AId = Number(
      db
        .prepare(
          "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, 'Dr. Nadia Karim', 'Cardiology', 1, ?, ?)",
        )
        .run(branch1Id, ts, ts).lastInsertRowid,
    );
    const doc1BInactiveId = Number(
      db
        .prepare(
          "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, 'Dr. Omar Selim', 'Dermatology', 0, ?, ?)",
        )
        .run(branch1Id, ts, ts).lastInsertRowid,
    );
    const doc1VoidedReversedOnlyId = Number(
      db
        .prepare(
          "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, 'Dr. Voided Reversed Only', 'Pediatrics', 1, ?, ?)",
        )
        .run(branch1Id, ts, ts).lastInsertRowid,
    );
    const doc1ZeroShareId = Number(
      db
        .prepare(
          "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, 'Dr. Clinic Full Share', 'Orthopedics', 1, ?, ?)",
        )
        .run(branch1Id, ts, ts).lastInsertRowid,
    );
    const doc1NoActivityId = Number(
      db
        .prepare(
          "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, 'Dr. Idle No Activity', 'ENT', 1, ?, ?)",
        )
        .run(branch1Id, ts, ts).lastInsertRowid,
    );
    const doc2SameNameId = Number(
      db
        .prepare(
          "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, 'Dr. Nadia Karim', 'Cardiology', 1, ?, ?)",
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
        tempManagerId,
        recId,
        tempRecId,
        doc1AId,
        doc1BInactiveId,
        doc1VoidedReversedOnlyId,
        doc1ZeroShareId,
        doc1NoActivityId,
        doc2SameNameId,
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

  function insertBill(
    db: Database.Database,
    opts: {
      ref: string;
      idempotencyKey: string;
      branchId: number;
      doctorId: number;
      reservationId?: number | null;
      businessDate: string;
      amount: number;
      clinicRateBp: number;
      doctorRateBp: number;
      clinicAmount: number;
      doctorAmount: number;
      createdBy: number;
      voidedBy?: number;
      voidReason?: string;
    },
  ): number {
    const createdAt = `${opts.businessDate}T12:00:00+02:00`;
    const txId = Number(
      db
        .prepare(
          `INSERT INTO transactions (
             reference, idempotency_key, branch_id, reservation_id, doctor_id, business_date,
             amount, patient_source, clinic_rate_bp, platform_rate_bp, doctor_rate_bp,
             clinic_amount, platform_amount, doctor_amount, payment_method, created_by, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, 'clinic', ?, 0, ?, ?, 0, ?, 'cash', ?, ?)`,
        )
        .run(
          opts.ref,
          opts.idempotencyKey,
          opts.branchId,
          opts.reservationId ?? null,
          opts.doctorId,
          opts.businessDate,
          opts.amount,
          opts.clinicRateBp,
          opts.doctorRateBp,
          opts.clinicAmount,
          opts.doctorAmount,
          opts.createdBy,
          createdAt,
        ).lastInsertRowid,
    );

    if (opts.voidedBy !== undefined && opts.voidReason !== undefined) {
      const voidedAt = `${opts.businessDate}T13:00:00+02:00`;
      db.prepare(
        `UPDATE transactions
         SET voided_at = ?, voided_by = ?, void_reason = ?
         WHERE id = ?`,
      ).run(voidedAt, opts.voidedBy, opts.voidReason, txId);
    }

    return txId;
  }

  function insertPayoutRow(
    db: Database.Database,
    opts: {
      ref: string;
      idempotencyKey: string;
      branchId: number;
      doctorId: number;
      forDate: string;
      amount: number;
      method?: "cash" | "bank_transfer";
      createdBy: number;
      createdAt?: string;
      reversedBy?: number;
      reversalReason?: string;
      reversedAt?: string;
    },
  ): number {
    const createdAt = opts.createdAt ?? `${opts.forDate}T15:00:00+02:00`;
    const payoutId = Number(
      db
        .prepare(
          `INSERT INTO doctor_payouts (
             reference, idempotency_key, branch_id, doctor_id, for_date,
             amount, method, created_by, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          opts.ref,
          opts.idempotencyKey,
          opts.branchId,
          opts.doctorId,
          opts.forDate,
          opts.amount,
          opts.method ?? "cash",
          opts.createdBy,
          createdAt,
        ).lastInsertRowid,
    );

    if (opts.reversedBy !== undefined && opts.reversalReason !== undefined) {
      const reversedAt =
        opts.reversedAt ?? `${createdAt.slice(0, 10)}T16:00:00+02:00`;
      db.prepare(
        `UPDATE doctor_payouts
         SET reversed_at = ?, reversed_by = ?, reversal_reason = ?
         WHERE id = ?`,
      ).run(reversedAt, opts.reversedBy, opts.reversalReason, payoutId);
    }

    return payoutId;
  }

  it("enforces auth -> password gate -> 403 MANAGER_ONLY first (even on invalid queries) and error order", async () => {
    const nowMs = Date.parse("2026-12-07T10:00:00Z");
    const { db, seeded } = setupTestDb(nowMs);
    const { srv } = await bootApp(db, { now: () => new Date(nowMs) });

    // 1. Unauthenticated -> 401
    const unauthRes = await fetch(
      `${srv.baseUrl}/api/reports/payout-balances?scope=all&fromDate=2026-12-01&toDate=2026-12-07`,
    );
    expect(unauthRes.status).toBe(401);
    expect(unauthRes.headers.get("cache-control")).toBe("no-store");
    await expect(unauthRes.json()).resolves.toMatchObject({
      error: { code: "UNAUTHENTICATED" },
    });

    // 2. must_change_password = 1 (both receptionist and manager) -> 403 PASSWORD_CHANGE_REQUIRED
    const tempRecCookie = await loginAs(
      srv.baseUrl,
      "rec_temp_pay_rep",
      "TempPass1234!",
    );
    const tempRecRes = await fetch(
      `${srv.baseUrl}/api/reports/payout-balances?scope=all&fromDate=2026-12-01&toDate=2026-12-07`,
      { headers: { cookie: tempRecCookie } },
    );
    expect(tempRecRes.status).toBe(403);
    await expect(tempRecRes.json()).resolves.toMatchObject({
      error: { code: "PASSWORD_CHANGE_REQUIRED" },
    });

    const tempMgrCookie = await loginAs(
      srv.baseUrl,
      "mgr_temp_pay_rep",
      "TempPass1234!",
    );
    const tempMgrRes = await fetch(
      `${srv.baseUrl}/api/reports/payout-balances?scope=all&fromDate=2026-12-01&toDate=2026-12-07`,
      { headers: { cookie: tempMgrCookie } },
    );
    expect(tempMgrRes.status).toBe(403);
    await expect(tempMgrRes.json()).resolves.toMatchObject({
      error: { code: "PASSWORD_CHANGE_REQUIRED" },
    });

    // 3. Receptionist -> 403 MANAGER_ONLY even with completely invalid query, with zero DB writes
    const recCookie = await loginAs(
      srv.baseUrl,
      "rec_pay_rep",
      "ReceptionPass123!",
    );
    const auditBefore = (
      db.prepare("SELECT COUNT(*) AS count FROM audit_log").get() as {
        count: number;
      }
    ).count;
    const recSessionBefore = db
      .prepare(
        "SELECT id, last_activity_at, idle_expires_at FROM sessions WHERE user_id = ? ORDER BY id DESC LIMIT 1",
      )
      .get(seeded.recId);

    const recBadQueryRes = await fetch(
      `${srv.baseUrl}/api/reports/payout-balances?branchId=badInput&scope=branch&fromDate=2099-02-30&toDate=2020-01-01&extra=secret`,
      { headers: { cookie: recCookie } },
    );
    expect(recBadQueryRes.status).toBe(403);
    expect(recBadQueryRes.headers.get("cache-control")).toBe("no-store");
    await expect(recBadQueryRes.json()).resolves.toEqual({
      error: {
        code: "MANAGER_ONLY",
        message: "Only a manager can perform this action",
      },
    });
    expect(
      (
        db.prepare("SELECT COUNT(*) AS count FROM audit_log").get() as {
          count: number;
        }
      ).count,
    ).toBe(auditBefore);
    expect(
      db
        .prepare(
          "SELECT id, last_activity_at, idle_expires_at FROM sessions WHERE user_id = ? ORDER BY id DESC LIMIT 1",
        )
        .get(seeded.recId),
    ).toEqual(recSessionBefore);

    // 4. Manager with invalid query + nonexistent branchId -> combined 400 VALIDATION_ERROR (before 404), no echoed inputs
    const mgrCookie = await loginAs(
      srv.baseUrl,
      "mgr_pay_rep",
      "ManagerPass123!",
    );
    const badComboRes = await fetch(
      `${srv.baseUrl}/api/reports/payout-balances?branchId=999999&fromDate=2099-02-02&toDate=2099-01-01&extraParam=LeakCheckToken`,
      { headers: { cookie: mgrCookie } },
    );
    expect(badComboRes.status).toBe(400);
    const badComboBody = (await badComboRes.json()) as {
      error: {
        code: string;
        details?: {
          formErrors?: string[];
          fieldErrors?: Record<string, string[]>;
        };
      };
    };
    expect(badComboBody.error.code).toBe("VALIDATION_ERROR");
    expect(badComboBody.error.details?.formErrors).toEqual([
      "Unknown query parameters are not allowed",
    ]);
    expect(badComboBody.error.details?.fieldErrors?.fromDate).toEqual([
      "Date cannot be in the future",
      "fromDate cannot be after toDate",
    ]);
    expect(badComboBody.error.details?.fieldErrors?.toDate).toEqual([
      "Date cannot be in the future",
    ]);
    const serializedErr = JSON.stringify(badComboBody);
    expect(serializedErr).not.toContain("LeakCheckToken");
    expect(serializedErr).not.toContain("2099-02-02");
    expect(serializedErr).not.toContain("999999");

    // 5. Manager with valid dates + nonexistent branchId -> 404 NOT_FOUND
    const notFoundRes = await fetch(
      `${srv.baseUrl}/api/reports/payout-balances?branchId=999999&fromDate=2026-12-01&toDate=2026-12-07`,
      { headers: { cookie: mgrCookie } },
    );
    expect(notFoundRes.status).toBe(404);
    await expect(notFoundRes.json()).resolves.toEqual({
      error: {
        code: "NOT_FOUND",
        message: "Branch not found",
      },
    });
  });

  it("validates query rules, 366-day limit (including leap year), and Cairo midnight boundary with a fixed clock", async () => {
    let currentNow = new Date("2026-12-07T21:59:59Z"); // 2026-12-07 23:59:59+02:00 in Cairo
    const { db, seeded } = setupTestDb(currentNow.getTime());
    const { srv } = await bootApp(db, { now: () => currentNow });
    const mgrCookie = await loginAs(
      srv.baseUrl,
      "mgr_pay_rep",
      "ManagerPass123!",
    );

    const invalidQueries = [
      `branchId=${seeded.branch1Id}&scope=all&fromDate=2026-12-01&toDate=2026-12-07`,
      `fromDate=2026-12-01&toDate=2026-12-07`,
      `scope=branch&fromDate=2026-12-01&toDate=2026-12-07`,
      `scope=other&fromDate=2026-12-01&toDate=2026-12-07`,
      `scope=all&scope=all&fromDate=2026-12-01&toDate=2026-12-07`,
      `branchId=${seeded.branch1Id}&branchId=${seeded.branch1Id}&fromDate=2026-12-01&toDate=2026-12-07`,
      `scope=all&fromDate=2026-02-29&toDate=2026-12-07`,
      `scope=all&fromDate=2026-12-06&toDate=2026-12-05`,
      `scope=all&fromDate=2026-12-01&toDate=2026-12-07&unknown=1`,
    ];

    for (const q of invalidQueries) {
      const res = await fetch(
        `${srv.baseUrl}/api/reports/payout-balances?${q}`,
        { headers: { cookie: mgrCookie } },
      );
      expect(res.status, `Expected 400 for query ${q}`).toBe(400);
      await expect(res.json()).resolves.toMatchObject({
        error: { code: "VALIDATION_ERROR" },
      });
    }

    // 366 inclusive days (non-leap boundary and leap-year 2024) -> 200
    const leap366Res = await fetch(
      `${srv.baseUrl}/api/reports/payout-balances?scope=all&fromDate=2024-01-01&toDate=2024-12-31`,
      { headers: { cookie: mgrCookie } },
    );
    expect(leap366Res.status).toBe(200);

    const exact366Res = await fetch(
      `${srv.baseUrl}/api/reports/payout-balances?scope=all&fromDate=2025-12-07&toDate=2026-12-07`,
      { headers: { cookie: mgrCookie } },
    );
    expect(exact366Res.status).toBe(200);

    // 367 inclusive days -> 400 VALIDATION_ERROR
    const over366Res = await fetch(
      `${srv.baseUrl}/api/reports/payout-balances?scope=all&fromDate=2025-12-06&toDate=2026-12-07`,
      { headers: { cookie: mgrCookie } },
    );
    expect(over366Res.status).toBe(400);
    await expect(over366Res.json()).resolves.toMatchObject({
      error: {
        code: "VALIDATION_ERROR",
        details: {
          fieldErrors: {
            toDate: ["Date range cannot exceed 366 days"],
          },
        },
      },
    });

    // Cairo midnight boundary: 2026-12-08 is rejected at 21:59:59Z, accepted 1 second later at 22:00:00Z
    const beforeMidnightOk = await fetch(
      `${srv.baseUrl}/api/reports/payout-balances?scope=all&fromDate=2026-12-07&toDate=2026-12-07`,
      { headers: { cookie: mgrCookie } },
    );
    expect(beforeMidnightOk.status).toBe(200);

    const beforeMidnightNextDay = await fetch(
      `${srv.baseUrl}/api/reports/payout-balances?scope=all&fromDate=2026-12-08&toDate=2026-12-08`,
      { headers: { cookie: mgrCookie } },
    );
    expect(beforeMidnightNextDay.status).toBe(400);

    currentNow = new Date("2026-12-07T22:00:00Z"); // 2026-12-08 00:00:00+02:00

    const afterMidnightOk = await fetch(
      `${srv.baseUrl}/api/reports/payout-balances?scope=all&fromDate=2026-12-08&toDate=2026-12-08`,
      { headers: { cookie: mgrCookie } },
    );
    expect(afterMidnightOk.status).toBe(200);
  });

  it("handles empty periods for single branch and scope=all with zeroed byBranch ordered by branchCode", async () => {
    const nowMs = Date.parse("2026-12-07T10:00:00Z");
    const { db, seeded } = setupTestDb(nowMs);
    const { srv } = await bootApp(db, { now: () => new Date(nowMs) });
    const mgrCookie = await loginAs(
      srv.baseUrl,
      "mgr_pay_rep",
      "ManagerPass123!",
    );

    const branchEmptyRes = await fetch(
      `${srv.baseUrl}/api/reports/payout-balances?branchId=${seeded.branch1Id}&fromDate=2026-12-01&toDate=2026-12-07`,
      { headers: { cookie: mgrCookie } },
    );
    expect(branchEmptyRes.status).toBe(200);
    const branchEmpty =
      (await branchEmptyRes.json()) as PayoutBalancesReportResponse;
    expect(branchEmpty).toEqual({
      period: {
        fromDate: "2026-12-01",
        toDate: "2026-12-07",
        scope: "branch",
        branchId: seeded.branch1Id,
      },
      totals: {
        owedAmount: 0,
        paidAmount: 0,
        outstandingAmount: 0,
        overpaidAmount: 0,
      },
      byBranch: [
        {
          branchId: seeded.branch1Id,
          branchCode: "BR1",
          branchName: "North Clinic",
          owedAmount: 0,
          paidAmount: 0,
          outstandingAmount: 0,
          overpaidAmount: 0,
        },
      ],
      byDoctor: [],
    });
    assertReportIdentities(branchEmpty);
    assertExactReportKeys(branchEmpty);

    const allEmptyRes = await fetch(
      `${srv.baseUrl}/api/reports/payout-balances?scope=all&fromDate=2026-12-01&toDate=2026-12-07`,
      { headers: { cookie: mgrCookie } },
    );
    expect(allEmptyRes.status).toBe(200);
    const allEmpty = (await allEmptyRes.json()) as PayoutBalancesReportResponse;
    expect(allEmpty.period).toEqual({
      fromDate: "2026-12-01",
      toDate: "2026-12-07",
      scope: "all",
      branchId: null,
    });
    expect(allEmpty.totals).toEqual({
      owedAmount: 0,
      paidAmount: 0,
      outstandingAmount: 0,
      overpaidAmount: 0,
    });
    expect(allEmpty.byBranch.map((b) => b.branchCode)).toEqual([
      "BR1",
      "BR2",
      "BR3",
    ]);
    expect(allEmpty.byDoctor).toEqual([]);
    assertReportIdentities(allEmpty);
    assertExactReportKeys(allEmpty);
  });

  it("computes daily balances without cross-day netting, handles settled/overpaid/inactive/same-name/omitted doctors, and omits PII/creators", async () => {
    const nowMs = Date.parse("2026-12-07T10:00:00Z");
    const { db, seeded } = setupTestDb(nowMs);
    const { srv } = await bootApp(db, { now: () => new Date(nowMs) });
    const mgrCookie = await loginAs(
      srv.baseUrl,
      "mgr_pay_rep",
      "ManagerPass123!",
    );
    const ts = formatCairoIsoTimestamp(new Date(nowMs));

    const docSettledId = Number(
      db
        .prepare(
          "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, 'Dr. Salma Hany', 'Internal Medicine', 1, ?, ?)",
        )
        .run(seeded.branch1Id, ts, ts).lastInsertRowid,
    );
    const docBillsOnlyId = Number(
      db
        .prepare(
          "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, 'Dr. Bills Only', 'Neurology', 1, ?, ?)",
        )
        .run(seeded.branch1Id, ts, ts).lastInsertRowid,
    );
    const docPayoutOnlyId = Number(
      db
        .prepare(
          "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, 'Dr. Payout Only', 'Ophthalmology', 1, ?, ?)",
        )
        .run(seeded.branch1Id, ts, ts).lastInsertRowid,
    );

    // Reservation with secret patient info linked to a bill -> must never appear in response
    const resId = Number(
      db
        .prepare(
          `INSERT INTO reservations (
             reference, branch_id, doctor_id, patient_name, phone, date, time, room, status, created_by, created_at, updated_at
           ) VALUES ('BR1-2026-0001', ?, ?, 'Confidential Patient Name', '01099887766', '2026-12-01', '10:00', 'R1', 'completed', ?, '2026-12-01T09:00:00+02:00', '2026-12-01T10:30:00+02:00')`,
        )
        .run(seeded.branch1Id, seeded.doc1AId, seeded.recId).lastInsertRowid,
    );

    // Out-of-range bill & payout (must be excluded)
    insertBill(db, {
      ref: "BR1-INV-2026-0001",
      idempotencyKey: "44444444-4444-4444-8444-444444444401",
      branchId: seeded.branch1Id,
      doctorId: seeded.doc1AId,
      businessDate: "2026-11-30",
      amount: 1000,
      clinicRateBp: 3000,
      doctorRateBp: 7000,
      clinicAmount: 300,
      doctorAmount: 700,
      createdBy: seeded.recId,
    });
    insertPayoutRow(db, {
      ref: "BR1-PAY-2026-0001",
      idempotencyKey: "55555555-5555-4555-8555-555555555501",
      branchId: seeded.branch1Id,
      doctorId: seeded.doc1AId,
      forDate: "2026-12-06",
      amount: 900,
      createdBy: seeded.recId,
    });

    // doc1A (BR1, active) across multiple dates in 2026-12-01..2026-12-04:
    // - 2026-12-01: bill 200 (voided later? no, active 200) + voided bill 500 + payout 350 (recorded on 2026-12-05!) -> owed 200, paid 350, balance -150 (overpaid)
    // - 2026-12-02: bill 700 + payout 700 (plus reversed payout 300) -> owed 700, paid 700, balance 0 (settled day omitted from dates)
    // - 2026-12-03: bill 600 + partial payout 200 -> owed 600, paid 200, balance 400 (open)
    // - 2026-12-04: bill 300 + no payout -> owed 300, paid 0, balance 300 (open)
    // Totals for doc1A: owed 1800, paid 1250, outstanding 700, overpaid 150, openDateCount 2, oldestOpenDate 2026-12-03 (NOT 2026-12-01!)
    insertBill(db, {
      ref: "BR1-INV-2026-0002",
      idempotencyKey: "44444444-4444-4444-8444-444444444402",
      branchId: seeded.branch1Id,
      doctorId: seeded.doc1AId,
      reservationId: resId,
      businessDate: "2026-12-01",
      amount: 250,
      clinicRateBp: 2000,
      doctorRateBp: 8000,
      clinicAmount: 50,
      doctorAmount: 200,
      createdBy: seeded.recId,
    });
    insertBill(db, {
      ref: "BR1-INV-2026-0003",
      idempotencyKey: "44444444-4444-4444-8444-444444444403",
      branchId: seeded.branch1Id,
      doctorId: seeded.doc1AId,
      businessDate: "2026-12-01",
      amount: 500,
      clinicRateBp: 0,
      doctorRateBp: 10000,
      clinicAmount: 0,
      doctorAmount: 500,
      createdBy: seeded.recId,
      voidedBy: seeded.managerId,
      voidReason: "Secret void reason alpha",
    });
    insertPayoutRow(db, {
      ref: "BR1-PAY-2026-0002",
      idempotencyKey: "55555555-5555-4555-8555-555555555502",
      branchId: seeded.branch1Id,
      doctorId: seeded.doc1AId,
      forDate: "2026-12-01",
      amount: 350,
      createdBy: seeded.recId,
      createdAt: "2026-12-05T10:00:00+02:00", // created_at outside period, for_date inside period
    });

    insertBill(db, {
      ref: "BR1-INV-2026-0004",
      idempotencyKey: "44444444-4444-4444-8444-444444444404",
      branchId: seeded.branch1Id,
      doctorId: seeded.doc1AId,
      businessDate: "2026-12-02",
      amount: 1000,
      clinicRateBp: 3000,
      doctorRateBp: 7000,
      clinicAmount: 300,
      doctorAmount: 700,
      createdBy: seeded.recId,
    });
    insertPayoutRow(db, {
      ref: "BR1-PAY-2026-0003",
      idempotencyKey: "55555555-5555-4555-8555-555555555503",
      branchId: seeded.branch1Id,
      doctorId: seeded.doc1AId,
      forDate: "2026-12-02",
      amount: 700,
      method: "bank_transfer",
      createdBy: seeded.recId,
    });
    insertPayoutRow(db, {
      ref: "BR1-PAY-2026-0004",
      idempotencyKey: "55555555-5555-4555-8555-555555555504",
      branchId: seeded.branch1Id,
      doctorId: seeded.doc1AId,
      forDate: "2026-12-02",
      amount: 300,
      createdBy: seeded.recId,
      reversedBy: seeded.managerId,
      reversalReason: "Secret reversal reason beta",
    });

    insertBill(db, {
      ref: "BR1-INV-2026-0005",
      idempotencyKey: "44444444-4444-4444-8444-444444444405",
      branchId: seeded.branch1Id,
      doctorId: seeded.doc1AId,
      businessDate: "2026-12-03",
      amount: 750,
      clinicRateBp: 2000,
      doctorRateBp: 8000,
      clinicAmount: 150,
      doctorAmount: 600,
      createdBy: seeded.recId,
    });
    insertPayoutRow(db, {
      ref: "BR1-PAY-2026-0005",
      idempotencyKey: "55555555-5555-4555-8555-555555555505",
      branchId: seeded.branch1Id,
      doctorId: seeded.doc1AId,
      forDate: "2026-12-03",
      amount: 200,
      createdBy: seeded.recId,
    });

    insertBill(db, {
      ref: "BR1-INV-2026-0006",
      idempotencyKey: "44444444-4444-4444-8444-444444444406",
      branchId: seeded.branch1Id,
      doctorId: seeded.doc1AId,
      businessDate: "2026-12-04",
      amount: 300,
      clinicRateBp: 0,
      doctorRateBp: 10000,
      clinicAmount: 0,
      doctorAmount: 300,
      createdBy: seeded.recId,
    });

    // doc1BInactive (BR1, inactive): voided bill after payout -> overpaid (0 owed, 100 paid, balance -100)
    insertBill(db, {
      ref: "BR1-INV-2026-0007",
      idempotencyKey: "44444444-4444-4444-8444-444444444407",
      branchId: seeded.branch1Id,
      doctorId: seeded.doc1BInactiveId,
      businessDate: "2026-12-02",
      amount: 200,
      clinicRateBp: 5000,
      doctorRateBp: 5000,
      clinicAmount: 100,
      doctorAmount: 100,
      createdBy: seeded.recId,
      voidedBy: seeded.managerId,
      voidReason: "Voided after payout",
    });
    insertPayoutRow(db, {
      ref: "BR1-PAY-2026-0006",
      idempotencyKey: "55555555-5555-4555-8555-555555555506",
      branchId: seeded.branch1Id,
      doctorId: seeded.doc1BInactiveId,
      forDate: "2026-12-02",
      amount: 100,
      createdBy: seeded.recId,
    });

    // docSettled (BR1, active): owed 500, paid 500 on 2026-12-01 -> INCLUDED with dates: [], zero open/overpaid
    insertBill(db, {
      ref: "BR1-INV-2026-0008",
      idempotencyKey: "44444444-4444-4444-8444-444444444408",
      branchId: seeded.branch1Id,
      doctorId: docSettledId,
      businessDate: "2026-12-01",
      amount: 500,
      clinicRateBp: 0,
      doctorRateBp: 10000,
      clinicAmount: 0,
      doctorAmount: 500,
      createdBy: seeded.recId,
    });
    insertPayoutRow(db, {
      ref: "BR1-PAY-2026-0007",
      idempotencyKey: "55555555-5555-4555-8555-555555555507",
      branchId: seeded.branch1Id,
      doctorId: docSettledId,
      forDate: "2026-12-01",
      amount: 500,
      createdBy: seeded.recId,
    });

    // docBillsOnly (BR1, active): bills only, no payouts -> owed 450, paid 0, outstanding 450
    insertBill(db, {
      ref: "BR1-INV-2026-0009",
      idempotencyKey: "44444444-4444-4444-8444-444444444409",
      branchId: seeded.branch1Id,
      doctorId: docBillsOnlyId,
      businessDate: "2026-12-03",
      amount: 450,
      clinicRateBp: 0,
      doctorRateBp: 10000,
      clinicAmount: 0,
      doctorAmount: 450,
      createdBy: seeded.recId,
    });

    // docPayoutOnly (BR1, active): payout with no bills -> owed 0, paid 250, overpaid 250
    insertPayoutRow(db, {
      ref: "BR1-PAY-2026-0008",
      idempotencyKey: "55555555-5555-4555-8555-555555555508",
      branchId: seeded.branch1Id,
      doctorId: docPayoutOnlyId,
      forDate: "2026-12-04",
      amount: 250,
      createdBy: seeded.recId,
    });

    // doc1VoidedReversedOnly (BR1): only voided bill + reversed payout -> OMITTED
    insertBill(db, {
      ref: "BR1-INV-2026-0010",
      idempotencyKey: "44444444-4444-4444-8444-444444444410",
      branchId: seeded.branch1Id,
      doctorId: seeded.doc1VoidedReversedOnlyId,
      businessDate: "2026-12-02",
      amount: 400,
      clinicRateBp: 2500,
      doctorRateBp: 7500,
      clinicAmount: 100,
      doctorAmount: 300,
      createdBy: seeded.recId,
      voidedBy: seeded.managerId,
      voidReason: "Voided bill for omitted check",
    });
    insertPayoutRow(db, {
      ref: "BR1-PAY-2026-0009",
      idempotencyKey: "55555555-5555-4555-8555-555555555509",
      branchId: seeded.branch1Id,
      doctorId: seeded.doc1VoidedReversedOnlyId,
      forDate: "2026-12-02",
      amount: 150,
      createdBy: seeded.recId,
      reversedBy: seeded.managerId,
      reversalReason: "Reversed payout for omitted check",
    });

    // doc1ZeroShare (BR1): 100% clinic bill -> doctor_amount = 0 -> OMITTED
    insertBill(db, {
      ref: "BR1-INV-2026-0011",
      idempotencyKey: "44444444-4444-4444-8444-444444444411",
      branchId: seeded.branch1Id,
      doctorId: seeded.doc1ZeroShareId,
      businessDate: "2026-12-02",
      amount: 600,
      clinicRateBp: 10000,
      doctorRateBp: 0,
      clinicAmount: 600,
      doctorAmount: 0,
      createdBy: seeded.recId,
    });

    // doc2SameName (BR2, same name "Dr. Nadia Karim"): owed 800, paid 300 on 2026-12-02 -> outstanding 500
    insertBill(db, {
      ref: "BR2-INV-2026-0001",
      idempotencyKey: "44444444-4444-4444-8444-444444444412",
      branchId: seeded.branch2Id,
      doctorId: seeded.doc2SameNameId,
      businessDate: "2026-12-02",
      amount: 1000,
      clinicRateBp: 2000,
      doctorRateBp: 8000,
      clinicAmount: 200,
      doctorAmount: 800,
      createdBy: seeded.managerId,
    });
    insertPayoutRow(db, {
      ref: "BR2-PAY-2026-0001",
      idempotencyKey: "55555555-5555-4555-8555-555555555510",
      branchId: seeded.branch2Id,
      doctorId: seeded.doc2SameNameId,
      forDate: "2026-12-02",
      amount: 300,
      createdBy: seeded.managerId,
    });

    // Single-branch request (BR1)
    const br1Res = await fetch(
      `${srv.baseUrl}/api/reports/payout-balances?branchId=${seeded.branch1Id}&fromDate=2026-12-01&toDate=2026-12-04`,
      { headers: { cookie: mgrCookie } },
    );
    expect(br1Res.status).toBe(200);
    expect(br1Res.headers.get("cache-control")).toBe("no-store");
    const br1 = (await br1Res.json()) as PayoutBalancesReportResponse;

    expect(br1).toEqual({
      period: {
        fromDate: "2026-12-01",
        toDate: "2026-12-04",
        scope: "branch",
        branchId: seeded.branch1Id,
      },
      totals: {
        owedAmount: 2750,
        paidAmount: 2100,
        outstandingAmount: 1150,
        overpaidAmount: 500,
      },
      byBranch: [
        {
          branchId: seeded.branch1Id,
          branchCode: "BR1",
          branchName: "North Clinic",
          owedAmount: 2750,
          paidAmount: 2100,
          outstandingAmount: 1150,
          overpaidAmount: 500,
        },
      ],
      byDoctor: [
        {
          branchId: seeded.branch1Id,
          branchCode: "BR1",
          doctorId: seeded.doc1AId,
          doctorName: "Dr. Nadia Karim",
          doctorActive: true,
          owedAmount: 1800,
          paidAmount: 1250,
          outstandingAmount: 700,
          overpaidAmount: 150,
          openDateCount: 2,
          oldestOpenDate: "2026-12-03",
          dates: [
            {
              date: "2026-12-01",
              owedAmount: 200,
              paidAmount: 350,
              balanceAmount: -150,
            },
            {
              date: "2026-12-03",
              owedAmount: 600,
              paidAmount: 200,
              balanceAmount: 400,
            },
            {
              date: "2026-12-04",
              owedAmount: 300,
              paidAmount: 0,
              balanceAmount: 300,
            },
          ],
        },
        {
          branchId: seeded.branch1Id,
          branchCode: "BR1",
          doctorId: docBillsOnlyId,
          doctorName: "Dr. Bills Only",
          doctorActive: true,
          owedAmount: 450,
          paidAmount: 0,
          outstandingAmount: 450,
          overpaidAmount: 0,
          openDateCount: 1,
          oldestOpenDate: "2026-12-03",
          dates: [
            {
              date: "2026-12-03",
              owedAmount: 450,
              paidAmount: 0,
              balanceAmount: 450,
            },
          ],
        },
        {
          branchId: seeded.branch1Id,
          branchCode: "BR1",
          doctorId: docPayoutOnlyId,
          doctorName: "Dr. Payout Only",
          doctorActive: true,
          owedAmount: 0,
          paidAmount: 250,
          outstandingAmount: 0,
          overpaidAmount: 250,
          openDateCount: 0,
          oldestOpenDate: null,
          dates: [
            {
              date: "2026-12-04",
              owedAmount: 0,
              paidAmount: 250,
              balanceAmount: -250,
            },
          ],
        },
        {
          branchId: seeded.branch1Id,
          branchCode: "BR1",
          doctorId: seeded.doc1BInactiveId,
          doctorName: "Dr. Omar Selim",
          doctorActive: false,
          owedAmount: 0,
          paidAmount: 100,
          outstandingAmount: 0,
          overpaidAmount: 100,
          openDateCount: 0,
          oldestOpenDate: null,
          dates: [
            {
              date: "2026-12-02",
              owedAmount: 0,
              paidAmount: 100,
              balanceAmount: -100,
            },
          ],
        },
        {
          branchId: seeded.branch1Id,
          branchCode: "BR1",
          doctorId: docSettledId,
          doctorName: "Dr. Salma Hany",
          doctorActive: true,
          owedAmount: 500,
          paidAmount: 500,
          outstandingAmount: 0,
          overpaidAmount: 0,
          openDateCount: 0,
          oldestOpenDate: null,
          dates: [],
        },
      ],
    });
    assertReportIdentities(br1);
    assertExactReportKeys(br1);

    // Omitted doctors check
    const br1DocIds = br1.byDoctor.map((d) => d.doctorId);
    expect(br1DocIds).not.toContain(seeded.doc1VoidedReversedOnlyId);
    expect(br1DocIds).not.toContain(seeded.doc1ZeroShareId);
    expect(br1DocIds).not.toContain(seeded.doc1NoActivityId);

    // scope=all request
    const allRes = await fetch(
      `${srv.baseUrl}/api/reports/payout-balances?scope=all&fromDate=2026-12-01&toDate=2026-12-04`,
      { headers: { cookie: mgrCookie } },
    );
    expect(allRes.status).toBe(200);
    const all = (await allRes.json()) as PayoutBalancesReportResponse;
    expect(all.period).toEqual({
      fromDate: "2026-12-01",
      toDate: "2026-12-04",
      scope: "all",
      branchId: null,
    });
    expect(all.totals).toEqual({
      owedAmount: 3550,
      paidAmount: 2400,
      outstandingAmount: 1650,
      overpaidAmount: 500,
    });
    expect(all.byBranch).toEqual([
      {
        branchId: seeded.branch1Id,
        branchCode: "BR1",
        branchName: "North Clinic",
        owedAmount: 2750,
        paidAmount: 2100,
        outstandingAmount: 1150,
        overpaidAmount: 500,
      },
      {
        branchId: seeded.branch2Id,
        branchCode: "BR2",
        branchName: "East Clinic",
        owedAmount: 800,
        paidAmount: 300,
        outstandingAmount: 500,
        overpaidAmount: 0,
      },
      {
        branchId: seeded.branch3Id,
        branchCode: "BR3",
        branchName: "West Clinic",
        owedAmount: 0,
        paidAmount: 0,
        outstandingAmount: 0,
        overpaidAmount: 0,
      },
    ]);
    // Both "Dr. Nadia Karim" rows appear separately in scope=all
    const nadiaRows = all.byDoctor.filter(
      (d) => d.doctorName === "Dr. Nadia Karim",
    );
    expect(nadiaRows).toHaveLength(2);
    expect(nadiaRows.map((d) => d.branchCode)).toEqual(["BR1", "BR2"]);

    assertReportIdentities(all);
    assertExactReportKeys(all);

    // Fixture recursive key-shape match
    const fixturePath = path.resolve(
      import.meta.dirname,
      "../../../shared/payout-balances-fixture.json",
    );
    const fixture = JSON.parse(fs.readFileSync(fixturePath, "utf8")) as {
      branchReport: unknown;
      allBranchesReport: unknown;
    };
    expect(collectKeyShape(br1)).toEqual(collectKeyShape(fixture.branchReport));
    expect(collectKeyShape(all)).toEqual(
      collectKeyShape(fixture.allBranchesReport),
    );

    // Zero patient, creator, voider, reverser, reference, idempotencyKey, or reason leakage
    const rawAllJson = JSON.stringify(all);
    for (const forbidden of [
      "Confidential Patient Name",
      "01099887766",
      "BR1-2026-0001",
      "BR1-INV-",
      "BR1-PAY-",
      "BR2-INV-",
      "BR2-PAY-",
      "Secret void reason",
      "Secret reversal reason",
      "Voided after payout",
      "44444444-4444-4444-8444-444444444402",
      "55555555-5555-4555-8555-555555555502",
      "rec_pay_rep",
      "mgr_pay_rep",
      "createdBy",
      "reversedBy",
      "voidedBy",
      "reference",
      "idempotencyKey",
    ]) {
      expect(rawAllJson).not.toContain(forbidden);
    }
  });

  it("orders byDoctor by outstandingAmount DESC, overpaidAmount DESC, doctorName COLLATE NOCASE ASC, doctorId ASC across single-branch and scope=all", async () => {
    const nowMs = Date.parse("2026-12-07T10:00:00Z");
    const { db, seeded } = setupTestDb(nowMs);
    const { srv } = await bootApp(db, { now: () => new Date(nowMs) });
    const mgrCookie = await loginAs(
      srv.baseUrl,
      "mgr_pay_rep",
      "ManagerPass123!",
    );
    const ts = formatCairoIsoTimestamp(new Date(nowMs));

    // Create doctors specifically to exercise every tie-break tier:
    // Tier 1: outstandingAmount = 600 (single highest)
    // Tier 2: outstandingAmount = 300, overpaidAmount = 100
    // Tier 3: outstandingAmount = 300, overpaidAmount = 0
    // Tier 4: outstandingAmount = 0, overpaidAmount = 200 (overpaid-only before settled!)
    // Tier 5: outstandingAmount = 0, overpaidAmount = 0 (settled) — tied by name case-insensitively and mixed Arabic/English, then doctorId
    const insertDoc = (branchId: number, name: string): number =>
      Number(
        db
          .prepare(
            "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, ?, 'General', 1, ?, ?)",
          )
          .run(branchId, name, ts, ts).lastInsertRowid,
      );

    // Deliberately insert in scrambled order
    const docSettledZaid = insertDoc(seeded.branch1Id, "Dr. zaid");
    const docSettledAlphaLower = insertDoc(seeded.branch1Id, "dr. alpha");
    const docSettledArabic = insertDoc(seeded.branch1Id, "د. إبراهيم");
    const docOverpaidOnly = insertDoc(seeded.branch1Id, "Dr. Overpaid Only");
    const docOut300NoOver = insertDoc(seeded.branch1Id, "Dr. Beta");
    const docOut300WithOver = insertDoc(seeded.branch1Id, "Dr. Zeta");
    const docOut600 = insertDoc(seeded.branch1Id, "Dr. Top Owed");
    // Same name as doc1AId ("Dr. Nadia Karim") in BR1 (doc1AId) and BR2 (doc2SameNameId), both settled with same amounts -> ordered by doctorId ASC
    // Also add a lower-case duplicate-name test? Name uniqueness per branch prevents same name in same branch, so cross-branch same name breaks tie by doctorId!

    // Helper counter for unique keys/refs
    let seq = 1;
    const addBill = (
      branchId: number,
      doctorId: number,
      date: string,
      doctorAmount: number,
    ) => {
      const n = String(seq++).padStart(4, "0");
      insertBill(db, {
        ref: `BR${branchId === seeded.branch1Id ? 1 : 2}-INV-2026-${n}`,
        idempotencyKey: `66666666-6666-4666-8666-66666666${n}`,
        branchId,
        doctorId,
        businessDate: date,
        amount: doctorAmount,
        clinicRateBp: 0,
        doctorRateBp: 10000,
        clinicAmount: 0,
        doctorAmount,
        createdBy: seeded.managerId,
      });
    };
    const addPay = (
      branchId: number,
      doctorId: number,
      date: string,
      amount: number,
    ) => {
      const n = String(seq++).padStart(4, "0");
      insertPayoutRow(db, {
        ref: `BR${branchId === seeded.branch1Id ? 1 : 2}-PAY-2026-${n}`,
        idempotencyKey: `77777777-7777-4777-8777-77777777${n}`,
        branchId,
        doctorId,
        forDate: date,
        amount,
        createdBy: seeded.managerId,
      });
    };

    // docOut600: owed 600
    addBill(seeded.branch1Id, docOut600, "2026-12-01", 600);

    // docOut300WithOver: outstanding 300 on 12-02, overpaid 100 on 12-01
    addPay(seeded.branch1Id, docOut300WithOver, "2026-12-01", 100);
    addBill(seeded.branch1Id, docOut300WithOver, "2026-12-02", 300);

    // docOut300NoOver: outstanding 300, overpaid 0
    addBill(seeded.branch1Id, docOut300NoOver, "2026-12-01", 300);

    // docOverpaidOnly: outstanding 0, overpaid 200
    addPay(seeded.branch1Id, docOverpaidOnly, "2026-12-01", 200);

    // Settled doctors (outstanding 0, overpaid 0)
    for (const [bId, dId] of [
      [seeded.branch1Id, docSettledZaid],
      [seeded.branch1Id, docSettledAlphaLower],
      [seeded.branch1Id, docSettledArabic],
      [seeded.branch1Id, seeded.doc1AId],
      [seeded.branch2Id, seeded.doc2SameNameId],
    ] as const) {
      addBill(bId, dId, "2026-12-01", 200);
      addPay(bId, dId, "2026-12-01", 200);
    }

    const expectedBr1Order = [
      docOut600, // outstanding 600
      docOut300WithOver, // outstanding 300, overpaid 100
      docOut300NoOver, // outstanding 300, overpaid 0
      docOverpaidOnly, // outstanding 0, overpaid 200
      docSettledAlphaLower, // settled: "dr. alpha"
      seeded.doc1AId, // settled: "Dr. Nadia Karim"
      docSettledZaid, // settled: "Dr. zaid"
      docSettledArabic, // settled: "د. إبراهيم" (Unicode code point > ASCII)
    ];

    const br1Res = await fetch(
      `${srv.baseUrl}/api/reports/payout-balances?branchId=${seeded.branch1Id}&fromDate=2026-12-01&toDate=2026-12-02`,
      { headers: { cookie: mgrCookie } },
    );
    expect(br1Res.status).toBe(200);
    const br1 = (await br1Res.json()) as PayoutBalancesReportResponse;
    expect(br1.byDoctor.map((d) => d.doctorId)).toEqual(expectedBr1Order);
    assertReportIdentities(br1);

    const allRes = await fetch(
      `${srv.baseUrl}/api/reports/payout-balances?scope=all&fromDate=2026-12-01&toDate=2026-12-02`,
      { headers: { cookie: mgrCookie } },
    );
    expect(allRes.status).toBe(200);
    const all = (await allRes.json()) as PayoutBalancesReportResponse;
    assertReportIdentities(all);

    // Same BR1 doctors retain the exact same relative order under scope=all
    expect(
      all.byDoctor
        .filter((d) => d.branchId === seeded.branch1Id)
        .map((d) => d.doctorId),
    ).toEqual(expectedBr1Order);

    // Cross-branch same-name tie ("Dr. Nadia Karim" in BR1 vs BR2) ordered by doctorId ASC
    const nadiaIds = all.byDoctor
      .filter((d) => d.doctorName === "Dr. Nadia Karim")
      .map((d) => d.doctorId);
    expect(nadiaIds).toEqual([seeded.doc1AId, seeded.doc2SameNameId]);
    expect(seeded.doc1AId < seeded.doc2SameNameId).toBe(true);
  });

  it("uses covering/date-range indexes without full table scans on transactions or doctor_payouts (EXPLAIN QUERY PLAN)", () => {
    const nowMs = Date.parse("2026-12-07T10:00:00Z");
    const { db, seeded } = setupTestDb(nowMs);

    insertBill(db, {
      ref: "BR1-INV-2026-0001",
      idempotencyKey: "88888888-8888-4888-8888-888888888801",
      branchId: seeded.branch1Id,
      doctorId: seeded.doc1AId,
      businessDate: "2026-12-01",
      amount: 300,
      clinicRateBp: 2000,
      doctorRateBp: 8000,
      clinicAmount: 60,
      doctorAmount: 240,
      createdBy: seeded.recId,
    });
    insertPayoutRow(db, {
      ref: "BR2-PAY-2026-0001",
      idempotencyKey: "99999999-9999-4999-8999-999999999901",
      branchId: seeded.branch2Id,
      doctorId: seeded.doc2SameNameId,
      forDate: "2026-12-02",
      amount: 100,
      createdBy: seeded.managerId,
    });

    const queriesAll = buildPayoutBalancesReportQueries({
      scope: "all",
      branchId: null,
      fromDate: "2026-12-01",
      toDate: "2026-12-07",
    });
    const queriesBranch = buildPayoutBalancesReportQueries({
      scope: "branch",
      branchId: seeded.branch1Id,
      fromDate: "2026-12-01",
      toDate: "2026-12-07",
    });

    for (const [label, stmt] of [
      ["all.byDoctor", queriesAll.byDoctor],
      ["all.doctorDates", queriesAll.doctorDates],
      ["branch.byDoctor", queriesBranch.byDoctor],
      ["branch.doctorDates", queriesBranch.doctorDates],
    ] as const) {
      expect(stmt.sql).not.toMatch(/\breservations\b/i);

      const planRows = db
        .prepare(`EXPLAIN QUERY PLAN ${stmt.sql}`)
        .all(...stmt.params) as Array<{ detail: string }>;
      const details = planRows.map((row) => row.detail);
      const joined = details.join(" | ");

      expect(
        joined,
        `Full SCAN transactions detected in ${label}: ${joined}`,
      ).not.toMatch(/\bSCAN transactions\b/);
      expect(
        joined,
        `Full SCAN doctor_payouts detected in ${label}: ${joined}`,
      ).not.toMatch(/\bSCAN doctor_payouts\b/);

      const txStep = details.find((d) =>
        /\btransactions\b.*\bUSING\b/i.test(d),
      );
      expect(
        txStep,
        `Expected indexed SEARCH on transactions in ${label}: ${joined}`,
      ).toBeDefined();
      expect(txStep).toMatch(/\bSEARCH\b.*\bUSING\b.*\bINDEX\b/i);

      const payoutStep = details.find((d) =>
        /\bdoctor_payouts\b.*\bUSING\b/i.test(d),
      );
      expect(
        payoutStep,
        `Expected indexed SEARCH on doctor_payouts in ${label}: ${joined}`,
      ).toBeDefined();
      expect(payoutStep).toMatch(/\bSEARCH\b.*\bUSING\b.*\bINDEX\b/i);

      if (label.startsWith("all.")) {
        expect(txStep).toContain("idx_transactions_business_date_report");
        expect(payoutStep).toContain("idx_doctor_payouts_for_date_report");
      }
    }
  });
});

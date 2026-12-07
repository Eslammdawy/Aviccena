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
  buildRevenueReportQueries,
  type RevenueAmountBreakdownDto,
  type RevenueReportResponse,
} from "./reports.js";

const ALLOWED_ORIGIN = "http://localhost:5173";

interface RunningServer {
  baseUrl: string;
  close: () => Promise<void>;
}

interface SeededReportData {
  branch1Id: number;
  branch2Id: number;
  branch3Id: number;
  managerId: number;
  recId: number;
  tempRecId: number;
  doc1AId: number;
  doc1BInactiveId: number;
  doc1VoidedOnlyId: number;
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

function sumBreakdowns(
  rows: readonly RevenueAmountBreakdownDto[],
): RevenueAmountBreakdownDto {
  return rows.reduce<RevenueAmountBreakdownDto>(
    (acc, row) => ({
      billCount: acc.billCount + row.billCount,
      totalAmount: acc.totalAmount + row.totalAmount,
      clinicAmount: acc.clinicAmount + row.clinicAmount,
      platformAmount: acc.platformAmount + row.platformAmount,
      doctorAmount: acc.doctorAmount + row.doctorAmount,
    }),
    {
      billCount: 0,
      totalAmount: 0,
      clinicAmount: 0,
      platformAmount: 0,
      doctorAmount: 0,
    },
  );
}

function assertReportIdentities(report: RevenueReportResponse): void {
  const expectedTotals: RevenueAmountBreakdownDto = {
    billCount: report.totals.billCount,
    totalAmount: report.totals.totalAmount,
    clinicAmount: report.totals.clinicAmount,
    platformAmount: report.totals.platformAmount,
    doctorAmount: report.totals.doctorAmount,
  };

  expect(
    report.totals.clinicAmount +
      report.totals.platformAmount +
      report.totals.doctorAmount,
  ).toBe(report.totals.totalAmount);

  const allRows: RevenueAmountBreakdownDto[] = [
    ...report.byBranch,
    ...report.byDay,
    ...Object.values(report.byPaymentMethod),
    ...Object.values(report.byPatientSource),
    ...report.byDoctor,
  ];
  for (const row of allRows) {
    expect(row.clinicAmount + row.platformAmount + row.doctorAmount).toBe(
      row.totalAmount,
    );
  }

  expect(sumBreakdowns(report.byBranch)).toEqual(expectedTotals);
  expect(sumBreakdowns(report.byDay)).toEqual(expectedTotals);
  expect(sumBreakdowns(Object.values(report.byPaymentMethod))).toEqual(
    expectedTotals,
  );
  expect(sumBreakdowns(Object.values(report.byPatientSource))).toEqual(
    expectedTotals,
  );
  expect(sumBreakdowns(report.byDoctor)).toEqual(expectedTotals);
}

function assertExactReportKeys(report: RevenueReportResponse): void {
  const breakdownKeys = [
    "billCount",
    "clinicAmount",
    "doctorAmount",
    "platformAmount",
    "totalAmount",
  ];

  expect(Object.keys(report).sort()).toEqual([
    "byBranch",
    "byDay",
    "byDoctor",
    "byPatientSource",
    "byPaymentMethod",
    "period",
    "totals",
  ]);

  expect(Object.keys(report.period).sort()).toEqual([
    "branchId",
    "fromDate",
    "scope",
    "toDate",
  ]);
  expect(Object.keys(report.totals).sort()).toEqual([
    ...breakdownKeys,
    "voidedAmount",
    "voidedCount",
  ]);
  expect(Object.keys(report.byPaymentMethod).sort()).toEqual([
    "bank_transfer",
    "card",
    "cash",
    "insurance",
  ]);
  for (const row of Object.values(report.byPaymentMethod)) {
    expect(Object.keys(row).sort()).toEqual(breakdownKeys);
  }
  expect(Object.keys(report.byPatientSource).sort()).toEqual([
    "clinic",
    "doctor_referral",
    "vezeeta",
  ]);
  for (const row of Object.values(report.byPatientSource)) {
    expect(Object.keys(row).sort()).toEqual(breakdownKeys);
  }
  for (const row of report.byBranch) {
    expect(Object.keys(row).sort()).toEqual(
      [...breakdownKeys, "branchCode", "branchId", "branchName"].sort(),
    );
  }
  for (const row of report.byDay) {
    expect(Object.keys(row).sort()).toEqual([...breakdownKeys, "date"].sort());
  }
  for (const row of report.byDoctor) {
    expect(Object.keys(row).sort()).toEqual(
      [
        ...breakdownKeys,
        "branchCode",
        "branchId",
        "doctorActive",
        "doctorId",
        "doctorName",
      ].sort(),
    );
  }
}

function collectKeyShape(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.length > 0 ? [collectKeyShape(value[0])] : [];
  }
  if (typeof value === "object" && value !== null) {
    const entries = Object.keys(value)
      .sort()
      .map((key) => [key, collectKeyShape((value as Record<string, unknown>)[key])]);
    return Object.fromEntries(entries);
  }
  return typeof value;
}

describe("GET /api/reports/revenue", () => {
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
    seeded: SeededReportData;
  } {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "avicenna-reports-"));
    tempDirs.push(dir);
    const db = openDatabase(path.join(dir, "reports.sqlite"));
    openDbs.push(db);
    runMigrations(db, resolveDefaultMigrationsDir());

    const ts = formatCairoIsoTimestamp(new Date(nowMs));

    // Deliberately insert branches out of alphabetical code order to test ordering by branchCode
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
           VALUES ('mgr_reports', 'Manager Reports', 'fast:ManagerPass123!', 'manager', NULL, 1, 0, ?, ?)`,
        )
        .run(ts, ts).lastInsertRowid,
    );

    const recId = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, active, must_change_password, created_at, updated_at)
           VALUES ('rec_reports', 'Reception Reports', 'fast:ReceptionPass123!', 'receptionist', ?, 1, 0, ?, ?)`,
        )
        .run(branch1Id, ts, ts).lastInsertRowid,
    );

    const tempRecId = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, active, must_change_password, created_at, updated_at)
           VALUES ('rec_temp_rep', 'Temp Receptionist', 'fast:TempPass1234!', 'receptionist', ?, 1, 1, ?, ?)`,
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
    const doc1VoidedOnlyId = Number(
      db
        .prepare(
          "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, 'Dr. Voided Only', 'Pediatrics', 1, ?, ?)",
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
        recId,
        tempRecId,
        doc1AId,
        doc1BInactiveId,
        doc1VoidedOnlyId,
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
      patientSource: "doctor_referral" | "clinic" | "vezeeta";
      clinicRateBp: number;
      platformRateBp: number;
      doctorRateBp: number;
      clinicAmount: number;
      platformAmount: number;
      doctorAmount: number;
      paymentMethod: "cash" | "card" | "insurance" | "bank_transfer";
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
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          opts.ref,
          opts.idempotencyKey,
          opts.branchId,
          opts.reservationId ?? null,
          opts.doctorId,
          opts.businessDate,
          opts.amount,
          opts.patientSource,
          opts.clinicRateBp,
          opts.platformRateBp,
          opts.doctorRateBp,
          opts.clinicAmount,
          opts.platformAmount,
          opts.doctorAmount,
          opts.paymentMethod,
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

  it("enforces auth -> password gate -> 403 MANAGER_ONLY before any query validation or DB reads", async () => {
    const nowMs = Date.parse("2026-12-07T10:00:00Z");
    const { db, seeded } = setupTestDb(nowMs);
    const { srv } = await bootApp(db, { now: () => new Date(nowMs) });

    // Unauthenticated -> 401
    const unauthRes = await fetch(
      `${srv.baseUrl}/api/reports/revenue?scope=all&fromDate=2026-12-01&toDate=2026-12-07`,
    );
    expect(unauthRes.status).toBe(401);
    expect(unauthRes.headers.get("cache-control")).toBe("no-store");

    // must_change_password -> 403 PASSWORD_CHANGE_REQUIRED
    const tempCookie = await loginAs(
      srv.baseUrl,
      "rec_temp_rep",
      "TempPass1234!",
    );
    const tempRes = await fetch(
      `${srv.baseUrl}/api/reports/revenue?scope=all&fromDate=2026-12-01&toDate=2026-12-07`,
      { headers: { cookie: tempCookie } },
    );
    expect(tempRes.status).toBe(403);
    await expect(tempRes.json()).resolves.toEqual({
      error: {
        code: "PASSWORD_CHANGE_REQUIRED",
        message: "Password change required",
      },
    });

    // Receptionist gets 403 MANAGER_ONLY even for invalid query, missing params, or nonexistent branch
    const recCookie = await loginAs(
      srv.baseUrl,
      "rec_reports",
      "ReceptionPass123!",
    );
    const auditBefore = (
      db.prepare("SELECT COUNT(*) AS count FROM audit_log").get() as {
        count: number;
      }
    ).count;

    for (const queryString of [
      `branchId=${seeded.branch1Id}&fromDate=2026-12-01&toDate=2026-12-07`,
      `scope=all&fromDate=2026-12-01&toDate=2026-12-07`,
      `branchId=999999&fromDate=bad-date`,
      ``,
    ]) {
      const url = queryString
        ? `${srv.baseUrl}/api/reports/revenue?${queryString}`
        : `${srv.baseUrl}/api/reports/revenue`;
      const res = await fetch(url, { headers: { cookie: recCookie } });
      expect(res.status).toBe(403);
      expect(res.headers.get("cache-control")).toBe("no-store");
      await expect(res.json()).resolves.toEqual({
        error: {
          code: "MANAGER_ONLY",
          message: "Only a manager can perform this action",
        },
      });
    }

    const auditAfter = (
      db.prepare("SELECT COUNT(*) AS count FROM audit_log").get() as {
        count: number;
      }
    ).count;
    expect(auditAfter).toBe(auditBefore);
  });

  it("enforces manager validation before branch 404 lookup and runs zero report SQL on validation/branch errors", async () => {
    const nowMs = Date.parse("2026-12-07T10:00:00Z");
    const { db, seeded } = setupTestDb(nowMs);
    const { srv } = await bootApp(db, { now: () => new Date(nowMs) });
    const mgrCookie = await loginAs(
      srv.baseUrl,
      "mgr_reports",
      "ManagerPass123!",
    );

    const prepareSpy = vi.spyOn(db, "prepare");

    // 1. Nonexistent branch + valid query -> 404 NOT_FOUND, zero report queries
    prepareSpy.mockClear();
    const res404 = await fetch(
      `${srv.baseUrl}/api/reports/revenue?branchId=999999&fromDate=2026-12-01&toDate=2026-12-07`,
      { headers: { cookie: mgrCookie } },
    );
    expect(res404.status).toBe(404);
    await expect(res404.json()).resolves.toEqual({
      error: {
        code: "NOT_FOUND",
        message: "Branch not found",
      },
    });
    const queries404 = prepareSpy.mock.calls.map(([sql]) => String(sql));
    expect(
      queries404.some(
        (sql) => sql.includes("FROM transactions") || sql.includes("FROM doctors"),
      ),
    ).toBe(false);

    // 2. Nonexistent branch + future date -> 400 VALIDATION_ERROR (not 404)
    prepareSpy.mockClear();
    const res400Future = await fetch(
      `${srv.baseUrl}/api/reports/revenue?branchId=999999&fromDate=2026-12-01&toDate=2026-12-08`,
      { headers: { cookie: mgrCookie } },
    );
    expect(res400Future.status).toBe(400);
    await expect(res400Future.json()).resolves.toMatchObject({
      error: {
        code: "VALIDATION_ERROR",
        details: {
          fieldErrors: {
            toDate: ["Date cannot be in the future"],
          },
        },
      },
    });
    expect(
      prepareSpy.mock.calls.some(([sql]) =>
        String(sql).includes("FROM transactions"),
      ),
    ).toBe(false);

    // 3. Nonexistent branch + missing fromDate -> 400 VALIDATION_ERROR (not 404)
    const res400MissingFrom = await fetch(
      `${srv.baseUrl}/api/reports/revenue?branchId=999999&toDate=2026-12-07`,
      { headers: { cookie: mgrCookie } },
    );
    expect(res400MissingFrom.status).toBe(400);
    await expect(res400MissingFrom.json()).resolves.toMatchObject({
      error: {
        code: "VALIDATION_ERROR",
        details: {
          fieldErrors: {
            fromDate: ["fromDate is required"],
          },
        },
      },
    });

    // 4. Valid branch + invalid date -> 400 VALIDATION_ERROR
    const res400InvalidDate = await fetch(
      `${srv.baseUrl}/api/reports/revenue?branchId=${seeded.branch1Id}&fromDate=2026-02-30&toDate=2026-12-07`,
      { headers: { cookie: mgrCookie } },
    );
    expect(res400InvalidDate.status).toBe(400);
    await expect(res400InvalidDate.json()).resolves.toMatchObject({
      error: {
        code: "VALIDATION_ERROR",
        details: {
          fieldErrors: {
            fromDate: ["Date must be a valid calendar date"],
          },
        },
      },
    });

    // 5. Simultaneous failures reported together without echoing user input
    const resMulti = await fetch(
      `${srv.baseUrl}/api/reports/revenue?branchId=badId&scope=branch&fromDate=2099-02-02&toDate=2099-02-01&extraSecret=LeakValue`,
      { headers: { cookie: mgrCookie } },
    );
    expect(resMulti.status).toBe(400);
    const multiBody = (await resMulti.json()) as {
      error: {
        code: string;
        details: {
          formErrors: string[];
          fieldErrors: Record<string, string[]>;
        };
      };
    };
    expect(multiBody.error.code).toBe("VALIDATION_ERROR");
    expect(multiBody.error.details.formErrors).toContain(
      "Unknown query parameters are not allowed",
    );
    expect(multiBody.error.details.fieldErrors.branchId?.length).toBeGreaterThanOrEqual(2);
    expect(multiBody.error.details.fieldErrors.scope?.length).toBeGreaterThanOrEqual(2);
    expect(multiBody.error.details.fieldErrors.fromDate).toContain(
      "Date cannot be in the future",
    );
    expect(multiBody.error.details.fieldErrors.fromDate).toContain(
      "fromDate cannot be after toDate",
    );
    expect(multiBody.error.details.fieldErrors.toDate).toContain(
      "Date cannot be in the future",
    );
    const serializedErr = JSON.stringify(multiBody);
    expect(serializedErr).not.toContain("badId");
    expect(serializedErr).not.toContain("extraSecret");
    expect(serializedErr).not.toContain("LeakValue");
    expect(serializedErr).not.toContain("2099-02-02");
  });

  it("validates query parameter combinations, duplicates, unknowns, scope values, and 366-day cap", async () => {
    const nowMs = Date.parse("2026-12-07T10:00:00Z");
    const { db, seeded } = setupTestDb(nowMs);
    const { srv } = await bootApp(db, { now: () => new Date(nowMs) });
    const mgrCookie = await loginAs(
      srv.baseUrl,
      "mgr_reports",
      "ManagerPass123!",
    );

    const badQueries = [
      `branchId=${seeded.branch1Id}&scope=all&fromDate=2026-12-01&toDate=2026-12-07`,
      `fromDate=2026-12-01&toDate=2026-12-07`,
      `scope=branch&fromDate=2026-12-01&toDate=2026-12-07`,
      `scope=other&fromDate=2026-12-01&toDate=2026-12-07`,
      `scope=all&scope=all&fromDate=2026-12-01&toDate=2026-12-07`,
      `branchId=${seeded.branch1Id}&branchId=${seeded.branch1Id}&fromDate=2026-12-01&toDate=2026-12-07`,
      `scope=all&fromDate=2026-12-01&toDate=2026-12-07&unknown=1`,
      `scope=all&fromDate=2025-12-07&toDate=2026-12-07`, // 366 days? 2025-12-07..2026-12-07 is 366 days! Let's test 367 below
    ];

    // Wait: 2025-12-07 to 2026-12-07 is 366 inclusive days (non-leap year 2026).
    for (const q of badQueries.slice(0, 7)) {
      const res = await fetch(`${srv.baseUrl}/api/reports/revenue?${q}`, {
        headers: { cookie: mgrCookie },
      });
      expect(res.status, `Expected 400 for query ${q}`).toBe(400);
      await expect(res.json()).resolves.toMatchObject({
        error: { code: "VALIDATION_ERROR" },
      });
    }

    // Exactly 366 inclusive days -> 200 with 366 entries in byDay
    const exact366Res = await fetch(
      `${srv.baseUrl}/api/reports/revenue?scope=all&fromDate=2025-12-07&toDate=2026-12-07`,
      { headers: { cookie: mgrCookie } },
    );
    expect(exact366Res.status).toBe(200);
    const exact366Body = (await exact366Res.json()) as RevenueReportResponse;
    expect(exact366Body.byDay).toHaveLength(366);
    expect(exact366Body.byDay[0]?.date).toBe("2025-12-07");
    expect(exact366Body.byDay[365]?.date).toBe("2026-12-07");
    assertReportIdentities(exact366Body);

    // 367 inclusive days -> 400 VALIDATION_ERROR
    const over366Res = await fetch(
      `${srv.baseUrl}/api/reports/revenue?scope=all&fromDate=2025-12-06&toDate=2026-12-07`,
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
  });

  it("enforces Cairo midnight boundary using a fixed mutable clock", async () => {
    let currentNow = new Date("2026-12-07T21:59:59Z"); // 2026-12-07 23:59:59+02:00 in Cairo
    const { db } = setupTestDb(currentNow.getTime());
    const { srv } = await bootApp(db, { now: () => currentNow });
    const mgrCookie = await loginAs(
      srv.baseUrl,
      "mgr_reports",
      "ManagerPass123!",
    );

    const beforeMidnightOk = await fetch(
      `${srv.baseUrl}/api/reports/revenue?scope=all&fromDate=2026-12-07&toDate=2026-12-07`,
      { headers: { cookie: mgrCookie } },
    );
    expect(beforeMidnightOk.status).toBe(200);

    const beforeMidnightNextDay = await fetch(
      `${srv.baseUrl}/api/reports/revenue?scope=all&fromDate=2026-12-08&toDate=2026-12-08`,
      { headers: { cookie: mgrCookie } },
    );
    expect(beforeMidnightNextDay.status).toBe(400);

    // Advance 1 second across Cairo midnight -> 2026-12-08 00:00:00+02:00
    currentNow = new Date("2026-12-07T22:00:00Z");

    const afterMidnightOk = await fetch(
      `${srv.baseUrl}/api/reports/revenue?scope=all&fromDate=2026-12-08&toDate=2026-12-08`,
      { headers: { cookie: mgrCookie } },
    );
    expect(afterMidnightOk.status).toBe(200);
  });

  it("computes single-branch and scope=all reports accurately, ignoring reservation status and excluding voided bills", async () => {
    const nowMs = Date.parse("2026-12-07T10:00:00Z");
    const { db, seeded } = setupTestDb(nowMs);
    const { srv } = await bootApp(db, { now: () => new Date(nowMs) });
    const mgrCookie = await loginAs(
      srv.baseUrl,
      "mgr_reports",
      "ManagerPass123!",
    );

    // Completed reservation with NO bill -> must contribute 0 revenue
    const resCompletedNoBill = Number(
      db
        .prepare(
          `INSERT INTO reservations (
             reference, branch_id, doctor_id, patient_name, phone, date, time, room, status, created_by, created_at, updated_at
           ) VALUES ('BR1-2026-0001', ?, ?, 'Secret Patient Alpha', '01000000011', '2026-12-01', '10:00', 'R1', 'completed', ?, '2026-12-01T09:00:00+02:00', '2026-12-01T10:30:00+02:00')`,
        )
        .run(seeded.branch1Id, seeded.doc1AId, seeded.recId).lastInsertRowid,
    );
    void resCompletedNoBill;

    // Booked reservation WITH a bill -> counts from bill regardless of reservation status
    const resBookedWithBill = Number(
      db
        .prepare(
          `INSERT INTO reservations (
             reference, branch_id, doctor_id, patient_name, phone, date, time, room, status, created_by, created_at, updated_at
           ) VALUES ('BR1-2026-0002', ?, ?, 'Secret Patient Beta', '01000000012', '2026-12-01', '11:00', 'R2', 'booked', ?, '2026-12-01T09:30:00+02:00', '2026-12-01T09:30:00+02:00')`,
        )
        .run(seeded.branch1Id, seeded.doc1AId, seeded.recId).lastInsertRowid,
    );

    // no_show reservation WITH a bill
    const resNoShowWithBill = Number(
      db
        .prepare(
          `INSERT INTO reservations (
             reference, branch_id, doctor_id, patient_name, phone, date, time, room, status, created_by, created_at, updated_at
           ) VALUES ('BR1-2026-0003', ?, ?, 'Secret Patient Gamma', '01000000013', '2026-12-03', '12:00', 'R3', 'no_show', ?, '2026-12-03T09:30:00+02:00', '2026-12-03T12:30:00+02:00')`,
        )
        .run(seeded.branch1Id, seeded.doc1BInactiveId, seeded.recId).lastInsertRowid,
    );

    // Period will be 2026-12-01 .. 2026-12-03
    // 1. Out-of-range bills (2026-11-30 and 2026-12-04) -> must be excluded
    insertBill(db, {
      ref: "BR1-INV-2026-0001",
      idempotencyKey: "11111111-1111-4111-8111-111111111101",
      branchId: seeded.branch1Id,
      doctorId: seeded.doc1AId,
      businessDate: "2026-11-30",
      amount: 999,
      patientSource: "clinic",
      clinicRateBp: 3000,
      platformRateBp: 0,
      doctorRateBp: 7000,
      clinicAmount: 300,
      platformAmount: 0,
      doctorAmount: 699,
      paymentMethod: "cash",
      createdBy: seeded.recId,
    });
    insertBill(db, {
      ref: "BR1-INV-2026-0002",
      idempotencyKey: "11111111-1111-4111-8111-111111111102",
      branchId: seeded.branch1Id,
      doctorId: seeded.doc1AId,
      businessDate: "2026-12-04",
      amount: 888,
      patientSource: "clinic",
      clinicRateBp: 3000,
      platformRateBp: 0,
      doctorRateBp: 7000,
      clinicAmount: 266,
      platformAmount: 0,
      doctorAmount: 622,
      paymentMethod: "cash",
      createdBy: seeded.recId,
    });

    // 2. First day of period (2026-12-01) in BR1: active doc1A, booked reservation
    insertBill(db, {
      ref: "BR1-INV-2026-0003",
      idempotencyKey: "11111111-1111-4111-8111-111111111103",
      branchId: seeded.branch1Id,
      doctorId: seeded.doc1AId,
      reservationId: resBookedWithBill,
      businessDate: "2026-12-01",
      amount: 1000,
      patientSource: "clinic",
      clinicRateBp: 3000,
      platformRateBp: 0,
      doctorRateBp: 7000,
      clinicAmount: 300,
      platformAmount: 0,
      doctorAmount: 700,
      paymentMethod: "cash",
      createdBy: seeded.recId,
    });

    // 3. Voided bill on 2026-12-01 in BR1 for doc1VoidedOnly -> excluded from revenue & byDoctor, counted in voidedCount/voidedAmount
    insertBill(db, {
      ref: "BR1-INV-2026-0004",
      idempotencyKey: "11111111-1111-4111-8111-111111111104",
      branchId: seeded.branch1Id,
      doctorId: seeded.doc1VoidedOnlyId,
      businessDate: "2026-12-01",
      amount: 200,
      patientSource: "clinic",
      clinicRateBp: 2500,
      platformRateBp: 0,
      doctorRateBp: 7500,
      clinicAmount: 50,
      platformAmount: 0,
      doctorAmount: 150,
      paymentMethod: "insurance",
      createdBy: seeded.recId,
      voidedBy: seeded.managerId,
      voidReason: "Voided duplicate patient entry",
    });

    // 4. Last day of period (2026-12-03) in BR1: inactive doc1B, no_show reservation, vezeeta + card
    insertBill(db, {
      ref: "BR1-INV-2026-0005",
      idempotencyKey: "11111111-1111-4111-8111-111111111105",
      branchId: seeded.branch1Id,
      doctorId: seeded.doc1BInactiveId,
      reservationId: resNoShowWithBill,
      businessDate: "2026-12-03",
      amount: 500,
      patientSource: "vezeeta",
      clinicRateBp: 2000,
      platformRateBp: 1000,
      doctorRateBp: 7000,
      clinicAmount: 100,
      platformAmount: 50,
      doctorAmount: 350,
      paymentMethod: "card",
      createdBy: seeded.recId,
    });

    // 5. Middle day (2026-12-02) in BR2: doc2SameName ("Dr. Nadia Karim" in BR2)
    insertBill(db, {
      ref: "BR2-INV-2026-0001",
      idempotencyKey: "11111111-1111-4111-8111-111111111106",
      branchId: seeded.branch2Id,
      doctorId: seeded.doc2SameNameId,
      businessDate: "2026-12-02",
      amount: 800,
      patientSource: "doctor_referral",
      clinicRateBp: 3000,
      platformRateBp: 0,
      doctorRateBp: 7000,
      clinicAmount: 240,
      platformAmount: 0,
      doctorAmount: 560,
      paymentMethod: "bank_transfer",
      createdBy: seeded.managerId,
    });

    // --- Test single branch (BR1) ---
    const br1Res = await fetch(
      `${srv.baseUrl}/api/reports/revenue?branchId=${seeded.branch1Id}&fromDate=2026-12-01&toDate=2026-12-03`,
      { headers: { cookie: mgrCookie } },
    );
    expect(br1Res.status).toBe(200);
    expect(br1Res.headers.get("cache-control")).toBe("no-store");
    const br1Body = (await br1Res.json()) as RevenueReportResponse;

    expect(br1Body.period).toEqual({
      fromDate: "2026-12-01",
      toDate: "2026-12-03",
      scope: "branch",
      branchId: seeded.branch1Id,
    });
    expect(br1Body.totals).toEqual({
      billCount: 2,
      totalAmount: 1500,
      clinicAmount: 400,
      platformAmount: 50,
      doctorAmount: 1050,
      voidedCount: 1,
      voidedAmount: 200,
    });
    expect(br1Body.byBranch).toEqual([
      {
        branchId: seeded.branch1Id,
        branchCode: "BR1",
        branchName: "North Clinic",
        billCount: 2,
        totalAmount: 1500,
        clinicAmount: 400,
        platformAmount: 50,
        doctorAmount: 1050,
      },
    ]);
    expect(br1Body.byDay).toEqual([
      {
        date: "2026-12-01",
        billCount: 1,
        totalAmount: 1000,
        clinicAmount: 300,
        platformAmount: 0,
        doctorAmount: 700,
      },
      {
        date: "2026-12-02",
        billCount: 0,
        totalAmount: 0,
        clinicAmount: 0,
        platformAmount: 0,
        doctorAmount: 0,
      },
      {
        date: "2026-12-03",
        billCount: 1,
        totalAmount: 500,
        clinicAmount: 100,
        platformAmount: 50,
        doctorAmount: 350,
      },
    ]);
    expect(br1Body.byDoctor).toEqual([
      {
        branchId: seeded.branch1Id,
        branchCode: "BR1",
        doctorId: seeded.doc1AId,
        doctorName: "Dr. Nadia Karim",
        doctorActive: true,
        billCount: 1,
        totalAmount: 1000,
        clinicAmount: 300,
        platformAmount: 0,
        doctorAmount: 700,
      },
      {
        branchId: seeded.branch1Id,
        branchCode: "BR1",
        doctorId: seeded.doc1BInactiveId,
        doctorName: "Dr. Omar Selim",
        doctorActive: false,
        billCount: 1,
        totalAmount: 500,
        clinicAmount: 100,
        platformAmount: 50,
        doctorAmount: 350,
      },
    ]);
    assertExactReportKeys(br1Body);
    assertReportIdentities(br1Body);

    // --- Test scope=all ---
    const allRes = await fetch(
      `${srv.baseUrl}/api/reports/revenue?scope=all&fromDate=2026-12-01&toDate=2026-12-03`,
      { headers: { cookie: mgrCookie } },
    );
    expect(allRes.status).toBe(200);
    const allBody = (await allRes.json()) as RevenueReportResponse;

    expect(allBody.period).toEqual({
      fromDate: "2026-12-01",
      toDate: "2026-12-03",
      scope: "all",
      branchId: null,
    });
    expect(allBody.totals).toEqual({
      billCount: 3,
      totalAmount: 2300,
      clinicAmount: 640,
      platformAmount: 50,
      doctorAmount: 1610,
      voidedCount: 1,
      voidedAmount: 200,
    });
    // Ordered by branchCode (BR1, BR2, BR3 including zero-bill BR3)
    expect(allBody.byBranch.map((b) => b.branchCode)).toEqual([
      "BR1",
      "BR2",
      "BR3",
    ]);
    expect(allBody.byBranch[2]).toEqual({
      branchId: seeded.branch3Id,
      branchCode: "BR3",
      branchName: "West Clinic",
      billCount: 0,
      totalAmount: 0,
      clinicAmount: 0,
      platformAmount: 0,
      doctorAmount: 0,
    });
    // Same doctor name across BR1 and BR2 appears as two distinct rows ordered by totalAmount DESC
    expect(allBody.byDoctor).toEqual([
      {
        branchId: seeded.branch1Id,
        branchCode: "BR1",
        doctorId: seeded.doc1AId,
        doctorName: "Dr. Nadia Karim",
        doctorActive: true,
        billCount: 1,
        totalAmount: 1000,
        clinicAmount: 300,
        platformAmount: 0,
        doctorAmount: 700,
      },
      {
        branchId: seeded.branch2Id,
        branchCode: "BR2",
        doctorId: seeded.doc2SameNameId,
        doctorName: "Dr. Nadia Karim",
        doctorActive: true,
        billCount: 1,
        totalAmount: 800,
        clinicAmount: 240,
        platformAmount: 0,
        doctorAmount: 560,
      },
      {
        branchId: seeded.branch1Id,
        branchCode: "BR1",
        doctorId: seeded.doc1BInactiveId,
        doctorName: "Dr. Omar Selim",
        doctorActive: false,
        billCount: 1,
        totalAmount: 500,
        clinicAmount: 100,
        platformAmount: 50,
        doctorAmount: 350,
      },
    ]);
    assertExactReportKeys(allBody);
    assertReportIdentities(allBody);

    // No patient data, creator, idempotency key, or void reason anywhere in response
    for (const serialized of [JSON.stringify(br1Body), JSON.stringify(allBody)]) {
      expect(serialized).not.toContain("Secret Patient");
      expect(serialized).not.toContain("01000000011");
      expect(serialized).not.toContain("01000000012");
      expect(serialized).not.toContain("01000000013");
      expect(serialized).not.toContain("11111111-1111-4111-8111");
      expect(serialized).not.toContain("Voided duplicate");
      expect(serialized).not.toContain("createdBy");
      expect(serialized).not.toContain("voidedBy");
      expect(serialized).not.toContain("voidReason");
      expect(serialized).not.toContain("idempotencyKey");
    }

    // Key structure matches shared/revenue-report-fixture.json exactly
    const fixturePath = path.resolve(
      import.meta.dirname,
      "../../../shared/revenue-report-fixture.json",
    );
    const fixture = JSON.parse(fs.readFileSync(fixturePath, "utf8")) as {
      branchReport: unknown;
      allBranchesReport: unknown;
    };
    expect(collectKeyShape(br1Body)).toEqual(collectKeyShape(fixture.branchReport));
    expect(collectKeyShape(allBody)).toEqual(
      collectKeyShape(fixture.allBranchesReport),
    );
  });

  it("handles empty periods with all canonical keys zeroed", async () => {
    const nowMs = Date.parse("2026-12-07T10:00:00Z");
    const { db } = setupTestDb(nowMs);
    const { srv } = await bootApp(db, { now: () => new Date(nowMs) });
    const mgrCookie = await loginAs(
      srv.baseUrl,
      "mgr_reports",
      "ManagerPass123!",
    );

    const res = await fetch(
      `${srv.baseUrl}/api/reports/revenue?scope=all&fromDate=2026-12-05&toDate=2026-12-07`,
      { headers: { cookie: mgrCookie } },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as RevenueReportResponse;

    expect(body.totals).toEqual({
      billCount: 0,
      totalAmount: 0,
      clinicAmount: 0,
      platformAmount: 0,
      doctorAmount: 0,
      voidedCount: 0,
      voidedAmount: 0,
    });
    expect(body.byBranch).toHaveLength(3);
    expect(body.byDay.map((d) => d.date)).toEqual([
      "2026-12-05",
      "2026-12-06",
      "2026-12-07",
    ]);
    expect(body.byDoctor).toEqual([]);
    assertExactReportKeys(body);
    assertReportIdentities(body);
  });

  it("orders byDoctor ties by doctorName COLLATE NOCASE ASC then doctorId ASC", async () => {
    const nowMs = Date.parse("2026-12-07T10:00:00Z");
    const { db, seeded } = setupTestDb(nowMs);
    const { srv } = await bootApp(db, { now: () => new Date(nowMs) });
    const mgrCookie = await loginAs(
      srv.baseUrl,
      "mgr_reports",
      "ManagerPass123!",
    );

    const ts = formatCairoIsoTimestamp(new Date(nowMs));
    const docAlphaId = Number(
      db
        .prepare(
          "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, 'Dr. Alpha', 'ENT', 1, ?, ?)",
        )
        .run(seeded.branch1Id, ts, ts).lastInsertRowid,
    );

    // Same 500 EGP total for docAlpha (BR1), doc2SameName (BR2, Dr. Nadia Karim), and doc1BInactive (BR1, Dr. Omar Selim)
    insertBill(db, {
      ref: "BR1-INV-2026-0010",
      idempotencyKey: "22222222-2222-4222-8222-222222222201",
      branchId: seeded.branch1Id,
      doctorId: seeded.doc1BInactiveId,
      businessDate: "2026-12-06",
      amount: 500,
      patientSource: "clinic",
      clinicRateBp: 2000,
      platformRateBp: 0,
      doctorRateBp: 8000,
      clinicAmount: 100,
      platformAmount: 0,
      doctorAmount: 400,
      paymentMethod: "cash",
      createdBy: seeded.recId,
    });
    insertBill(db, {
      ref: "BR2-INV-2026-0010",
      idempotencyKey: "22222222-2222-4222-8222-222222222202",
      branchId: seeded.branch2Id,
      doctorId: seeded.doc2SameNameId,
      businessDate: "2026-12-06",
      amount: 500,
      patientSource: "clinic",
      clinicRateBp: 2000,
      platformRateBp: 0,
      doctorRateBp: 8000,
      clinicAmount: 100,
      platformAmount: 0,
      doctorAmount: 400,
      paymentMethod: "cash",
      createdBy: seeded.managerId,
    });
    insertBill(db, {
      ref: "BR1-INV-2026-0011",
      idempotencyKey: "22222222-2222-4222-8222-222222222203",
      branchId: seeded.branch1Id,
      doctorId: docAlphaId,
      businessDate: "2026-12-06",
      amount: 500,
      patientSource: "clinic",
      clinicRateBp: 2000,
      platformRateBp: 0,
      doctorRateBp: 8000,
      clinicAmount: 100,
      platformAmount: 0,
      doctorAmount: 400,
      paymentMethod: "cash",
      createdBy: seeded.recId,
    });
    insertBill(db, {
      ref: "BR1-INV-2026-0012",
      idempotencyKey: "22222222-2222-4222-8222-222222222204",
      branchId: seeded.branch1Id,
      doctorId: seeded.doc1AId,
      businessDate: "2026-12-06",
      amount: 500,
      patientSource: "clinic",
      clinicRateBp: 2000,
      platformRateBp: 0,
      doctorRateBp: 8000,
      clinicAmount: 100,
      platformAmount: 0,
      doctorAmount: 400,
      paymentMethod: "cash",
      createdBy: seeded.recId,
    });

    const res = await fetch(
      `${srv.baseUrl}/api/reports/revenue?scope=all&fromDate=2026-12-06&toDate=2026-12-06`,
      { headers: { cookie: mgrCookie } },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as RevenueReportResponse;

    expect(
      body.byDoctor.map((d) => ({
        doctorId: d.doctorId,
        doctorName: d.doctorName,
        branchCode: d.branchCode,
      })),
    ).toEqual([
      { doctorId: docAlphaId, doctorName: "Dr. Alpha", branchCode: "BR1" },
      {
        doctorId: seeded.doc1AId,
        doctorName: "Dr. Nadia Karim",
        branchCode: "BR1",
      },
      {
        doctorId: seeded.doc2SameNameId,
        doctorName: "Dr. Nadia Karim",
        branchCode: "BR2",
      },
      {
        doctorId: seeded.doc1BInactiveId,
        doctorName: "Dr. Omar Selim",
        branchCode: "BR1",
      },
    ]);
  });

  it("uses covering/date-range indexes for all report queries without full table scans on transactions (EXPLAIN QUERY PLAN)", () => {
    const nowMs = Date.parse("2026-12-07T10:00:00Z");
    const { db, seeded } = setupTestDb(nowMs);

    // Seed sample transactions across branches and dates
    insertBill(db, {
      ref: "BR1-INV-2026-0001",
      idempotencyKey: "33333333-3333-4333-8333-333333333301",
      branchId: seeded.branch1Id,
      doctorId: seeded.doc1AId,
      businessDate: "2026-12-01",
      amount: 300,
      patientSource: "clinic",
      clinicRateBp: 2000,
      platformRateBp: 0,
      doctorRateBp: 8000,
      clinicAmount: 60,
      platformAmount: 0,
      doctorAmount: 240,
      paymentMethod: "cash",
      createdBy: seeded.recId,
    });
    insertBill(db, {
      ref: "BR2-INV-2026-0001",
      idempotencyKey: "33333333-3333-4333-8333-333333333302",
      branchId: seeded.branch2Id,
      doctorId: seeded.doc2SameNameId,
      businessDate: "2026-12-02",
      amount: 400,
      patientSource: "vezeeta",
      clinicRateBp: 2000,
      platformRateBp: 1000,
      doctorRateBp: 7000,
      clinicAmount: 80,
      platformAmount: 40,
      doctorAmount: 280,
      paymentMethod: "card",
      createdBy: seeded.managerId,
    });

    const queriesAll = buildRevenueReportQueries({
      scope: "all",
      branchId: null,
      fromDate: "2026-12-01",
      toDate: "2026-12-07",
    });
    const queriesBranch = buildRevenueReportQueries({
      scope: "branch",
      branchId: seeded.branch1Id,
      fromDate: "2026-12-01",
      toDate: "2026-12-07",
    });

    for (const [label, stmt] of [
      ["all.overall", queriesAll.overall],
      ["all.byBranch", queriesAll.byBranch],
      ["all.byDay", queriesAll.byDay],
      ["all.byDoctor", queriesAll.byDoctor],
      ["branch.overall", queriesBranch.overall],
      ["branch.byBranch", queriesBranch.byBranch],
      ["branch.byDay", queriesBranch.byDay],
      ["branch.byDoctor", queriesBranch.byDoctor],
    ] as const) {
      const planRows = db
        .prepare(`EXPLAIN QUERY PLAN ${stmt.sql}`)
        .all(...stmt.params) as Array<{ detail: string }>;
      const details = planRows.map((row) => row.detail);
      const joined = details.join(" | ");

      expect(joined, `Full SCAN transactions detected in ${label}: ${joined}`).not.toMatch(
        /\bSCAN (?:transactions|t)\b/,
      );

      const txStep = details.find((d) =>
        /\b(?:transactions|t)\b.*\bUSING\b/i.test(d),
      );
      expect(
        txStep,
        `Expected indexed SEARCH on transactions in ${label}: ${joined}`,
      ).toBeDefined();
      expect(txStep).toMatch(/\bSEARCH\b.*\bUSING\b.*\bINDEX\b/i);

      if (label.startsWith("all.")) {
        expect(
          txStep,
          `Expected idx_transactions_business_date_report for ${label}: ${joined}`,
        ).toContain("idx_transactions_business_date_report");
      }
    }
  });
});

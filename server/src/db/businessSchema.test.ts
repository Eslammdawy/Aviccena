import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { calculateSplit } from "../domain/split.js";
import {
  cairoDateSchema,
  cairoIsoTimestampSchema,
  nullableRoomSchema,
  time24hSchema,
} from "../schemas/domain.js";
import {
  compareIsoTimestampsByInstant,
  formatCairoDate,
  formatCairoIsoTimestamp,
  parseIsoTimestampInstantMs,
} from "../utils/time.js";
import { openDatabase } from "./connection.js";
import { resolveDefaultMigrationsDir, runMigrations } from "./migrator.js";

const T0 = "2026-11-29T10:00:00+02:00";
const T1 = "2026-11-29T11:00:00+02:00";
const T_EARLIER = "2026-11-29T09:00:00+02:00";

interface SeedIds {
  branchA: number;
  branchB: number;
  managerId: number;
  receptionistA: number;
  doctorA1: number;
  doctorA2: number;
  doctorB1: number;
  reservationA1: number;
}

describe("001_business_tables migration, schema constraints, and domain validation", () => {
  const tempDirs: string[] = [];
  const openDbs: Database.Database[] = [];

  afterEach(() => {
    for (const db of openDbs.splice(0)) {
      if (db.open) {
        db.close();
      }
    }
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function setupMigratedDb(): Database.Database {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "avicenna-schema-"));
    tempDirs.push(dir);
    const db = openDatabase(path.join(dir, "schema.sqlite"));
    openDbs.push(db);
    runMigrations(db, resolveDefaultMigrationsDir());
    return db;
  }

  function seedBase(db: Database.Database): SeedIds {
    const branchA = Number(
      db
        .prepare("INSERT INTO branches (code, name, created_at, updated_at) VALUES (?, ?, ?, ?)")
        .run("MAI", "Maadi", T0, T0).lastInsertRowid,
    );
    const branchB = Number(
      db
        .prepare("INSERT INTO branches (code, name, created_at, updated_at) VALUES (?, ?, ?, ?)")
        .run("NAS", "Nasr City", T0, T0).lastInsertRowid,
    );

    const managerId = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, created_at, updated_at)
           VALUES (?, ?, ?, 'manager', NULL, ?, ?)`,
        )
        .run("mgr_admin", "Clinic Manager", "hash1", T0, T0).lastInsertRowid,
    );

    const receptionistA = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, created_at, updated_at)
           VALUES (?, ?, ?, 'receptionist', ?, ?, ?)`,
        )
        .run("rec_maadi", "Maadi Reception", "hash2", branchA, T0, T0).lastInsertRowid,
    );

    const doctorA1 = Number(
      db
        .prepare(
          `INSERT INTO doctors (branch_id, name, specialty, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(branchA, "Dr. Ahmed", "Cardiology", T0, T0).lastInsertRowid,
    );
    const doctorA2 = Number(
      db
        .prepare(
          `INSERT INTO doctors (branch_id, name, specialty, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(branchA, "Dr. Mona", "Dermatology", T0, T0).lastInsertRowid,
    );
    const doctorB1 = Number(
      db
        .prepare(
          `INSERT INTO doctors (branch_id, name, specialty, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(branchB, "Dr. Karim", "Pediatrics", T0, T0).lastInsertRowid,
    );

    const reservationA1 = Number(
      db
        .prepare(
          `INSERT INTO reservations (
             reference, branch_id, doctor_id, patient_name, phone, date, time, room, status, created_by, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'booked', ?, ?, ?)`,
        )
        .run(
          "RES-MAI-2026-0001",
          branchA,
          doctorA1,
          "Patient One",
          "01000000001",
          "2026-11-29",
          "14:00",
          "Room 1",
          receptionistA,
          T0,
          T0,
        ).lastInsertRowid,
    );

    return {
      branchA,
      branchB,
      managerId,
      receptionistA,
      doctorA1,
      doctorA2,
      doctorB1,
      reservationA1,
    };
  }

  function insertValidTransaction(
    db: Database.Database,
    overrides: Partial<{
      reference: string;
      idempotency_key: string;
      branch_id: number;
      reservation_id: number | null;
      doctor_id: number;
      business_date: string;
      amount: number;
      patient_source: "doctor_referral" | "clinic" | "vezeeta";
      clinic_rate_bp: number;
      platform_rate_bp: number;
      doctor_rate_bp: number;
      clinic_amount: number;
      platform_amount: number;
      doctor_amount: number;
      payment_method: "cash" | "card" | "insurance" | "bank_transfer";
      created_by: number;
      created_at: string;
      voided_at: string | null;
      voided_by: number | null;
      void_reason: string | null;
    }>,
  ): number {
    const split = calculateSplit(
      overrides.amount ?? 50_000,
      overrides.patient_source ?? "clinic",
      overrides.clinic_rate_bp ?? 3000,
      overrides.platform_rate_bp ?? 0,
    );

    const params = {
      reference: overrides.reference ?? "TXN-MAI-2026-0001",
      idempotency_key: overrides.idempotency_key ?? "idem-1",
      branch_id: overrides.branch_id ?? 1,
      reservation_id: overrides.reservation_id === undefined ? 1 : overrides.reservation_id,
      doctor_id: overrides.doctor_id ?? 1,
      business_date: overrides.business_date ?? "2026-11-29",
      amount: overrides.amount ?? 50_000,
      patient_source: overrides.patient_source ?? "clinic",
      clinic_rate_bp: overrides.clinic_rate_bp ?? split.clinicRateBp,
      platform_rate_bp: overrides.platform_rate_bp ?? split.platformRateBp,
      doctor_rate_bp: overrides.doctor_rate_bp ?? split.doctorRateBp,
      clinic_amount: overrides.clinic_amount ?? split.clinicAmount,
      platform_amount: overrides.platform_amount ?? split.platformAmount,
      doctor_amount: overrides.doctor_amount ?? split.doctorAmount,
      payment_method: overrides.payment_method ?? "cash",
      created_by: overrides.created_by ?? 1,
      created_at: overrides.created_at ?? T0,
      voided_at: overrides.voided_at ?? null,
      voided_by: overrides.voided_by ?? null,
      void_reason: overrides.void_reason ?? null,
    };

    return Number(
      db
        .prepare(
          `INSERT INTO transactions (
             reference, idempotency_key, branch_id, reservation_id, doctor_id, business_date,
             amount, patient_source, clinic_rate_bp, platform_rate_bp, doctor_rate_bp,
             clinic_amount, platform_amount, doctor_amount, payment_method,
             created_by, created_at, voided_at, voided_by, void_reason
           ) VALUES (
             @reference, @idempotency_key, @branch_id, @reservation_id, @doctor_id, @business_date,
             @amount, @patient_source, @clinic_rate_bp, @platform_rate_bp, @doctor_rate_bp,
             @clinic_amount, @platform_amount, @doctor_amount, @payment_method,
             @created_by, @created_at, @voided_at, @voided_by, @void_reason
           )`,
        )
        .run(params).lastInsertRowid,
    );
  }

  it("creates all 7 business tables as STRICT tables without SQLite CURRENT_TIMESTAMP defaults", () => {
    const db = setupMigratedDb();

    const tables = db
      .prepare(
        `SELECT name, sql FROM sqlite_master
         WHERE type = 'table' AND name IN ('branches', 'users', 'doctors', 'reservations', 'transactions', 'audit_log', 'counters')
         ORDER BY name`,
      )
      .all() as Array<{ name: string; sql: string }>;

    expect(tables).toHaveLength(7);
    for (const table of tables) {
      expect(table.sql.toUpperCase()).toContain("STRICT");
      expect(table.sql.toUpperCase()).not.toContain("CURRENT_TIMESTAMP");
    }

    // STRICT table rejects wrong affinity (PK and non-PK INTEGER columns)
    expect(() =>
      db
        .prepare("INSERT INTO branches (id, code, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
        .run("not-an-int", "TST", "Test", T0, T0),
    ).toThrow(/datatype mismatch/i);

    const branchId = Number(
      db
        .prepare("INSERT INTO branches (code, name, created_at, updated_at) VALUES (?, ?, ?, ?)")
        .run("TST", "Test", T0, T0).lastInsertRowid,
    );
    expect(() =>
      db
        .prepare(
          "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .run(branchId, "Dr. Strict", "GP", "yes", T0, T0),
    ).toThrow(/cannot store TEXT value in INTEGER/i);
  });

  it("validates Cairo timestamps, instant comparisons, and matching Zod domain schemas", () => {
    const db = setupMigratedDb();
    seedBase(db);

    // Helper comparisons by instant across DST offset change (2026-10-30 00:00 Cairo DST fallback):
    // 2026-10-29T23:30:00+03:00 is 20:30Z, which is EARLIER than 2026-10-29T23:00:00+02:00 (21:00Z),
    // even though raw text "23:30" > "23:00"!
    const dstBeforeFallback = "2026-10-29T23:30:00+03:00";
    const dstAfterFallback = "2026-10-29T23:00:00+02:00";
    expect(compareIsoTimestampsByInstant(dstBeforeFallback, dstAfterFallback)).toBe(-1);
    expect(compareIsoTimestampsByInstant(dstAfterFallback, dstBeforeFallback)).toBe(1);
    expect(
      compareIsoTimestampsByInstant("2026-11-29T12:00:00+02:00", "2026-11-29T13:00:00+03:00"),
    ).toBe(0);
    expect(() => parseIsoTimestampInstantMs("2026-02-30T10:00:00+02:00")).toThrow(
      /Invalid calendar date/,
    );
    expect(formatCairoDate(new Date("2026-11-29T22:30:00Z"))).toBe("2026-11-30");
    expect(formatCairoIsoTimestamp(new Date("2026-11-29T22:30:00Z"))).toBe(
      "2026-11-30T00:30:00+02:00",
    );

    // Zod schemas for dates, times, timestamps, and room
    expect(cairoDateSchema.safeParse("2024-02-29").success).toBe(true); // valid leap day
    expect(cairoDateSchema.safeParse("2026-02-29").success).toBe(false); // invalid leap day
    expect(cairoDateSchema.safeParse("2026-02-30").success).toBe(false);
    expect(cairoDateSchema.safeParse("2026-1-5").success).toBe(false);

    expect(time24hSchema.safeParse("00:00").success).toBe(true);
    expect(time24hSchema.safeParse("23:59").success).toBe(true);
    expect(time24hSchema.safeParse("9:00").success).toBe(false);
    expect(time24hSchema.safeParse("24:00").success).toBe(false);
    expect(time24hSchema.safeParse("12:60").success).toBe(false);

    expect(nullableRoomSchema.safeParse(null).success).toBe(true);
    expect(nullableRoomSchema.safeParse("Room 2").success).toBe(true);
    expect(nullableRoomSchema.safeParse("   ").success).toBe(false);
    expect(cairoIsoTimestampSchema.safeParse("2026-11-29T10:00:00Z").success).toBe(false);
    expect(cairoIsoTimestampSchema.safeParse("2026-02-30T10:00:00+02:00").success).toBe(false);

    // DB rejects non-Cairo / invalid-offset / impossible-calendar timestamps
    for (const badTs of [
      "2026-11-29 10:00:00",
      "2026-11-29T10:00:00Z",
      "2026-11-29T10:00:00+00:00",
      "2026-02-30T10:00:00+02:00",
      "2026-11-29T24:00:00+02:00",
    ]) {
      expect(() =>
        db
          .prepare("INSERT INTO branches (code, name, created_at, updated_at) VALUES (?, ?, ?, ?)")
          .run("BAD", "Bad Branch", badTs, badTs),
      ).toThrow();
    }

    // DB rejects updated_at earlier than created_at and protects immutable created_at
    expect(() =>
      db
        .prepare("INSERT INTO branches (code, name, created_at, updated_at) VALUES (?, ?, ?, ?)")
        .run("BWD", "Backwards", T1, T0),
    ).toThrow();

    expect(() =>
      db.prepare("UPDATE branches SET created_at = ? WHERE code = 'MAI'").run(T1),
    ).toThrow(/created_at is immutable/i);

    db.prepare("UPDATE branches SET name = 'Maadi Main', updated_at = ? WHERE code = 'MAI'").run(T1);
    expect(() =>
      db.prepare("UPDATE branches SET updated_at = ? WHERE code = 'MAI'").run(T0),
    ).toThrow(/updated_at cannot move backwards/i);
  });

  it("enforces users rules: case-insensitive username, password defaults, and receptionist branch rules", () => {
    const db = setupMigratedDb();
    const ids = seedBase(db);

    // Default must_change_password = 1, active = 1, password_changed_at = NULL
    const mgrRow = db
      .prepare("SELECT active, must_change_password, password_changed_at FROM users WHERE id = ?")
      .get(ids.managerId) as {
      active: number;
      must_change_password: number;
      password_changed_at: string | null;
    };
    expect(mgrRow).toEqual({ active: 1, must_change_password: 1, password_changed_at: null });

    // Case-insensitive username uniqueness
    expect(() =>
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, created_at, updated_at)
           VALUES (?, ?, ?, 'manager', NULL, ?, ?)`,
        )
        .run("MGR_ADMIN", "Duplicate Admin", "hash", T0, T0),
    ).toThrow(/UNIQUE constraint failed/i);

    // Receptionist without branch_id rejected
    expect(() =>
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, created_at, updated_at)
           VALUES (?, ?, ?, 'receptionist', NULL, ?, ?)`,
        )
        .run("rec_orphan", "Orphan", "hash", T0, T0),
    ).toThrow(/CHECK constraint failed/i);

    // Manager can have a home branch_id
    const mgrWithBranch = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, created_at, updated_at)
           VALUES (?, ?, ?, 'manager', ?, ?, ?)`,
        )
        .run("mgr_maadi", "Maadi Manager", "hash", ids.branchA, T0, T0).lastInsertRowid,
    );
    expect(mgrWithBranch).toBeGreaterThan(0);

    // Demoting a branchless manager to receptionist without setting branch_id must fail
    expect(() =>
      db
        .prepare("UPDATE users SET role = 'receptionist', updated_at = ? WHERE id = ?")
        .run(T1, ids.managerId),
    ).toThrow(/CHECK constraint failed/i);

    // password_changed_at cannot be earlier than created_at
    expect(() =>
      db
        .prepare(
          "UPDATE users SET must_change_password = 0, password_changed_at = ?, updated_at = ? WHERE id = ?",
        )
        .run(T_EARLIER, T1, ids.managerId),
    ).toThrow(/CHECK constraint failed/i);

    // Valid password change succeeds
    db.prepare(
      "UPDATE users SET must_change_password = 0, password_changed_at = ?, updated_at = ? WHERE id = ?",
    ).run(T1, T1, ids.managerId);
  });

  it("enforces reservation date/time/room checks, active double-booking prevention, and branch/doctor matching", () => {
    const db = setupMigratedDb();
    const ids = seedBase(db);

    // Valid leap day and nullable room succeed
    const leapResId = Number(
      db
        .prepare(
          `INSERT INTO reservations (
             reference, branch_id, doctor_id, patient_name, phone, date, time, room, status, created_by, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'booked', ?, ?, ?)`,
        )
        .run(
          "RES-MAI-2024-0001",
          ids.branchA,
          ids.doctorA1,
          "Leap Patient",
          "01000000002",
          "2024-02-29",
          "09:00",
          null,
          ids.managerId, // manager with NULL branch can create for branchA
          T0,
          T0,
        ).lastInsertRowid,
    );
    expect(leapResId).toBeGreaterThan(0);

    // Reject 9:00, 24:00, 12:60, 2026-02-30, 2026-02-29, blank room
    const invalidReservations: Array<{
      ref: string;
      branchId: number;
      doctorId: number;
      date: string;
      time: string;
      room: string | null;
    }> = [
      { ref: "R-BAD-1", branchId: ids.branchA, doctorId: ids.doctorA1, date: "2026-11-29", time: "9:00", room: null },
      { ref: "R-BAD-2", branchId: ids.branchA, doctorId: ids.doctorA1, date: "2026-11-29", time: "24:00", room: null },
      { ref: "R-BAD-3", branchId: ids.branchA, doctorId: ids.doctorA1, date: "2026-11-29", time: "12:60", room: null },
      { ref: "R-BAD-4", branchId: ids.branchA, doctorId: ids.doctorA1, date: "2026-02-30", time: "10:00", room: null },
      { ref: "R-BAD-5", branchId: ids.branchA, doctorId: ids.doctorA1, date: "2026-02-29", time: "10:00", room: null },
      { ref: "R-BAD-6", branchId: ids.branchA, doctorId: ids.doctorA1, date: "2026-11-29", time: "10:00", room: "   " },
      // Mismatched doctor branch (doctorB1 belongs to branchB, reservation is branchA)
      { ref: "R-BAD-7", branchId: ids.branchA, doctorId: ids.doctorB1, date: "2026-11-29", time: "10:00", room: null },
    ];

    for (const bad of invalidReservations) {
      expect(() =>
        db
          .prepare(
            `INSERT INTO reservations (
               reference, branch_id, doctor_id, patient_name, phone, date, time, room, status, created_by, created_at, updated_at
             ) VALUES (?, ?, ?, 'Bad Patient', '0100', ?, ?, ?, 'booked', ?, ?, ?)`,
          )
          .run(bad.ref, bad.branchId, bad.doctorId, bad.date, bad.time, bad.room, ids.managerId, T0, T0),
      ).toThrow();
    }

    // Double booking on same doctor, date, time (non-cancelled) fails
    expect(() =>
      db
        .prepare(
          `INSERT INTO reservations (
             reference, branch_id, doctor_id, patient_name, phone, date, time, room, status, created_by, created_at, updated_at
           ) VALUES (?, ?, ?, 'Double Book', '0100', '2026-11-29', '14:00', NULL, 'booked', ?, ?, ?)`,
        )
        .run("RES-MAI-2026-0002", ids.branchA, ids.doctorA1, ids.receptionistA, T0, T0),
    ).toThrow(/UNIQUE constraint failed/i);

    // Cancelling the existing reservation frees the slot for a new active booking
    db.prepare("UPDATE reservations SET status = 'cancelled', updated_at = ? WHERE id = ?").run(
      T1,
      ids.reservationA1,
    );
    const rebookedId = Number(
      db
        .prepare(
          `INSERT INTO reservations (
             reference, branch_id, doctor_id, patient_name, phone, date, time, room, status, created_by, created_at, updated_at
           ) VALUES (?, ?, ?, 'Rebooked Patient', '0100', '2026-11-29', '14:00', NULL, 'booked', ?, ?, ?)`,
        )
        .run("RES-MAI-2026-0003", ids.branchA, ids.doctorA1, ids.receptionistA, T1, T1).lastInsertRowid,
    );
    expect(rebookedId).toBeGreaterThan(0);

    // Unique reservation reference (case-insensitive)
    expect(() =>
      db
        .prepare(
          `INSERT INTO reservations (
             reference, branch_id, doctor_id, patient_name, phone, date, time, room, status, created_by, created_at, updated_at
           ) VALUES (?, ?, ?, 'Dup Ref', '0100', '2026-11-29', '15:00', NULL, 'booked', ?, ?, ?)`,
        )
        .run("res-mai-2026-0003", ids.branchA, ids.doctorA1, ids.receptionistA, T1, T1),
    ).toThrow(/UNIQUE constraint failed/i);
  });

  it("enforces transaction financial rules, idempotency_key, branch/doctor matching, immutability, and one-time voiding", () => {
    const db = setupMigratedDb();
    const ids = seedBase(db);

    // Multiple transactions allowed per reservation, plus walk-in (reservation_id = NULL)
    const tx1 = insertValidTransaction(db, {
      reference: "TXN-MAI-2026-0001",
      idempotency_key: "key-1",
      branch_id: ids.branchA,
      reservation_id: ids.reservationA1,
      doctor_id: ids.doctorA1,
      created_by: ids.managerId, // manager with NULL branch creates valid branchA transaction
    });
    const tx2 = insertValidTransaction(db, {
      reference: "TXN-MAI-2026-0002",
      idempotency_key: "key-2",
      branch_id: ids.branchA,
      reservation_id: ids.reservationA1,
      doctor_id: ids.doctorA1,
      patient_source: "vezeeta",
      clinic_rate_bp: 2000,
      platform_rate_bp: 1500,
      created_by: ids.receptionistA,
    });
    const walkInTx = insertValidTransaction(db, {
      reference: "TXN-MAI-2026-0003",
      idempotency_key: "key-3",
      branch_id: ids.branchB,
      reservation_id: null,
      doctor_id: ids.doctorB1,
      created_by: ids.managerId,
    });
    expect(tx1).toBeGreaterThan(0);
    expect(tx2).toBeGreaterThan(0);
    expect(walkInTx).toBeGreaterThan(0);

    // Duplicate idempotency_key rejected
    expect(() =>
      insertValidTransaction(db, {
        reference: "TXN-MAI-2026-9001",
        idempotency_key: "key-1",
        branch_id: ids.branchA,
        reservation_id: null,
        doctor_id: ids.doctorA1,
        created_by: ids.receptionistA,
      }),
    ).toThrow(/Replacing existing transactions is forbidden|UNIQUE constraint failed/i);

    // Duplicate reference (case-insensitive) rejected
    expect(() =>
      insertValidTransaction(db, {
        reference: "txn-mai-2026-0001",
        idempotency_key: "key-9001",
        branch_id: ids.branchA,
        reservation_id: null,
        doctor_id: ids.doctorA1,
        created_by: ids.receptionistA,
      }),
    ).toThrow(/Replacing existing transactions is forbidden|UNIQUE constraint failed/i);

    // Branch / doctor / reservation mismatch rules
    expect(() =>
      insertValidTransaction(db, {
        reference: "TXN-BAD-BR1",
        idempotency_key: "bad-br1",
        branch_id: ids.branchB,
        reservation_id: null,
        doctor_id: ids.doctorA1, // doctor belongs to branchA
        created_by: ids.managerId,
      }),
    ).toThrow(/FOREIGN KEY constraint failed/i);

    expect(() =>
      insertValidTransaction(db, {
        reference: "TXN-BAD-DOC",
        idempotency_key: "bad-doc",
        branch_id: ids.branchA,
        reservation_id: ids.reservationA1, // belongs to doctorA1
        doctor_id: ids.doctorA2, // same branch, wrong doctor
        created_by: ids.receptionistA,
      }),
    ).toThrow(/FOREIGN KEY constraint failed/i);

    // Financial, rate, vezeeta, and business_date rules
    const badTxCases: Array<Parameters<typeof insertValidTransaction>[1]> = [
      { reference: "TX-A0", idempotency_key: "k-a0", amount: 0, clinic_amount: 0, doctor_amount: 0 },
      { reference: "TX-ANEG", idempotency_key: "k-aneg", amount: -100, clinic_amount: 0, doctor_amount: -100 },
      {
        reference: "TX-RSUM",
        idempotency_key: "k-rsum",
        clinic_rate_bp: 3000,
        platform_rate_bp: 0,
        doctor_rate_bp: 6000,
      },
      {
        reference: "TX-ASUM",
        idempotency_key: "k-asum",
        amount: 1000,
        clinic_rate_bp: 3000,
        platform_rate_bp: 0,
        doctor_rate_bp: 7000,
        clinic_amount: 300,
        platform_amount: 0,
        doctor_amount: 699,
      },
      {
        reference: "TX-NVEZ-R",
        idempotency_key: "k-nvez-r",
        patient_source: "clinic",
        clinic_rate_bp: 2000,
        platform_rate_bp: 1000,
        doctor_rate_bp: 7000,
        clinic_amount: 10_000,
        platform_amount: 5000,
        doctor_amount: 35_000,
      },
      {
        reference: "TX-NVEZ-A",
        idempotency_key: "k-nvez-a",
        patient_source: "doctor_referral",
        clinic_rate_bp: 3000,
        platform_rate_bp: 0,
        doctor_rate_bp: 7000,
        clinic_amount: 14_000,
        platform_amount: 1000,
        doctor_amount: 35_000,
      },
      {
        reference: "TX-BDATE",
        idempotency_key: "k-bdate",
        business_date: "2026-11-28", // mismatch with T0 (2026-11-29)
      },
      {
        reference: "TX-PREVOID",
        idempotency_key: "k-prevoid",
        voided_at: T1,
        voided_by: ids.managerId,
        void_reason: "pre-voided",
      },
    ];

    for (const badCase of badTxCases) {
      expect(() =>
        insertValidTransaction(db, {
          branch_id: ids.branchA,
          reservation_id: null,
          doctor_id: ids.doctorA1,
          created_by: ids.receptionistA,
          ...badCase,
        }),
      ).toThrow();
    }

    // Reject modifying non-void fields
    expect(() =>
      db.prepare("UPDATE transactions SET amount = 60000 WHERE id = ?").run(tx1),
    ).toThrow(/immutable/i);

    // Reject partial voiding or blank reason or invalid voided_by
    expect(() =>
      db
        .prepare("UPDATE transactions SET voided_at = ?, voided_by = ? WHERE id = ?")
        .run(T1, ids.managerId, tx1),
    ).toThrow(/void_reason/i);

    expect(() =>
      db
        .prepare(
          "UPDATE transactions SET voided_at = ?, voided_by = ?, void_reason = '   ' WHERE id = ?",
        )
        .run(T1, ids.managerId, tx1),
    ).toThrow(/void_reason/i);

    expect(() =>
      db
        .prepare(
          "UPDATE transactions SET voided_at = ?, voided_by = 99999, void_reason = 'Mistake' WHERE id = ?",
        )
        .run(T1, tx1),
    ).toThrow(/FOREIGN KEY constraint failed/i);

    // Reject voiding with an earlier instant written in a different UTC offset (+03:00 vs +02:00):
    // Create a transaction at 2026-10-29T23:00:00+02:00 (21:00Z) and try to void at
    // 2026-10-29T23:30:00+03:00 (20:30Z) — textually "23:30" > "23:00", but instant is 30m earlier!
    const dstTx = insertValidTransaction(db, {
      reference: "TXN-DST-0001",
      idempotency_key: "dst-key-1",
      branch_id: ids.branchA,
      reservation_id: null,
      doctor_id: ids.doctorA1,
      business_date: "2026-10-29",
      created_at: "2026-10-29T23:00:00+02:00",
      created_by: ids.receptionistA,
    });
    expect(() =>
      db
        .prepare(
          "UPDATE transactions SET voided_at = ?, voided_by = ?, void_reason = 'Offset trap' WHERE id = ?",
        )
        .run("2026-10-29T23:30:00+03:00", ids.managerId, dstTx),
    ).toThrow(/earlier than created_at/i);

    // Valid voiding across DST transition (created at 23:30+03:00 = 20:30Z, voided at 23:00+02:00 = 21:00Z)
    const dstTx2 = insertValidTransaction(db, {
      reference: "TXN-DST-0002",
      idempotency_key: "dst-key-2",
      branch_id: ids.branchA,
      reservation_id: null,
      doctor_id: ids.doctorA1,
      business_date: "2026-10-29",
      created_at: "2026-10-29T23:30:00+03:00",
      created_by: ids.receptionistA,
    });
    db.prepare(
      "UPDATE transactions SET voided_at = ?, voided_by = ?, void_reason = 'Valid across DST' WHERE id = ?",
    ).run("2026-10-29T23:00:00+02:00", ids.managerId, dstTx2);

    // Second voiding on already-voided transaction rejected
    expect(() =>
      db
        .prepare(
          "UPDATE transactions SET voided_at = ?, voided_by = ?, void_reason = 'Second void' WHERE id = ?",
        )
        .run("2026-10-29T23:10:00+02:00", ids.managerId, dstTx2),
    ).toThrow(/already|cannot be modified/i);

    // DELETE, INSERT OR REPLACE, and UPDATE OR REPLACE blocked
    expect(() => db.prepare("DELETE FROM transactions WHERE id = ?").run(tx1)).toThrow(
      /cannot be deleted/i,
    );

    expect(() =>
      db
        .prepare(
          `INSERT OR REPLACE INTO transactions (
             id, reference, idempotency_key, branch_id, reservation_id, doctor_id, business_date,
             amount, patient_source, clinic_rate_bp, platform_rate_bp, doctor_rate_bp,
             clinic_amount, platform_amount, doctor_amount, payment_method, created_by, created_at
           ) VALUES (?, 'TXN-REP-ID', 'rep-id', ?, NULL, ?, '2026-11-29', 1000, 'clinic', 3000, 0, 7000, 300, 0, 700, 'cash', ?, ?)`,
        )
        .run(tx1, ids.branchA, ids.doctorA1, ids.managerId, T0),
    ).toThrow(/forbidden|cannot be deleted/i);

    expect(() =>
      db
        .prepare(
          `INSERT OR REPLACE INTO transactions (
             reference, idempotency_key, branch_id, reservation_id, doctor_id, business_date,
             amount, patient_source, clinic_rate_bp, platform_rate_bp, doctor_rate_bp,
             clinic_amount, platform_amount, doctor_amount, payment_method, created_by, created_at
           ) VALUES ('TXN-MAI-2026-0001', 'rep-ref', ?, NULL, ?, '2026-11-29', 1000, 'clinic', 3000, 0, 7000, 300, 0, 700, 'cash', ?, ?)`,
        )
        .run(ids.branchA, ids.doctorA1, ids.managerId, T0),
    ).toThrow(/forbidden|cannot be deleted/i);

    expect(() =>
      db
        .prepare(
          `INSERT OR REPLACE INTO transactions (
             reference, idempotency_key, branch_id, reservation_id, doctor_id, business_date,
             amount, patient_source, clinic_rate_bp, platform_rate_bp, doctor_rate_bp,
             clinic_amount, platform_amount, doctor_amount, payment_method, created_by, created_at
           ) VALUES ('TXN-REP-IK', 'key-1', ?, NULL, ?, '2026-11-29', 1000, 'clinic', 3000, 0, 7000, 300, 0, 700, 'cash', ?, ?)`,
        )
        .run(ids.branchA, ids.doctorA1, ids.managerId, T0),
    ).toThrow(/forbidden|cannot be deleted/i);

    expect(() =>
      db.prepare("UPDATE OR REPLACE transactions SET id = ? WHERE id = ?").run(tx1, tx2),
    ).toThrow(/immutable/i);
    expect(() =>
      db
        .prepare("UPDATE OR REPLACE transactions SET reference = 'TXN-MAI-2026-0001' WHERE id = ?")
        .run(tx2),
    ).toThrow(/immutable/i);
    expect(() =>
      db
        .prepare("UPDATE OR REPLACE transactions SET idempotency_key = 'key-1' WHERE id = ?")
        .run(tx2),
    ).toThrow(/immutable/i);
  });

  it("enforces append-only audit_log and monotonic counters", () => {
    const db = setupMigratedDb();
    const ids = seedBase(db);

    // audit_log allows nullable user_id, entity_id, details (when valid JSON)
    const auditId = Number(
      db
        .prepare(
          "INSERT INTO audit_log (user_id, action, entity, entity_id, details, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .run(null, "auth.login_failed", "user", null, JSON.stringify({ username: "x" }), T0)
        .lastInsertRowid,
    );
    expect(auditId).toBeGreaterThan(0);

    // Reject invalid JSON in details
    expect(() =>
      db
        .prepare(
          "INSERT INTO audit_log (user_id, action, entity, entity_id, details, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .run(ids.managerId, "test", "branch", "1", "{bad json", T0),
    ).toThrow(/CHECK constraint failed/i);

    // Append-only: block UPDATE, DELETE, and INSERT OR REPLACE
    expect(() =>
      db.prepare("UPDATE audit_log SET action = 'tampered' WHERE id = ?").run(auditId),
    ).toThrow(/append-only/i);
    expect(() => db.prepare("DELETE FROM audit_log WHERE id = ?").run(auditId)).toThrow(
      /append-only/i,
    );
    expect(() =>
      db
        .prepare(
          "INSERT OR REPLACE INTO audit_log (id, user_id, action, entity, entity_id, details, created_at) VALUES (?, NULL, 'replaced', 'user', NULL, NULL, ?)",
        )
        .run(auditId, T1),
    ).toThrow(/append-only/i);

    // Counters: valid UPSERT increments monotonically
    const upsertCounter = db.prepare(`
      INSERT INTO counters (branch_id, entity, year, last_number)
      VALUES (?, 'transaction', 2026, 1)
      ON CONFLICT (branch_id, entity, year) DO UPDATE SET last_number = counters.last_number + 1
    `);
    upsertCounter.run(ids.branchA);
    upsertCounter.run(ids.branchA);
    expect(
      db
        .prepare(
          "SELECT last_number FROM counters WHERE branch_id = ? AND entity = 'transaction' AND year = 2026",
        )
        .get(ids.branchA),
    ).toEqual({ last_number: 2 });

    // Reject invalid entity, negative last_number, decreasing last_number, PK update, DELETE, INSERT OR REPLACE
    expect(() =>
      db
        .prepare("INSERT INTO counters (branch_id, entity, year, last_number) VALUES (?, 'invoice', 2026, 1)")
        .run(ids.branchA),
    ).toThrow(/CHECK constraint failed/i);
    expect(() =>
      db
        .prepare("INSERT INTO counters (branch_id, entity, year, last_number) VALUES (?, 'reservation', 2026, -1)")
        .run(ids.branchA),
    ).toThrow(/CHECK constraint failed/i);
    expect(() =>
      db
        .prepare(
          "UPDATE counters SET last_number = 1 WHERE branch_id = ? AND entity = 'transaction' AND year = 2026",
        )
        .run(ids.branchA),
    ).toThrow(/cannot decrease/i);
    expect(() =>
      db
        .prepare(
          "UPDATE counters SET year = 2027 WHERE branch_id = ? AND entity = 'transaction' AND year = 2026",
        )
        .run(ids.branchA),
    ).toThrow(/primary key cannot be modified/i);
    expect(() =>
      db
        .prepare("DELETE FROM counters WHERE branch_id = ? AND entity = 'transaction' AND year = 2026")
        .run(ids.branchA),
    ).toThrow(/cannot be deleted/i);
    expect(() =>
      db
        .prepare("INSERT OR REPLACE INTO counters (branch_id, entity, year, last_number) VALUES (?, 'transaction', 2026, 1)")
        .run(ids.branchA),
    ).toThrow(/cannot be deleted/i);
  });
});

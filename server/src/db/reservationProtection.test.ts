import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabase } from "./connection.js";
import { resolveDefaultMigrationsDir, runMigrations } from "./migrator.js";

const T0 = "2026-11-29T10:00:00+02:00";
const T1 = "2026-11-29T11:00:00+02:00";

interface ReservationRow {
  id: number;
  reference: string;
  branch_id: number;
  doctor_id: number;
  patient_name: string;
  phone: string;
  date: string;
  time: string;
  room: string | null;
  status: string;
  created_by: number;
  created_at: string;
  updated_at: string;
}

describe("002_prevent_reservation_delete migration", () => {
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

  function setupMigratedDb(): {
    db: Database.Database;
    branchId: number;
    doctorId: number;
    userId: number;
    res1Id: number;
    res2Id: number;
  } {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "avicenna-res-protect-"));
    tempDirs.push(dir);
    const db = openDatabase(path.join(dir, "test.sqlite"));
    openDbs.push(db);
    runMigrations(db, resolveDefaultMigrationsDir());

    const branchId = Number(
      db
        .prepare("INSERT INTO branches (code, name, created_at, updated_at) VALUES (?, ?, ?, ?)")
        .run("BR1", "Downtown", T0, T0).lastInsertRowid,
    );
    const userId = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, created_at, updated_at)
           VALUES (?, ?, ?, 'receptionist', ?, ?, ?)`,
        )
        .run("rec_br1", "BR1 Reception", "hash1", branchId, T0, T0).lastInsertRowid,
    );
    const doctorId = Number(
      db
        .prepare(
          "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)",
        )
        .run(branchId, "Dr. Demo", "Cardiology", T0, T0).lastInsertRowid,
    );

    const insertRes = db.prepare(`
      INSERT INTO reservations (
        reference, branch_id, doctor_id, patient_name, phone, date, time, room, status, created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'booked', ?, ?, ?)
    `);

    const res1Id = Number(
      insertRes.run(
        "RES-BR1-2026-0001",
        branchId,
        doctorId,
        "Patient One",
        "01000000001",
        "2026-12-02",
        "10:00",
        "Room 1",
        userId,
        T0,
        T0,
      ).lastInsertRowid,
    );

    const res2Id = Number(
      insertRes.run(
        "RES-BR1-2026-0002",
        branchId,
        doctorId,
        "Patient Two",
        "01000000002",
        "2026-12-02",
        "11:00",
        "Room 2",
        userId,
        T0,
        T0,
      ).lastInsertRowid,
    );

    return { db, branchId, doctorId, userId, res1Id, res2Id };
  }

  function snapshotReservations(db: Database.Database): ReservationRow[] {
    return db
      .prepare("SELECT * FROM reservations ORDER BY id ASC")
      .all() as ReservationRow[];
  }

  it("blocks DELETE, INSERT OR REPLACE, and UPDATE OR REPLACE conflicts while keeping rows unchanged", () => {
    const { db, branchId, doctorId, userId, res1Id, res2Id } = setupMigratedDb();
    const initialRows = snapshotReservations(db);
    expect(initialRows).toHaveLength(2);

    // 1. Direct DELETE is blocked
    expect(() => db.prepare("DELETE FROM reservations WHERE id = ?").run(res1Id)).toThrow(
      /Reservations cannot be deleted; cancel instead/i,
    );
    expect(snapshotReservations(db)).toEqual(initialRows);

    // 2. INSERT OR REPLACE conflicting on id
    expect(() =>
      db
        .prepare(
          `INSERT OR REPLACE INTO reservations (
             id, reference, branch_id, doctor_id, patient_name, phone, date, time, room, status, created_by, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'booked', ?, ?, ?)`,
        )
        .run(
          res1Id,
          "RES-BR1-2026-9001",
          branchId,
          doctorId,
          "Replaced By Id",
          "01099999991",
          "2026-12-03",
          "12:00",
          null,
          userId,
          T1,
          T1,
        ),
    ).toThrow(/Reservations cannot be deleted; cancel instead/i);
    expect(snapshotReservations(db)).toEqual(initialRows);

    // 3. INSERT OR REPLACE conflicting on reference (exact case and lowercase)
    for (const conflictingRef of ["RES-BR1-2026-0001", "res-br1-2026-0001"]) {
      expect(() =>
        db
          .prepare(
            `INSERT OR REPLACE INTO reservations (
               reference, branch_id, doctor_id, patient_name, phone, date, time, room, status, created_by, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'booked', ?, ?, ?)`,
          )
          .run(
            conflictingRef,
            branchId,
            doctorId,
            "Replaced By Ref",
            "01099999992",
            "2026-12-03",
            "13:00",
            null,
            userId,
            T1,
            T1,
          ),
      ).toThrow(/Reservations cannot be deleted; cancel instead/i);
      expect(snapshotReservations(db)).toEqual(initialRows);
    }

    // 4. INSERT OR REPLACE conflicting on active (doctor_id, date, time) slot
    expect(() =>
      db
        .prepare(
          `INSERT OR REPLACE INTO reservations (
             reference, branch_id, doctor_id, patient_name, phone, date, time, room, status, created_by, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'booked', ?, ?, ?)`,
        )
        .run(
          "RES-BR1-2026-9002",
          branchId,
          doctorId,
          "Replaced By Slot",
          "01099999993",
          "2026-12-02",
          "10:00",
          null,
          userId,
          T1,
          T1,
        ),
    ).toThrow(/Reservations cannot be deleted; cancel instead/i);
    expect(snapshotReservations(db)).toEqual(initialRows);

    // 5. UPDATE OR REPLACE / UPDATE attempting to change id (non-existent and conflicting)
    expect(() =>
      db
        .prepare("UPDATE OR REPLACE reservations SET id = 9999, updated_at = ? WHERE id = ?")
        .run(T1, res2Id),
    ).toThrow(/reservations\.id is immutable/i);
    expect(snapshotReservations(db)).toEqual(initialRows);

    expect(() =>
      db
        .prepare("UPDATE OR REPLACE reservations SET id = ?, updated_at = ? WHERE id = ?")
        .run(res1Id, T1, res2Id),
    ).toThrow(/reservations\.id is immutable/i);
    expect(snapshotReservations(db)).toEqual(initialRows);

    // 6. UPDATE OR REPLACE / UPDATE attempting to change reference (new, conflicting, case-only)
    expect(() =>
      db
        .prepare("UPDATE OR REPLACE reservations SET reference = 'RES-BR1-2026-9999', updated_at = ? WHERE id = ?")
        .run(T1, res2Id),
    ).toThrow(/reservations\.reference is immutable/i);
    expect(snapshotReservations(db)).toEqual(initialRows);

    expect(() =>
      db
        .prepare("UPDATE OR REPLACE reservations SET reference = 'RES-BR1-2026-0001', updated_at = ? WHERE id = ?")
        .run(T1, res2Id),
    ).toThrow(/reservations\.reference is immutable/i);
    expect(snapshotReservations(db)).toEqual(initialRows);

    expect(() =>
      db
        .prepare("UPDATE reservations SET reference = 'res-br1-2026-0002', updated_at = ? WHERE id = ?")
        .run(T1, res2Id),
    ).toThrow(/reservations\.reference is immutable/i);
    expect(snapshotReservations(db)).toEqual(initialRows);

    // 7. UPDATE OR REPLACE moving res2 onto res1's active (doctor_id, date, time) slot
    expect(() =>
      db
        .prepare("UPDATE OR REPLACE reservations SET time = '10:00', updated_at = ? WHERE id = ?")
        .run(T1, res2Id),
    ).toThrow(/Reservations cannot be deleted; cancel instead/i);
    expect(snapshotReservations(db)).toEqual(initialRows);
  });

  it("preserves native UNIQUE constraint failures for normal INSERT/UPDATE and allows cancel + rebook", () => {
    const { db, branchId, doctorId, userId, res1Id, res2Id } = setupMigratedDb();
    const initialRows = snapshotReservations(db);

    // Normal duplicate INSERT on id
    expect(() =>
      db
        .prepare(
          `INSERT INTO reservations (
             id, reference, branch_id, doctor_id, patient_name, phone, date, time, room, status, created_by, created_at, updated_at
           ) VALUES (?, 'RES-BR1-2026-9010', ?, ?, 'Dup Id', '0100', '2026-12-03', '12:00', NULL, 'booked', ?, ?, ?)`,
        )
        .run(res1Id, branchId, doctorId, userId, T1, T1),
    ).toThrow(/UNIQUE constraint failed/i);
    expect(snapshotReservations(db)).toEqual(initialRows);

    // Normal duplicate INSERT on case-insensitive reference
    expect(() =>
      db
        .prepare(
          `INSERT INTO reservations (
             reference, branch_id, doctor_id, patient_name, phone, date, time, room, status, created_by, created_at, updated_at
           ) VALUES ('res-br1-2026-0001', ?, ?, 'Dup Ref', '0100', '2026-12-03', '12:00', NULL, 'booked', ?, ?, ?)`,
        )
        .run(branchId, doctorId, userId, T1, T1),
    ).toThrow(/UNIQUE constraint failed/i);
    expect(snapshotReservations(db)).toEqual(initialRows);

    // Normal duplicate INSERT on active (doctor_id, date, time) slot
    expect(() =>
      db
        .prepare(
          `INSERT INTO reservations (
             reference, branch_id, doctor_id, patient_name, phone, date, time, room, status, created_by, created_at, updated_at
           ) VALUES ('RES-BR1-2026-9011', ?, ?, 'Dup Slot', '0100', '2026-12-02', '10:00', NULL, 'booked', ?, ?, ?)`,
        )
        .run(branchId, doctorId, userId, T1, T1),
    ).toThrow(/UNIQUE constraint failed/i);
    expect(snapshotReservations(db)).toEqual(initialRows);

    // Normal UPDATE moving res2 onto res1's active slot fails with UNIQUE
    expect(() =>
      db
        .prepare("UPDATE reservations SET time = '10:00', updated_at = ? WHERE id = ?")
        .run(T1, res2Id),
    ).toThrow(/UNIQUE constraint failed/i);
    expect(snapshotReservations(db)).toEqual(initialRows);

    // Cancelling res1 frees the slot so a new active reservation can be booked
    db.prepare("UPDATE reservations SET status = 'cancelled', updated_at = ? WHERE id = ?").run(
      T1,
      res1Id,
    );

    const rebookedId = Number(
      db
        .prepare(
          `INSERT INTO reservations (
             reference, branch_id, doctor_id, patient_name, phone, date, time, room, status, created_by, created_at, updated_at
           ) VALUES ('RES-BR1-2026-0003', ?, ?, 'Rebooked Patient', '01000000003', '2026-12-02', '10:00', NULL, 'booked', ?, ?, ?)`,
        )
        .run(branchId, doctorId, userId, T1, T1).lastInsertRowid,
    );

    expect(rebookedId).toBeGreaterThan(res2Id);
    const updated = snapshotReservations(db);
    expect(updated).toHaveLength(3);
    expect(updated.find((r) => r.id === res1Id)?.status).toBe("cancelled");
    expect(updated.find((r) => r.id === rebookedId)?.status).toBe("booked");
  });
});

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { calculateSplit } from "../domain/split.js";
import { openDatabase } from "./connection.js";
import { resolveDefaultMigrationsDir, runMigrations } from "./migrator.js";

const T0 = "2026-12-03T10:00:00+02:00";
const T1 = "2026-12-03T11:00:00+02:00";
const T2 = "2026-12-03T12:00:00+02:00";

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

describe("008_reservation_guards migration", () => {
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

  function setupMigratedDb() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "avicenna-res-guards-"));
    tempDirs.push(dir);
    const db = openDatabase(path.join(dir, "test.sqlite"));
    openDbs.push(db);
    runMigrations(db, resolveDefaultMigrationsDir());

    const branch1Id = Number(
      db
        .prepare("INSERT INTO branches (code, name, created_at, updated_at) VALUES (?, ?, ?, ?)")
        .run("BR1", "Downtown", T0, T0).lastInsertRowid,
    );
    const branch2Id = Number(
      db
        .prepare("INSERT INTO branches (code, name, created_at, updated_at) VALUES (?, ?, ?, ?)")
        .run("BR2", "Maadi", T0, T0).lastInsertRowid,
    );

    const user1Id = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, created_at, updated_at)
           VALUES (?, ?, ?, 'receptionist', ?, ?, ?)`,
        )
        .run("rec_one", "Rec One", "hash1", branch1Id, T0, T0).lastInsertRowid,
    );
    const user2Id = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, created_at, updated_at)
           VALUES (?, ?, ?, 'manager', NULL, ?, ?)`,
        )
        .run("mgr_two", "Mgr Two", "hash2", T0, T0).lastInsertRowid,
    );

    const doctor1Id = Number(
      db
        .prepare(
          "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)",
        )
        .run(branch1Id, "Dr. One", "Cardiology", T0, T0).lastInsertRowid,
    );
    const doctor2Id = Number(
      db
        .prepare(
          "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)",
        )
        .run(branch1Id, "Dr. Two", "Dermatology", T0, T0).lastInsertRowid,
    );
    const doctorB2Id = Number(
      db
        .prepare(
          "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)",
        )
        .run(branch2Id, "Dr. Three", "Pediatrics", T0, T0).lastInsertRowid,
    );

    const insertRes = db.prepare(`
      INSERT INTO reservations (
        reference, branch_id, doctor_id, patient_name, phone, date, time, room, status, created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'booked', ?, ?, ?)
    `);

    const reservationId = Number(
      insertRes.run(
        "BR1-2026-0001",
        branch1Id,
        doctor1Id,
        "Patient One",
        "01012345678",
        "2026-12-03",
        "14:00",
        "Room 1",
        user1Id,
        T0,
        T0,
      ).lastInsertRowid,
    );

    return {
      db,
      branch1Id,
      branch2Id,
      user1Id,
      user2Id,
      doctor1Id,
      doctor2Id,
      doctorB2Id,
      reservationId,
    };
  }

  function snapshotReservation(db: Database.Database, id: number): ReservationRow {
    return db.prepare("SELECT * FROM reservations WHERE id = ?").get(id) as ReservationRow;
  }

  function insertPayment(
    db: Database.Database,
    opts: {
      reference: string;
      idempotencyKey: string;
      branchId: number;
      reservationId: number;
      doctorId: number;
      createdBy: number;
    },
  ): number {
    const split = calculateSplit(50_000, "clinic", 3000, 0);
    return Number(
      db
        .prepare(
          `INSERT INTO transactions (
             reference, idempotency_key, branch_id, reservation_id, doctor_id, business_date,
             amount, patient_source, clinic_rate_bp, platform_rate_bp, doctor_rate_bp,
             clinic_amount, platform_amount, doctor_amount, payment_method, created_by, created_at
           ) VALUES (?, ?, ?, ?, ?, '2026-12-03', ?, 'clinic', ?, ?, ?, ?, ?, ?, 'cash', ?, ?)`,
        )
        .run(
          opts.reference,
          opts.idempotencyKey,
          opts.branchId,
          opts.reservationId,
          opts.doctorId,
          50_000,
          split.clinicRateBp,
          split.platformRateBp,
          split.doctorRateBp,
          split.clinicAmount,
          split.platformAmount,
          split.doctorAmount,
          opts.createdBy,
          T0,
        ).lastInsertRowid,
    );
  }

  it("locks branch_id, doctor_id, and created_by against UPDATE", () => {
    const {
      db,
      branch2Id,
      user2Id,
      doctor2Id,
      doctorB2Id,
      reservationId,
    } = setupMigratedDb();
    const initial = snapshotReservation(db, reservationId);

    expect(() =>
      db
        .prepare("UPDATE reservations SET branch_id = ?, doctor_id = ?, updated_at = ? WHERE id = ?")
        .run(branch2Id, doctorB2Id, T1, reservationId),
    ).toThrow(/reservations\.branch_id is immutable/i);
    expect(snapshotReservation(db, reservationId)).toEqual(initial);

    expect(() =>
      db
        .prepare("UPDATE reservations SET doctor_id = ?, updated_at = ? WHERE id = ?")
        .run(doctor2Id, T1, reservationId),
    ).toThrow(/reservations\.doctor_id is immutable/i);
    expect(snapshotReservation(db, reservationId)).toEqual(initial);

    expect(() =>
      db
        .prepare("UPDATE reservations SET created_by = ?, updated_at = ? WHERE id = ?")
        .run(user2Id, T1, reservationId),
    ).toThrow(/reservations\.created_by is immutable/i);
    expect(snapshotReservation(db, reservationId)).toEqual(initial);
  });

  it("enforces cancelled status finality including UPDATE OR REPLACE", () => {
    const { db, reservationId } = setupMigratedDb();

    db.prepare("UPDATE reservations SET status = 'cancelled', updated_at = ? WHERE id = ?").run(
      T1,
      reservationId,
    );
    const cancelledRow = snapshotReservation(db, reservationId);

    for (const nextStatus of ["booked", "completed", "no_show"]) {
      expect(() =>
        db
          .prepare("UPDATE reservations SET status = ?, updated_at = ? WHERE id = ?")
          .run(nextStatus, T2, reservationId),
      ).toThrow(/Cancelled reservations are final/i);
      expect(snapshotReservation(db, reservationId)).toEqual(cancelledRow);

      expect(() =>
        db
          .prepare("UPDATE OR REPLACE reservations SET status = ?, updated_at = ? WHERE id = ?")
          .run(nextStatus, T2, reservationId),
      ).toThrow(/Cancelled reservations are final/i);
      expect(snapshotReservation(db, reservationId)).toEqual(cancelledRow);
    }

    // Same-status update on a cancelled row (e.g. updating updated_at) does not change status
    db.prepare("UPDATE reservations SET status = 'cancelled', updated_at = ? WHERE id = ?").run(
      T2,
      reservationId,
    );
    expect(snapshotReservation(db, reservationId).status).toBe("cancelled");
  });

  it("blocks cancelling a reservation with an active payment and allows cancelling when only voided payments exist", () => {
    const { db, branch1Id, doctor1Id, user1Id, user2Id, reservationId } = setupMigratedDb();

    const txnId = insertPayment(db, {
      reference: "TXN-BR1-2026-0001",
      idempotencyKey: "idem-cancel-check-1",
      branchId: branch1Id,
      reservationId,
      doctorId: doctor1Id,
      createdBy: user1Id,
    });

    const beforeCancelAttempt = snapshotReservation(db, reservationId);
    expect(() =>
      db
        .prepare("UPDATE reservations SET status = 'cancelled', updated_at = ? WHERE id = ?")
        .run(T1, reservationId),
    ).toThrow(/Cannot cancel a reservation with an active payment/i);
    expect(snapshotReservation(db, reservationId)).toEqual(beforeCancelAttempt);

    // Void the transaction -> cancelling is now allowed
    db.prepare(
      "UPDATE transactions SET voided_at = ?, voided_by = ?, void_reason = ? WHERE id = ?",
    ).run(T1, user2Id, "Mistake", txnId);

    db.prepare("UPDATE reservations SET status = 'cancelled', updated_at = ? WHERE id = ?").run(
      T2,
      reservationId,
    );
    expect(snapshotReservation(db, reservationId).status).toBe("cancelled");
  });

  it("blocks inserting a transaction for a cancelled reservation and allows inserting for a booked reservation", () => {
    const { db, branch1Id, doctor1Id, user1Id, reservationId } = setupMigratedDb();

    const bookedTxnId = insertPayment(db, {
      reference: "TXN-BR1-2026-0001",
      idempotencyKey: "idem-booked-1",
      branchId: branch1Id,
      reservationId,
      doctorId: doctor1Id,
      createdBy: user1Id,
    });
    expect(bookedTxnId).toBeGreaterThan(0);

    const cancelledResId = Number(
      db
        .prepare(
          `INSERT INTO reservations (
             reference, branch_id, doctor_id, patient_name, phone, date, time, room, status, created_by, created_at, updated_at
           ) VALUES ('BR1-2026-0002', ?, ?, 'Cancelled Patient', '01012345679', '2026-12-03', '15:00', NULL, 'cancelled', ?, ?, ?)`,
        )
        .run(branch1Id, doctor1Id, user1Id, T0, T0).lastInsertRowid,
    );

    expect(() =>
      insertPayment(db, {
        reference: "TXN-BR1-2026-0002",
        idempotencyKey: "idem-cancelled-1",
        branchId: branch1Id,
        reservationId: cancelledResId,
        doctorId: doctor1Id,
        createdBy: user1Id,
      }),
    ).toThrow(/Cannot create a transaction for a cancelled reservation/i);
  });

  it("still allows updating patient_name, phone, date, time, room and normal status transitions", () => {
    const { db, reservationId } = setupMigratedDb();

    db.prepare(
      `UPDATE reservations
       SET patient_name = ?, phone = ?, date = ?, time = ?, room = ?, updated_at = ?
       WHERE id = ?`,
    ).run("Updated Patient", "01099887766", "2026-12-04", "16:30", "Room 9", T1, reservationId);

    let row = snapshotReservation(db, reservationId);
    expect(row.patient_name).toBe("Updated Patient");
    expect(row.phone).toBe("01099887766");
    expect(row.date).toBe("2026-12-04");
    expect(row.time).toBe("16:30");
    expect(row.room).toBe("Room 9");

    for (const status of ["completed", "no_show", "booked", "cancelled"]) {
      db.prepare("UPDATE reservations SET status = ?, updated_at = ? WHERE id = ?").run(
        status,
        T2,
        reservationId,
      );
      row = snapshotReservation(db, reservationId);
      expect(row.status).toBe(status);
    }
  });
});

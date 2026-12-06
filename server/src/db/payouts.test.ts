import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabase } from "./connection.js";
import { resolveDefaultMigrationsDir, runMigrations } from "./migrator.js";
import {
  generatePayoutReference,
  insertPayout,
  reversePayout,
  type GeneratedPayoutReference,
} from "./payouts.js";
import { runImmediateTransaction } from "./transactions.js";

const T0 = "2026-11-29T10:00:00+02:00";
const T1 = "2026-11-29T11:00:00+02:00";
const T2 = "2026-11-29T12:00:00+02:00";

interface SeededFixture {
  db: Database.Database;
  br1Id: number;
  br2Id: number;
  userId: number;
  managerId: number;
  docBr1Id: number;
  docBr2Id: number;
}

describe("010_doctor_payouts migration, DB triggers, and payout DB helpers", () => {
  const tempDirs: string[] = [];
  const openDbs: Database.Database[] = [];

  afterEach(() => {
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

  function makeTempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "avicenna-payouts-db-"));
    tempDirs.push(dir);
    return dir;
  }

  function setupPre010Db(): { db: Database.Database; migrationsDir: string } {
    const dir = makeTempDir();
    const migrationsDir = path.join(dir, "migrations");
    fs.mkdirSync(migrationsDir, { recursive: true });
    const defaultDir = resolveDefaultMigrationsDir();

    for (const file of [
      "001_business_tables.sql",
      "002_prevent_reservation_delete.sql",
      "003_user_branches.sql",
      "004_sessions.sql",
      "005_user_management_guards.sql",
      "006_doctor_guards.sql",
      "007_branch_code_guards.sql",
      "008_reservation_guards.sql",
      "009_transaction_list_indexes.sql",
    ]) {
      fs.copyFileSync(path.join(defaultDir, file), path.join(migrationsDir, file));
    }

    const db = openDatabase(path.join(dir, "pre010.sqlite"));
    openDbs.push(db);
    runMigrations(db, migrationsDir);
    return { db, migrationsDir };
  }

  function apply010(db: Database.Database, migrationsDir: string) {
    fs.copyFileSync(
      path.join(resolveDefaultMigrationsDir(), "010_doctor_payouts.sql"),
      path.join(migrationsDir, "010_doctor_payouts.sql"),
    );
    return runMigrations(db, migrationsDir);
  }

  function setupMigratedFixture(): SeededFixture {
    const dir = makeTempDir();
    const db = openDatabase(path.join(dir, "payouts.sqlite"));
    openDbs.push(db);
    runMigrations(db, resolveDefaultMigrationsDir());

    const br1Id = Number(
      db
        .prepare(
          "INSERT INTO branches (code, name, created_at, updated_at) VALUES (?, ?, ?, ?)",
        )
        .run("br1", "Downtown", T0, T0).lastInsertRowid,
    );
    const br2Id = Number(
      db
        .prepare(
          "INSERT INTO branches (code, name, created_at, updated_at) VALUES (?, ?, ?, ?)",
        )
        .run("MAI", "Maadi", T0, T0).lastInsertRowid,
    );
    const userId = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, created_at, updated_at)
           VALUES ('rec_one', 'Receptionist One', 'hash', 'receptionist', ?, ?, ?)`,
        )
        .run(br1Id, T0, T0).lastInsertRowid,
    );
    const managerId = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, created_at, updated_at)
           VALUES ('mgr_one', 'Manager One', 'hash', 'manager', NULL, ?, ?)`,
        )
        .run(T0, T0).lastInsertRowid,
    );
    const docBr1Id = Number(
      db
        .prepare(
          "INSERT INTO doctors (branch_id, name, specialty, created_at, updated_at) VALUES (?, 'Dr. Salma', 'Cardiology', ?, ?)",
        )
        .run(br1Id, T0, T0).lastInsertRowid,
    );
    const docBr2Id = Number(
      db
        .prepare(
          "INSERT INTO doctors (branch_id, name, specialty, created_at, updated_at) VALUES (?, 'Dr. Tarek', 'Dermatology', ?, ?)",
        )
        .run(br2Id, T0, T0).lastInsertRowid,
    );

    return { db, br1Id, br2Id, userId, managerId, docBr1Id, docBr2Id };
  }

  it("rebuilds counters preserving existing rows, recreates counters triggers, allows 'payout', and passes foreign_key_check", () => {
    const { db, migrationsDir } = setupPre010Db();

    const br1Id = Number(
      db
        .prepare(
          "INSERT INTO branches (code, name, created_at, updated_at) VALUES ('BR1', 'Downtown', ?, ?)",
        )
        .run(T0, T0).lastInsertRowid,
    );
    const br2Id = Number(
      db
        .prepare(
          "INSERT INTO branches (code, name, created_at, updated_at) VALUES ('BR2', 'Westbay', ?, ?)",
        )
        .run(T0, T0).lastInsertRowid,
    );

    db.prepare(
      "INSERT INTO counters (branch_id, entity, year, last_number) VALUES (?, 'reservation', 2026, 42)",
    ).run(br1Id);
    db.prepare(
      "INSERT INTO counters (branch_id, entity, year, last_number) VALUES (?, 'transaction', 2026, 17)",
    ).run(br1Id);
    db.prepare(
      "INSERT INTO counters (branch_id, entity, year, last_number) VALUES (?, 'transaction', 2025, 9)",
    ).run(br2Id);

    const res = apply010(db, migrationsDir);
    expect(res.applied).toEqual(["010_doctor_payouts.sql"]);

    // Existing counter rows preserved verbatim
    const rows = db
      .prepare(
        "SELECT branch_id, entity, year, last_number FROM counters ORDER BY branch_id, entity, year",
      )
      .all();
    expect(rows).toEqual([
      { branch_id: br1Id, entity: "reservation", year: 2026, last_number: 42 },
      { branch_id: br1Id, entity: "transaction", year: 2026, last_number: 17 },
      { branch_id: br2Id, entity: "transaction", year: 2025, last_number: 9 },
    ]);

    // 'payout' now accepted
    db.prepare(
      "INSERT INTO counters (branch_id, entity, year, last_number) VALUES (?, 'payout', 2026, 1)",
    ).run(br1Id);

    // Invalid entity still rejected
    expect(() =>
      db
        .prepare(
          "INSERT INTO counters (branch_id, entity, year, last_number) VALUES (?, 'other', 2026, 1)",
        )
        .run(br1Id),
    ).toThrow(/CHECK constraint failed/i);

    // Recreated counters triggers enforced
    expect(() =>
      db
        .prepare(
          "UPDATE counters SET last_number = 0 WHERE branch_id = ? AND entity = 'transaction' AND year = 2026",
        )
        .run(br1Id),
    ).toThrow(/counters\.last_number cannot decrease/i);
    expect(() =>
      db
        .prepare(
          "UPDATE counters SET entity = 'payout' WHERE branch_id = ? AND entity = 'reservation' AND year = 2026",
        )
        .run(br1Id),
    ).toThrow(/Counter primary key cannot be modified/i);
    expect(() =>
      db
        .prepare(
          "DELETE FROM counters WHERE branch_id = ? AND entity = 'payout' AND year = 2026",
        )
        .run(br1Id),
    ).toThrow(/Counters cannot be deleted/i);

    // PRAGMA foreign_key_check must be clean
    expect(db.pragma("foreign_key_check")).toEqual([]);
  });

  it("enforces doctor_payouts triggers as a DB backstop (unreversed insert, one-time immutable reversal, DST clock order, no delete/replace)", () => {
    const { db, br1Id, br2Id, userId, managerId, docBr1Id, docBr2Id } =
      setupMigratedFixture();

    // Reject inserting an already-reversed row
    expect(() =>
      db
        .prepare(
          `INSERT INTO doctor_payouts (
             reference, idempotency_key, branch_id, doctor_id, for_date,
             amount, method, created_by, created_at, reversed_at, reversed_by, reversal_reason
           ) VALUES ('BR1-PAY-2026-0001', '11111111-1111-4111-8111-111111111111', ?, ?, '2026-11-29', 100, 'cash', ?, ?, ?, ?, 'Already reversed')`,
        )
        .run(br1Id, docBr1Id, userId, T0, T1, managerId),
    ).toThrow(/New payouts must be inserted unreversed/i);

    // Cross-branch doctor FK rejected
    expect(() =>
      db
        .prepare(
          `INSERT INTO doctor_payouts (
             reference, idempotency_key, branch_id, doctor_id, for_date,
             amount, method, created_by, created_at
           ) VALUES ('BR1-PAY-2026-0001', '11111111-1111-4111-8111-111111111112', ?, ?, '2026-11-29', 100, 'cash', ?, ?)`,
        )
        .run(br1Id, docBr2Id, userId, T0),
    ).toThrow(/FOREIGN KEY constraint failed/i);

    // Insert valid payout
    const payoutId = Number(
      db
        .prepare(
          `INSERT INTO doctor_payouts (
             reference, idempotency_key, branch_id, doctor_id, for_date,
             amount, method, created_by, created_at
           ) VALUES ('BR1-PAY-2026-0001', '11111111-1111-4111-8111-111111111113', ?, ?, '2026-11-29', 250, 'cash', ?, ?)`,
        )
        .run(br1Id, docBr1Id, userId, T0).lastInsertRowid,
    );

    // Replace-style conflicts blocked by BEFORE INSERT trigger (including case-insensitive reference and INSERT OR REPLACE)
    expect(() =>
      db
        .prepare(
          `INSERT OR REPLACE INTO doctor_payouts (
             id, reference, idempotency_key, branch_id, doctor_id, for_date,
             amount, method, created_by, created_at
           ) VALUES (?, 'BR1-PAY-2026-0099', '11111111-1111-4111-8111-111111111114', ?, ?, '2026-11-29', 250, 'cash', ?, ?)`,
        )
        .run(payoutId, br1Id, docBr1Id, userId, T0),
    ).toThrow(/Replacing existing payouts is forbidden/i);

    expect(() =>
      db
        .prepare(
          `INSERT OR REPLACE INTO doctor_payouts (
             reference, idempotency_key, branch_id, doctor_id, for_date,
             amount, method, created_by, created_at
           ) VALUES ('br1-pay-2026-0001', '11111111-1111-4111-8111-111111111115', ?, ?, '2026-11-29', 250, 'cash', ?, ?)`,
        )
        .run(br1Id, docBr1Id, userId, T0),
    ).toThrow(/Replacing existing payouts is forbidden/i);

    expect(() =>
      db
        .prepare(
          `INSERT OR REPLACE INTO doctor_payouts (
             reference, idempotency_key, branch_id, doctor_id, for_date,
             amount, method, created_by, created_at
           ) VALUES ('BR1-PAY-2026-0002', '11111111-1111-4111-8111-111111111113', ?, ?, '2026-11-29', 250, 'cash', ?, ?)`,
        )
        .run(br1Id, docBr1Id, userId, T0),
    ).toThrow(/Replacing existing payouts is forbidden/i);

    // Every non-reversal column is immutable (including case-only reference change)
    expect(() =>
      db
        .prepare(
          "UPDATE doctor_payouts SET reference = 'br1-pay-2026-0001', reversed_at = ?, reversed_by = ?, reversal_reason = 'Reason here' WHERE id = ?",
        )
        .run(T1, managerId, payoutId),
    ).toThrow(/Payout financial and identity fields are immutable/i);

    expect(() =>
      db
        .prepare(
          "UPDATE doctor_payouts SET amount = 200, reversed_at = ?, reversed_by = ?, reversal_reason = 'Reason here' WHERE id = ?",
        )
        .run(T1, managerId, payoutId),
    ).toThrow(/Payout financial and identity fields are immutable/i);

    expect(() =>
      db
        .prepare(
          "UPDATE doctor_payouts SET method = 'bank_transfer', reversed_at = ?, reversed_by = ?, reversal_reason = 'Reason here' WHERE id = ?",
        )
        .run(T1, managerId, payoutId),
    ).toThrow(/Payout financial and identity fields are immutable/i);

    expect(() =>
      db
        .prepare(
          "UPDATE doctor_payouts SET for_date = '2026-11-28', reversed_at = ?, reversed_by = ?, reversal_reason = 'Reason here' WHERE id = ?",
        )
        .run(T1, managerId, payoutId),
    ).toThrow(/Payout financial and identity fields are immutable/i);

    expect(() =>
      db
        .prepare(
          "UPDATE doctor_payouts SET branch_id = ?, doctor_id = ?, reversed_at = ?, reversed_by = ?, reversal_reason = 'Reason here' WHERE id = ?",
        )
        .run(br2Id, docBr2Id, T1, managerId, payoutId),
    ).toThrow(/Payout financial and identity fields are immutable/i);

    expect(() =>
      db
        .prepare(
          "UPDATE doctor_payouts SET created_by = ?, reversed_at = ?, reversed_by = ?, reversal_reason = 'Reason here' WHERE id = ?",
        )
        .run(managerId, T1, managerId, payoutId),
    ).toThrow(/Payout financial and identity fields are immutable/i);

    expect(() =>
      db
        .prepare(
          "UPDATE doctor_payouts SET created_at = ?, reversed_at = ?, reversed_by = ?, reversal_reason = 'Reason here' WHERE id = ?",
        )
        .run(T1, T1, managerId, payoutId),
    ).toThrow(/Payout financial and identity fields are immutable/i);

    // Partial or blank reversal rejected
    expect(() =>
      db
        .prepare(
          "UPDATE doctor_payouts SET reversed_at = ?, reversed_by = ?, reversal_reason = '   ' WHERE id = ?",
        )
        .run(T1, managerId, payoutId),
    ).toThrow(/Reversing a payout requires reversed_at, reversed_by, and non-blank reversal_reason/i);

    // Clock conflict: reversed_at earlier than created_at rejected
    expect(() =>
      db
        .prepare(
          "UPDATE doctor_payouts SET reversed_at = '2026-11-29T09:59:59+02:00', reversed_by = ?, reversal_reason = 'Wrong payout' WHERE id = ?",
        )
        .run(managerId, payoutId),
    ).toThrow(/Payout reversed_at cannot be earlier than created_at/i);

    // Valid one-time reversal succeeds
    db.prepare(
      "UPDATE doctor_payouts SET reversed_at = ?, reversed_by = ?, reversal_reason = 'Wrong payout entered' WHERE id = ?",
    ).run(T1, managerId, payoutId);

    // Reversing a second time is rejected
    expect(() =>
      db
        .prepare(
          "UPDATE doctor_payouts SET reversed_at = ?, reversed_by = ?, reversal_reason = 'Second try' WHERE id = ?",
        )
        .run(T2, managerId, payoutId),
    ).toThrow(/Reversed payouts cannot be modified/i);

    // DELETE and UPDATE OR REPLACE conflict blocked (recursive_triggers = ON)
    expect(() =>
      db.prepare("DELETE FROM doctor_payouts WHERE id = ?").run(payoutId),
    ).toThrow(/Payouts cannot be deleted/i);

    const secondId = Number(
      db
        .prepare(
          `INSERT INTO doctor_payouts (
             reference, idempotency_key, branch_id, doctor_id, for_date,
             amount, method, created_by, created_at
           ) VALUES ('BR1-PAY-2026-0002', '11111111-1111-4111-8111-111111111116', ?, ?, '2026-11-29', 100, 'cash', ?, ?)`,
        )
        .run(br1Id, docBr1Id, userId, T0).lastInsertRowid,
    );

    expect(() =>
      db
        .prepare(
          "UPDATE OR REPLACE doctor_payouts SET id = ? WHERE id = ?",
        )
        .run(payoutId, secondId),
    ).toThrow(/Payout financial and identity fields are immutable|Payouts cannot be deleted/i);

    // DST fall-back check: 2026-10-30T00:30:00+02:00 is AFTER 2026-10-29T23:45:00+03:00 in instant (even though wall clock looks earlier if ignored? 00:30 on Oct 30 is after 23:45 on Oct 29; better: 2026-10-29T23:30:00+02:00 vs +03:00!)
    // Egypt DST fall-back example: 2026-10-29T23:30:00+03:00 (20:30Z) -> 2026-10-29T23:15:00+02:00 (21:15Z) is 45m LATER!
    const dstId = Number(
      db
        .prepare(
          `INSERT INTO doctor_payouts (
             reference, idempotency_key, branch_id, doctor_id, for_date,
             amount, method, created_by, created_at
           ) VALUES ('BR1-PAY-2026-0003', '11111111-1111-4111-8111-111111111117', ?, ?, '2026-10-29', 100, 'cash', ?, '2026-10-29T23:30:00+03:00')`,
        )
        .run(br1Id, docBr1Id, userId).lastInsertRowid,
    );
    db.prepare(
      "UPDATE doctor_payouts SET reversed_at = '2026-10-29T23:15:00+02:00', reversed_by = ?, reversal_reason = 'DST later instant' WHERE id = ?",
    ).run(managerId, dstId);
  });

  it("extends branches_guard_code_before_update as a single trigger covering reservations, transactions, and doctor_payouts", () => {
    const { db } = setupMigratedFixture();

    // Confirm exactly one UPDATE trigger exists on branches enforcing the lock
    const updateTriggers = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'branches'",
      )
      .all() as Array<{ name: string }>;
    expect(updateTriggers.map((t) => t.name).sort()).toEqual([
      "branches_before_update",
      "branches_guard_code_before_update",
      "branches_validate_code_before_insert",
    ]);

    const mgrId = Number(
      db
        .prepare(
          "INSERT INTO users (username, full_name, password_hash, role, branch_id, created_at, updated_at) VALUES ('mgr_b', 'Mgr B', 'hash', 'manager', NULL, ?, ?)",
        )
        .run(T0, T0).lastInsertRowid,
    );

    const insertBranch = db.prepare(
      "INSERT INTO branches (code, name, created_at, updated_at) VALUES (?, ?, ?, ?)",
    );
    const brNone = Number(insertBranch.run("brn", "None", T0, T0).lastInsertRowid);
    const brPayOnly = Number(insertBranch.run("brp", "Payout Only", T0, T0).lastInsertRowid);
    const brResOnly = Number(insertBranch.run("brr", "Res Only", T0, T0).lastInsertRowid);
    const brTxnOnly = Number(insertBranch.run("brt", "Txn Only", T0, T0).lastInsertRowid);

    const docPay = Number(
      db
        .prepare(
          "INSERT INTO doctors (branch_id, name, specialty, created_at, updated_at) VALUES (?, 'Dr. P', 'General', ?, ?)",
        )
        .run(brPayOnly, T0, T0).lastInsertRowid,
    );
    const docRes = Number(
      db
        .prepare(
          "INSERT INTO doctors (branch_id, name, specialty, created_at, updated_at) VALUES (?, 'Dr. R', 'General', ?, ?)",
        )
        .run(brResOnly, T0, T0).lastInsertRowid,
    );
    const docTxn = Number(
      db
        .prepare(
          "INSERT INTO doctors (branch_id, name, specialty, created_at, updated_at) VALUES (?, 'Dr. T', 'General', ?, ?)",
        )
        .run(brTxnOnly, T0, T0).lastInsertRowid,
    );

    // Branch with none: code change allowed, code format and case-insensitive uniqueness enforced
    db.prepare("UPDATE branches SET code = 'BRN', updated_at = ? WHERE id = ?").run(T1, brNone);
    db.prepare("UPDATE branches SET code = 'brn', updated_at = ? WHERE id = ?").run(T1, brNone);
    expect(() =>
      db.prepare("UPDATE branches SET code = 'A', updated_at = ? WHERE id = ?").run(T1, brNone),
    ).toThrow(/2-10 ASCII alphanumeric/i);
    expect(() =>
      db.prepare("UPDATE branches SET code = 'BRP', updated_at = ? WHERE id = ?").run(T1, brNone),
    ).toThrow(/UNIQUE constraint failed/i);

    // Insert payout only on brPayOnly
    db.prepare(
      `INSERT INTO doctor_payouts (
         reference, idempotency_key, branch_id, doctor_id, for_date,
         amount, method, created_by, created_at
       ) VALUES ('BRP-PAY-2026-0001', '22222222-2222-4222-8222-222222222221', ?, ?, '2026-11-29', 100, 'cash', ?, ?)`,
    ).run(brPayOnly, docPay, mgrId, T0);

    // Insert reservation only on brResOnly
    db.prepare(
      `INSERT INTO reservations (
         reference, branch_id, doctor_id, patient_name, phone, date, time, room, status, created_by, created_at, updated_at
       ) VALUES ('BRR-2026-0001', ?, ?, 'Patient R', '01000000002', '2026-12-03', '10:00', NULL, 'booked', ?, ?, ?)`,
    ).run(brResOnly, docRes, mgrId, T0, T0);

    // Insert transaction only on brTxnOnly
    db.prepare(
      `INSERT INTO transactions (
         reference, idempotency_key, branch_id, reservation_id, doctor_id, business_date,
         amount, patient_source, clinic_rate_bp, platform_rate_bp, doctor_rate_bp,
         clinic_amount, platform_amount, doctor_amount, payment_method, created_by, created_at
       ) VALUES ('BRT-INV-2026-0001', '22222222-2222-4222-8222-222222222222', ?, NULL, ?, '2026-11-29', 100, 'clinic', 3000, 0, 7000, 30, 0, 70, 'cash', ?, ?)`,
    ).run(brTxnOnly, docTxn, mgrId, T0);

    // All three lock branches.code (including case-only changes) regardless of whether the others exist
    for (const [id, newCode, caseOnlyCode] of [
      [brPayOnly, "BRX", "BRP"],
      [brResOnly, "BRY", "BRR"],
      [brTxnOnly, "BRZ", "BRT"],
    ] as const) {
      expect(() =>
        db.prepare("UPDATE branches SET code = ?, updated_at = ? WHERE id = ?").run(newCode, T1, id),
      ).toThrow(/branches\.code is immutable/i);
      expect(() =>
        db.prepare("UPDATE branches SET code = ?, updated_at = ? WHERE id = ?").run(caseOnlyCode, T1, id),
      ).toThrow(/branches\.code is immutable/i);
    }

    // Renaming branches.name remains allowed even after payouts exist
    db.prepare("UPDATE branches SET name = 'Payout Flagship', updated_at = ? WHERE id = ?").run(
      T1,
      brPayOnly,
    );
    const updatedBranch = db
      .prepare("SELECT code, name FROM branches WHERE id = ?")
      .get(brPayOnly) as { code: string; name: string };
    expect(updatedBranch).toEqual({ code: "brp", name: "Payout Flagship" });
  });

  it("generates {CODE}-PAY-YYYY-NNNN references, rejects misuse, and rolls back counters without gaps", () => {
    const { db, br1Id, br2Id, userId, managerId, docBr1Id } =
      setupMigratedFixture();
    const winterNow = () => new Date("2026-11-29T14:00:00.000Z");

    expect(() =>
      generatePayoutReference(db, { branchId: br1Id, now: winterNow }),
    ).toThrow(/runImmediateTransaction/i);

    const first = runImmediateTransaction(db, () => {
      const ref = generatePayoutReference(db, {
        branchId: br1Id,
        now: winterNow,
      });
      const inserted = insertPayout(db, ref, {
        branchId: br1Id,
        idempotencyKey: "33333333-3333-4333-8333-333333333331",
        doctorId: docBr1Id,
        forDate: "2026-11-29",
        amount: 100,
        method: "cash",
        createdBy: userId,
      });
      return { ref, inserted };
    });

    expect(first.ref.reference).toBe("BR1-PAY-2026-0001");
    expect(first.inserted.reference).toBe("BR1-PAY-2026-0001");

    // Failed transaction leaves no counter gap
    expect(() =>
      runImmediateTransaction(db, () => {
        generatePayoutReference(db, { branchId: br1Id, now: winterNow });
        throw new Error("boom");
      }),
    ).toThrow("boom");

    // Single-use & transaction-bound guards
    let leakedRef: GeneratedPayoutReference | null = null;
    runImmediateTransaction(db, () => {
      leakedRef = generatePayoutReference(db, {
        branchId: br1Id,
        now: winterNow,
      });
      insertPayout(db, leakedRef, {
        branchId: br1Id,
        idempotencyKey: "33333333-3333-4333-8333-333333333332",
        doctorId: docBr1Id,
        forDate: "2026-11-29",
        amount: 50,
        method: "bank_transfer",
        createdBy: userId,
      });
    });

    expect(leakedRef).not.toBeNull();
    expect(() =>
      runImmediateTransaction(db, () => {
        insertPayout(db, leakedRef!, {
          branchId: br1Id,
          idempotencyKey: "33333333-3333-4333-8333-333333333333",
          doctorId: docBr1Id,
          forDate: "2026-11-29",
          amount: 50,
          method: "cash",
          createdBy: userId,
        });
      }),
    ).toThrow(/already been used/i);

    // Cross-branch mismatch rejected
    expect(() =>
      runImmediateTransaction(db, () => {
        const ref = generatePayoutReference(db, {
          branchId: br1Id,
          now: winterNow,
        });
        insertPayout(db, ref, {
          branchId: br2Id,
          idempotencyKey: "33333333-3333-4333-8333-333333333334",
          doctorId: docBr1Id,
          forDate: "2026-11-29",
          amount: 50,
          method: "cash",
          createdBy: userId,
        });
      }),
    ).toThrow(/branchId does not match/i);

    // Next successful payout gets 0003 (no gap from failed tx or cross-branch error)
    const third = runImmediateTransaction(db, () => {
      const ref = generatePayoutReference(db, {
        branchId: br1Id,
        now: winterNow,
      });
      return insertPayout(db, ref, {
        branchId: br1Id,
        idempotencyKey: "33333333-3333-4333-8333-333333333335",
        doctorId: docBr1Id,
        forDate: "2026-11-29",
        amount: 25,
        method: "cash",
        createdBy: userId,
      });
    });
    expect(third.reference).toBe("BR1-PAY-2026-0003");

    // Continues cleanly past 9999
    db.prepare(
      "UPDATE counters SET last_number = 9999 WHERE branch_id = ? AND entity = 'payout' AND year = 2026",
    ).run(br1Id);

    const tenK = runImmediateTransaction(db, () => {
      const ref = generatePayoutReference(db, {
        branchId: br1Id,
        now: winterNow,
      });
      return insertPayout(db, ref, {
        branchId: br1Id,
        idempotencyKey: "33333333-3333-4333-8333-333333333336",
        doctorId: docBr1Id,
        forDate: "2026-11-29",
        amount: 10,
        method: "cash",
        createdBy: userId,
      });
    });
    expect(tenK.reference).toBe("BR1-PAY-2026-10000");

    // reversePayout helper works inside runImmediateTransaction and blocks outside
    expect(() =>
      reversePayout(db, {
        id: tenK.id,
        branchId: br1Id,
        reversedAt: "2026-11-29T16:30:00+02:00",
        reversedBy: managerId,
        reversalReason: "Entered in error",
      }),
    ).toThrow(/runImmediateTransaction/i);

    runImmediateTransaction(db, () => {
      reversePayout(db, {
        id: tenK.id,
        branchId: br1Id,
        reversedAt: "2026-11-29T16:30:00+02:00",
        reversedBy: managerId,
        reversalReason: "Entered in error",
      });
    });

    const reversedRow = db
      .prepare(
        "SELECT reversed_at, reversed_by, reversal_reason FROM doctor_payouts WHERE id = ?",
      )
      .get(tenK.id) as {
      reversed_at: string;
      reversed_by: number;
      reversal_reason: string;
    };
    expect(reversedRow).toEqual({
      reversed_at: "2026-11-29T16:30:00+02:00",
      reversed_by: managerId,
      reversal_reason: "Entered in error",
    });
  });
});

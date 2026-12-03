import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabase } from "./connection.js";
import { resolveDefaultMigrationsDir, runMigrations } from "./migrator.js";

const T0 = "2026-11-29T10:00:00+02:00";
const T1 = "2026-11-29T11:00:00+02:00";

describe("007_branch_code_guards migration and DB-level invariants", () => {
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

  function makeTempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "avicenna-m007-"));
    tempDirs.push(dir);
    return dir;
  }

  function setupPre007Db(): {
    db: Database.Database;
    migrationsDir: string;
  } {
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
    ]) {
      fs.copyFileSync(path.join(defaultDir, file), path.join(migrationsDir, file));
    }

    const db = openDatabase(path.join(dir, "test.sqlite"));
    openDbs.push(db);
    runMigrations(db, migrationsDir);
    return { db, migrationsDir };
  }

  function apply007(db: Database.Database, migrationsDir: string) {
    fs.copyFileSync(
      path.join(resolveDefaultMigrationsDir(), "007_branch_code_guards.sql"),
      path.join(migrationsDir, "007_branch_code_guards.sql"),
    );
    return runMigrations(db, migrationsDir);
  }

  it("applies cleanly over valid seeded, lowercase, and mixed-case ASCII branch codes", () => {
    const { db, migrationsDir } = setupPre007Db();

    const insertBranch = db.prepare(
      "INSERT INTO branches (code, name, created_at, updated_at) VALUES (?, ?, ?, ?)",
    );
    insertBranch.run("BR1", "Downtown", T0, T0);
    insertBranch.run("BR2", "Westbay", T0, T0);
    insertBranch.run("BR3", "Southside", T0, T0);
    insertBranch.run("MAI", "Maadi", T0, T0);
    insertBranch.run("br9", "Lowercase Branch", T0, T0);
    insertBranch.run("Br8", "Mixed Branch", T0, T0);

    const res = apply007(db, migrationsDir);
    expect(res.applied).toEqual(["007_branch_code_guards.sql"]);
  });

  it("aborts with a clear message listing invalid branch IDs and leaves DB untouched when existing codes violate ASCII ^[A-Za-z0-9]{2,10}$", () => {
    const { db, migrationsDir } = setupPre007Db();

    const insertBranch = db.prepare(
      "INSERT INTO branches (code, name, created_at, updated_at) VALUES (?, ?, ?, ?)",
    );
    const validId = Number(insertBranch.run("BR1", "Downtown", T0, T0).lastInsertRowid);
    const bad1 = Number(insertBranch.run("A", "Too Short", T0, T0).lastInsertRowid);
    const bad2 = Number(insertBranch.run("ABCDEFGHIJK", "Too Long", T0, T0).lastInsertRowid);
    const bad3 = Number(insertBranch.run("BR-1", "With Hyphen", T0, T0).lastInsertRowid);
    const bad4 = Number(insertBranch.run("BR 1", "With Space", T0, T0).lastInsertRowid);
    const bad5 = Number(insertBranch.run("\u0412R1", "Cyrillic Ve", T0, T0).lastInsertRowid);
    const bad6 = Number(insertBranch.run("BR\uFF11", "Fullwidth Digit", T0, T0).lastInsertRowid);

    expect(validId).toBeGreaterThan(0);

    let thrownMessage = "";
    try {
      apply007(db, migrationsDir);
    } catch (err) {
      thrownMessage = err instanceof Error ? err.message : String(err);
    }

    expect(thrownMessage).toMatch(/Migration 007 aborted: invalid branch code\(s\) found/i);
    expect(thrownMessage).toContain(
      `branch ids: ${[bad1, bad2, bad3, bad4, bad5, bad6].join(", ")}`,
    );

    // Migration 007 must not be recorded and existing rows must remain unchanged
    const applied = db
      .prepare("SELECT filename FROM schema_migrations WHERE filename = '007_branch_code_guards.sql'")
      .get();
    expect(applied).toBeUndefined();

    const triggers = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name IN ('branches_validate_code_before_insert', 'branches_guard_code_before_update')",
      )
      .all();
    expect(triggers).toEqual([]);
  });

  it("enforces ASCII ^[A-Za-z0-9]{2,10}$ and case-insensitive uniqueness on insert and update", () => {
    const db = openDatabase(path.join(makeTempDir(), "test.sqlite"));
    openDbs.push(db);
    runMigrations(db, resolveDefaultMigrationsDir());

    const insertBranch = db.prepare(
      "INSERT INTO branches (code, name, created_at, updated_at) VALUES (?, ?, ?, ?)",
    );

    const invalidCodes = [
      "A", // 1 char
      "ABCDEFGHIJK", // 11 chars
      "BR-1",
      "BR_1",
      "BR 1",
      " BR1",
      "BR1 ",
      "\u0410B1", // Cyrillic A
      "\u0412R1", // Cyrillic Ve
      "BR\uFF11", // full-width digit 1
      "\u00DF1", // German sharp s
      "\u017F1", // Latin long s
    ];

    for (const badCode of invalidCodes) {
      expect(() => insertBranch.run(badCode, "Invalid Branch", T0, T0)).toThrow(
        /2-10 ASCII alphanumeric characters/i,
      );
    }

    // Lowercase and mixed-case ASCII codes (2..10 chars) are allowed
    const br1Id = Number(insertBranch.run("br1", "Downtown", T0, T0).lastInsertRowid);
    const mixedId = Number(insertBranch.run("Br2", "Westbay", T0, T0).lastInsertRowid);
    const twoCharId = Number(insertBranch.run("B3", "Two Chars", T0, T0).lastInsertRowid);
    const tenCharId = Number(insertBranch.run("ABCDE12345", "Ten Chars", T0, T0).lastInsertRowid);
    expect(br1Id).toBeGreaterThan(0);
    expect(mixedId).toBeGreaterThan(0);
    expect(twoCharId).toBeGreaterThan(0);
    expect(tenCharId).toBeGreaterThan(0);

    // Case-insensitive uniqueness: BR1 conflicts with existing br1; bR2 conflicts with Br2
    expect(() => insertBranch.run("BR1", "Duplicate Case", T0, T0)).toThrow(
      /UNIQUE constraint failed/i,
    );
    expect(() => insertBranch.run("bR2", "Duplicate Mixed", T0, T0)).toThrow(
      /UNIQUE constraint failed/i,
    );

    // Updates must also satisfy ASCII pattern
    for (const badCode of invalidCodes) {
      expect(() =>
        db.prepare("UPDATE branches SET code = ?, updated_at = ? WHERE id = ?").run(badCode, T1, br1Id),
      ).toThrow(/2-10 ASCII alphanumeric characters/i);
    }
  });

  it("allows changing branches.code before records exist, locks it (including case-only changes) once a reservation or transaction references the branch, and always allows renaming branches.name", () => {
    const db = openDatabase(path.join(makeTempDir(), "test.sqlite"));
    openDbs.push(db);
    runMigrations(db, resolveDefaultMigrationsDir());

    const insertBranch = db.prepare(
      "INSERT INTO branches (code, name, created_at, updated_at) VALUES (?, ?, ?, ?)",
    );
    const brResId = Number(insertBranch.run("br1", "Downtown", T0, T0).lastInsertRowid);
    const brTxnId = Number(insertBranch.run("br2", "Westbay", T0, T0).lastInsertRowid);

    // Before any reservation or transaction exists: changing code (including case-only) and name succeeds
    db.prepare("UPDATE branches SET code = 'BR9', updated_at = ? WHERE id = ?").run(T1, brResId);
    db.prepare("UPDATE branches SET code = 'br1', updated_at = ? WHERE id = ?").run(T1, brResId);
    db.prepare("UPDATE branches SET name = 'Downtown Main', updated_at = ? WHERE id = ?").run(
      T1,
      brResId,
    );

    const mgrId = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, created_at, updated_at)
           VALUES ('mgr', 'Manager', 'hash', 'manager', NULL, ?, ?)`,
        )
        .run(T0, T0).lastInsertRowid,
    );
    const docResId = Number(
      db
        .prepare(
          "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, 'Dr. One', 'Cardiology', 1, ?, ?)",
        )
        .run(brResId, T0, T0).lastInsertRowid,
    );
    const docTxnId = Number(
      db
        .prepare(
          "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, 'Dr. Two', 'Dermatology', 1, ?, ?)",
        )
        .run(brTxnId, T0, T0).lastInsertRowid,
    );

    // Insert a reservation referencing brResId
    db.prepare(
      `INSERT INTO reservations (
         reference, branch_id, doctor_id, patient_name, phone, date, time, room, status, created_by, created_at, updated_at
       ) VALUES ('BR1-2026-0001', ?, ?, 'Patient One', '01000000001', '2026-12-03', '10:00', NULL, 'booked', ?, ?, ?)`,
    ).run(brResId, docResId, mgrId, T0, T0);

    // Insert a walk-in transaction referencing brTxnId
    db.prepare(
      `INSERT INTO transactions (
         reference, idempotency_key, branch_id, reservation_id, doctor_id, business_date,
         amount, patient_source, clinic_rate_bp, platform_rate_bp, doctor_rate_bp,
         clinic_amount, platform_amount, doctor_amount, payment_method, created_by, created_at
       ) VALUES ('BR2-TX-2026-0001', 'idem-1', ?, NULL, ?, '2026-11-29', 10000, 'clinic', 3000, 0, 7000, 3000, 0, 7000, 'cash', ?, ?)`,
    ).run(brTxnId, docTxnId, mgrId, T0);

    // After reservation exists: both value change and case-only change (br1 -> BR1) are blocked
    expect(() =>
      db.prepare("UPDATE branches SET code = 'BR8', updated_at = ? WHERE id = ?").run(T1, brResId),
    ).toThrow(/branches\.code is immutable/i);
    expect(() =>
      db.prepare("UPDATE branches SET code = 'BR1', updated_at = ? WHERE id = ?").run(T1, brResId),
    ).toThrow(/branches\.code is immutable/i);

    // After transaction exists: both value change and case-only change (br2 -> BR2) are blocked
    expect(() =>
      db.prepare("UPDATE branches SET code = 'BR7', updated_at = ? WHERE id = ?").run(T1, brTxnId),
    ).toThrow(/branches\.code is immutable/i);
    expect(() =>
      db.prepare("UPDATE branches SET code = 'BR2', updated_at = ? WHERE id = ?").run(T1, brTxnId),
    ).toThrow(/branches\.code is immutable/i);

    // Renaming branches.name remains allowed even when reservations or transactions exist
    db.prepare("UPDATE branches SET name = 'Downtown Flagship', updated_at = ? WHERE id = ?").run(
      T1,
      brResId,
    );
    db.prepare("UPDATE branches SET name = 'Westbay Flagship', updated_at = ? WHERE id = ?").run(
      T1,
      brTxnId,
    );

    const row1 = db.prepare("SELECT code, name FROM branches WHERE id = ?").get(brResId) as {
      code: string;
      name: string;
    };
    const row2 = db.prepare("SELECT code, name FROM branches WHERE id = ?").get(brTxnId) as {
      code: string;
      name: string;
    };
    expect(row1).toEqual({ code: "br1", name: "Downtown Flagship" });
    expect(row2).toEqual({ code: "br2", name: "Westbay Flagship" });
  });
});

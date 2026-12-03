import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabase } from "./connection.js";
import { resolveDefaultMigrationsDir, runMigrations } from "./migrator.js";

const T0 = "2026-11-29T10:00:00+02:00";
const T1 = "2026-11-29T11:00:00+02:00";

describe("006_doctor_guards migration and DB-level invariants", () => {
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
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "avicenna-m006-"));
    tempDirs.push(dir);
    return dir;
  }

  function setupPre006Db(): {
    db: Database.Database;
    migrationsDir: string;
    branch1Id: number;
    branch2Id: number;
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
    ]) {
      fs.copyFileSync(path.join(defaultDir, file), path.join(migrationsDir, file));
    }

    const db = openDatabase(path.join(dir, "test.sqlite"));
    openDbs.push(db);
    runMigrations(db, migrationsDir);

    const branch1Id = Number(
      db
        .prepare(
          "INSERT INTO branches (code, name, created_at, updated_at) VALUES ('BR1', 'Downtown', ?, ?)",
        )
        .run(T0, T0).lastInsertRowid,
    );
    const branch2Id = Number(
      db
        .prepare(
          "INSERT INTO branches (code, name, created_at, updated_at) VALUES ('BR2', 'Westbay', ?, ?)",
        )
        .run(T0, T0).lastInsertRowid,
    );

    return { db, migrationsDir, branch1Id, branch2Id };
  }

  it("applies cleanly over distinct branch doctors and allows same name across different branches", () => {
    const { db, migrationsDir, branch1Id, branch2Id } = setupPre006Db();

    db.prepare(
      "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, 'Dr. Ahmed Ali', 'Cardiology', 1, ?, ?)",
    ).run(branch1Id, T0, T0);
    db.prepare(
      "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, 'Dr. Ahmed Ali', 'Cardiology', 1, ?, ?)",
    ).run(branch2Id, T0, T0);

    fs.copyFileSync(
      path.join(resolveDefaultMigrationsDir(), "006_doctor_guards.sql"),
      path.join(migrationsDir, "006_doctor_guards.sql"),
    );

    const res = runMigrations(db, migrationsDir);
    expect(res.applied).toEqual(["006_doctor_guards.sql"]);
    expect(db.pragma("foreign_key_check")).toEqual([]);
  });

  it("aborts without modifying data if case-insensitive duplicate doctor names exist in a branch, listing duplicate ids", () => {
    const { db, migrationsDir, branch1Id, branch2Id } = setupPre006Db();

    const id1 = Number(
      db
        .prepare(
          "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, 'Dr. Ahmed', 'Cardiology', 1, ?, ?)",
        )
        .run(branch1Id, T0, T0).lastInsertRowid,
    );
    const id2 = Number(
      db
        .prepare(
          "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, 'dr. ahmed', 'ENT', 1, ?, ?)",
        )
        .run(branch1Id, T0, T0).lastInsertRowid,
    );
    const id3 = Number(
      db
        .prepare(
          "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, 'Dr. Sara', 'Pediatrics', 1, ?, ?)",
        )
        .run(branch2Id, T0, T0).lastInsertRowid,
    );

    fs.copyFileSync(
      path.join(resolveDefaultMigrationsDir(), "006_doctor_guards.sql"),
      path.join(migrationsDir, "006_doctor_guards.sql"),
    );

    let thrownMessage = "";
    try {
      runMigrations(db, migrationsDir);
    } catch (err) {
      thrownMessage = err instanceof Error ? err.message : String(err);
    }

    expect(thrownMessage).toContain("duplicate doctor names within a branch");
    expect(thrownMessage).toContain(`branch ${branch1Id}: [${id1}, ${id2}]`);
    expect(thrownMessage).not.toContain(String(id3));

    const existingRows = db
      .prepare("SELECT id, branch_id, name FROM doctors ORDER BY id ASC")
      .all();
    expect(existingRows).toEqual([
      { id: id1, branch_id: branch1Id, name: "Dr. Ahmed" },
      { id: id2, branch_id: branch1Id, name: "dr. ahmed" },
      { id: id3, branch_id: branch2Id, name: "Dr. Sara" },
    ]);

    const applied = db
      .prepare("SELECT filename FROM schema_migrations WHERE filename = '006_doctor_guards.sql'")
      .get();
    expect(applied).toBeUndefined();
  });

  it("blocks DELETE, INSERT OR REPLACE, and UPDATE OR REPLACE on doctors", () => {
    const dir = makeTempDir();
    const db = openDatabase(path.join(dir, "doctors-delete.sqlite"));
    openDbs.push(db);
    runMigrations(db, resolveDefaultMigrationsDir());

    const branchId = Number(
      db
        .prepare(
          "INSERT INTO branches (code, name, created_at, updated_at) VALUES ('BR1', 'Downtown', ?, ?)",
        )
        .run(T0, T0).lastInsertRowid,
    );

    const doc1Id = Number(
      db
        .prepare(
          "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, 'Dr. Alpha', 'Cardiology', 1, ?, ?)",
        )
        .run(branchId, T0, T0).lastInsertRowid,
    );
    const doc2Id = Number(
      db
        .prepare(
          "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, 'Dr. Beta', 'ENT', 1, ?, ?)",
        )
        .run(branchId, T0, T0).lastInsertRowid,
    );

    expect(() => db.prepare("DELETE FROM doctors WHERE id = ?").run(doc1Id)).toThrow(
      /Doctors cannot be deleted; deactivate instead/i,
    );

    expect(() =>
      db
        .prepare(
          `INSERT OR REPLACE INTO doctors (id, branch_id, name, specialty, active, created_at, updated_at)
           VALUES (?, ?, 'Dr. Alpha Replaced', 'Cardiology', 1, ?, ?)`,
        )
        .run(doc1Id, branchId, T1, T1),
    ).toThrow(/Doctors cannot be deleted; deactivate instead/i);

    expect(() =>
      db
        .prepare(
          "UPDATE OR REPLACE doctors SET name = 'Dr. Alpha', updated_at = ? WHERE id = ?",
        )
        .run(T1, doc2Id),
    ).toThrow(/Doctors cannot be deleted; deactivate instead/i);
  });

  it("locks doctors.id and doctors.branch_id on UPDATE", () => {
    const dir = makeTempDir();
    const db = openDatabase(path.join(dir, "doctors-immutable.sqlite"));
    openDbs.push(db);
    runMigrations(db, resolveDefaultMigrationsDir());

    const branch1Id = Number(
      db
        .prepare(
          "INSERT INTO branches (code, name, created_at, updated_at) VALUES ('BR1', 'Downtown', ?, ?)",
        )
        .run(T0, T0).lastInsertRowid,
    );
    const branch2Id = Number(
      db
        .prepare(
          "INSERT INTO branches (code, name, created_at, updated_at) VALUES ('BR2', 'Westbay', ?, ?)",
        )
        .run(T0, T0).lastInsertRowid,
    );

    const docId = Number(
      db
        .prepare(
          "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, 'Dr. Gamma', 'Neurology', 1, ?, ?)",
        )
        .run(branch1Id, T0, T0).lastInsertRowid,
    );

    expect(() =>
      db
        .prepare("UPDATE doctors SET id = 999, updated_at = ? WHERE id = ?")
        .run(T1, docId),
    ).toThrow(/doctors\.id is immutable/i);

    expect(() =>
      db
        .prepare("UPDATE doctors SET branch_id = ?, updated_at = ? WHERE id = ?")
        .run(branch2Id, T1, docId),
    ).toThrow(/doctors\.branch_id is immutable/i);

    // Valid name/specialty/active update still works
    db.prepare(
      "UPDATE doctors SET name = 'Dr. Gamma Updated', specialty = 'ENT', active = 0, updated_at = ? WHERE id = ?",
    ).run(T1, docId);
    expect(
      db.prepare("SELECT name, specialty, active FROM doctors WHERE id = ?").get(docId),
    ).toEqual({ name: "Dr. Gamma Updated", specialty: "ENT", active: 0 });
  });

  it("enforces case-insensitive unique doctor names per branch (English and Arabic) while allowing cross-branch duplicates and case-only self-updates", () => {
    const dir = makeTempDir();
    const db = openDatabase(path.join(dir, "doctors-unique.sqlite"));
    openDbs.push(db);
    runMigrations(db, resolveDefaultMigrationsDir());

    const branch1Id = Number(
      db
        .prepare(
          "INSERT INTO branches (code, name, created_at, updated_at) VALUES ('BR1', 'Downtown', ?, ?)",
        )
        .run(T0, T0).lastInsertRowid,
    );
    const branch2Id = Number(
      db
        .prepare(
          "INSERT INTO branches (code, name, created_at, updated_at) VALUES ('BR2', 'Westbay', ?, ?)",
        )
        .run(T0, T0).lastInsertRowid,
    );

    const docEnId = Number(
      db
        .prepare(
          "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, 'Dr. Rami Haddad', 'ENT', 1, ?, ?)",
        )
        .run(branch1Id, T0, T0).lastInsertRowid,
    );

    // Same name different case in same branch -> rejected
    expect(() =>
      db
        .prepare(
          "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, 'dr. rami haddad', 'ENT', 1, ?, ?)",
        )
        .run(branch1Id, T0, T0),
    ).toThrow(/UNIQUE constraint failed/i);

    // Case-only self-update succeeds
    db.prepare("UPDATE doctors SET name = 'DR. RAMI HADDAD', updated_at = ? WHERE id = ?").run(
      T1,
      docEnId,
    );

    // Same name in another branch succeeds
    db.prepare(
      "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, 'dr. rami haddad', 'ENT', 1, ?, ?)",
    ).run(branch2Id, T0, T0);

    // Arabic name uniqueness within branch vs across branches
    db.prepare(
      "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, 'د. أحمد علي', 'باطنة', 1, ?, ?)",
    ).run(branch1Id, T0, T0);

    expect(() =>
      db
        .prepare(
          "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, 'د. أحمد علي', 'أطفال', 1, ?, ?)",
        )
        .run(branch1Id, T0, T0),
    ).toThrow(/UNIQUE constraint failed/i);

    db.prepare(
      "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, 'د. أحمد علي', 'باطنة', 1, ?, ?)",
    ).run(branch2Id, T0, T0);
  });
});

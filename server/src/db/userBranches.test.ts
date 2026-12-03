import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabase } from "./connection.js";
import { resolveDefaultMigrationsDir, runMigrations } from "./migrator.js";

const T0 = "2026-11-29T10:00:00+02:00";
const T1 = "2026-11-29T11:00:00+02:00";
const T2 = "2026-11-29T12:00:00+02:00";

interface UserBranchRow {
  user_id: number;
  branch_id: number;
  created_at: string;
}

describe("003_user_branches migration and multi-branch triggers", () => {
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

  function makeTempDir(prefix = "avicenna-user-branches-"): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  function setupMigratedDb(): {
    db: Database.Database;
    br1: number;
    br2: number;
    br3: number;
  } {
    const dir = makeTempDir();
    const db = openDatabase(path.join(dir, "test.sqlite"));
    openDbs.push(db);
    runMigrations(db, resolveDefaultMigrationsDir());

    const insertBranch = db.prepare(
      "INSERT INTO branches (code, name, created_at, updated_at) VALUES (?, ?, ?, ?)",
    );
    const br1 = Number(insertBranch.run("BR1", "Downtown", T0, T0).lastInsertRowid);
    const br2 = Number(insertBranch.run("BR2", "Westbay", T0, T0).lastInsertRowid);
    const br3 = Number(insertBranch.run("BR3", "Southside", T0, T0).lastInsertRowid);

    return { db, br1, br2, br3 };
  }

  function getMemberships(db: Database.Database, userId: number): UserBranchRow[] {
    return db
      .prepare(
        "SELECT user_id, branch_id, created_at FROM user_branches WHERE user_id = ? ORDER BY branch_id ASC",
      )
      .all(userId) as UserBranchRow[];
  }

  it("creates STRICT user_branches with composite PK, RESTRICT FKs, branch_id index, and Cairo timestamp checks", () => {
    const { db, br1, br2 } = setupMigratedDb();

    const tableInfo = db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'user_branches'")
      .get() as { sql: string } | undefined;
    expect(tableInfo?.sql.toUpperCase()).toContain("STRICT");
    expect(tableInfo?.sql.toUpperCase()).not.toContain("CURRENT_TIMESTAMP");

    const indexInfo = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_user_branches_branch_id'",
      )
      .get() as { name: string } | undefined;
    expect(indexInfo?.name).toBe("idx_user_branches_branch_id");

    const recId = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, created_at, updated_at)
           VALUES ('rec_strict', 'Strict Reception', 'hash', 'receptionist', ?, ?, ?)`,
        )
        .run(br1, T0, T0).lastInsertRowid,
    );

    // STRICT rejects non-integer user_id / branch_id
    expect(() =>
      db
        .prepare("INSERT INTO user_branches (user_id, branch_id, created_at) VALUES (?, ?, ?)")
        .run("not-int", br2, T0),
    ).toThrow(/datatype mismatch|cannot store TEXT/i);
    expect(() =>
      db
        .prepare("INSERT INTO user_branches (user_id, branch_id, created_at) VALUES (?, ?, ?)")
        .run(recId, "not-int", T0),
    ).toThrow(/datatype mismatch|cannot store TEXT/i);

    // FK rejects nonexistent user_id / branch_id
    expect(() =>
      db
        .prepare("INSERT INTO user_branches (user_id, branch_id, created_at) VALUES (?, ?, ?)")
        .run(99999, br2, T0),
    ).toThrow(/FOREIGN KEY constraint failed/i);
    expect(() =>
      db
        .prepare("INSERT INTO user_branches (user_id, branch_id, created_at) VALUES (?, ?, ?)")
        .run(recId, 99999, T0),
    ).toThrow(/FOREIGN KEY constraint failed/i);

    // Invalid Cairo timestamps rejected
    for (const badTs of [
      "2026-11-29T10:00:00Z",
      "2026-11-29 10:00:00+02:00",
      "2026-02-30T10:00:00+02:00",
      "2026-11-29T24:00:00+02:00",
    ]) {
      expect(() =>
        db
          .prepare("INSERT INTO user_branches (user_id, branch_id, created_at) VALUES (?, ?, ?)")
          .run(recId, br2, badTs),
      ).toThrow(/CHECK constraint failed/i);
    }

    // RESTRICT prevents deleting a branch or user referenced in user_branches
    db.prepare("INSERT INTO user_branches (user_id, branch_id, created_at) VALUES (?, ?, ?)").run(
      recId,
      br2,
      T0,
    );
    expect(() => db.prepare("DELETE FROM branches WHERE id = ?").run(br2)).toThrow(
      /FOREIGN KEY constraint failed/i,
    );
    expect(() => db.prepare("DELETE FROM users WHERE id = ?").run(recId)).toThrow(
      /Users cannot be deleted; deactivate instead/i,
    );

    // created_at is immutable
    expect(() =>
      db
        .prepare("UPDATE user_branches SET created_at = ? WHERE user_id = ? AND branch_id = ?")
        .run(T1, recId, br2),
    ).toThrow(/created_at is immutable/i);
  });

  it("backfills existing user default branches without rebuilding the users table", () => {
    const dir = makeTempDir();
    const migrationsDir = path.join(dir, "migrations");
    fs.mkdirSync(migrationsDir, { recursive: true });

    const defaultMigrationsDir = resolveDefaultMigrationsDir();
    for (const filename of ["001_business_tables.sql", "002_prevent_reservation_delete.sql"]) {
      fs.copyFileSync(
        path.join(defaultMigrationsDir, filename),
        path.join(migrationsDir, filename),
      );
    }

    const db = openDatabase(path.join(dir, "backfill.sqlite"));
    openDbs.push(db);
    runMigrations(db, migrationsDir);

    const br1 = Number(
      db
        .prepare("INSERT INTO branches (code, name, created_at, updated_at) VALUES (?, ?, ?, ?)")
        .run("BR1", "Downtown", T0, T0).lastInsertRowid,
    );
    const br2 = Number(
      db
        .prepare("INSERT INTO branches (code, name, created_at, updated_at) VALUES (?, ?, ?, ?)")
        .run("BR2", "Westbay", T0, T0).lastInsertRowid,
    );

    const recId = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, created_at, updated_at)
           VALUES ('rec_existing', 'Existing Rec', 'hash1', 'receptionist', ?, ?, ?)`,
        )
        .run(br1, T0, T0).lastInsertRowid,
    );
    const mgrWithDefaultId = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, created_at, updated_at)
           VALUES ('mgr_default', 'Manager Default', 'hash2', 'manager', ?, ?, ?)`,
        )
        .run(br2, T0, T0).lastInsertRowid,
    );
    const mgrNullId = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, created_at, updated_at)
           VALUES ('mgr_null', 'Manager Null', 'hash3', 'manager', NULL, ?, ?)`,
        )
        .run(T0, T0).lastInsertRowid,
    );

    const usersBefore = db.prepare("SELECT * FROM users ORDER BY id ASC").all();

    fs.copyFileSync(
      path.join(defaultMigrationsDir, "003_user_branches.sql"),
      path.join(migrationsDir, "003_user_branches.sql"),
    );
    const result = runMigrations(db, migrationsDir);
    expect(result.applied).toEqual(["003_user_branches.sql"]);

    // users rows are intact (not rebuilt)
    expect(db.prepare("SELECT * FROM users ORDER BY id ASC").all()).toEqual(usersBefore);

    expect(getMemberships(db, recId)).toEqual([{ user_id: recId, branch_id: br1, created_at: T0 }]);
    expect(getMemberships(db, mgrWithDefaultId)).toEqual([
      { user_id: mgrWithDefaultId, branch_id: br2, created_at: T0 },
    ]);
    expect(getMemberships(db, mgrNullId)).toEqual([]);
  });

  it("supports multiple branches per receptionist, rejects duplicates, and allows removing non-default memberships", () => {
    const { db, br1, br2, br3 } = setupMigratedDb();

    const recId = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, created_at, updated_at)
           VALUES ('rec_multi', 'Multi Reception', 'hash', 'receptionist', ?, ?, ?)`,
        )
        .run(br1, T0, T0).lastInsertRowid,
    );

    // Default branch membership inserted automatically
    expect(getMemberships(db, recId)).toEqual([{ user_id: recId, branch_id: br1, created_at: T0 }]);

    // Add extra branch memberships
    db.prepare("INSERT INTO user_branches (user_id, branch_id, created_at) VALUES (?, ?, ?)").run(
      recId,
      br2,
      T1,
    );
    db.prepare("INSERT INTO user_branches (user_id, branch_id, created_at) VALUES (?, ?, ?)").run(
      recId,
      br3,
      T1,
    );
    expect(getMemberships(db, recId)).toEqual([
      { user_id: recId, branch_id: br1, created_at: T0 },
      { user_id: recId, branch_id: br2, created_at: T1 },
      { user_id: recId, branch_id: br3, created_at: T1 },
    ]);

    // Duplicate (user_id, branch_id) rejected
    expect(() =>
      db
        .prepare("INSERT INTO user_branches (user_id, branch_id, created_at) VALUES (?, ?, ?)")
        .run(recId, br1, T2),
    ).toThrow(/UNIQUE constraint failed/i);
    expect(() =>
      db
        .prepare("INSERT INTO user_branches (user_id, branch_id, created_at) VALUES (?, ?, ?)")
        .run(recId, br2, T2),
    ).toThrow(/UNIQUE constraint failed/i);

    // Removing a non-default membership succeeds
    db.prepare("DELETE FROM user_branches WHERE user_id = ? AND branch_id = ?").run(recId, br3);
    expect(getMemberships(db, recId)).toEqual([
      { user_id: recId, branch_id: br1, created_at: T0 },
      { user_id: recId, branch_id: br2, created_at: T1 },
    ]);
  });

  it("blocks removing or moving a receptionist's default-branch membership (including OR REPLACE)", () => {
    const { db, br1, br2, br3 } = setupMigratedDb();

    const recId = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, created_at, updated_at)
           VALUES ('rec_guard', 'Guarded Reception', 'hash', 'receptionist', ?, ?, ?)`,
        )
        .run(br1, T0, T0).lastInsertRowid,
    );
    const otherRecId = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, created_at, updated_at)
           VALUES ('rec_other', 'Other Reception', 'hash', 'receptionist', ?, ?, ?)`,
        )
        .run(br2, T0, T0).lastInsertRowid,
    );
    db.prepare("INSERT INTO user_branches (user_id, branch_id, created_at) VALUES (?, ?, ?)").run(
      recId,
      br2,
      T1,
    );

    const expectedBefore = [
      { user_id: recId, branch_id: br1, created_at: T0 },
      { user_id: recId, branch_id: br2, created_at: T1 },
    ];

    // Direct DELETE of default branch blocked
    expect(() =>
      db.prepare("DELETE FROM user_branches WHERE user_id = ? AND branch_id = ?").run(recId, br1),
    ).toThrow(/Cannot remove a receptionist's default branch membership/i);
    expect(getMemberships(db, recId)).toEqual(expectedBefore);

    // Bulk DELETE for the user blocked & rolled back
    expect(() => db.prepare("DELETE FROM user_branches WHERE user_id = ?").run(recId)).toThrow(
      /Cannot remove a receptionist's default branch membership/i,
    );
    expect(getMemberships(db, recId)).toEqual(expectedBefore);

    // INSERT OR REPLACE on default membership blocked by BEFORE DELETE trigger via recursive_triggers
    expect(() =>
      db
        .prepare(
          "INSERT OR REPLACE INTO user_branches (user_id, branch_id, created_at) VALUES (?, ?, ?)",
        )
        .run(recId, br1, T2),
    ).toThrow(/Cannot remove a receptionist's default branch membership/i);
    expect(getMemberships(db, recId)).toEqual(expectedBefore);

    // Moving default membership (branch_id or user_id) blocked
    expect(() =>
      db
        .prepare("UPDATE user_branches SET branch_id = ? WHERE user_id = ? AND branch_id = ?")
        .run(br3, recId, br1),
    ).toThrow(/Cannot move a receptionist's default branch membership/i);
    expect(() =>
      db
        .prepare("UPDATE OR REPLACE user_branches SET branch_id = ? WHERE user_id = ? AND branch_id = ?")
        .run(br2, recId, br1),
    ).toThrow(/Cannot move a receptionist's default branch membership/i);
    expect(() =>
      db
        .prepare("UPDATE user_branches SET user_id = ? WHERE user_id = ? AND branch_id = ?")
        .run(otherRecId, recId, br1),
    ).toThrow(/Cannot move a receptionist's default branch membership/i);

    // UPDATE OR REPLACE attempting to overwrite PK from non-default row blocked
    expect(() =>
      db
        .prepare("UPDATE OR REPLACE user_branches SET branch_id = ? WHERE user_id = ? AND branch_id = ?")
        .run(br1, recId, br2),
    ).toThrow(/primary key cannot be modified/i);

    expect(getMemberships(db, recId)).toEqual(expectedBefore);
  });

  it("handles changing a receptionist's default branch cleanly", () => {
    const { db, br1, br2, br3 } = setupMigratedDb();

    const recId = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, created_at, updated_at)
           VALUES ('rec_move', 'Move Default', 'hash', 'receptionist', ?, ?, ?)`,
        )
        .run(br1, T0, T0).lastInsertRowid,
    );
    db.prepare("INSERT INTO user_branches (user_id, branch_id, created_at) VALUES (?, ?, ?)").run(
      recId,
      br2,
      T0,
    );

    // Change default branch to br3 (not yet a member): auto-inserts (recId, br3, T1)
    db.prepare("UPDATE users SET branch_id = ?, updated_at = ? WHERE id = ?").run(br3, T1, recId);
    expect(getMemberships(db, recId)).toEqual([
      { user_id: recId, branch_id: br1, created_at: T0 },
      { user_id: recId, branch_id: br2, created_at: T0 },
      { user_id: recId, branch_id: br3, created_at: T1 },
    ]);

    // Former default br1 can now be removed, while new default br3 is protected
    db.prepare("DELETE FROM user_branches WHERE user_id = ? AND branch_id = ?").run(recId, br1);
    expect(() =>
      db.prepare("DELETE FROM user_branches WHERE user_id = ? AND branch_id = ?").run(recId, br3),
    ).toThrow(/Cannot remove a receptionist's default branch membership/i);

    // Change default branch to br2 (already a member): keeps original created_at = T0
    db.prepare("UPDATE users SET branch_id = ?, updated_at = ? WHERE id = ?").run(br2, T2, recId);
    expect(getMemberships(db, recId)).toEqual([
      { user_id: recId, branch_id: br2, created_at: T0 },
      { user_id: recId, branch_id: br3, created_at: T1 },
    ]);

    // Receptionist still cannot set default branch_id = NULL
    expect(() =>
      db.prepare("UPDATE users SET branch_id = NULL, updated_at = ? WHERE id = ?").run(T2, recId),
    ).toThrow(/CHECK constraint failed/i);
  });

  it("handles manager/receptionist role transitions and manager membership freedom", () => {
    const { db, br1, br2 } = setupMigratedDb();

    // Seed a keep-alive active manager so demoting test managers never violates last-active-manager protection
    db.prepare(
      `INSERT INTO users (username, full_name, password_hash, role, branch_id, created_at, updated_at)
       VALUES ('mgr_keepalive', 'Keepalive Manager', 'hash', 'manager', NULL, ?, ?)`,
    ).run(T0, T0);

    // 1. Branchless manager has no memberships; demoting without branch_id fails; demoting with branch_id inserts membership
    const branchlessMgrId = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, created_at, updated_at)
           VALUES ('mgr_free', 'Free Manager', 'hash', 'manager', NULL, ?, ?)`,
        )
        .run(T0, T0).lastInsertRowid,
    );
    expect(getMemberships(db, branchlessMgrId)).toEqual([]);

    expect(() =>
      db
        .prepare("UPDATE users SET role = 'receptionist', updated_at = ? WHERE id = ?")
        .run(T1, branchlessMgrId),
    ).toThrow(/CHECK constraint failed/i);

    db.prepare("UPDATE users SET role = 'receptionist', branch_id = ?, updated_at = ? WHERE id = ?").run(
      br2,
      T1,
      branchlessMgrId,
    );
    expect(getMemberships(db, branchlessMgrId)).toEqual([
      { user_id: branchlessMgrId, branch_id: br2, created_at: T1 },
    ]);

    // 2. Manager with default branch_id = br1 may delete their membership while manager,
    //    and demoting to receptionist re-inserts & protects (user_id, br1).
    const mgrDefaultId = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, created_at, updated_at)
           VALUES ('mgr_home', 'Home Manager', 'hash', 'manager', ?, ?, ?)`,
        )
        .run(br1, T0, T0).lastInsertRowid,
    );
    expect(getMemberships(db, mgrDefaultId)).toEqual([
      { user_id: mgrDefaultId, branch_id: br1, created_at: T0 },
    ]);

    db.prepare("DELETE FROM user_branches WHERE user_id = ? AND branch_id = ?").run(
      mgrDefaultId,
      br1,
    );
    expect(getMemberships(db, mgrDefaultId)).toEqual([]);

    db.prepare("UPDATE users SET role = 'receptionist', updated_at = ? WHERE id = ?").run(
      T1,
      mgrDefaultId,
    );
    expect(getMemberships(db, mgrDefaultId)).toEqual([
      { user_id: mgrDefaultId, branch_id: br1, created_at: T1 },
    ]);
    expect(() =>
      db
        .prepare("DELETE FROM user_branches WHERE user_id = ? AND branch_id = ?")
        .run(mgrDefaultId, br1),
    ).toThrow(/Cannot remove a receptionist's default branch membership/i);

    // 3. Multi-branch receptionist promoted to manager and later demoted back retains memberships until reviewed/pruned
    db.prepare("INSERT INTO user_branches (user_id, branch_id, created_at) VALUES (?, ?, ?)").run(
      mgrDefaultId,
      br2,
      T1,
    );
    db.prepare("UPDATE users SET role = 'manager', updated_at = ? WHERE id = ?").run(
      T2,
      mgrDefaultId,
    );
    db.prepare("UPDATE users SET role = 'receptionist', updated_at = ? WHERE id = ?").run(
      T2,
      mgrDefaultId,
    );
    expect(getMemberships(db, mgrDefaultId)).toEqual([
      { user_id: mgrDefaultId, branch_id: br1, created_at: T1 },
      { user_id: mgrDefaultId, branch_id: br2, created_at: T1 },
    ]);

    // Admin review removes extra membership br2 while default br1 remains protected
    db.prepare("DELETE FROM user_branches WHERE user_id = ? AND branch_id = ?").run(
      mgrDefaultId,
      br2,
    );
    expect(getMemberships(db, mgrDefaultId)).toEqual([
      { user_id: mgrDefaultId, branch_id: br1, created_at: T1 },
    ]);
  });
});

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

describe("005_user_management_guards migration and DB-level invariants", () => {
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
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "avicenna-m005-"));
    tempDirs.push(dir);
    return dir;
  }

  function setupPre005Db(): {
    db: Database.Database;
    migrationsDir: string;
    managerId: number;
    recId: number;
    branchId: number;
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
    ]) {
      fs.copyFileSync(path.join(defaultDir, file), path.join(migrationsDir, file));
    }

    const db = openDatabase(path.join(dir, "test.sqlite"));
    openDbs.push(db);
    runMigrations(db, migrationsDir);

    const branchId = Number(
      db
        .prepare(
          "INSERT INTO branches (code, name, created_at, updated_at) VALUES ('BR1', 'Downtown', ?, ?)",
        )
        .run(T0, T0).lastInsertRowid,
    );

    const managerId = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, active, must_change_password, created_at, updated_at)
           VALUES ('mgr1', 'Manager One', 'hash1', 'manager', NULL, 1, 0, ?, ?)`,
        )
        .run(T0, T0).lastInsertRowid,
    );

    const recId = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, active, must_change_password, created_at, updated_at)
           VALUES ('rec1', 'Reception One', 'hash2', 'receptionist', ?, 1, 0, ?, ?)`,
        )
        .run(branchId, T0, T0).lastInsertRowid,
    );

    return { db, migrationsDir, managerId, recId, branchId };
  }

  it("rebuilds sessions cleanly preserving rows, triggers, indexes, FKs, and supporting role_changed/access_changed", () => {
    const { db, migrationsDir, managerId, recId } = setupPre005Db();

    const idleExp = "2026-11-29T10:30:00+02:00";
    const absExp = "2026-11-29T22:00:00+02:00";

    const liveSessionId = Number(
      db
        .prepare(
          `INSERT INTO sessions (user_id, token_hash, created_at, last_activity_at, idle_expires_at, absolute_expires_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(managerId, "a".repeat(64), T0, T0, idleExp, absExp).lastInsertRowid,
    );

    const revokedSessionId = Number(
      db
        .prepare(
          `INSERT INTO sessions (user_id, token_hash, created_at, last_activity_at, idle_expires_at, absolute_expires_at, revoked_at, revoked_reason)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'logout')`,
        )
        .run(recId, "b".repeat(64), T0, T0, idleExp, absExp, T1).lastInsertRowid,
    );

    fs.copyFileSync(
      path.join(resolveDefaultMigrationsDir(), "005_user_management_guards.sql"),
      path.join(migrationsDir, "005_user_management_guards.sql"),
    );

    runMigrations(db, migrationsDir);

    const fkErrors = db.pragma("foreign_key_check") as unknown[];
    expect(fkErrors).toEqual([]);

    const rows = db
      .prepare("SELECT id, user_id, revoked_at, revoked_reason FROM sessions ORDER BY id ASC")
      .all() as Array<{
      id: number;
      user_id: number;
      revoked_at: string | null;
      revoked_reason: string | null;
    }>;
    expect(rows).toEqual([
      {
        id: liveSessionId,
        user_id: managerId,
        revoked_at: null,
        revoked_reason: null,
      },
      {
        id: revokedSessionId,
        user_id: recId,
        revoked_at: T1,
        revoked_reason: "logout",
      },
    ]);

    // Recreated trigger prevents reactivating revoked sessions
    expect(() =>
      db
        .prepare("UPDATE sessions SET revoked_at = NULL, revoked_reason = NULL WHERE id = ?")
        .run(revokedSessionId),
    ).toThrow(/Revoked sessions are immutable/i);

    // New revoked_reason values work
    db.prepare("UPDATE sessions SET revoked_at = ?, revoked_reason = 'role_changed' WHERE id = ?").run(
      T1,
      liveSessionId,
    );

    const accessSessionId = Number(
      db
        .prepare(
          `INSERT INTO sessions (user_id, token_hash, created_at, last_activity_at, idle_expires_at, absolute_expires_at, revoked_at, revoked_reason)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'access_changed')`,
        )
        .run(recId, "c".repeat(64), T0, T0, idleExp, absExp, T1).lastInsertRowid,
    );
    expect(accessSessionId).toBeGreaterThan(0);

    // Invalid reason still rejected
    expect(() =>
      db
        .prepare(
          `INSERT INTO sessions (user_id, token_hash, created_at, last_activity_at, idle_expires_at, absolute_expires_at, revoked_at, revoked_reason)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'unknown_reason')`,
        )
        .run(recId, "d".repeat(64), T0, T0, idleExp, absExp, T1),
    ).toThrow(/CHECK constraint failed/i);

    const indexes = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'sessions'")
      .all() as Array<{ name: string }>;
    const indexNames = indexes.map((idx) => idx.name);
    expect(indexNames).toContain("idx_sessions_user_id");
    expect(indexNames).toContain("idx_sessions_user_active");
    expect(indexNames).toContain("idx_sessions_idle_expires_instant");
    expect(indexNames).toContain("idx_sessions_absolute_expires_instant");
    expect(indexNames).toContain("idx_sessions_revoked_instant");
  });

  it("blocks DELETE, INSERT OR REPLACE, and UPDATE OR REPLACE on users", () => {
    const dir = makeTempDir();
    const db = openDatabase(path.join(dir, "users.sqlite"));
    openDbs.push(db);
    runMigrations(db, resolveDefaultMigrationsDir());

    const userId = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, active, must_change_password, created_at, updated_at)
           VALUES ('mgr1', 'Manager One', 'hash', 'manager', NULL, 1, 0, ?, ?)`,
        )
        .run(T0, T0).lastInsertRowid,
    );

    expect(() => db.prepare("DELETE FROM users WHERE id = ?").run(userId)).toThrow(
      /Users cannot be deleted; deactivate instead/i,
    );

    expect(() =>
      db
        .prepare(
          `INSERT OR REPLACE INTO users (id, username, full_name, password_hash, role, branch_id, active, must_change_password, created_at, updated_at)
           VALUES (?, 'mgr1', 'Replaced', 'hash2', 'manager', NULL, 1, 0, ?, ?)`,
        )
        .run(userId, T1, T1),
    ).toThrow(/Users cannot be deleted; deactivate instead/i);

    const mgr2Id = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, active, must_change_password, created_at, updated_at)
           VALUES ('mgr2', 'Manager Two', 'hash', 'manager', NULL, 1, 0, ?, ?)`,
        )
        .run(T0, T0).lastInsertRowid,
    );

    expect(() =>
      db
        .prepare("UPDATE OR REPLACE users SET username = 'mgr1', updated_at = ? WHERE id = ?")
        .run(T1, mgr2Id),
    ).toThrow(/Users cannot be deleted; deactivate instead/i);
  });

  it("enforces last-active-manager DB trigger without blocking valid edits or first manager creation", () => {
    const dir = makeTempDir();
    const db = openDatabase(path.join(dir, "last-mgr.sqlite"));
    openDbs.push(db);
    runMigrations(db, resolveDefaultMigrationsDir());

    const branchId = Number(
      db
        .prepare(
          "INSERT INTO branches (code, name, created_at, updated_at) VALUES ('BR1', 'Downtown', ?, ?)",
        )
        .run(T0, T0).lastInsertRowid,
    );

    // Creating first manager is allowed
    const mgr1Id = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, active, must_change_password, created_at, updated_at)
           VALUES ('mgr1', 'Manager One', 'hash', 'manager', NULL, 1, 0, ?, ?)`,
        )
        .run(T0, T0).lastInsertRowid,
    );

    // Updating non-role/non-active fields on sole active manager is allowed
    db.prepare(
      "UPDATE users SET full_name = 'Manager One Updated', branch_id = ?, updated_at = ? WHERE id = ?",
    ).run(branchId, T1, mgr1Id);

    // Cannot deactivate or demote sole active manager
    expect(() =>
      db
        .prepare("UPDATE users SET active = 0, updated_at = ? WHERE id = ?")
        .run(T1, mgr1Id),
    ).toThrow(/Cannot remove the last active manager/i);

    expect(() =>
      db
        .prepare("UPDATE users SET role = 'receptionist', branch_id = ?, updated_at = ? WHERE id = ?")
        .run(branchId, T1, mgr1Id),
    ).toThrow(/Cannot remove the last active manager/i);

    // Inactive manager does not count toward active managers
    const inactiveMgrId = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, active, must_change_password, created_at, updated_at)
           VALUES ('mgr_inactive', 'Inactive Manager', 'hash', 'manager', NULL, 0, 0, ?, ?)`,
        )
        .run(T0, T0).lastInsertRowid,
    );
    db.prepare(
      "UPDATE users SET role = 'receptionist', branch_id = ?, updated_at = ? WHERE id = ?",
    ).run(branchId, T1, inactiveMgrId);

    expect(() =>
      db
        .prepare("UPDATE users SET active = 0, updated_at = ? WHERE id = ?")
        .run(T2, mgr1Id),
    ).toThrow(/Cannot remove the last active manager/i);

    // Adding a second active manager allows deactivating the first, but blocks deactivating the second
    const mgr2Id = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, active, must_change_password, created_at, updated_at)
           VALUES ('mgr2', 'Manager Two', 'hash', 'manager', NULL, 1, 0, ?, ?)`,
        )
        .run(T0, T0).lastInsertRowid,
    );

    db.prepare("UPDATE users SET active = 0, updated_at = ? WHERE id = ?").run(
      T2,
      mgr1Id,
    );

    expect(() =>
      db
        .prepare("UPDATE users SET active = 0, updated_at = ? WHERE id = ?")
        .run(T2, mgr2Id),
    ).toThrow(/Cannot remove the last active manager/i);
  });
});

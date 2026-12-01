import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { cairoIsoTimestampSchema } from "../schemas/domain.js";
import { openDatabase } from "./connection.js";
import { resolveDefaultMigrationsDir, runMigrations } from "./migrator.js";
import { runSeedCli, seedDatabase } from "./seeder.js";

const T0 = "2026-11-29T09:00:00+02:00";
const SEED_TIME_1 = new Date("2026-12-01T12:00:00Z"); // 14:00+02:00 in Cairo
const SEED_TIME_2 = new Date("2026-12-01T13:00:00Z"); // 15:00+02:00 in Cairo

interface BranchRow {
  id: number;
  code: string;
  name: string;
  created_at: string;
  updated_at: string;
}

interface DoctorRow {
  id: number;
  branch_id: number;
  name: string;
  specialty: string;
  active: number;
  created_at: string;
  updated_at: string;
}

describe("database seeder", () => {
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

  function makeTempDir(prefix = "avicenna-seed-"): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  function setupMigratedDb(): Database.Database {
    const dir = makeTempDir();
    const db = openDatabase(path.join(dir, "seed.sqlite"));
    openDbs.push(db);
    runMigrations(db, resolveDefaultMigrationsDir());
    return db;
  }

  function countRows(db: Database.Database, table: string): number {
    const row = db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as {
      count: number;
    };
    return row.count;
  }

  it("inserts 3 branches and 9 (Demo) doctors on first run, is idempotent on second run, and creates no users/reservations/transactions", () => {
    const db = setupMigratedDb();
    const migrationsDir = resolveDefaultMigrationsDir();

    const first = seedDatabase(db, migrationsDir, {
      nodeEnv: "development",
      now: () => SEED_TIME_1,
    });
    expect(first).toEqual({
      branchesInserted: 3,
      branchesSkipped: 0,
      doctorsInserted: 9,
      doctorsSkipped: 0,
    });

    const branchesAfterFirst = db
      .prepare("SELECT * FROM branches ORDER BY id ASC")
      .all() as BranchRow[];
    const doctorsAfterFirst = db
      .prepare("SELECT * FROM doctors ORDER BY id ASC")
      .all() as DoctorRow[];

    expect(branchesAfterFirst).toHaveLength(3);
    expect(branchesAfterFirst.map((b) => ({ code: b.code, name: b.name }))).toEqual([
      { code: "BR1", name: "Downtown" },
      { code: "BR2", name: "Westbay" },
      { code: "BR3", name: "Southside" },
    ]);

    expect(doctorsAfterFirst).toHaveLength(9);
    for (const branch of branchesAfterFirst) {
      const branchDoctors = doctorsAfterFirst.filter((d) => d.branch_id === branch.id);
      expect(branchDoctors).toHaveLength(3);
      expect(cairoIsoTimestampSchema.safeParse(branch.created_at).success).toBe(true);
      expect(cairoIsoTimestampSchema.safeParse(branch.updated_at).success).toBe(true);
    }
    for (const doctor of doctorsAfterFirst) {
      expect(doctor.name).toContain("(Demo)");
      expect(doctor.active).toBe(1);
      expect(cairoIsoTimestampSchema.safeParse(doctor.created_at).success).toBe(true);
      expect(cairoIsoTimestampSchema.safeParse(doctor.updated_at).success).toBe(true);
    }

    expect(countRows(db, "users")).toBe(0);
    expect(countRows(db, "reservations")).toBe(0);
    expect(countRows(db, "transactions")).toBe(0);
    expect(countRows(db, "audit_log")).toBe(0);
    expect(countRows(db, "counters")).toBe(0);

    // Second run skips everything and leaves existing timestamps untouched
    const second = seedDatabase(db, migrationsDir, {
      nodeEnv: "test",
      now: () => SEED_TIME_2,
    });
    expect(second).toEqual({
      branchesInserted: 0,
      branchesSkipped: 3,
      doctorsInserted: 0,
      doctorsSkipped: 9,
    });

    expect(db.prepare("SELECT * FROM branches ORDER BY id ASC").all()).toEqual(branchesAfterFirst);
    expect(db.prepare("SELECT * FROM doctors ORDER BY id ASC").all()).toEqual(doctorsAfterFirst);
    expect(countRows(db, "users")).toBe(0);
    expect(countRows(db, "reservations")).toBe(0);
    expect(countRows(db, "transactions")).toBe(0);
  });

  it("never overwrites renamed branches or modified/inactive doctors and resolves branch_id by code", () => {
    const db = setupMigratedDb();
    const migrationsDir = resolveDefaultMigrationsDir();

    // Pre-insert a higher-id BR1 branch (not id=1) to verify branch_id is resolved by code
    const preBr1Id = Number(
      db
        .prepare("INSERT INTO branches (id, code, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
        .run(42, "br1", "Downtown Custom", T0, T0).lastInsertRowid,
    );
    expect(preBr1Id).toBe(42);

    // First seed fills BR2, BR3, and BR1's 3 doctors without overwriting BR1's custom name
    const first = seedDatabase(db, migrationsDir, {
      nodeEnv: "development",
      now: () => SEED_TIME_1,
    });
    expect(first).toEqual({
      branchesInserted: 2,
      branchesSkipped: 1,
      doctorsInserted: 9,
      doctorsSkipped: 0,
    });

    const br1AfterFirst = db
      .prepare("SELECT * FROM branches WHERE id = ?")
      .get(preBr1Id) as BranchRow;
    expect(br1AfterFirst.name).toBe("Downtown Custom");
    expect(br1AfterFirst.updated_at).toBe(T0);

    // Rename BR2, deactivate one doctor, and change another doctor's specialty
    db.prepare("UPDATE branches SET name = 'Westbay Flagship', updated_at = ? WHERE code = 'BR2'").run(
      "2026-12-01T14:30:00+02:00",
    );
    db.prepare(
      "UPDATE doctors SET active = 0, updated_at = ? WHERE name = 'Dr. Layla Khoury (Demo)'",
    ).run("2026-12-01T14:30:00+02:00");
    db.prepare(
      "UPDATE doctors SET specialty = 'Sports Medicine', updated_at = ? WHERE name = 'Dr. Omar Zaki (Demo)'",
    ).run("2026-12-01T14:30:00+02:00");

    const second = seedDatabase(db, migrationsDir, {
      nodeEnv: "development",
      now: () => SEED_TIME_2,
    });
    expect(second).toEqual({
      branchesInserted: 0,
      branchesSkipped: 3,
      doctorsInserted: 0,
      doctorsSkipped: 9,
    });

    const br2 = db
      .prepare("SELECT * FROM branches WHERE code = 'BR2'")
      .get() as BranchRow;
    expect(br2.name).toBe("Westbay Flagship");
    expect(br2.updated_at).toBe("2026-12-01T14:30:00+02:00");

    const layla = db
      .prepare("SELECT * FROM doctors WHERE name = 'Dr. Layla Khoury (Demo)'")
      .get() as DoctorRow;
    expect(layla.active).toBe(0);

    const omar = db
      .prepare("SELECT * FROM doctors WHERE name = 'Dr. Omar Zaki (Demo)'")
      .get() as DoctorRow;
    expect(omar.specialty).toBe("Sports Medicine");

    expect(countRows(db, "branches")).toBe(3);
    expect(countRows(db, "doctors")).toBe(9);
  });

  it("refuses to run when migrations are unapplied or pending", () => {
    // 1. Completely unmigrated DB (no schema_migrations table)
    const dir1 = makeTempDir();
    const unmigratedDb = openDatabase(path.join(dir1, "unmigrated.sqlite"));
    openDbs.push(unmigratedDb);

    expect(() =>
      seedDatabase(unmigratedDb, resolveDefaultMigrationsDir(), {
        nodeEnv: "development",
      }),
    ).toThrow(/pending migration/i);

    // 2. Partially migrated DB (001 applied, 002 pending)
    const dir2 = makeTempDir();
    const partialMigrationsDir = path.join(dir2, "migrations");
    fs.mkdirSync(partialMigrationsDir, { recursive: true });
    fs.copyFileSync(
      path.join(resolveDefaultMigrationsDir(), "001_business_tables.sql"),
      path.join(partialMigrationsDir, "001_business_tables.sql"),
    );

    const partialDb = openDatabase(path.join(dir2, "partial.sqlite"));
    openDbs.push(partialDb);
    runMigrations(partialDb, partialMigrationsDir);

    expect(() =>
      seedDatabase(partialDb, resolveDefaultMigrationsDir(), {
        nodeEnv: "development",
      }),
    ).toThrow(/002_prevent_reservation_delete\.sql/);
    expect(countRows(partialDb, "branches")).toBe(0);
    expect(countRows(partialDb, "doctors")).toBe(0);
  });

  it("refuses NODE_ENV=production from processEnv or .env before opening or creating any database file", () => {
    const dir = makeTempDir();
    const prodDbFromProcess = path.join(dir, "nested-proc", "prod.sqlite");
    const prodDbFromDotEnv = path.join(dir, "nested-dotenv", "prod.sqlite");
    const dotenvPath = path.join(dir, ".env");

    fs.writeFileSync(
      dotenvPath,
      `NODE_ENV=production\nDATABASE_PATH=${prodDbFromDotEnv}\n`,
      "utf8",
    );

    // 1. Refused via explicit processEnv
    expect(() =>
      runSeedCli({
        repoRootDir: dir,
        envFilePath: path.join(dir, "missing.env"),
        processEnv: {
          NODE_ENV: "production",
          DATABASE_PATH: prodDbFromProcess,
        },
      }),
    ).toThrow(/NODE_ENV=production/i);
    expect(fs.existsSync(prodDbFromProcess)).toBe(false);
    expect(fs.existsSync(path.dirname(prodDbFromProcess))).toBe(false);

    // 2. Refused via .env file when NODE_ENV is not set in processEnv
    expect(() =>
      runSeedCli({
        repoRootDir: dir,
        envFilePath: dotenvPath,
        processEnv: {},
      }),
    ).toThrow(/NODE_ENV=production/i);
    expect(fs.existsSync(prodDbFromDotEnv)).toBe(false);
    expect(fs.existsSync(path.dirname(prodDbFromDotEnv))).toBe(false);

    // 3. Refused via real CLI subprocess execution
    const currentFile = fileURLToPath(import.meta.url);
    const seedScriptPath = path.join(path.dirname(currentFile), "seed.ts");
    const cliDbPath = path.join(dir, "nested-cli", "prod.sqlite");

    let exitCode: number | undefined;
    let stderr = "";
    try {
      execFileSync(process.execPath, ["--import", "tsx", seedScriptPath], {
        env: {
          ...process.env,
          NODE_ENV: "production",
          DATABASE_PATH: cliDbPath,
        },
        encoding: "utf8",
        stdio: "pipe",
      });
    } catch (err) {
      const execErr = err as { status?: number; stderr?: string };
      exitCode = execErr.status;
      stderr = execErr.stderr ?? "";
    }

    expect(exitCode).toBe(1);
    expect(stderr).toMatch(/NODE_ENV=production/i);
    expect(fs.existsSync(cliDbPath)).toBe(false);
    expect(fs.existsSync(path.dirname(cliDbPath))).toBe(false);
  });
});

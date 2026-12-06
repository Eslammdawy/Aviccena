import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { formatCairoIsoTimestamp } from "../utils/time.js";
import { openDatabase } from "./connection.js";
import {
  assertMigrationsUpToDate,
  checkMigrationStatus,
  computeSqlChecksum,
  runMigrations,
} from "./migrator.js";

interface SchemaMigrationRow {
  filename: string;
  checksum: string;
  applied_at: string;
}

const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const repoRoot = path.resolve(serverRoot, "..");

describe("SQL migration runner, startup checks, and Cairo timestamps", () => {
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

  function setupWorkspace(): { db: Database.Database; dbPath: string; migrationsDir: string } {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "avicenna-migrate-"));
    tempDirs.push(dir);
    const migrationsDir = path.join(dir, "migrations");
    fs.mkdirSync(migrationsDir, { recursive: true });

    const dbPath = path.join(dir, "test.sqlite");
    const db = openDatabase(dbPath);
    openDbs.push(db);

    return { db, dbPath, migrationsDir };
  }

  it("formats Africa/Cairo ISO 8601 timestamps dynamically for winter (+02:00) and summer DST (+03:00)", () => {
    const winterDate = new Date("2026-01-15T10:30:00Z");
    const summerDate = new Date("2026-07-15T10:30:00Z");

    expect(formatCairoIsoTimestamp(winterDate)).toBe("2026-01-15T12:30:00+02:00");
    expect(formatCairoIsoTimestamp(summerDate)).toBe("2026-07-15T13:30:00+03:00");
  });

  it("applies numbered .sql files in numeric order and stores winter and summer applied_at offsets", () => {
    const { db, migrationsDir } = setupWorkspace();

    fs.writeFileSync(path.join(migrationsDir, ".gitkeep"), "");
    fs.writeFileSync(
      path.join(migrationsDir, "2_create_items.sql"),
      "CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT NOT NULL);\r\n",
    );
    fs.writeFileSync(
      path.join(migrationsDir, "10_seed_items.sql"),
      "INSERT INTO items (id, name) VALUES (1, 'first');\n",
    );

    const winterNow = () => new Date("2026-01-15T10:30:00Z");
    const firstRun = runMigrations(db, migrationsDir, { now: winterNow });
    expect(firstRun).toEqual({
      applied: ["2_create_items.sql", "10_seed_items.sql"],
      skipped: [],
    });

    const items = db.prepare("SELECT id, name FROM items").all();
    expect(items).toEqual([{ id: 1, name: "first" }]);

    fs.writeFileSync(
      path.join(migrationsDir, "11_add_second.sql"),
      "INSERT INTO items (id, name) VALUES (2, 'second');\n",
    );
    const summerNow = () => new Date("2026-07-15T10:30:00Z");
    const secondRun = runMigrations(db, migrationsDir, { now: summerNow });
    expect(secondRun).toEqual({
      applied: ["11_add_second.sql"],
      skipped: ["2_create_items.sql", "10_seed_items.sql"],
    });

    const recorded = db
      .prepare("SELECT filename, checksum, applied_at FROM schema_migrations ORDER BY filename ASC")
      .all() as SchemaMigrationRow[];

    expect(recorded).toEqual([
      {
        filename: "10_seed_items.sql",
        checksum: computeSqlChecksum("INSERT INTO items (id, name) VALUES (1, 'first');\n"),
        applied_at: "2026-01-15T12:30:00+02:00",
      },
      {
        filename: "11_add_second.sql",
        checksum: computeSqlChecksum("INSERT INTO items (id, name) VALUES (2, 'second');\n"),
        applied_at: "2026-07-15T13:30:00+03:00",
      },
      {
        filename: "2_create_items.sql",
        checksum: computeSqlChecksum("CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT NOT NULL);\n"),
        applied_at: "2026-01-15T12:30:00+02:00",
      },
    ]);
  });

  it("is idempotent on rerun and normalizes CRLF to LF for checksums", () => {
    const { db, migrationsDir } = setupWorkspace();
    const filePath = path.join(migrationsDir, "001_init.sql");

    fs.writeFileSync(filePath, "CREATE TABLE alpha (id INTEGER PRIMARY KEY);\r\n");
    const first = runMigrations(db, migrationsDir);
    expect(first).toEqual({ applied: ["001_init.sql"], skipped: [] });

    fs.writeFileSync(filePath, "CREATE TABLE alpha (id INTEGER PRIMARY KEY);\n");
    const second = runMigrations(db, migrationsDir);
    expect(second).toEqual({ applied: [], skipped: ["001_init.sql"] });
  });

  it("throws a clear error when an applied migration file is modified", () => {
    const { db, migrationsDir } = setupWorkspace();
    const filePath = path.join(migrationsDir, "001_init.sql");

    fs.writeFileSync(filePath, "CREATE TABLE alpha (id INTEGER PRIMARY KEY);\n");
    runMigrations(db, migrationsDir);

    fs.writeFileSync(filePath, "CREATE TABLE alpha (id INTEGER PRIMARY KEY, extra TEXT);\n");

    expect(() => runMigrations(db, migrationsDir)).toThrowError(/Checksum mismatch.*001_init\.sql/);
  });

  it("throws a clear error when an applied migration file is missing", () => {
    const { db, migrationsDir } = setupWorkspace();
    const filePath = path.join(migrationsDir, "001_init.sql");

    fs.writeFileSync(filePath, "CREATE TABLE alpha (id INTEGER PRIMARY KEY);\n");
    runMigrations(db, migrationsDir);

    fs.unlinkSync(filePath);

    expect(() => runMigrations(db, migrationsDir)).toThrowError(/001_init\.sql.*missing/i);
  });

  it("rejects duplicate migration version numbers before applying anything", () => {
    const { db, migrationsDir } = setupWorkspace();

    fs.writeFileSync(path.join(migrationsDir, "001_first.sql"), "CREATE TABLE a (id INTEGER);\n");
    fs.writeFileSync(path.join(migrationsDir, "1_second.sql"), "CREATE TABLE b (id INTEGER);\n");

    expect(() => runMigrations(db, migrationsDir)).toThrowError(/Duplicate migration version 1/);

    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('a', 'b')")
      .all();
    expect(tables).toEqual([]);
  });

  it("rejects a new migration whose version number is lower than the latest applied migration", () => {
    const { db, migrationsDir } = setupWorkspace();

    fs.writeFileSync(path.join(migrationsDir, "002_second.sql"), "CREATE TABLE b (id INTEGER);\n");
    runMigrations(db, migrationsDir);

    fs.writeFileSync(path.join(migrationsDir, "001_late.sql"), "CREATE TABLE a (id INTEGER);\n");

    expect(() => runMigrations(db, migrationsDir)).toThrowError(/Out-of-order migration.*001_late\.sql/);
  });

  it("rolls back completely if a migration fails partway through", () => {
    const { db, migrationsDir } = setupWorkspace();

    fs.writeFileSync(
      path.join(migrationsDir, "001_broken.sql"),
      [
        "CREATE TABLE partial_table (id INTEGER PRIMARY KEY);",
        "INSERT INTO non_existent_table (id) VALUES (1);",
      ].join("\n"),
    );

    expect(() => runMigrations(db, migrationsDir)).toThrow();

    const createdTable = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'partial_table'")
      .get();
    expect(createdTable).toBeUndefined();

    const recorded = db.prepare("SELECT filename FROM schema_migrations").all();
    expect(recorded).toEqual([]);
  });

  it("checks migration status read-only without creating schema_migrations or mutating the database", () => {
    const { db, dbPath, migrationsDir } = setupWorkspace();
    const filePath = path.join(migrationsDir, "001_init.sql");
    fs.writeFileSync(filePath, "CREATE TABLE alpha (id INTEGER PRIMARY KEY);\n");

    expect(() => assertMigrationsUpToDate(db, migrationsDir)).toThrowError(
      /pending migration\(s\): 001_init\.sql/i,
    );

    const schemaTable = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'")
      .get();
    expect(schemaTable).toBeUndefined();

    runMigrations(db, migrationsDir);
    db.close();

    const readonlyDb = new Database(dbPath, { readonly: true });
    openDbs.push(readonlyDb);

    expect(checkMigrationStatus(readonlyDb, migrationsDir)).toEqual({
      applied: ["001_init.sql"],
      pending: [],
    });
    expect(() => assertMigrationsUpToDate(readonlyDb, migrationsDir)).not.toThrow();

    fs.writeFileSync(path.join(migrationsDir, "002_next.sql"), "CREATE TABLE beta (id INTEGER);\n");
    expect(() => assertMigrationsUpToDate(readonlyDb, migrationsDir)).toThrowError(
      /pending migration\(s\): 002_next\.sql/i,
    );

    fs.writeFileSync(filePath, "CREATE TABLE alpha (id INTEGER PRIMARY KEY, tampered TEXT);\n");
    expect(() => assertMigrationsUpToDate(readonlyDb, migrationsDir)).toThrowError(
      /Checksum mismatch.*001_init\.sql/,
    );
  });

  it("never invokes migrate automatically in package scripts", () => {
    const rootPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    const serverPkg = JSON.parse(fs.readFileSync(path.join(serverRoot, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };

    for (const key of ["dev", "dev:server", "dev:client", "build", "typecheck"]) {
      expect(rootPkg.scripts[key]).not.toContain("migrate");
    }
    for (const key of ["dev", "start", "build", "typecheck"]) {
      expect(serverPkg.scripts[key]).not.toContain("migrate");
    }
    expect(serverPkg.scripts.migrate).toBe("tsx src/db/migrate.ts");
    expect(serverPkg.scripts["migrate:prod"]).toBe("node dist/db/migrate.js");
    expect(rootPkg.scripts["migrate:prod"]).toBe("npm run migrate:prod --workspace=@avicenna/server");
  });

  it("runs migrations from built dist output including .sql files, and aborts server startup when pending or inconsistent", () => {
    const tscBin = path.join(repoRoot, "node_modules", "typescript", "bin", "tsc");
    const copyScript = path.join(serverRoot, "scripts", "copy-migrations.mjs");

    const tscRes = spawnSync(process.execPath, [tscBin, "-p", "tsconfig.build.json"], {
      cwd: serverRoot,
      encoding: "utf8",
    });
    expect(tscRes.status).toBe(0);

    const copyRes = spawnSync(process.execPath, [copyScript], {
      cwd: serverRoot,
      encoding: "utf8",
    });
    expect(copyRes.status).toBe(0);

    const distMigrationsDir = path.join(serverRoot, "dist", "db", "migrations");
    const tempSql1 = path.join(distMigrationsDir, "9998_built_test.sql");
    const tempSql2 = path.join(distMigrationsDir, "9999_pending_test.sql");

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "avicenna-dist-migrate-"));
    tempDirs.push(tmpDir);
    const dbPath = path.join(tmpDir, "prod.sqlite");

    const envVars = {
      ...process.env,
      DATABASE_PATH: dbPath,
      HOST: "127.0.0.1",
      PORT: "3001",
    };

    try {
      fs.writeFileSync(
        tempSql1,
        "CREATE TABLE built_check (id INTEGER PRIMARY KEY, label TEXT NOT NULL);\nINSERT INTO built_check (id, label) VALUES (1, 'from-dist');\n",
      );

      const migrateRes = spawnSync(process.execPath, [path.join("dist", "db", "migrate.js")], {
        cwd: serverRoot,
        env: envVars,
        encoding: "utf8",
      });
      expect(migrateRes.status, migrateRes.stderr).toBe(0);
      expect(migrateRes.stdout).toContain("9998_built_test.sql");

      const verifyDb = new Database(dbPath, { readonly: true });
      openDbs.push(verifyDb);
      expect(verifyDb.prepare("SELECT id, label FROM built_check").all()).toEqual([
        { id: 1, label: "from-dist" },
      ]);
      verifyDb.close();

      // Pending migration causes built server startup to abort without modifying DB
      fs.writeFileSync(tempSql2, "CREATE TABLE should_not_exist (id INTEGER PRIMARY KEY);\n");
      const pendingStartRes = spawnSync(process.execPath, [path.join("dist", "index.js")], {
        cwd: serverRoot,
        env: envVars,
        encoding: "utf8",
      });
      expect(pendingStartRes.status).toBe(1);
      expect(pendingStartRes.stderr).toContain("pending migration");

      // Inconsistent migration (tampered file) causes built server startup to abort
      fs.unlinkSync(tempSql2);
      fs.writeFileSync(tempSql1, "CREATE TABLE tampered (id INTEGER);\n");
      const inconsistentStartRes = spawnSync(process.execPath, [path.join("dist", "index.js")], {
        cwd: serverRoot,
        env: envVars,
        encoding: "utf8",
      });
      expect(inconsistentStartRes.status).toBe(1);
      expect(inconsistentStartRes.stderr).toContain("Checksum mismatch");
    } finally {
      fs.rmSync(tempSql1, { force: true });
      fs.rmSync(tempSql2, { force: true });
    }
  }, 30_000);
});

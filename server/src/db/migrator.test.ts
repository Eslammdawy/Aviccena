import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { formatCairoIsoTimestamp } from "../utils/time.js";
import { openDatabase } from "./connection.js";
import { computeSqlChecksum, runMigrations } from "./migrator.js";

interface SchemaMigrationRow {
  filename: string;
  checksum: string;
  applied_at: string;
}

describe("SQL migration runner and Cairo timestamps", () => {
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

  function setupWorkspace(): { db: Database.Database; migrationsDir: string } {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "avicenna-migrate-"));
    tempDirs.push(dir);
    const migrationsDir = path.join(dir, "migrations");
    fs.mkdirSync(migrationsDir, { recursive: true });

    const db = openDatabase(path.join(dir, "test.sqlite"));
    openDbs.push(db);

    return { db, migrationsDir };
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

    // Rewrite same SQL with LF instead of CRLF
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
});

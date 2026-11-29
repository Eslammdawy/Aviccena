import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type Database from "better-sqlite3";
import { formatCairoIsoTimestamp } from "../utils/time.js";

const MIGRATION_FILENAME_REGEX = /^(\d+)_.+\.sql$/;

interface MigrationFile {
  filename: string;
  version: number;
  normalizedSql: string;
  checksum: string;
}

interface AppliedMigrationRow {
  filename: string;
  checksum: string;
  applied_at: string;
}

export interface RunMigrationsOptions {
  now?: () => Date;
}

export interface RunMigrationsResult {
  applied: string[];
  skipped: string[];
}

export function computeSqlChecksum(sql: string): string {
  const normalized = sql.replace(/\r\n/g, "\n");
  return crypto.createHash("sha256").update(normalized, "utf8").digest("hex");
}

function loadMigrationFiles(migrationsDir: string): MigrationFile[] {
  if (!fs.existsSync(migrationsDir) || !fs.statSync(migrationsDir).isDirectory()) {
    throw new Error(`Migrations directory does not exist: ${migrationsDir}`);
  }

  const entries = fs.readdirSync(migrationsDir, { withFileTypes: true });
  const seenVersions = new Map<number, string>();
  const migrations: MigrationFile[] = [];

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".sql")) {
      continue;
    }

    const match = MIGRATION_FILENAME_REGEX.exec(entry.name);
    if (!match?.[1]) {
      throw new Error(
        `Invalid migration filename "${entry.name}". Expected pattern ^\\d+_.+\\.sql$ (e.g. 001_initial.sql).`,
      );
    }

    const version = Number(match[1]);
    const existingWithVersion = seenVersions.get(version);
    if (existingWithVersion !== undefined) {
      throw new Error(
        `Duplicate migration version ${version}: "${existingWithVersion}" and "${entry.name}".`,
      );
    }
    seenVersions.set(version, entry.name);

    const fullPath = path.join(migrationsDir, entry.name);
    const rawSql = fs.readFileSync(fullPath, "utf8");
    const normalizedSql = rawSql.replace(/\r\n/g, "\n");
    const checksum = computeSqlChecksum(normalizedSql);

    migrations.push({
      filename: entry.name,
      version,
      normalizedSql,
      checksum,
    });
  }

  migrations.sort((a, b) => a.version - b.version);
  return migrations;
}

export function runMigrations(
  db: Database.Database,
  migrationsDir: string,
  options: RunMigrationsOptions = {},
): RunMigrationsResult {
  const now = options.now ?? (() => new Date());

  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename TEXT PRIMARY KEY,
      checksum TEXT NOT NULL,
      applied_at TEXT NOT NULL
    )
  `);

  const diskMigrations = loadMigrationFiles(migrationsDir);
  const diskByFilename = new Map<string, MigrationFile>();
  for (const migration of diskMigrations) {
    diskByFilename.set(migration.filename, migration);
  }

  const appliedRows = db
    .prepare("SELECT filename, checksum, applied_at FROM schema_migrations ORDER BY filename ASC")
    .all() as AppliedMigrationRow[];

  const appliedSet = new Set<string>();
  let maxAppliedVersion: number | null = null;

  for (const row of appliedRows) {
    const diskMigration = diskByFilename.get(row.filename);
    if (!diskMigration) {
      throw new Error(
        `Applied migration "${row.filename}" is missing from ${migrationsDir}.`,
      );
    }

    if (diskMigration.checksum !== row.checksum) {
      throw new Error(
        `Checksum mismatch for applied migration "${row.filename}". Applied migrations must not be modified.`,
      );
    }

    appliedSet.add(row.filename);
    if (maxAppliedVersion === null || diskMigration.version > maxAppliedVersion) {
      maxAppliedVersion = diskMigration.version;
    }
  }

  const pending: MigrationFile[] = [];
  const skipped: string[] = [];

  for (const migration of diskMigrations) {
    if (appliedSet.has(migration.filename)) {
      skipped.push(migration.filename);
      continue;
    }

    if (maxAppliedVersion !== null && migration.version < maxAppliedVersion) {
      throw new Error(
        `Out-of-order migration "${migration.filename}" (version ${migration.version}) is lower than latest applied version ${maxAppliedVersion}.`,
      );
    }

    pending.push(migration);
  }

  const insertMigration = db.prepare(
    "INSERT INTO schema_migrations (filename, checksum, applied_at) VALUES (?, ?, ?)",
  );

  const applied: string[] = [];

  for (const migration of pending) {
    const applyOne = db.transaction(() => {
      db.exec(migration.normalizedSql);

      if (!db.inTransaction) {
        throw new Error(
          `Migration "${migration.filename}" ended the active transaction; migration files must not contain COMMIT or ROLLBACK.`,
        );
      }

      insertMigration.run(
        migration.filename,
        migration.checksum,
        formatCairoIsoTimestamp(now()),
      );
    });

    applyOne.immediate();
    applied.push(migration.filename);
  }

  return { applied, skipped };
}

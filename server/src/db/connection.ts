import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

export function openDatabase(dbPath: string): Database.Database {
  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");
  db.pragma("recursive_triggers = ON");

  return db;
}

export const IN_MEMORY_SNAPSHOT_ERROR_MESSAGE =
  "Read-only snapshot connections require a file-backed SQLite database; ':memory:' databases are not supported";

function isInMemoryDbPath(dbPath: string): boolean {
  const normalized = dbPath.trim().toLowerCase();
  return (
    normalized === "" ||
    normalized === ":memory:" ||
    normalized.startsWith("file::memory:") ||
    normalized.includes("mode=memory")
  );
}

/**
 * Opens a short-lived, strictly read-only SQLite connection (`query_only = ON`)
 * against an existing file-backed database for consistent WAL snapshot exports.
 * Throws a clear error for `:memory:` databases.
 */
export function openReadOnlyDatabase(dbPath: string): Database.Database {
  if (isInMemoryDbPath(dbPath)) {
    throw new Error(IN_MEMORY_SNAPSHOT_ERROR_MESSAGE);
  }

  const db = new Database(dbPath, {
    readonly: true,
    fileMustExist: true,
  });
  db.pragma("query_only = ON");
  db.pragma("busy_timeout = 5000");

  return db;
}

/**
 * Builds a snapshot reader factory from an existing primary database connection.
 * Throws a clear error when invoked for an `:memory:` database.
 */
export function createSnapshotReaderFactory(
  db: Database.Database,
): () => Database.Database {
  const dbPath = db.name;
  const isMemory = db.memory || isInMemoryDbPath(dbPath);
  return () => {
    if (isMemory) {
      throw new Error(IN_MEMORY_SNAPSHOT_ERROR_MESSAGE);
    }
    return openReadOnlyDatabase(dbPath);
  };
}

export function verifyDatabase(db: Database.Database): boolean {
  try {
    const row = db.prepare("SELECT 1 AS ok").get() as { ok?: number } | undefined;
    return row?.ok === 1;
  } catch {
    return false;
  }
}

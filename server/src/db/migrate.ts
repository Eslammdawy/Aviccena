import { env } from "../config/env.js";
import { openDatabase } from "./connection.js";
import { resolveDefaultMigrationsDir, runMigrations } from "./migrator.js";

const migrationsDir = resolveDefaultMigrationsDir();
const db = openDatabase(env.DATABASE_PATH);

try {
  const result = runMigrations(db, migrationsDir);
  if (result.applied.length === 0) {
    console.log("No pending migrations.");
  } else {
    console.log(`Applied ${result.applied.length} migration(s): ${result.applied.join(", ")}`);
  }
} catch (err) {
  console.error("Migration failed:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  db.close();
}

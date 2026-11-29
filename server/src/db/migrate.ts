import path from "node:path";
import { fileURLToPath } from "node:url";
import { env } from "../config/env.js";
import { openDatabase } from "./connection.js";
import { runMigrations } from "./migrator.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
// Resolves to server/src/db/migrations from both src/db and dist/db
const migrationsDir = path.resolve(__dirname, "../../src/db/migrations");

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

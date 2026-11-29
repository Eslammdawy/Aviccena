import { createApp } from "./app.js";
import { env } from "./config/env.js";
import { openDatabase } from "./db/connection.js";
import { assertMigrationsUpToDate, resolveDefaultMigrationsDir } from "./db/migrator.js";

const db = openDatabase(env.DATABASE_PATH);

try {
  assertMigrationsUpToDate(db, resolveDefaultMigrationsDir());
} catch (err) {
  console.error(
    "Server startup aborted — migration check failed:",
    err instanceof Error ? err.message : err,
  );
  db.close();
  process.exit(1);
}

const app = createApp(db);

const server = app.listen(env.PORT, env.HOST, () => {
  console.log(`Server listening on http://${env.HOST}:${env.PORT}`);
});

function shutdown(signal: string): void {
  console.log(`Received ${signal}, shutting down...`);
  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

import { createApp } from "./app.js";
import { env } from "./config/env.js";
import { openDatabase } from "./db/connection.js";

const db = openDatabase(env.DATABASE_PATH);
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

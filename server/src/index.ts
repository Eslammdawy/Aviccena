import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApp, disposeApp } from "./app.js";
import { env } from "./config/env.js";
import { openDatabase } from "./db/connection.js";
import { assertMigrationsUpToDate, resolveDefaultMigrationsDir } from "./db/migrator.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const defaultClientDistDir = path.resolve(__dirname, "../..", "client", "dist");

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

const app = createApp(db, {
  nodeEnv: env.NODE_ENV,
  allowedOrigins: env.ALLOWED_ORIGINS,
  trustProxy: env.TRUST_PROXY,
  clientDistDir:
    env.NODE_ENV === "production" ? defaultClientDistDir : undefined,
  sessionConfig: {
    idleTimeoutMs: env.SESSION_IDLE_TIMEOUT_MINUTES * 60 * 1000,
    absoluteTimeoutMs: env.SESSION_ABSOLUTE_TIMEOUT_HOURS * 60 * 60 * 1000,
  },
  rateLimitConfig: {
    windowMs: env.AUTH_RATE_LIMIT_WINDOW_MINUTES * 60 * 1000,
    maxIpUserAttempts: env.AUTH_RATE_LIMIT_IP_USER_MAX,
    maxIpAttempts: env.AUTH_RATE_LIMIT_IP_MAX,
    maxUserAttempts: env.AUTH_RATE_LIMIT_USER_MAX,
  },
  reservationPastGraceMinutes: env.RESERVATION_PAST_GRACE_MINUTES,
  maxTransactionAmountEgp: env.MAX_TRANSACTION_AMOUNT_EGP,
  receptionistHistoryDays: env.RECEPTIONIST_HISTORY_DAYS,
  exportMaxDurationSeconds: env.EXPORT_MAX_DURATION_SECONDS,
});

const server = app.listen(env.PORT, env.HOST, () => {
  console.log(`Server listening on http://${env.HOST}:${env.PORT}`);
});

function shutdown(signal: string): void {
  console.log(`Received ${signal}, shutting down...`);
  disposeApp(app);
  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

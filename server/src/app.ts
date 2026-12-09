import fs from "node:fs";
import path from "node:path";
import type Database from "better-sqlite3";
import express, { type Express, type Router } from "express";
import { createPasswordService, type PasswordService } from "./auth/password.js";
import {
  AuthRateLimiter,
  type AuthRateLimiterOptions,
} from "./auth/rateLimiter.js";
import {
  DEFAULT_ABSOLUTE_TIMEOUT_MS,
  DEFAULT_ACTIVITY_UPDATE_THROTTLE_MS,
  DEFAULT_IDLE_TIMEOUT_MS,
  pruneExpiredSessions,
  type SessionTimeoutConfig,
} from "./auth/sessions.js";
import {
  DEFAULT_EXPORT_MAX_DURATION_SECONDS,
  DEFAULT_MAX_TRANSACTION_AMOUNT_EGP,
  DEFAULT_RECEPTIONIST_HISTORY_DAYS,
  DEFAULT_RESERVATION_PAST_GRACE_MINUTES,
  MAX_CONFIGURABLE_TRANSACTION_AMOUNT_EGP,
  MAX_EXPORT_MAX_DURATION_SECONDS,
  MAX_RECEPTIONIST_HISTORY_DAYS,
  MAX_RESERVATION_PAST_GRACE_MINUTES,
  MIN_EXPORT_MAX_DURATION_SECONDS,
  MIN_RECEPTIONIST_HISTORY_DAYS,
  parseAllowedOrigins,
} from "./config/env.js";
import type { writeAuditLog } from "./db/audit.js";
import { createSnapshotReaderFactory, verifyDatabase } from "./db/connection.js";
import { createApiAuthMiddleware } from "./middleware/auth.js";
import {
  createErrorHandler,
  notFoundHandler,
} from "./middleware/errorHandler.js";
import { createOriginCheckMiddleware } from "./middleware/originCheck.js";
import { requestLogger } from "./middleware/requestLogger.js";
import { createAuthRouter } from "./routes/auth.js";
import { createBillingRouter } from "./routes/billing.js";
import { createBranchesRouter } from "./routes/branches.js";
import { createDoctorsRouter } from "./routes/doctors.js";
import { createPayoutsRouter } from "./routes/payouts.js";
import { createReportsRouter, type ReportsRouterDeps } from "./routes/reports.js";
import { createReservationsRouter } from "./routes/reservations.js";
import { createTransactionsRouter } from "./routes/transactions.js";
import { createUsersRouter } from "./routes/users.js";

const DEFAULT_SESSION_PRUNE_INTERVAL_MS = 60 * 60 * 1000;

export interface CreateAppOptions {
  enableRequestLogging?: boolean;
  logRequest?: (line: string) => void;
  logError?: (line: string) => void;
  logWarn?: (line: string) => void;
  nodeEnv?: "development" | "test" | "production";
  allowedOrigins?: readonly string[];
  trustProxy?: number;
  sessionConfig?: Partial<SessionTimeoutConfig>;
  rateLimitConfig?: Omit<AuthRateLimiterOptions, "now">;
  passwordService?: PasswordService;
  now?: () => Date;
  auditWriter?: typeof writeAuditLog;
  onAuditError?: (err: unknown) => void;
  sessionPruneIntervalMs?: number;
  pruneRetentionDays?: number;
  pruneBatchSize?: number;
  reservationPastGraceMinutes?: number;
  maxTransactionAmountEgp?: number;
  receptionistHistoryDays?: number;
  exportMaxDurationSeconds?: number;
  exportMaxRows?: number;
  exportChunkSize?: number;
  exportMaxConcurrent?: number;
  snapshotReaderFactory?: () => Database.Database;
  onBeforeExportChunk?: ReportsRouterDeps["onBeforeExportChunk"];
  clientDistDir?: string;
  /**
   * Optional test-only hook for mounting extra `/api` routes inside the real
   * middleware pipeline. Never pass or trigger based on environment variables.
   */
  extraApiRoutes?: (router: Router, deps: { db: Database.Database }) => void;
}

const appDisposers = new WeakMap<Express, () => void>();

export function disposeApp(app: Express): void {
  const dispose = appDisposers.get(app);
  if (dispose) {
    dispose();
    appDisposers.delete(app);
  }
}

function resolveNodeEnv(
  explicit?: "development" | "test" | "production",
): "development" | "test" | "production" {
  if (explicit) {
    return explicit;
  }
  if (process.env.NODE_ENV === "production") {
    return "production";
  }
  if (process.env.NODE_ENV === "test") {
    return "test";
  }
  return "development";
}

export function createApp(
  db: Database.Database,
  options: CreateAppOptions = {},
): Express {
  const app = express();
  const nodeEnv = resolveNodeEnv(options.nodeEnv);
  const isProduction = nodeEnv === "production";

  const resolvedOrigins =
    options.allowedOrigins && options.allowedOrigins.length > 0
      ? [...options.allowedOrigins]
      : parseAllowedOrigins(undefined, { isProduction });

  if (isProduction && (!options.allowedOrigins || options.allowedOrigins.length === 0)) {
    throw new Error(
      "Production createApp requires an explicit non-empty allowedOrigins allow-list",
    );
  }

  const allowedOriginSet = new Set(resolvedOrigins);
  const trustProxy = options.trustProxy ?? 0;
  if (!Number.isInteger(trustProxy) || trustProxy < 0) {
    throw new Error("trustProxy must be an integer >= 0");
  }

  const reservationPastGraceMinutes =
    options.reservationPastGraceMinutes ??
    DEFAULT_RESERVATION_PAST_GRACE_MINUTES;
  if (
    !Number.isSafeInteger(reservationPastGraceMinutes) ||
    reservationPastGraceMinutes < 0 ||
    reservationPastGraceMinutes > MAX_RESERVATION_PAST_GRACE_MINUTES
  ) {
    throw new Error(
      `reservationPastGraceMinutes must be an integer between 0 and ${MAX_RESERVATION_PAST_GRACE_MINUTES}`,
    );
  }

  const maxTransactionAmountEgp =
    options.maxTransactionAmountEgp ?? DEFAULT_MAX_TRANSACTION_AMOUNT_EGP;
  if (
    !Number.isSafeInteger(maxTransactionAmountEgp) ||
    maxTransactionAmountEgp < 1 ||
    maxTransactionAmountEgp > MAX_CONFIGURABLE_TRANSACTION_AMOUNT_EGP
  ) {
    throw new Error(
      `maxTransactionAmountEgp must be an integer between 1 and ${MAX_CONFIGURABLE_TRANSACTION_AMOUNT_EGP}`,
    );
  }

  const receptionistHistoryDays =
    options.receptionistHistoryDays ?? DEFAULT_RECEPTIONIST_HISTORY_DAYS;
  if (
    !Number.isSafeInteger(receptionistHistoryDays) ||
    receptionistHistoryDays < MIN_RECEPTIONIST_HISTORY_DAYS ||
    receptionistHistoryDays > MAX_RECEPTIONIST_HISTORY_DAYS
  ) {
    throw new Error(
      `receptionistHistoryDays must be an integer between ${MIN_RECEPTIONIST_HISTORY_DAYS} and ${MAX_RECEPTIONIST_HISTORY_DAYS}`,
    );
  }

  const exportMaxDurationSeconds =
    options.exportMaxDurationSeconds ?? DEFAULT_EXPORT_MAX_DURATION_SECONDS;
  if (
    !Number.isSafeInteger(exportMaxDurationSeconds) ||
    exportMaxDurationSeconds < MIN_EXPORT_MAX_DURATION_SECONDS ||
    exportMaxDurationSeconds > MAX_EXPORT_MAX_DURATION_SECONDS
  ) {
    throw new Error(
      `exportMaxDurationSeconds must be an integer between ${MIN_EXPORT_MAX_DURATION_SECONDS} and ${MAX_EXPORT_MAX_DURATION_SECONDS}`,
    );
  }

  app.set("trust proxy", trustProxy > 0 ? trustProxy : false);

  app.use(
    requestLogger({
      enabled: options.enableRequestLogging,
      log: options.logRequest,
    }),
  );

  const sessionConfig: SessionTimeoutConfig = {
    idleTimeoutMs:
      options.sessionConfig?.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS,
    absoluteTimeoutMs:
      options.sessionConfig?.absoluteTimeoutMs ?? DEFAULT_ABSOLUTE_TIMEOUT_MS,
    activityUpdateThrottleMs:
      options.sessionConfig?.activityUpdateThrottleMs ??
      DEFAULT_ACTIVITY_UPDATE_THROTTLE_MS,
  };

  const now = options.now ?? (() => new Date());

  // Enforce Origin check and default-deny auth/must-change-password gates on /api before body parsing.
  app.use("/api", createOriginCheckMiddleware(allowedOriginSet));
  app.use(
    "/api",
    createApiAuthMiddleware({
      db,
      isProduction,
      sessionConfig,
      now,
    }),
  );
  app.use(express.json({ limit: "100kb" }));

  const rateLimiter = new AuthRateLimiter({
    ...options.rateLimitConfig,
    now,
  });
  const passwordService = options.passwordService ?? createPasswordService();

  app.get("/api/health", (_req, res) => {
    const isConnected = verifyDatabase(db);
    if (!isConnected) {
      res.status(503).json({ status: "error", database: "disconnected" });
      return;
    }

    res.status(200).json({ status: "ok", database: "connected" });
  });

  app.use(
    "/api/auth",
    createAuthRouter({
      db,
      isProduction,
      sessionConfig,
      rateLimiter,
      passwordService,
      now,
      auditWriter: options.auditWriter,
      onAuditError: options.onAuditError,
      pruneRetentionDays: options.pruneRetentionDays,
      pruneBatchSize: options.pruneBatchSize,
    }),
  );

  app.use("/api/branches", createBranchesRouter());
  app.use(
    "/api/billing",
    createBillingRouter({
      maxTransactionAmountEgp,
    }),
  );
  app.use(
    "/api/doctors",
    createDoctorsRouter({
      db,
      now,
      auditWriter: options.auditWriter,
    }),
  );
  app.use(
    "/api/reservations",
    createReservationsRouter({
      db,
      now,
      auditWriter: options.auditWriter,
      pastGraceMinutes: reservationPastGraceMinutes,
    }),
  );
  app.use(
    "/api/transactions",
    createTransactionsRouter({
      db,
      now,
      auditWriter: options.auditWriter,
      logWarn: options.logWarn,
      maxTransactionAmountEgp,
      receptionistHistoryDays,
    }),
  );
  app.use(
    "/api/payouts",
    createPayoutsRouter({
      db,
      now,
      auditWriter: options.auditWriter,
      logWarn: options.logWarn,
      maxTransactionAmountEgp,
      receptionistHistoryDays,
    }),
  );
  app.use(
    "/api/reports",
    createReportsRouter({
      db,
      now,
      auditWriter: options.auditWriter,
      logWarn: options.logWarn,
      snapshotReaderFactory:
        options.snapshotReaderFactory ?? createSnapshotReaderFactory(db),
      exportMaxRows: options.exportMaxRows,
      exportChunkSize: options.exportChunkSize,
      exportMaxConcurrent: options.exportMaxConcurrent,
      exportMaxDurationSeconds,
      onBeforeExportChunk: options.onBeforeExportChunk,
    }),
  );
  app.use(
    "/api/users",
    createUsersRouter({
      db,
      passwordService,
      now,
      auditWriter: options.auditWriter,
    }),
  );

  if (options.extraApiRoutes) {
    const extraRouter = express.Router();
    options.extraApiRoutes(extraRouter, { db });
    app.use("/api", extraRouter);
  }

  if (options.clientDistDir !== undefined) {
    const resolvedClientDistDir = path.resolve(options.clientDistDir);
    const indexHtmlPath = path.join(resolvedClientDistDir, "index.html");
    if (!fs.existsSync(indexHtmlPath)) {
      throw new Error(
        `Client build index.html not found at ${indexHtmlPath}`,
      );
    }

    const staticMiddleware = express.static(resolvedClientDistDir, {
      index: false,
    });

    app.use((req, res, next) => {
      if (req.path === "/api" || req.path.startsWith("/api/")) {
        next();
        return;
      }
      staticMiddleware(req, res, next);
    });

    app.use((req, res, next) => {
      if (req.path === "/api" || req.path.startsWith("/api/")) {
        next();
        return;
      }
      if (req.method !== "GET" && req.method !== "HEAD") {
        next();
        return;
      }
      res.setHeader("Cache-Control", "no-store");
      res.sendFile(indexHtmlPath, (err) => {
        if (err) {
          next(err);
        }
      });
    });
  }

  app.use(notFoundHandler);
  app.use(createErrorHandler({ logError: options.logError }));

  const pruneIntervalMs =
    options.sessionPruneIntervalMs ?? DEFAULT_SESSION_PRUNE_INTERVAL_MS;
  let pruneTimer: NodeJS.Timeout | null = null;
  if (pruneIntervalMs > 0) {
    pruneTimer = setInterval(() => {
      try {
        if (db.open) {
          pruneExpiredSessions(db, {
            retentionDays: options.pruneRetentionDays,
            batchSize: options.pruneBatchSize,
            now,
          });
        }
      } catch {
        // Background pruning errors are non-fatal.
      }
    }, pruneIntervalMs);
    pruneTimer.unref();
  }

  appDisposers.set(app, () => {
    rateLimiter.dispose();
    if (pruneTimer !== null) {
      clearInterval(pruneTimer);
      pruneTimer = null;
    }
  });

  return app;
}

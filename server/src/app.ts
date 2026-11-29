import type Database from "better-sqlite3";
import express, { type Express } from "express";
import { verifyDatabase } from "./db/connection.js";
import { createErrorHandler, notFoundHandler } from "./middleware/errorHandler.js";
import { requestLogger } from "./middleware/requestLogger.js";

export interface CreateAppOptions {
  enableRequestLogging?: boolean;
  logRequest?: (line: string) => void;
  logError?: (line: string) => void;
}

export function createApp(db: Database.Database, options: CreateAppOptions = {}): Express {
  const app = express();

  app.use(
    requestLogger({
      enabled: options.enableRequestLogging,
      log: options.logRequest,
    }),
  );
  app.use(express.json({ limit: "100kb" }));

  app.get("/api/health", (_req, res) => {
    const isConnected = verifyDatabase(db);
    if (!isConnected) {
      res.status(503).json({ status: "error", database: "disconnected" });
      return;
    }

    res.status(200).json({ status: "ok", database: "connected" });
  });

  app.use(notFoundHandler);
  app.use(createErrorHandler({ logError: options.logError }));

  return app;
}

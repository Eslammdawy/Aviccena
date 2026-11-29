import type Database from "better-sqlite3";
import express, { type Express } from "express";
import { verifyDatabase } from "./db/connection.js";
import { errorHandler, notFoundHandler } from "./middleware/errorHandler.js";
import { requestLogger } from "./middleware/requestLogger.js";

export interface CreateAppOptions {
  enableRequestLogging?: boolean;
}

export function createApp(db: Database.Database, options: CreateAppOptions = {}): Express {
  const app = express();

  app.use(requestLogger({ enabled: options.enableRequestLogging }));
  app.use(express.json());

  app.get("/api/health", (_req, res) => {
    const isConnected = verifyDatabase(db);
    if (!isConnected) {
      res.status(503).json({ status: "error", database: "disconnected" });
      return;
    }

    res.status(200).json({ status: "ok", database: "connected" });
  });

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

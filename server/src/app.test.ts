import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type Database from "better-sqlite3";
import express from "express";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { createApp } from "./app.js";
import { openDatabase } from "./db/connection.js";
import { AppError, errorHandler, notFoundHandler } from "./middleware/errorHandler.js";

interface RunningServer {
  baseUrl: string;
  close: () => Promise<void>;
}

async function startTestServer(app: express.Express): Promise<RunningServer> {
  return await new Promise((resolve, reject) => {
    const server = app.listen(0, "127.0.0.1", () => {
      const address = server.address() as AddressInfo | null;
      if (!address) {
        reject(new Error("Failed to resolve test server address"));
        return;
      }

      resolve({
        baseUrl: `http://127.0.0.1:${address.port}`,
        close: async () =>
          await new Promise<void>((closeResolve, closeReject) => {
            server.close((err) => {
              if (err) {
                closeReject(err);
                return;
              }
              closeResolve();
            });
          }),
      });
    });

    server.on("error", reject);
  });
}

describe("createApp and error handling", () => {
  const tempDirs: string[] = [];
  const openDbs: Database.Database[] = [];
  const servers: RunningServer[] = [];
  const originalNodeEnv = process.env.NODE_ENV;

  afterEach(async () => {
    process.env.NODE_ENV = originalNodeEnv;

    for (const srv of servers.splice(0)) {
      await srv.close();
    }
    for (const db of openDbs.splice(0)) {
      if (db.open) {
        db.close();
      }
    }
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function createTempDb(): Database.Database {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "avicenna-health-"));
    tempDirs.push(dir);
    const db = openDatabase(path.join(dir, "test.sqlite"));
    openDbs.push(db);
    return db;
  }

  it("returns 200 connected when SQLite database is healthy", async () => {
    const db = createTempDb();
    const app = createApp(db, { enableRequestLogging: false });
    const srv = await startTestServer(app);
    servers.push(srv);

    const res = await fetch(`${srv.baseUrl}/api/health`);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      status: "ok",
      database: "connected",
    });
  });

  it("returns 503 disconnected when SQLite database is closed", async () => {
    const db = createTempDb();
    const app = createApp(db, { enableRequestLogging: false });
    const srv = await startTestServer(app);
    servers.push(srv);

    db.close();

    const res = await fetch(`${srv.baseUrl}/api/health`);
    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toEqual({
      status: "error",
      database: "disconnected",
    });
  });

  it("returns structured 404 JSON for unknown routes", async () => {
    const db = createTempDb();
    const app = createApp(db, { enableRequestLogging: false });
    const srv = await startTestServer(app);
    servers.push(srv);

    const res = await fetch(`${srv.baseUrl}/api/does-not-exist`);
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({
      error: {
        code: "NOT_FOUND",
        message: "Route not found: GET /api/does-not-exist",
      },
    });
  });

  it("returns structured 400 INVALID_JSON for malformed JSON payloads", async () => {
    const db = createTempDb();
    const app = createApp(db, { enableRequestLogging: false });
    const srv = await startTestServer(app);
    servers.push(srv);

    const res = await fetch(`${srv.baseUrl}/api/health`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{bad json",
    });

    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({
      error: {
        code: "INVALID_JSON",
        message: "Invalid JSON payload",
      },
    });
  });

  it("formats AppError, ZodError, and unexpected errors consistently", async () => {
    const app = express();
    app.use(express.json());

    app.get("/app-error", (_req, _res, next) => {
      next(new AppError(409, "CONFLICT", "Branch already exists", { code: "B1" }));
    });

    app.post("/zod-error", (req, res, next) => {
      try {
        z.object({ count: z.number().int().positive() }).parse(req.body);
        res.status(200).json({ ok: true });
      } catch (err) {
        next(err);
      }
    });

    app.get("/unexpected", (_req, _res, next) => {
      next(new Error("Sensitive database stack detail"));
    });

    app.use(notFoundHandler);
    app.use(errorHandler);

    const srv = await startTestServer(app);
    servers.push(srv);

    const appErrRes = await fetch(`${srv.baseUrl}/app-error`);
    expect(appErrRes.status).toBe(409);
    await expect(appErrRes.json()).resolves.toEqual({
      error: {
        code: "CONFLICT",
        message: "Branch already exists",
        details: { code: "B1" },
      },
    });

    const zodRes = await fetch(`${srv.baseUrl}/zod-error`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ count: -1 }),
    });
    expect(zodRes.status).toBe(400);
    const zodBody = (await zodRes.json()) as {
      error: { code: string; message: string; details?: { fieldErrors?: Record<string, unknown> } };
    };
    expect(zodBody.error.code).toBe("VALIDATION_ERROR");
    expect(zodBody.error.message).toBe("Request validation failed");
    expect(zodBody.error.details?.fieldErrors?.count).toBeDefined();

    process.env.NODE_ENV = "production";
    const prodRes = await fetch(`${srv.baseUrl}/unexpected`);
    expect(prodRes.status).toBe(500);
    await expect(prodRes.json()).resolves.toEqual({
      error: {
        code: "INTERNAL_ERROR",
        message: "Internal server error",
      },
    });
  });
});

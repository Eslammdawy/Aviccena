import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type Database from "better-sqlite3";
import express from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createApp, disposeApp } from "./app.js";
import { getSessionCookieName } from "./auth/cookies.js";
import { createSession } from "./auth/sessions.js";
import { openDatabase } from "./db/connection.js";
import { resolveDefaultMigrationsDir, runMigrations } from "./db/migrator.js";
import {
  AppError,
  createErrorHandler,
  notFoundHandler,
} from "./middleware/errorHandler.js";
import { requestLogger } from "./middleware/requestLogger.js";
import { findUnprotectedBranchRoutes } from "./middleware/routeAudit.js";
import { formatCairoIsoTimestamp } from "./utils/time.js";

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

describe("createApp, request logging, and error handling", () => {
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

  it("logs path without query string, omits bodies/headers, includes UTC offset, and logs aborted requests", async () => {
    const logs: string[] = [];
    const app = express();
    app.use(requestLogger({ enabled: true, log: (line) => logs.push(line) }));
    app.use(express.json({ limit: "100kb" }));

    app.post("/api/echo", (_req, res) => {
      res.status(200).json({ ok: true });
    });

    app.get("/api/slow", (_req, res) => {
      res.status(200);
      res.flushHeaders();
      // Leave response open until client aborts
    });

    const srv = await startTestServer(app);
    servers.push(srv);

    const postRes = await fetch(`${srv.baseUrl}/api/echo?patient=SecretName&phone=0100123`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer secret-token-value",
      },
      body: JSON.stringify({ patientName: "SecretBodyPatient" }),
    });
    expect(postRes.status).toBe(200);

    const abortController = new AbortController();
    const slowPromise = fetch(`${srv.baseUrl}/api/slow?mrn=99999`, {
      signal: abortController.signal,
    }).catch(() => undefined);

    await new Promise((resolve) => setTimeout(resolve, 40));
    abortController.abort();
    await slowPromise;
    await new Promise((resolve) => setTimeout(resolve, 40));

    expect(logs).toHaveLength(2);
    const [completedLog, abortedLog] = logs;

    expect(completedLog).toMatch(
      /^\[\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}\] POST \/api\/echo 200 \d+\.\dms$/,
    );
    expect(completedLog).not.toContain("SecretName");
    expect(completedLog).not.toContain("0100123");
    expect(completedLog).not.toContain("SecretBodyPatient");
    expect(completedLog).not.toContain("secret-token-value");

    expect(abortedLog).toMatch(
      /^\[\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}\] GET \/api\/slow ABORTED \d+\.\dms$/,
    );
    expect(abortedLog).not.toContain("99999");
  });

  it("returns 401 for unauthenticated unknown /api paths and structured 404 JSON for non-/api paths without echoing query strings", async () => {
    const db = createTempDb();
    const app = createApp(db, { enableRequestLogging: false });
    const srv = await startTestServer(app);
    servers.push(srv);

    const apiRes = await fetch(`${srv.baseUrl}/api/does-not-exist?patient=Hidden`);
    expect(apiRes.status).toBe(401);
    await expect(apiRes.json()).resolves.toEqual({
      error: {
        code: "UNAUTHENTICATED",
        message: "Authentication required",
      },
    });

    const nonApiRes = await fetch(`${srv.baseUrl}/does-not-exist?patient=Hidden`);
    expect(nonApiRes.status).toBe(404);
    await expect(nonApiRes.json()).resolves.toEqual({
      error: {
        code: "NOT_FOUND",
        message: "Route not found: GET /does-not-exist",
      },
    });
  });

  it("returns structured 400 INVALID_JSON and 413 PAYLOAD_TOO_LARGE on public JSON endpoints and 401 on protected POST", async () => {
    const db = createTempDb();
    const app = createApp(db, { enableRequestLogging: false });
    const srv = await startTestServer(app);
    servers.push(srv);

    const protectedPostRes = await fetch(`${srv.baseUrl}/api/health`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:5173",
      },
      body: "{bad json",
    });
    expect(protectedPostRes.status).toBe(401);

    const badJsonRes = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:5173",
      },
      body: "{bad json",
    });

    expect(badJsonRes.status).toBe(400);
    await expect(badJsonRes.json()).resolves.toEqual({
      error: {
        code: "INVALID_JSON",
        message: "Invalid JSON payload",
      },
    });

    const oversizedBody = JSON.stringify({ data: "x".repeat(120 * 1024) });
    const largeRes = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:5173",
      },
      body: oversizedBody,
    });

    expect(largeRes.status).toBe(413);
    await expect(largeRes.json()).resolves.toEqual({
      error: {
        code: "PAYLOAD_TOO_LARGE",
        message: "Request payload too large",
      },
    });
  });

  it("hides internal error messages and stacks in every environment and logs safely server-side", async () => {
    const errorLogs: string[] = [];
    const app = express();
    app.use(express.json({ limit: "100kb" }));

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

    app.post("/unexpected", (_req, _res, next) => {
      const err = Object.assign(new Error("Sensitive database stack detail"), {
        body: { patientName: "SecretAttached" },
      });
      next(err);
    });

    app.use(notFoundHandler);
    app.use(createErrorHandler({ logError: (line) => errorLogs.push(line) }));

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

    for (const nodeEnv of ["development", "test", "production"] as const) {
      process.env.NODE_ENV = nodeEnv;
      const res = await fetch(`${srv.baseUrl}/unexpected?patient=HiddenQuery`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ patientName: "HiddenBody" }),
      });

      expect(res.status).toBe(500);
      await expect(res.json()).resolves.toEqual({
        error: {
          code: "INTERNAL_ERROR",
          message: "Internal server error",
        },
      });
    }

    expect(errorLogs).toHaveLength(3);
    for (const logLine of errorLogs) {
      expect(logLine).toMatch(
        /^\[\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}\] ERROR POST \/unexpected - Error: Sensitive database stack detail/,
      );
      expect(logLine).not.toContain("HiddenQuery");
      expect(logLine).not.toContain("HiddenBody");
      expect(logLine).not.toContain("SecretAttached");
    }
  });

  it("delegates to Express next(err) when headers were already sent", () => {
    const logError = vi.fn();
    const handler = createErrorHandler({ logError });
    const next = vi.fn();
    const status = vi.fn();
    const err = new Error("late failure");

    const req = { method: "GET", originalUrl: "/stream" } as express.Request;
    const res = { headersSent: true, status } as unknown as express.Response;

    handler(err, req, res, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledWith(err);
    expect(status).not.toHaveBeenCalled();
    expect(logError).not.toHaveBeenCalled();
  });

  it("serves built client assets and SPA index.html fallback in production without /api fallthrough", async () => {
    const db = createTempDb();
    runMigrations(db, resolveDefaultMigrationsDir());

    const fixedNow = new Date("2026-12-01T10:00:00Z");
    const nowIso = formatCairoIsoTimestamp(fixedNow);
    const userInfo = db
      .prepare(
        `INSERT INTO users (
           username,
           full_name,
           password_hash,
           role,
           branch_id,
           active,
           must_change_password,
           created_at,
           updated_at
         ) VALUES ('manager1', 'Manager One', '$scrypt$n=131072,r=8,p=1$AAAA$BBBB', 'manager', NULL, 1, 0, ?, ?)`,
      )
      .run(nowIso, nowIso);
    const session = createSession(
      db,
      Number(userInfo.lastInsertRowid),
      {
        idleTimeoutMs: 30 * 60 * 1000,
        absoluteTimeoutMs: 12 * 60 * 60 * 1000,
      },
      () => fixedNow,
    );

    const clientDistDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "avicenna-client-dist-"),
    );
    tempDirs.push(clientDistDir);
    fs.mkdirSync(path.join(clientDistDir, "assets"), { recursive: true });
    fs.writeFileSync(
      path.join(clientDistDir, "index.html"),
      "<!doctype html><html><body>Avicenna SPA</body></html>",
      "utf8",
    );
    fs.writeFileSync(
      path.join(clientDistDir, "assets", "app.js"),
      "console.log('avicenna');",
      "utf8",
    );

    const app = createApp(db, {
      nodeEnv: "production",
      allowedOrigins: ["https://pos.avicenna.local"],
      clientDistDir,
      enableRequestLogging: false,
      sessionPruneIntervalMs: 0,
      now: () => fixedNow,
    });
    expect(findUnprotectedBranchRoutes(app)).toEqual([]);

    const srv = await startTestServer(app);
    servers.push(srv);

    try {
      for (const spaRoute of ["/", "/login", "/change-password"]) {
        const res = await fetch(`${srv.baseUrl}${spaRoute}`);
        expect(res.status).toBe(200);
        expect(res.headers.get("content-type")).toContain("text/html");
        expect(res.headers.get("cache-control")).toBe("no-store");
        await expect(res.text()).resolves.toContain("Avicenna SPA");
      }

      const assetRes = await fetch(`${srv.baseUrl}/assets/app.js`);
      expect(assetRes.status).toBe(200);
      await expect(assetRes.text()).resolves.toContain("console.log('avicenna')");

      const rootApiRes = await fetch(`${srv.baseUrl}/api`);
      expect(rootApiRes.status).toBe(401);
      await expect(rootApiRes.json()).resolves.toEqual({
        error: {
          code: "UNAUTHENTICATED",
          message: "Authentication required",
        },
      });

      const unauthApiRes = await fetch(`${srv.baseUrl}/api/does-not-exist`);
      expect(unauthApiRes.status).toBe(401);
      await expect(unauthApiRes.json()).resolves.toEqual({
        error: {
          code: "UNAUTHENTICATED",
          message: "Authentication required",
        },
      });

      const cookieName = getSessionCookieName(true);
      const authApiRes = await fetch(`${srv.baseUrl}/api/does-not-exist`, {
        headers: {
          cookie: `${cookieName}=${encodeURIComponent(session.token)}`,
        },
      });
      expect(authApiRes.status).toBe(404);
      await expect(authApiRes.json()).resolves.toEqual({
        error: {
          code: "NOT_FOUND",
          message: "Route not found: GET /api/does-not-exist",
        },
      });

      const postSpaRes = await fetch(`${srv.baseUrl}/change-password`, {
        method: "POST",
      });
      expect(postSpaRes.status).toBe(404);
      await expect(postSpaRes.json()).resolves.toEqual({
        error: {
          code: "NOT_FOUND",
          message: "Route not found: POST /change-password",
        },
      });
    } finally {
      disposeApp(app);
    }
  });

  it("throws when clientDistDir is missing index.html", () => {
    const db = createTempDb();
    const emptyDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "avicenna-empty-dist-"),
    );
    tempDirs.push(emptyDir);

    expect(() =>
      createApp(db, {
        nodeEnv: "production",
        allowedOrigins: ["https://pos.avicenna.local"],
        clientDistDir: emptyDir,
        enableRequestLogging: false,
        sessionPruneIntervalMs: 0,
      }),
    ).toThrow(/index\.html/i);
  });
});

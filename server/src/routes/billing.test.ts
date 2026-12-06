import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type Database from "better-sqlite3";
import type { Express } from "express";
import { afterEach, describe, expect, it } from "vitest";
import { createApp, disposeApp } from "../app.js";
import type { PasswordService } from "../auth/password.js";
import { DEFAULT_MAX_TRANSACTION_AMOUNT_EGP } from "../config/env.js";
import { openDatabase } from "../db/connection.js";
import { resolveDefaultMigrationsDir, runMigrations } from "../db/migrator.js";
import { findUnprotectedBranchRoutes } from "../middleware/routeAudit.js";
import { formatCairoIsoTimestamp } from "../utils/time.js";

const ALLOWED_ORIGIN = "http://localhost:5173";

interface RunningServer {
  baseUrl: string;
  close: () => Promise<void>;
}

function createFastPasswordService(): PasswordService {
  return {
    hashPassword: async (password: string) => `fast:${password}`,
    verifyPassword: async (password: string, storedHash: string) =>
      storedHash === `fast:${password}`,
    needsRehash: () => false,
  };
}

async function startTestServer(app: Express): Promise<RunningServer> {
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

function extractCookiePair(setCookieHeaders: string[]): string {
  const first = setCookieHeaders[0];
  if (!first) {
    throw new Error("Expected Set-Cookie header");
  }
  return first.split(";")[0] ?? "";
}

async function loginAs(
  baseUrl: string,
  username: string,
  password: string,
): Promise<string> {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: ALLOWED_ORIGIN,
    },
    body: JSON.stringify({ username, password }),
  });

  if (res.status !== 200) {
    throw new Error(`Login failed for ${username}: status ${res.status}`);
  }
  return extractCookiePair(res.headers.getSetCookie());
}

describe("GET /api/billing/limits", () => {
  const tempDirs: string[] = [];
  const openDbs: Database.Database[] = [];
  const runningServers: RunningServer[] = [];
  const appsToDispose: Express[] = [];

  afterEach(async () => {
    await Promise.allSettled(
      runningServers.splice(0).map((server) => server.close()),
    );
    for (const app of appsToDispose.splice(0)) {
      try {
        disposeApp(app);
      } catch {
        // Best-effort cleanup
      }
    }
    for (const db of openDbs.splice(0)) {
      if (db.open) {
        try {
          db.close();
        } catch {
          // Best-effort cleanup
        }
      }
    }
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 50,
      });
    }
  });

  async function setupFixture(maxTransactionAmountEgp?: number) {
    const dir = fs.mkdtempSync(
      path.join(os.tmpdir(), "avicenna-billing-limits-"),
    );
    tempDirs.push(dir);
    const dbPath = path.join(dir, "billing.sqlite");
    const db = openDatabase(dbPath);
    openDbs.push(db);
    runMigrations(db, resolveDefaultMigrationsDir());

    const nowDate = new Date("2026-12-06T10:00:00Z");
    const ts = formatCairoIsoTimestamp(nowDate);
    const b1 = Number(
      db
        .prepare(
          "INSERT INTO branches (code, name, created_at, updated_at) VALUES ('BR1', 'Main', ?, ?)",
        )
        .run(ts, ts).lastInsertRowid,
    );

    db.prepare(
      `INSERT INTO users (username, password_hash, full_name, role, branch_id, must_change_password, active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    ).run(
      "mgr_bill",
      "fast:MgrPass!123",
      "Manager Bill",
      "manager",
      null,
      0,
      ts,
      ts,
    );

    const recId = Number(
      db
        .prepare(
          `INSERT INTO users (username, password_hash, full_name, role, branch_id, must_change_password, active, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        )
        .run(
          "rec_bill",
          "fast:RecPass!123",
          "Rec Bill",
          "receptionist",
          b1,
          0,
          ts,
          ts,
        ).lastInsertRowid,
    );
    void recId;

    const mustChangeId = Number(
      db
        .prepare(
          `INSERT INTO users (username, password_hash, full_name, role, branch_id, must_change_password, active, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        )
        .run(
          "rec_must_change_bill",
          "fast:RecPass!123",
          "Rec Must Change",
          "receptionist",
          b1,
          1,
          ts,
          ts,
        ).lastInsertRowid,
    );
    void mustChangeId;

    const app = createApp(db, {
      nodeEnv: "test",
      allowedOrigins: [ALLOWED_ORIGIN],
      passwordService: createFastPasswordService(),
      now: () => nowDate,
      sessionPruneIntervalMs: 0,
      maxTransactionAmountEgp,
    });
    appsToDispose.push(app);
    const server = await startTestServer(app);
    runningServers.push(server);

    return { app, baseUrl: server.baseUrl };
  }

  it("rejects unauthenticated requests with 401 UNAUTHENTICATED", async () => {
    const { baseUrl } = await setupFixture(250_000);
    const res = await fetch(`${baseUrl}/api/billing/limits`, {
      method: "GET",
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({
      error: {
        code: "UNAUTHENTICATED",
        message: "Authentication required",
      },
    });
  });

  it("enforces the must_change_password gate with 403 PASSWORD_CHANGE_REQUIRED", async () => {
    const { baseUrl } = await setupFixture(250_000);
    const mustChangeCookie = await loginAs(
      baseUrl,
      "rec_must_change_bill",
      "RecPass!123",
    );
    const res = await fetch(`${baseUrl}/api/billing/limits`, {
      method: "GET",
      headers: { cookie: mustChangeCookie },
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: {
        code: "PASSWORD_CHANGE_REQUIRED",
        message: "Password change required",
      },
    });
  });

  it("returns exact { limits: { maxTransactionAmountEgp } } shape and Cache-Control: no-store for receptionists", async () => {
    const { baseUrl } = await setupFixture(250_000);
    const recCookie = await loginAs(baseUrl, "rec_bill", "RecPass!123");

    const res = await fetch(`${baseUrl}/api/billing/limits`, {
      method: "GET",
      headers: { cookie: recCookie },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as {
      limits: { maxTransactionAmountEgp: number };
    };
    expect(Object.keys(body)).toEqual(["limits"]);
    expect(Object.keys(body.limits)).toEqual(["maxTransactionAmountEgp"]);
    expect(body).toEqual({
      limits: {
        maxTransactionAmountEgp: 250_000,
      },
    });
  });

  it("returns exact { limits: { maxTransactionAmountEgp } } shape and Cache-Control: no-store for managers", async () => {
    const { baseUrl } = await setupFixture(250_000);
    const mgrCookie = await loginAs(baseUrl, "mgr_bill", "MgrPass!123");

    const res = await fetch(`${baseUrl}/api/billing/limits`, {
      method: "GET",
      headers: { cookie: mgrCookie },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as {
      limits: { maxTransactionAmountEgp: number };
    };
    expect(Object.keys(body)).toEqual(["limits"]);
    expect(Object.keys(body.limits)).toEqual(["maxTransactionAmountEgp"]);
    expect(body).toEqual({
      limits: {
        maxTransactionAmountEgp: 250_000,
      },
    });
  });

  it("uses DEFAULT_MAX_TRANSACTION_AMOUNT_EGP when not overridden", async () => {
    const { baseUrl } = await setupFixture();
    const recCookie = await loginAs(baseUrl, "rec_bill", "RecPass!123");

    const res = await fetch(`${baseUrl}/api/billing/limits`, {
      method: "GET",
      headers: { cookie: recCookie },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      limits: {
        maxTransactionAmountEgp: DEFAULT_MAX_TRANSACTION_AMOUNT_EGP,
      },
    });
  });

  it("rejects unexpected query parameters such as branchId with 400 VALIDATION_ERROR", async () => {
    const { baseUrl } = await setupFixture(250_000);
    const recCookie = await loginAs(baseUrl, "rec_bill", "RecPass!123");

    const res = await fetch(`${baseUrl}/api/billing/limits?branchId=1`, {
      method: "GET",
      headers: { cookie: recCookie },
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as {
      error: { code: string };
    };
    expect(body.error.code).toBe("VALIDATION_ERROR");
  });

  it("registers GET /api/billing/limits in NON_BRANCH_API_ROUTES so route-audit passes", async () => {
    const { app } = await setupFixture(250_000);
    expect(findUnprotectedBranchRoutes(app)).toEqual([]);
  });
});

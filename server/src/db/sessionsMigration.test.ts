import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import {
  authenticateSession,
  createSession,
  hashSessionToken,
  pruneExpiredSessions,
  revokeOtherUserSessions,
  revokeSession,
  type SessionTimeoutConfig,
} from "../auth/sessions.js";
import { openDatabase } from "./connection.js";
import { resolveDefaultMigrationsDir, runMigrations } from "./migrator.js";

const DEFAULT_CONFIG: SessionTimeoutConfig = {
  idleTimeoutMs: 30 * 60 * 1000,
  absoluteTimeoutMs: 12 * 60 * 60 * 1000,
  activityUpdateThrottleMs: 60 * 1000,
};

describe("004_sessions migration, triggers, session lifecycle, and pruning", () => {
  const tempDirs: string[] = [];
  const openDbs: Database.Database[] = [];

  afterEach(() => {
    for (const db of openDbs.splice(0)) {
      if (db.open) {
        db.close();
      }
    }
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function setupMigratedDb(): { db: Database.Database; userId: number } {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "avicenna-sessions-"));
    tempDirs.push(dir);
    const db = openDatabase(path.join(dir, "sessions.sqlite"));
    openDbs.push(db);
    runMigrations(db, resolveDefaultMigrationsDir());

    const ts = "2026-11-29T10:00:00+02:00";
    const info = db
      .prepare(
        `INSERT INTO users (username, full_name, password_hash, role, branch_id, active, must_change_password, created_at, updated_at)
         VALUES ('mgr_test', 'Test Manager', 'hash-placeholder', 'manager', NULL, 1, 0, ?, ?)`,
      )
      .run(ts, ts);

    return { db, userId: Number(info.lastInsertRowid) };
  }

  it("enforces STRICT checks, token_hash format, Cairo timestamps, and immutability/no-reactivation triggers", () => {
    const { db, userId } = setupMigratedDb();
    const validHash = "a".repeat(64);
    const created = "2026-11-29T10:00:00+02:00";
    const idleExp = "2026-11-29T10:30:00+02:00";
    const absExp = "2026-11-29T22:00:00+02:00";

    // Invalid token_hash formats
    expect(() =>
      db
        .prepare(
          `INSERT INTO sessions (user_id, token_hash, created_at, last_activity_at, idle_expires_at, absolute_expires_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(userId, "A".repeat(64), created, created, idleExp, absExp),
    ).toThrow();
    expect(() =>
      db
        .prepare(
          `INSERT INTO sessions (user_id, token_hash, created_at, last_activity_at, idle_expires_at, absolute_expires_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(userId, "short", created, created, idleExp, absExp),
    ).toThrow();

    // Invalid timestamp (missing Cairo offset)
    expect(() =>
      db
        .prepare(
          `INSERT INTO sessions (user_id, token_hash, created_at, last_activity_at, idle_expires_at, absolute_expires_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(userId, validHash, "2026-11-29T10:00:00Z", created, idleExp, absExp),
    ).toThrow();

    // idle_expires_at cannot exceed absolute_expires_at
    expect(() =>
      db
        .prepare(
          `INSERT INTO sessions (user_id, token_hash, created_at, last_activity_at, idle_expires_at, absolute_expires_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(userId, validHash, created, created, "2026-11-29T23:00:00+02:00", absExp),
    ).toThrow();

    // Valid insert
    const sessionId = Number(
      db
        .prepare(
          `INSERT INTO sessions (user_id, token_hash, created_at, last_activity_at, idle_expires_at, absolute_expires_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(userId, validHash, created, created, idleExp, absExp).lastInsertRowid,
    );

    // ON DELETE RESTRICT blocks deleting user with sessions
    expect(() =>
      db.prepare("DELETE FROM users WHERE id = ?").run(userId),
    ).toThrow();

    // Immutable fields rejected
    expect(() =>
      db
        .prepare("UPDATE sessions SET token_hash = ? WHERE id = ?")
        .run("b".repeat(64), sessionId),
    ).toThrow(/immutable/i);

    expect(() =>
      db
        .prepare("UPDATE sessions SET absolute_expires_at = ? WHERE id = ?")
        .run("2026-11-29T23:00:00+02:00", sessionId),
    ).toThrow(/immutable/i);

    // Moving idle_expires_at backwards rejected
    expect(() =>
      db
        .prepare("UPDATE sessions SET idle_expires_at = ? WHERE id = ?")
        .run("2026-11-29T10:15:00+02:00", sessionId),
    ).toThrow(/cannot move backwards/i);

    // Invalid revoked_reason rejected
    expect(() =>
      db
        .prepare(
          "UPDATE sessions SET revoked_at = ?, revoked_reason = ? WHERE id = ?",
        )
        .run("2026-11-29T10:05:00+02:00", "unknown_reason", sessionId),
    ).toThrow();

    // Revoking succeeds, and subsequent reactivation or updates fail
    db.prepare(
      "UPDATE sessions SET revoked_at = ?, revoked_reason = 'logout' WHERE id = ?",
    ).run("2026-11-29T10:05:00+02:00", sessionId);

    expect(() =>
      db
        .prepare(
          "UPDATE sessions SET revoked_at = NULL, revoked_reason = NULL WHERE id = ?",
        )
        .run(sessionId),
    ).toThrow(/cannot be reactivated/i);
  });

  it("stores only SHA-256 token hash, validates expiry by exact instant, slides idle only when enabled, and throttles activity writes", () => {
    const { db, userId } = setupMigratedDb();
    let currentMs = Date.parse("2026-10-29T20:30:00Z"); // 23:30+03:00 (DST fall-back night in Cairo!)
    const now = () => new Date(currentMs);

    const created = createSession(db, userId, DEFAULT_CONFIG, now);
    expect(created.token.length).toBeGreaterThanOrEqual(40);

    const row = db
      .prepare("SELECT token_hash, last_activity_at, idle_expires_at, absolute_expires_at FROM sessions WHERE id = ?")
      .get(created.sessionId) as {
      token_hash: string;
      last_activity_at: string;
      idle_expires_at: string;
      absolute_expires_at: string;
    };

    expect(row.token_hash).toBe(hashSessionToken(created.token));
    expect(row.token_hash).not.toBe(created.token);

    // Tampered token rejected
    expect(
      authenticateSession(db, `${created.token}x`, DEFAULT_CONFIG, {
        slideIdle: true,
        now,
      }),
    ).toEqual({ ok: false, reason: "not_found" });

    // Non-sliding check after 10 minutes does not update timestamps
    currentMs += 10 * 60 * 1000;
    const noSlideRes = authenticateSession(db, created.token, DEFAULT_CONFIG, {
      slideIdle: false,
      now,
    });
    expect(noSlideRes.ok).toBe(true);
    const afterNoSlide = db
      .prepare("SELECT last_activity_at, idle_expires_at FROM sessions WHERE id = ?")
      .get(created.sessionId) as {
      last_activity_at: string;
      idle_expires_at: string;
    };
    expect(afterNoSlide.last_activity_at).toBe(row.last_activity_at);
    expect(afterNoSlide.idle_expires_at).toBe(row.idle_expires_at);

    // Sliding check within throttle (< 60s from original? No, 10m >= 60s so this one updates)
    const firstSlideRes = authenticateSession(db, created.token, DEFAULT_CONFIG, {
      slideIdle: true,
      now,
    });
    expect(firstSlideRes.ok).toBe(true);
    const afterFirstSlide = db
      .prepare("SELECT last_activity_at, idle_expires_at FROM sessions WHERE id = ?")
      .get(created.sessionId) as {
      last_activity_at: string;
      idle_expires_at: string;
    };
    expect(afterFirstSlide.last_activity_at).not.toBe(row.last_activity_at);
    expect(afterFirstSlide.idle_expires_at).not.toBe(row.idle_expires_at);

    // Sliding check 30s later (< 60s throttle) does NOT rewrite DB
    currentMs += 30 * 1000;
    authenticateSession(db, created.token, DEFAULT_CONFIG, {
      slideIdle: true,
      now,
    });
    const afterThrottled = db
      .prepare("SELECT last_activity_at, idle_expires_at FROM sessions WHERE id = ?")
      .get(created.sessionId) as {
      last_activity_at: string;
      idle_expires_at: string;
    };
    expect(afterThrottled).toEqual(afterFirstSlide);

    // Idle expiry boundary check
    currentMs += 30 * 60 * 1000; // past idle_expires_at
    expect(
      authenticateSession(db, created.token, DEFAULT_CONFIG, {
        slideIdle: true,
        now,
      }),
    ).toEqual({ ok: false, reason: "idle_expired" });

    // Absolute cap check even with continuous activity
    let absMs = Date.parse("2026-11-29T08:00:00Z");
    const absNow = () => new Date(absMs);
    const absSession = createSession(db, userId, DEFAULT_CONFIG, absNow);
    for (let step = 0; step < 25; step += 1) {
      absMs += 25 * 60 * 1000;
      const res = authenticateSession(db, absSession.token, DEFAULT_CONFIG, {
        slideIdle: true,
        now: absNow,
      });
      if (step < 28 && absMs < Date.parse("2026-11-29T20:00:00Z")) {
        expect(res.ok).toBe(true);
      }
    }
    // Jump past 12h absolute limit
    absMs = Date.parse("2026-11-29T20:00:00Z");
    expect(
      authenticateSession(db, absSession.token, DEFAULT_CONFIG, {
        slideIdle: true,
        now: absNow,
      }),
    ).toEqual({ ok: false, reason: "absolute_expired" });
  });

  it("prunes only sessions expired or revoked > 30 days ago in bounded batches", () => {
    const { db, userId } = setupMigratedDb();
    const baseMs = Date.parse("2026-01-01T10:00:00Z");

    // 3 old expired sessions (40 days ago)
    const oldCreated = new Date(baseMs);
    for (let i = 0; i < 3; i += 1) {
      createSession(db, userId, DEFAULT_CONFIG, () => oldCreated);
    }

    // 1 old revoked session (revoked 35 days ago)
    const oldRevoked = createSession(db, userId, DEFAULT_CONFIG, () => oldCreated);
    revokeSession(
      db,
      oldRevoked.sessionId,
      "logout",
      () => new Date(baseMs + 5 * 86_400 * 1000),
    );

    // 1 recently expired session (10 days ago) — must NOT be pruned
    const recentExpiredCreated = new Date(baseMs + 30 * 86_400 * 1000);
    createSession(db, userId, DEFAULT_CONFIG, () => recentExpiredCreated);

    // 1 active session — must NOT be pruned
    const nowMs = baseMs + 41 * 86_400 * 1000;
    const active = createSession(db, userId, DEFAULT_CONFIG, () => new Date(nowMs));

    // Bounded batch size = 2
    const firstPrune = pruneExpiredSessions(db, {
      retentionDays: 30,
      batchSize: 2,
      now: () => new Date(nowMs),
    });
    expect(firstPrune).toBe(2);

    const secondPrune = pruneExpiredSessions(db, {
      retentionDays: 30,
      batchSize: 100,
      now: () => new Date(nowMs),
    });
    expect(secondPrune).toBe(2);

    const remaining = db
      .prepare("SELECT id FROM sessions ORDER BY id ASC")
      .all() as Array<{ id: number }>;
    expect(remaining).toHaveLength(2);
    expect(remaining.some((row) => row.id === active.sessionId)).toBe(true);

    // revokeOtherUserSessions helper revokes all other unrevoked sessions (recentExpired + extra)
    const extra = createSession(db, userId, DEFAULT_CONFIG, () => new Date(nowMs));
    const revokedCount = revokeOtherUserSessions(
      db,
      userId,
      active.sessionId,
      "password_changed",
      () => new Date(nowMs),
    );
    expect(revokedCount).toBe(2);
    expect(
      authenticateSession(db, extra.token, DEFAULT_CONFIG, {
        slideIdle: false,
        now: () => new Date(nowMs),
      }),
    ).toEqual({ ok: false, reason: "revoked" });
  });
});

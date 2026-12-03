import crypto from "node:crypto";
import type Database from "better-sqlite3";
import {
  formatCairoIsoTimestamp,
  parseIsoTimestampInstantMs,
} from "../utils/time.js";

export const DEFAULT_IDLE_TIMEOUT_MS = 30 * 60 * 1000;
export const DEFAULT_ABSOLUTE_TIMEOUT_MS = 12 * 60 * 60 * 1000;
export const DEFAULT_ACTIVITY_UPDATE_THROTTLE_MS = 60 * 1000;
export const DEFAULT_SESSION_RETENTION_DAYS = 30;
export const DEFAULT_PRUNE_BATCH_SIZE = 100;

export type SessionRevokeReason =
  | "logout"
  | "password_changed"
  | "password_change_rotated"
  | "user_deactivated"
  | "password_reset"
  | "role_changed"
  | "access_changed";

export type UserRole = "receptionist" | "manager";

export interface SessionTimeoutConfig {
  idleTimeoutMs: number;
  absoluteTimeoutMs: number;
  activityUpdateThrottleMs?: number;
}

export interface AuthBranchDto {
  id: number;
  code: string;
  name: string;
}

export interface AuthenticatedUser {
  id: number;
  username: string;
  fullName: string;
  role: UserRole;
  defaultBranchId: number | null;
  mustChangePassword: boolean;
}

export interface AuthenticatedUserResponse extends AuthenticatedUser {
  branches: AuthBranchDto[];
}

export interface AuthenticatedSession {
  id: number;
  userId: number;
  createdAt: string;
  lastActivityAt: string;
  idleExpiresAt: string;
  absoluteExpiresAt: string;
}

export interface CreatedSession {
  sessionId: number;
  token: string;
  createdAt: string;
  idleExpiresAt: string;
  absoluteExpiresAt: string;
  maxAgeMs: number;
}

export type AuthenticateSessionResult =
  | {
      ok: true;
      session: AuthenticatedSession;
      user: AuthenticatedUser;
    }
  | {
      ok: false;
      reason:
        | "invalid_token"
        | "not_found"
        | "revoked"
        | "idle_expired"
        | "absolute_expired"
        | "inactive_user";
    };

interface JoinedSessionRow {
  session_id: number;
  user_id: number;
  created_at: string;
  last_activity_at: string;
  idle_expires_at: string;
  absolute_expires_at: string;
  revoked_at: string | null;
  username: string;
  full_name: string;
  role: UserRole;
  branch_id: number | null;
  user_active: number;
  must_change_password: number;
}

export function alignToWholeSecondMs(date: Date): number {
  return Math.floor(date.getTime() / 1000) * 1000;
}

export function generateSessionToken(): string {
  return crypto.randomBytes(32).toString("base64url");
}

export function hashSessionToken(token: string): string {
  return crypto.createHash("sha256").update(token, "utf8").digest("hex");
}

export function createSession(
  db: Database.Database,
  userId: number,
  config: SessionTimeoutConfig,
  now: () => Date = () => new Date(),
): CreatedSession {
  const nowMs = alignToWholeSecondMs(now());
  const createdAt = formatCairoIsoTimestamp(new Date(nowMs));
  const absoluteExpiresMs = nowMs + config.absoluteTimeoutMs;
  const idleExpiresMs = Math.min(nowMs + config.idleTimeoutMs, absoluteExpiresMs);
  const idleExpiresAt = formatCairoIsoTimestamp(new Date(idleExpiresMs));
  const absoluteExpiresAt = formatCairoIsoTimestamp(new Date(absoluteExpiresMs));

  const token = generateSessionToken();
  const tokenHash = hashSessionToken(token);

  const info = db
    .prepare(
      `INSERT INTO sessions (
         user_id,
         token_hash,
         created_at,
         last_activity_at,
         idle_expires_at,
         absolute_expires_at,
         revoked_at,
         revoked_reason
       ) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)`,
    )
    .run(
      userId,
      tokenHash,
      createdAt,
      createdAt,
      idleExpiresAt,
      absoluteExpiresAt,
    );

  return {
    sessionId: Number(info.lastInsertRowid),
    token,
    createdAt,
    idleExpiresAt,
    absoluteExpiresAt,
    maxAgeMs: config.absoluteTimeoutMs,
  };
}

export function slideSessionIdleExpiry(
  db: Database.Database,
  session: AuthenticatedSession,
  config: SessionTimeoutConfig,
  now: () => Date = () => new Date(),
): AuthenticatedSession {
  const nowDate = now();
  const nowMs = nowDate.getTime();
  const throttleMs =
    config.activityUpdateThrottleMs ?? DEFAULT_ACTIVITY_UPDATE_THROTTLE_MS;
  const lastActivityMs = parseIsoTimestampInstantMs(session.lastActivityAt);

  if (nowMs - lastActivityMs < throttleMs) {
    return session;
  }

  const idleExpiresMs = parseIsoTimestampInstantMs(session.idleExpiresAt);
  const absoluteExpiresMs = parseIsoTimestampInstantMs(session.absoluteExpiresAt);
  const alignedNowMs = alignToWholeSecondMs(nowDate);
  const nextLastActivityMs = Math.max(lastActivityMs, alignedNowMs);
  const nextIdleExpiresMs = Math.max(
    idleExpiresMs,
    Math.min(nextLastActivityMs + config.idleTimeoutMs, absoluteExpiresMs),
  );
  const nextLastActivityAt = formatCairoIsoTimestamp(new Date(nextLastActivityMs));
  const nextIdleExpiresAt = formatCairoIsoTimestamp(new Date(nextIdleExpiresMs));

  db.prepare(
    `UPDATE sessions
     SET last_activity_at = ?, idle_expires_at = ?
     WHERE id = ? AND revoked_at IS NULL`,
  ).run(nextLastActivityAt, nextIdleExpiresAt, session.id);

  return {
    ...session,
    lastActivityAt: nextLastActivityAt,
    idleExpiresAt: nextIdleExpiresAt,
  };
}

export function authenticateSession(
  db: Database.Database,
  rawToken: string,
  config: SessionTimeoutConfig,
  options: { slideIdle: boolean; now?: () => Date },
): AuthenticateSessionResult {
  if (rawToken.length < 16 || rawToken.length > 256) {
    return { ok: false, reason: "invalid_token" };
  }

  const tokenHash = hashSessionToken(rawToken);
  const row = db
    .prepare(
      `SELECT
         s.id AS session_id,
         s.user_id,
         s.created_at,
         s.last_activity_at,
         s.idle_expires_at,
         s.absolute_expires_at,
         s.revoked_at,
         u.username,
         u.full_name,
         u.role,
         u.branch_id,
         u.active AS user_active,
         u.must_change_password
       FROM sessions s
       INNER JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`,
    )
    .get(tokenHash) as JoinedSessionRow | undefined;

  if (!row) {
    return { ok: false, reason: "not_found" };
  }

  if (row.revoked_at !== null) {
    return { ok: false, reason: "revoked" };
  }

  const nowDate = (options.now ?? (() => new Date()))();
  const nowMs = nowDate.getTime();
  const idleExpiresMs = parseIsoTimestampInstantMs(row.idle_expires_at);
  const absoluteExpiresMs = parseIsoTimestampInstantMs(row.absolute_expires_at);

  if (nowMs >= absoluteExpiresMs) {
    return { ok: false, reason: "absolute_expired" };
  }

  if (nowMs >= idleExpiresMs) {
    return { ok: false, reason: "idle_expired" };
  }

  if (row.user_active !== 1) {
    const revokedAt = formatCairoIsoTimestamp(nowDate);
    db.prepare(
      `UPDATE sessions
       SET revoked_at = ?, revoked_reason = 'user_deactivated'
       WHERE id = ? AND revoked_at IS NULL`,
    ).run(revokedAt, row.session_id);
    return { ok: false, reason: "inactive_user" };
  }

  let session: AuthenticatedSession = {
    id: row.session_id,
    userId: row.user_id,
    createdAt: row.created_at,
    lastActivityAt: row.last_activity_at,
    idleExpiresAt: row.idle_expires_at,
    absoluteExpiresAt: row.absolute_expires_at,
  };

  if (options.slideIdle) {
    session = slideSessionIdleExpiry(db, session, config, () => nowDate);
  }

  return {
    ok: true,
    session,
    user: {
      id: row.user_id,
      username: row.username,
      fullName: row.full_name,
      role: row.role,
      defaultBranchId: row.branch_id,
      mustChangePassword: row.must_change_password === 1,
    },
  };
}

export function getAccessibleBranches(
  db: Database.Database,
  user: Pick<AuthenticatedUser, "id" | "role">,
): AuthBranchDto[] {
  if (user.role === "manager") {
    return db
      .prepare("SELECT id, code, name FROM branches ORDER BY id ASC")
      .all() as AuthBranchDto[];
  }

  return db
    .prepare(
      `SELECT b.id, b.code, b.name
       FROM branches b
       INNER JOIN user_branches ub ON ub.branch_id = b.id
       WHERE ub.user_id = ?
       ORDER BY b.id ASC`,
    )
    .all(user.id) as AuthBranchDto[];
}

export function buildAuthenticatedUserResponse(
  db: Database.Database,
  user: AuthenticatedUser,
  preloadedBranches?: readonly AuthBranchDto[],
): AuthenticatedUserResponse {
  return {
    id: user.id,
    username: user.username,
    fullName: user.fullName,
    role: user.role,
    defaultBranchId: user.defaultBranchId,
    mustChangePassword: user.mustChangePassword,
    branches: preloadedBranches
      ? [...preloadedBranches]
      : getAccessibleBranches(db, user),
  };
}

export function revokeSession(
  db: Database.Database,
  sessionId: number,
  reason: SessionRevokeReason,
  now: () => Date = () => new Date(),
): boolean {
  const revokedAt = formatCairoIsoTimestamp(now());
  const info = db
    .prepare(
      `UPDATE sessions
       SET revoked_at = ?, revoked_reason = ?
       WHERE id = ? AND revoked_at IS NULL`,
    )
    .run(revokedAt, reason, sessionId);
  return info.changes > 0;
}

export function revokeOtherUserSessions(
  db: Database.Database,
  userId: number,
  excludeSessionId: number,
  reason: SessionRevokeReason,
  now: () => Date = () => new Date(),
): number {
  const revokedAt = formatCairoIsoTimestamp(now());
  const info = db
    .prepare(
      `UPDATE sessions
       SET revoked_at = ?, revoked_reason = ?
       WHERE user_id = ? AND id != ? AND revoked_at IS NULL`,
    )
    .run(revokedAt, reason, userId, excludeSessionId);
  return info.changes;
}

export function revokeAllUserSessions(
  db: Database.Database,
  userId: number,
  reason: SessionRevokeReason,
  now: () => Date = () => new Date(),
): number {
  const revokedAt = formatCairoIsoTimestamp(now());
  const info = db
    .prepare(
      `UPDATE sessions
       SET revoked_at = ?, revoked_reason = ?
       WHERE user_id = ? AND revoked_at IS NULL`,
    )
    .run(revokedAt, reason, userId);
  return info.changes;
}

export function pruneExpiredSessions(
  db: Database.Database,
  options: {
    retentionDays?: number;
    batchSize?: number;
    now?: () => Date;
  } = {},
): number {
  const retentionDays = options.retentionDays ?? DEFAULT_SESSION_RETENTION_DAYS;
  const batchSize = options.batchSize ?? DEFAULT_PRUNE_BATCH_SIZE;
  if (!Number.isInteger(retentionDays) || retentionDays < 1) {
    throw new Error("retentionDays must be an integer >= 1");
  }
  if (!Number.isInteger(batchSize) || batchSize < 1) {
    throw new Error("batchSize must be an integer >= 1");
  }

  const nowMs = alignToWholeSecondMs((options.now ?? (() => new Date()))());
  const cutoffEpochSec = Math.floor(nowMs / 1000) - retentionDays * 86_400;

  const info = db
    .prepare(
      `DELETE FROM sessions
       WHERE id IN (
         SELECT id
         FROM sessions
         WHERE (revoked_at IS NOT NULL AND unixepoch(revoked_at) <= ?)
            OR unixepoch(absolute_expires_at) <= ?
            OR unixepoch(idle_expires_at) <= ?
         ORDER BY id ASC
         LIMIT ?
       )`,
    )
    .run(cutoffEpochSec, cutoffEpochSec, cutoffEpochSec, batchSize);

  return info.changes;
}

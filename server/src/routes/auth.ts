import type Database from "better-sqlite3";
import { Router } from "express";
import { clearSessionCookie, readSessionCookie, setSessionCookie } from "../auth/cookies.js";
import type { PasswordService } from "../auth/password.js";
import { validatePasswordPolicy } from "../auth/passwordPolicy.js";
import type { AuthRateLimiter } from "../auth/rateLimiter.js";
import {
  alignToWholeSecondMs,
  authenticateSession,
  buildAuthenticatedUserResponse,
  createSession,
  pruneExpiredSessions,
  revokeOtherUserSessions,
  revokeSession,
  type AuthenticatedUser,
  type SessionTimeoutConfig,
  type UserRole,
} from "../auth/sessions.js";
import { tryWriteAuditLog, writeAuditLog } from "../db/audit.js";
import { createRequireAuth } from "../middleware/auth.js";
import { AppError } from "../middleware/errorHandler.js";
import {
  changePasswordRequestSchema,
  loginRequestSchema,
} from "../schemas/auth.js";
import {
  formatCairoIsoTimestamp,
  parseIsoTimestampInstantMs,
} from "../utils/time.js";

// Valid PHC scrypt hash with standard parameters (n=131072, r=8, p=1) used
// solely for timing equalization when a username does not exist or is inactive.
const DUMMY_PASSWORD_HASH =
  "$scrypt$n=131072,r=8,p=1$WlpWlpWlpWlpWlpWlpWlpQ==$paWlpWlpWlpWlpWlpWlpWlpWlpWlpWlpWlpWlpWlpWlpWlpWlpWlpWlpWlpWlpWlpWlpWlpWlpWlpWlpWlpWQ==";

const GENERIC_LOGIN_ERROR_MESSAGE = "Invalid username or password";

interface UserAuthRow {
  id: number;
  username: string;
  full_name: string;
  password_hash: string;
  role: UserRole;
  branch_id: number | null;
  active: number;
  must_change_password: number;
  updated_at: string;
}

export interface AuthRouterDeps {
  db: Database.Database;
  isProduction: boolean;
  sessionConfig: SessionTimeoutConfig;
  rateLimiter: AuthRateLimiter;
  passwordService: PasswordService;
  now?: () => Date;
  auditWriter?: typeof writeAuditLog;
  onAuditError?: (err: unknown) => void;
  pruneRetentionDays?: number;
  pruneBatchSize?: number;
}

function toAuthenticatedUser(row: UserAuthRow): AuthenticatedUser {
  return {
    id: row.id,
    username: row.username,
    fullName: row.full_name,
    role: row.role,
    defaultBranchId: row.branch_id,
    mustChangePassword: row.must_change_password === 1,
  };
}

function computeMonotonicNowIso(
  previousIso: string,
  now: () => Date,
): string {
  const alignedNowMs = alignToWholeSecondMs(now());
  const previousMs = parseIsoTimestampInstantMs(previousIso);
  return formatCairoIsoTimestamp(new Date(Math.max(alignedNowMs, previousMs)));
}

export function createAuthRouter(deps: AuthRouterDeps): Router {
  const router = Router();
  const now = deps.now ?? (() => new Date());
  const auditWriter = deps.auditWriter ?? writeAuditLog;

  router.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  const requireAuthNoSlide = createRequireAuth(
    {
      db: deps.db,
      isProduction: deps.isProduction,
      sessionConfig: deps.sessionConfig,
      now,
    },
    { slideIdle: false },
  );

  const requireAuthSlide = createRequireAuth(
    {
      db: deps.db,
      isProduction: deps.isProduction,
      sessionConfig: deps.sessionConfig,
      now,
    },
    { slideIdle: true },
  );

  const getSelectUserByUsernameStmt = (): Database.Statement<[string]> =>
    deps.db.prepare(
      `SELECT
         id,
         username,
         full_name,
         password_hash,
         role,
         branch_id,
         active,
         must_change_password,
         updated_at
       FROM users
       WHERE username = ? COLLATE NOCASE`,
    );

  const getSelectUserByIdStmt = (): Database.Statement<[number]> =>
    deps.db.prepare(
      `SELECT
         id,
         username,
         full_name,
         password_hash,
         role,
         branch_id,
         active,
         must_change_password,
         updated_at
       FROM users
       WHERE id = ?`,
    );

  const getSelectSessionRevokedStmt = (): Database.Statement<[number]> =>
    deps.db.prepare("SELECT revoked_at FROM sessions WHERE id = ?");

  const runOpportunisticPrune = (): void => {
    try {
      pruneExpiredSessions(deps.db, {
        retentionDays: deps.pruneRetentionDays,
        batchSize: deps.pruneBatchSize,
        now,
      });
    } catch {
      // Never fail logout or password-change responses due to background pruning.
    }
  };

  router.post("/login", async (req, res, next) => {
    try {
      const parsed = loginRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        next(parsed.error);
        return;
      }

      const normalizedUsername = parsed.data.username.toLowerCase();
      const { password } = parsed.data;
      const clientIp = req.ip;

      const limitCheck = deps.rateLimiter.checkLogin(
        clientIp,
        normalizedUsername,
      );
      if (limitCheck.blocked) {
        if (limitCheck.shouldAuditBlock) {
          tryWriteAuditLog(
            deps.db,
            {
              userId: null,
              action: "auth.login_blocked",
              entity: "auth",
              entityId: null,
              details: { bucket: limitCheck.bucket },
            },
            {
              now,
              writer: auditWriter,
              onError: deps.onAuditError,
            },
          );
        }

        res.setHeader("Retry-After", String(limitCheck.retryAfterSeconds));
        next(
          new AppError(
            429,
            "RATE_LIMITED",
            "Too many failed login attempts. Please try again later.",
          ),
        );
        return;
      }

      const userRow = getSelectUserByUsernameStmt().get(normalizedUsername) as
        | UserAuthRow
        | undefined;

      const verificationHash =
        userRow && userRow.active === 1
          ? userRow.password_hash
          : DUMMY_PASSWORD_HASH;

      const passwordMatches = await deps.passwordService.verifyPassword(
        password,
        verificationHash,
      );

      if (!userRow || userRow.active !== 1 || !passwordMatches) {
        const failureReason = !userRow
          ? "unknown_user"
          : userRow.active !== 1
            ? "inactive"
            : "wrong_password";

        deps.rateLimiter.recordLoginFailure(clientIp, normalizedUsername);
        tryWriteAuditLog(
          deps.db,
          {
            userId: userRow ? userRow.id : null,
            action: "auth.login_failed",
            entity: "auth",
            entityId: userRow ? String(userRow.id) : null,
            details: { reason: failureReason },
          },
          {
            now,
            writer: auditWriter,
            onError: deps.onAuditError,
          },
        );

        next(
          new AppError(
            401,
            "INVALID_CREDENTIALS",
            GENERIC_LOGIN_ERROR_MESSAGE,
          ),
        );
        return;
      }

      let upgradedHash: string | null = null;
      if (
        deps.passwordService.needsRehash(userRow.password_hash) &&
        validatePasswordPolicy(password, { username: userRow.username }).valid
      ) {
        upgradedHash = await deps.passwordService.hashPassword(password, {
          username: userRow.username,
        });
      }

      const completeLogin = deps.db.transaction(() => {
        const freshUser = getSelectUserByIdStmt().get(userRow.id) as
          | UserAuthRow
          | undefined;
        if (!freshUser || freshUser.active !== 1) {
          return { ok: false as const, userId: freshUser?.id ?? null };
        }

        if (upgradedHash !== null) {
          const updatedAt = computeMonotonicNowIso(freshUser.updated_at, now);
          deps.db
            .prepare(
              `UPDATE users
               SET password_hash = ?, updated_at = ?
               WHERE id = ?`,
            )
            .run(upgradedHash, updatedAt, freshUser.id);
        }

        const session = createSession(
          deps.db,
          freshUser.id,
          deps.sessionConfig,
          now,
        );

        auditWriter(
          deps.db,
          {
            userId: freshUser.id,
            action: "auth.login_succeeded",
            entity: "auth",
            entityId: String(session.sessionId),
            details: {
              sessionId: session.sessionId,
              mustChangePassword: freshUser.must_change_password === 1,
            },
          },
          { timestamp: session.createdAt },
        );

        const userResponse = buildAuthenticatedUserResponse(
          deps.db,
          toAuthenticatedUser(freshUser),
        );

        return {
          ok: true as const,
          session,
          userResponse,
        };
      });

      const txResult = completeLogin.immediate();
      if (!txResult.ok) {
        deps.rateLimiter.recordLoginFailure(clientIp, normalizedUsername);
        tryWriteAuditLog(
          deps.db,
          {
            userId: txResult.userId,
            action: "auth.login_failed",
            entity: "auth",
            entityId: txResult.userId !== null ? String(txResult.userId) : null,
            details: { reason: "inactive" },
          },
          {
            now,
            writer: auditWriter,
            onError: deps.onAuditError,
          },
        );
        next(
          new AppError(
            401,
            "INVALID_CREDENTIALS",
            GENERIC_LOGIN_ERROR_MESSAGE,
          ),
        );
        return;
      }

      deps.rateLimiter.clearLoginIpUser(clientIp, normalizedUsername);
      setSessionCookie(res, txResult.session.token, {
        isProduction: deps.isProduction,
        maxAgeMs: txResult.session.maxAgeMs,
      });
      res.status(200).json({ user: txResult.userResponse });
    } catch (err) {
      next(err);
    }
  });

  router.post("/logout", (req, res, next) => {
    try {
      const cookie = readSessionCookie(req, { isProduction: deps.isProduction });
      if (cookie.token) {
        const performLogout = deps.db.transaction(() => {
          const authResult = authenticateSession(
            deps.db,
            cookie.token!,
            deps.sessionConfig,
            { slideIdle: false, now },
          );
          if (!authResult.ok) {
            return;
          }

          const revoked = revokeSession(
            deps.db,
            authResult.session.id,
            "logout",
            now,
          );
          if (revoked) {
            auditWriter(
              deps.db,
              {
                userId: authResult.user.id,
                action: "auth.logged_out",
                entity: "auth",
                entityId: String(authResult.session.id),
                details: { sessionId: authResult.session.id },
              },
              { now },
            );
          }
        });

        performLogout.immediate();
      }

      clearSessionCookie(res, { isProduction: deps.isProduction });
      runOpportunisticPrune();
      res.status(200).json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  router.get("/me", requireAuthNoSlide, (req, res, next) => {
    try {
      if (!req.auth) {
        next(new AppError(401, "UNAUTHENTICATED", "Authentication required"));
        return;
      }

      const userResponse = buildAuthenticatedUserResponse(
        deps.db,
        req.auth.user,
        req.auth.allowedBranches,
      );
      res.status(200).json({ user: userResponse });
    } catch (err) {
      next(err);
    }
  });

  router.post("/change-password", requireAuthSlide, async (req, res, next) => {
    try {
      if (!req.auth) {
        next(new AppError(401, "UNAUTHENTICATED", "Authentication required"));
        return;
      }

      const parsed = changePasswordRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        next(parsed.error);
        return;
      }

      const userId = req.auth.user.id;
      const sessionId = req.auth.session.id;
      const clientIp = req.ip;
      const { currentPassword, newPassword } = parsed.data;

      const limitCheck = deps.rateLimiter.checkPasswordChange(clientIp, userId);
      if (limitCheck.blocked) {
        if (limitCheck.shouldAuditBlock) {
          tryWriteAuditLog(
            deps.db,
            {
              userId,
              action: "auth.password_change_blocked",
              entity: "auth",
              entityId: String(userId),
              details: { bucket: limitCheck.bucket },
            },
            {
              now,
              writer: auditWriter,
              onError: deps.onAuditError,
            },
          );
        }

        res.setHeader("Retry-After", String(limitCheck.retryAfterSeconds));
        next(
          new AppError(
            429,
            "RATE_LIMITED",
            "Too many failed password change attempts. Please try again later.",
          ),
        );
        return;
      }

      const userRow = getSelectUserByIdStmt().get(userId) as UserAuthRow | undefined;
      if (!userRow || userRow.active !== 1) {
        clearSessionCookie(res, { isProduction: deps.isProduction });
        next(new AppError(401, "UNAUTHENTICATED", "Authentication required"));
        return;
      }

      const currentMatches = await deps.passwordService.verifyPassword(
        currentPassword,
        userRow.password_hash,
      );
      if (!currentMatches) {
        deps.rateLimiter.recordPasswordChangeFailure(clientIp, userId);
        tryWriteAuditLog(
          deps.db,
          {
            userId,
            action: "auth.password_change_failed",
            entity: "auth",
            entityId: String(userId),
            details: { reason: "wrong_current_password" },
          },
          {
            now,
            writer: auditWriter,
            onError: deps.onAuditError,
          },
        );
        next(
          new AppError(
            400,
            "INVALID_CURRENT_PASSWORD",
            "Current password is incorrect",
          ),
        );
        return;
      }

      const policy = validatePasswordPolicy(newPassword, {
        username: userRow.username,
      });
      if (!policy.valid) {
        tryWriteAuditLog(
          deps.db,
          {
            userId,
            action: "auth.password_change_failed",
            entity: "auth",
            entityId: String(userId),
            details: { reason: "policy_rejected" },
          },
          {
            now,
            writer: auditWriter,
            onError: deps.onAuditError,
          },
        );
        next(new AppError(400, "VALIDATION_ERROR", policy.error));
        return;
      }

      if (newPassword === currentPassword) {
        tryWriteAuditLog(
          deps.db,
          {
            userId,
            action: "auth.password_change_failed",
            entity: "auth",
            entityId: String(userId),
            details: { reason: "reused_password" },
          },
          {
            now,
            writer: auditWriter,
            onError: deps.onAuditError,
          },
        );
        next(
          new AppError(
            400,
            "PASSWORD_REUSE_NOT_ALLOWED",
            "New password must be different from your current password",
          ),
        );
        return;
      }

      const newPasswordHash = await deps.passwordService.hashPassword(
        newPassword,
        { username: userRow.username },
      );

      const completeChange = deps.db.transaction(() => {
        const freshUser = getSelectUserByIdStmt().get(userId) as
          | UserAuthRow
          | undefined;
        const freshSession = getSelectSessionRevokedStmt().get(sessionId) as
          | { revoked_at: string | null }
          | undefined;

        if (
          !freshUser ||
          freshUser.active !== 1 ||
          !freshSession ||
          freshSession.revoked_at !== null
        ) {
          return { ok: false as const };
        }

        const updatedAt = computeMonotonicNowIso(freshUser.updated_at, now);
        const mustChangePasswordCleared = freshUser.must_change_password === 1;

        deps.db
          .prepare(
            `UPDATE users
             SET password_hash = ?,
                 must_change_password = 0,
                 password_changed_at = ?,
                 updated_at = ?
             WHERE id = ?`,
          )
          .run(newPasswordHash, updatedAt, updatedAt, userId);

        const revokedSessionCount = revokeOtherUserSessions(
          deps.db,
          userId,
          sessionId,
          "password_changed",
          now,
        );
        revokeSession(deps.db, sessionId, "password_change_rotated", now);

        const rotatedSession = createSession(
          deps.db,
          userId,
          deps.sessionConfig,
          now,
        );

        auditWriter(
          deps.db,
          {
            userId,
            action: "user.password_changed",
            entity: "user",
            entityId: String(userId),
            details: {
              revokedSessionCount,
              mustChangePasswordCleared,
            },
          },
          { timestamp: updatedAt },
        );

        const userResponse = buildAuthenticatedUserResponse(deps.db, {
          ...toAuthenticatedUser(freshUser),
          mustChangePassword: false,
        });

        return {
          ok: true as const,
          rotatedSession,
          userResponse,
        };
      });

      const txResult = completeChange.immediate();
      if (!txResult.ok) {
        clearSessionCookie(res, { isProduction: deps.isProduction });
        next(new AppError(401, "UNAUTHENTICATED", "Authentication required"));
        return;
      }

      deps.rateLimiter.clearPasswordChangeIpUser(clientIp, userId);
      runOpportunisticPrune();
      setSessionCookie(res, txResult.rotatedSession.token, {
        isProduction: deps.isProduction,
        maxAgeMs: txResult.rotatedSession.maxAgeMs,
      });
      res.status(200).json({ user: txResult.userResponse });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

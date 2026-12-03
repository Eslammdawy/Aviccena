import type Database from "better-sqlite3";
import { Router } from "express";
import type { PasswordService } from "../auth/password.js";
import { generateTemporaryPassword } from "../auth/passwordPolicy.js";
import {
  alignToWholeSecondMs,
  revokeAllUserSessions,
  type AuthBranchDto,
  type UserRole,
} from "../auth/sessions.js";
import { writeAuditLog } from "../db/audit.js";
import { requireRole } from "../middleware/auth.js";
import { AppError } from "../middleware/errorHandler.js";
import { emptyQuerySchema } from "../schemas/domain.js";
import {
  createUserRequestSchema,
  emptyActionBodySchema,
  updateUserRequestSchema,
  userIdParamSchema,
} from "../schemas/users.js";
import {
  formatCairoIsoTimestamp,
  parseIsoTimestampInstantMs,
} from "../utils/time.js";

const SELF_ACTION_MESSAGE =
  "Another manager must perform this action. Use Change Password to update your own password.";

interface UserDbRow {
  id: number;
  username: string;
  full_name: string;
  role: UserRole;
  branch_id: number | null;
  active: number;
  must_change_password: number;
  created_at: string;
  updated_at: string;
}

interface UserBranchJoinRow extends AuthBranchDto {
  user_id: number;
}

export interface ManagedUserDto {
  id: number;
  username: string;
  fullName: string;
  role: UserRole;
  defaultBranchId: number | null;
  active: boolean;
  mustChangePassword: boolean;
  branches: AuthBranchDto[];
  createdAt: string;
  updatedAt: string;
}

export interface UsersRouterDeps {
  db: Database.Database;
  passwordService: PasswordService;
  now?: () => Date;
  auditWriter?: typeof writeAuditLog;
}

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function computeMonotonicNowIso(
  previousIso: string | null,
  now: () => Date,
): string {
  const alignedNowMs = alignToWholeSecondMs(now());
  if (previousIso === null) {
    return formatCairoIsoTimestamp(new Date(alignedNowMs));
  }
  const previousMs = parseIsoTimestampInstantMs(previousIso);
  return formatCairoIsoTimestamp(new Date(Math.max(alignedNowMs, previousMs)));
}

export function computeReviewVersion(
  updatedAt: string,
  role: UserRole,
  preservedBranchIds: readonly number[],
): string {
  const sortedIds = [...preservedBranchIds].sort((a, b) => a - b).join(",");
  return `${updatedAt}|${role}|${sortedIds}`;
}

function isLastManagerTriggerError(err: unknown): boolean {
  return (
    err instanceof Error &&
    err.message.includes("Cannot remove the last active manager")
  );
}

function isUniqueUsernameError(err: unknown): boolean {
  return (
    err instanceof Error &&
    /UNIQUE constraint failed:\s*users\.username/i.test(err.message)
  );
}

function toManagedUserDto(
  row: UserDbRow,
  branches: readonly AuthBranchDto[],
): ManagedUserDto {
  return {
    id: row.id,
    username: row.username,
    fullName: row.full_name,
    role: row.role,
    defaultBranchId: row.branch_id,
    active: row.active === 1,
    mustChangePassword: row.must_change_password === 1,
    branches: row.role === "manager" ? [] : [...branches],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function loadUserRowById(
  db: Database.Database,
  userId: number,
): UserDbRow | undefined {
  return db
    .prepare(
      `SELECT
         id,
         username,
         full_name,
         role,
         branch_id,
         active,
         must_change_password,
         created_at,
         updated_at
       FROM users
       WHERE id = ?`,
    )
    .get(userId) as UserDbRow | undefined;
}

function loadUserBranches(
  db: Database.Database,
  userId: number,
): AuthBranchDto[] {
  return db
    .prepare(
      `SELECT b.id, b.code, b.name
       FROM branches b
       INNER JOIN user_branches ub ON ub.branch_id = b.id
       WHERE ub.user_id = ?
       ORDER BY b.id ASC`,
    )
    .all(userId) as AuthBranchDto[];
}

function loadUserBranchIds(db: Database.Database, userId: number): number[] {
  const rows = db
    .prepare(
      `SELECT branch_id
       FROM user_branches
       WHERE user_id = ?
       ORDER BY branch_id ASC`,
    )
    .all(userId) as Array<{ branch_id: number }>;
  return rows.map((row) => row.branch_id);
}

function loadExistingBranchIdsSet(
  db: Database.Database,
  branchIds: readonly number[],
): Set<number> {
  if (branchIds.length === 0) {
    return new Set<number>();
  }
  const uniqueIds = Array.from(new Set(branchIds));
  const placeholders = uniqueIds.map(() => "?").join(", ");
  const rows = db
    .prepare(`SELECT id FROM branches WHERE id IN (${placeholders})`)
    .all(...uniqueIds) as Array<{ id: number }>;
  return new Set(rows.map((row) => row.id));
}

function countActiveManagers(db: Database.Database): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS count
       FROM users
       WHERE role = 'manager' AND active = 1`,
    )
    .get() as { count: number };
  return row.count;
}

function parseUserIdParam(rawId: string | undefined): number {
  const parsed = userIdParamSchema.safeParse(rawId);
  if (!parsed.success) {
    throw new AppError(400, "VALIDATION_ERROR", "Invalid user id parameter");
  }
  return parsed.data;
}

export function createUsersRouter(deps: UsersRouterDeps): Router {
  const router = Router();
  const now = deps.now ?? (() => new Date());
  const auditWriter = deps.auditWriter ?? writeAuditLog;

  router.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  router.use(requireRole("manager"));

  router.get("/", (req, res, next) => {
    try {
      const parsedQuery = emptyQuerySchema.safeParse(req.query);
      if (!parsedQuery.success) {
        next(parsedQuery.error);
        return;
      }

      const userRows = deps.db
        .prepare(
          `SELECT
             id,
             username,
             full_name,
             role,
             branch_id,
             active,
             must_change_password,
             created_at,
             updated_at
           FROM users
           ORDER BY active DESC, lower(username) ASC, id ASC`,
        )
        .all() as UserDbRow[];

      const membershipRows = deps.db
        .prepare(
          `SELECT ub.user_id, b.id, b.code, b.name
           FROM user_branches ub
           INNER JOIN branches b ON b.id = ub.branch_id
           ORDER BY ub.user_id ASC, b.id ASC`,
        )
        .all() as UserBranchJoinRow[];

      const branchesByUserId = new Map<number, AuthBranchDto[]>();
      for (const row of membershipRows) {
        const list = branchesByUserId.get(row.user_id) ?? [];
        list.push({ id: row.id, code: row.code, name: row.name });
        branchesByUserId.set(row.user_id, list);
      }

      const users = userRows.map((row) =>
        toManagedUserDto(
          row,
          row.role === "manager" ? [] : (branchesByUserId.get(row.id) ?? []),
        ),
      );

      res.status(200).json({ users });
    } catch (err) {
      next(err);
    }
  });

  router.get("/:id", (req, res, next) => {
    try {
      const parsedQuery = emptyQuerySchema.safeParse(req.query);
      if (!parsedQuery.success) {
        next(parsedQuery.error);
        return;
      }

      const targetUserId = parseUserIdParam(req.params.id);
      const userRow = loadUserRowById(deps.db, targetUserId);
      if (!userRow) {
        next(new AppError(404, "NOT_FOUND", "User not found"));
        return;
      }

      const preservedBranches = loadUserBranches(deps.db, targetUserId);
      const reviewVersion = computeReviewVersion(
        userRow.updated_at,
        userRow.role,
        preservedBranches.map((branch) => branch.id),
      );

      res.status(200).json({
        user: toManagedUserDto(
          userRow,
          userRow.role === "manager" ? [] : preservedBranches,
        ),
        review: {
          preservedBranches,
          reviewVersion,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.post("/", async (req, res, next) => {
    try {
      if (!req.auth) {
        next(new AppError(401, "UNAUTHENTICATED", "Authentication required"));
        return;
      }
      const actorUserId = req.auth.user.id;

      const parsed = createUserRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        next(parsed.error);
        return;
      }

      const { username, fullName, role } = parsed.data;
      let defaultBranchId: number | null;
      let sortedBranchIds: number[] = [];

      if (role === "manager") {
        if (parsed.data.branchIds !== undefined) {
          next(
            new AppError(
              400,
              "VALIDATION_ERROR",
              "Managers cannot have branch memberships assigned",
            ),
          );
          return;
        }
        defaultBranchId = parsed.data.defaultBranchId ?? null;
        if (defaultBranchId !== null) {
          const existing = loadExistingBranchIdsSet(deps.db, [defaultBranchId]);
          if (!existing.has(defaultBranchId)) {
            next(
              new AppError(
                400,
                "VALIDATION_ERROR",
                "Selected default branch does not exist",
              ),
            );
            return;
          }
        }
      } else {
        if (
          parsed.data.defaultBranchId === undefined ||
          parsed.data.defaultBranchId === null
        ) {
          next(
            new AppError(
              400,
              "VALIDATION_ERROR",
              "Receptionists require a default branch",
            ),
          );
          return;
        }
        if (
          parsed.data.branchIds === undefined ||
          parsed.data.branchIds.length === 0
        ) {
          next(
            new AppError(
              400,
              "VALIDATION_ERROR",
              "Receptionists require at least one branch membership",
            ),
          );
          return;
        }
        defaultBranchId = parsed.data.defaultBranchId;
        if (!parsed.data.branchIds.includes(defaultBranchId)) {
          next(
            new AppError(
              400,
              "VALIDATION_ERROR",
              "Default branch must be included in branch memberships",
            ),
          );
          return;
        }
        sortedBranchIds = [...parsed.data.branchIds].sort((a, b) => a - b);
        const existingBranches = loadExistingBranchIdsSet(deps.db, sortedBranchIds);
        if (existingBranches.size !== sortedBranchIds.length) {
          next(
            new AppError(
              400,
              "VALIDATION_ERROR",
              "One or more selected branches do not exist",
            ),
          );
          return;
        }
      }

      const precheckDuplicate = deps.db
        .prepare("SELECT id FROM users WHERE username = ? COLLATE NOCASE")
        .get(username) as { id: number } | undefined;
      if (precheckDuplicate) {
        next(
          new AppError(
            409,
            "USERNAME_TAKEN",
            "A user with this username already exists",
          ),
        );
        return;
      }

      const temporaryPassword = generateTemporaryPassword({ username });
      const passwordHash = await deps.passwordService.hashPassword(
        temporaryPassword,
        { username },
      );

      const createInTx = deps.db.transaction((): ManagedUserDto => {
        const duplicate = deps.db
          .prepare("SELECT id FROM users WHERE username = ? COLLATE NOCASE")
          .get(username) as { id: number } | undefined;
        if (duplicate) {
          throw new AppError(
            409,
            "USERNAME_TAKEN",
            "A user with this username already exists",
          );
        }

        const branchIdsToVerify =
          role === "manager"
            ? defaultBranchId !== null
              ? [defaultBranchId]
              : []
            : sortedBranchIds;
        if (branchIdsToVerify.length > 0) {
          const existingSet = loadExistingBranchIdsSet(deps.db, branchIdsToVerify);
          if (existingSet.size !== branchIdsToVerify.length) {
            throw new AppError(
              400,
              "VALIDATION_ERROR",
              "One or more selected branches do not exist",
            );
          }
        }

        const createdAt = computeMonotonicNowIso(null, now);
        let userId: number;
        try {
          const info = deps.db
            .prepare(
              `INSERT INTO users (
                 username,
                 full_name,
                 password_hash,
                 role,
                 branch_id,
                 active,
                 must_change_password,
                 password_changed_at,
                 created_at,
                 updated_at
               ) VALUES (?, ?, ?, ?, ?, 1, 1, NULL, ?, ?)`,
            )
            .run(
              username,
              fullName,
              passwordHash,
              role,
              defaultBranchId,
              createdAt,
              createdAt,
            );
          userId = Number(info.lastInsertRowid);
        } catch (err) {
          if (isUniqueUsernameError(err)) {
            throw new AppError(
              409,
              "USERNAME_TAKEN",
              "A user with this username already exists",
            );
          }
          throw err;
        }

        if (role === "receptionist") {
          const insertMembership = deps.db.prepare(
            `INSERT INTO user_branches (user_id, branch_id, created_at)
             VALUES (?, ?, ?)
             ON CONFLICT (user_id, branch_id) DO NOTHING`,
          );
          for (const branchId of sortedBranchIds) {
            insertMembership.run(userId, branchId, createdAt);
          }
        }

        auditWriter(
          deps.db,
          {
            userId: actorUserId,
            action: "user.created",
            entity: "user",
            entityId: String(userId),
            details: {
              source: "api",
              username,
              role,
              must_change_password: true,
              defaultBranchId,
              ...(role === "receptionist" ? { branchIds: sortedBranchIds } : {}),
            },
          },
          { timestamp: createdAt },
        );

        const createdRow = loadUserRowById(deps.db, userId);
        if (!createdRow) {
          throw new Error("Created user not found after insert");
        }
        const branches =
          role === "manager" ? [] : loadUserBranches(deps.db, userId);
        return toManagedUserDto(createdRow, branches);
      });

      const createdUser = createInTx.immediate();
      res.status(201).json({
        user: createdUser,
        temporaryPassword,
      });
    } catch (err) {
      next(err);
    }
  });

  router.patch("/:id", (req, res, next) => {
    try {
      if (!req.auth) {
        next(new AppError(401, "UNAUTHENTICATED", "Authentication required"));
        return;
      }
      const actorUserId = req.auth.user.id;
      const targetUserId = parseUserIdParam(req.params.id);
      const isSelf = actorUserId === targetUserId;

      if (isSelf && isPlainRecord(req.body)) {
        if (
          hasOwn(req.body, "username") ||
          hasOwn(req.body, "active") ||
          (hasOwn(req.body, "role") && req.body.role === "receptionist")
        ) {
          next(new AppError(403, "SELF_ACTION_NOT_ALLOWED", SELF_ACTION_MESSAGE));
          return;
        }
      }

      const parsed = updateUserRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        next(parsed.error);
        return;
      }

      const payload = parsed.data;
      if (
        payload.fullName === undefined &&
        payload.role === undefined &&
        payload.defaultBranchId === undefined &&
        payload.branchIds === undefined
      ) {
        next(
          new AppError(
            400,
            "VALIDATION_ERROR",
            "At least one field must be provided to update",
          ),
        );
        return;
      }

      const updateInTx = deps.db.transaction((): ManagedUserDto => {
        const existing = loadUserRowById(deps.db, targetUserId);
        if (!existing) {
          throw new AppError(404, "NOT_FOUND", "User not found");
        }

        if (isSelf && payload.role !== undefined && payload.role !== existing.role) {
          throw new AppError(403, "SELF_ACTION_NOT_ALLOWED", SELF_ACTION_MESSAGE);
        }

        const existingBranchIds = loadUserBranchIds(deps.db, targetUserId);
        const existingBranchSet = new Set(existingBranchIds);

        const nextRole = payload.role ?? existing.role;
        const roleChanged = nextRole !== existing.role;

        let nextDefaultBranchId: number | null;
        let nextBranchIds: number[] = existingBranchIds;

        if (nextRole === "manager") {
          if (payload.branchIds !== undefined) {
            throw new AppError(
              400,
              "VALIDATION_ERROR",
              "Managers cannot have branch memberships assigned",
            );
          }

          nextDefaultBranchId =
            payload.defaultBranchId !== undefined
              ? payload.defaultBranchId
              : existing.branch_id;

          if (nextDefaultBranchId !== null) {
            const existingSet = loadExistingBranchIdsSet(deps.db, [
              nextDefaultBranchId,
            ]);
            if (!existingSet.has(nextDefaultBranchId)) {
              throw new AppError(
                400,
                "VALIDATION_ERROR",
                "Selected default branch does not exist",
              );
            }
          }
        } else {
          const isDemotion = existing.role === "manager" && nextRole === "receptionist";
          if (isDemotion) {
            if (payload.confirmMembershipReview !== true) {
              throw new AppError(
                400,
                "MEMBERSHIP_REVIEW_REQUIRED",
                "Membership review confirmation is required when changing a manager to a receptionist",
              );
            }

            if (
              payload.defaultBranchId === undefined ||
              payload.defaultBranchId === null ||
              payload.branchIds === undefined ||
              payload.branchIds.length === 0 ||
              payload.reviewVersion === undefined
            ) {
              throw new AppError(
                400,
                "MEMBERSHIP_REVIEW_REQUIRED",
                "Default branch, branch memberships, and review version are required when changing a manager to a receptionist",
              );
            }

            const expectedReviewVersion = computeReviewVersion(
              existing.updated_at,
              existing.role,
              existingBranchIds,
            );
            if (payload.reviewVersion !== expectedReviewVersion) {
              throw new AppError(
                409,
                "STALE_REVIEW",
                "User role or branch memberships changed since review started",
              );
            }

            if (existing.active === 1 && countActiveManagers(deps.db) <= 1) {
              throw new AppError(
                409,
                "LAST_MANAGER_REQUIRED",
                "Cannot remove the last active manager",
              );
            }
          }

          nextDefaultBranchId =
            payload.defaultBranchId !== undefined
              ? payload.defaultBranchId
              : existing.branch_id;

          if (nextDefaultBranchId === null) {
            throw new AppError(
              400,
              "VALIDATION_ERROR",
              "Receptionists require a default branch",
            );
          }

          if (payload.branchIds !== undefined) {
            if (payload.branchIds.length === 0) {
              throw new AppError(
                400,
                "VALIDATION_ERROR",
                "Receptionists require at least one branch membership",
              );
            }
            if (!payload.branchIds.includes(nextDefaultBranchId)) {
              throw new AppError(
                400,
                "VALIDATION_ERROR",
                "Default branch cannot be removed from branch memberships",
              );
            }
            nextBranchIds = [...payload.branchIds].sort((a, b) => a - b);
            const existingSet = loadExistingBranchIdsSet(deps.db, nextBranchIds);
            if (existingSet.size !== nextBranchIds.length) {
              throw new AppError(
                400,
                "VALIDATION_ERROR",
                "One or more selected branches do not exist",
              );
            }
          } else {
            const existingSet = loadExistingBranchIdsSet(deps.db, [
              nextDefaultBranchId,
            ]);
            if (!existingSet.has(nextDefaultBranchId)) {
              throw new AppError(
                400,
                "VALIDATION_ERROR",
                "Selected default branch does not exist",
              );
            }
            nextBranchIds = Array.from(
              new Set([...existingBranchIds, nextDefaultBranchId]),
            ).sort((a, b) => a - b);
          }
        }

        const nextFullName =
          payload.fullName !== undefined ? payload.fullName : existing.full_name;
        const fullNameChanged = nextFullName !== existing.full_name;
        const defaultBranchChanged = nextDefaultBranchId !== existing.branch_id;

        const nextBranchSet = new Set(nextBranchIds);
        const addedBranchIds =
          nextRole === "receptionist"
            ? nextBranchIds.filter((id) => !existingBranchSet.has(id))
            : [];
        const removedBranchIds =
          nextRole === "receptionist"
            ? existingBranchIds.filter((id) => !nextBranchSet.has(id))
            : [];

        const anyMembershipChange =
          addedBranchIds.length > 0 || removedBranchIds.length > 0;
        const anyChange =
          fullNameChanged ||
          roleChanged ||
          defaultBranchChanged ||
          anyMembershipChange;

        if (!anyChange) {
          const currentBranches =
            existing.role === "manager"
              ? []
              : loadUserBranches(deps.db, targetUserId);
          return toManagedUserDto(existing, currentBranches);
        }

        const updatedAt = computeMonotonicNowIso(existing.updated_at, now);

        try {
          deps.db
            .prepare(
              `UPDATE users
               SET full_name = ?, role = ?, branch_id = ?, updated_at = ?
               WHERE id = ?`,
            )
            .run(
              nextFullName,
              nextRole,
              nextDefaultBranchId,
              updatedAt,
              targetUserId,
            );
        } catch (err) {
          if (isLastManagerTriggerError(err)) {
            throw new AppError(
              409,
              "LAST_MANAGER_REQUIRED",
              "Cannot remove the last active manager",
            );
          }
          throw err;
        }

        if (nextRole === "receptionist") {
          const deleteMembershipStmt = deps.db.prepare(
            "DELETE FROM user_branches WHERE user_id = ? AND branch_id = ?",
          );
          for (const branchId of removedBranchIds) {
            deleteMembershipStmt.run(targetUserId, branchId);
          }

          const insertMembershipStmt = deps.db.prepare(
            `INSERT INTO user_branches (user_id, branch_id, created_at)
             VALUES (?, ?, ?)
             ON CONFLICT (user_id, branch_id) DO NOTHING`,
          );
          for (const branchId of addedBranchIds) {
            insertMembershipStmt.run(targetUserId, branchId, updatedAt);
          }
        }

        const accessOrRoleChanged =
          roleChanged || defaultBranchChanged || anyMembershipChange;
        let revokedSessionCount = 0;
        if (!isSelf && accessOrRoleChanged) {
          revokedSessionCount = revokeAllUserSessions(
            deps.db,
            targetUserId,
            roleChanged ? "role_changed" : "access_changed",
            now,
          );
        }

        if (roleChanged) {
          auditWriter(
            deps.db,
            {
              userId: actorUserId,
              action: "user.role_changed",
              entity: "user",
              entityId: String(targetUserId),
              details: {
                previousRole: existing.role,
                newRole: nextRole,
                defaultBranchId: nextDefaultBranchId,
                ...(existing.role === "manager" && nextRole === "receptionist"
                  ? { confirmMembershipReview: true as const }
                  : {}),
                revokedSessionCount,
              },
            },
            { timestamp: updatedAt },
          );
        }

        if (
          nextRole === "receptionist" &&
          (anyMembershipChange || (defaultBranchChanged && !roleChanged))
        ) {
          auditWriter(
            deps.db,
            {
              userId: actorUserId,
              action: "user.branches_changed",
              entity: "user",
              entityId: String(targetUserId),
              details: {
                defaultBranchId: nextDefaultBranchId,
                addedBranchIds,
                removedBranchIds,
                revokedSessionCount,
              },
            },
            { timestamp: updatedAt },
          );
        }

        const profileChangedFields: Array<"fullName" | "defaultBranchId"> = [];
        if (fullNameChanged) {
          profileChangedFields.push("fullName");
        }
        if (defaultBranchChanged && !roleChanged && nextRole === "manager") {
          profileChangedFields.push("defaultBranchId");
        }
        if (profileChangedFields.length > 0) {
          auditWriter(
            deps.db,
            {
              userId: actorUserId,
              action: "user.updated",
              entity: "user",
              entityId: String(targetUserId),
              details: {
                changedFields: profileChangedFields,
                ...(profileChangedFields.includes("defaultBranchId")
                  ? { defaultBranchId: nextDefaultBranchId }
                  : {}),
                revokedSessionCount:
                  !roleChanged && nextRole === "manager" && defaultBranchChanged
                    ? revokedSessionCount
                    : 0,
              },
            },
            { timestamp: updatedAt },
          );
        }

        const updatedRow = loadUserRowById(deps.db, targetUserId);
        if (!updatedRow) {
          throw new Error("Updated user not found");
        }
        const updatedBranches =
          updatedRow.role === "manager"
            ? []
            : loadUserBranches(deps.db, targetUserId);
        return toManagedUserDto(updatedRow, updatedBranches);
      });

      const updatedUser = updateInTx.immediate();
      res.status(200).json({ user: updatedUser });
    } catch (err) {
      next(err);
    }
  });

  router.post("/:id/reset-password", async (req, res, next) => {
    try {
      if (!req.auth) {
        next(new AppError(401, "UNAUTHENTICATED", "Authentication required"));
        return;
      }
      const actorUserId = req.auth.user.id;
      const targetUserId = parseUserIdParam(req.params.id);

      if (actorUserId === targetUserId) {
        next(new AppError(403, "SELF_ACTION_NOT_ALLOWED", SELF_ACTION_MESSAGE));
        return;
      }

      const parsedBody = emptyActionBodySchema.safeParse(req.body ?? {});
      if (!parsedBody.success) {
        next(parsedBody.error);
        return;
      }

      const precheckUser = loadUserRowById(deps.db, targetUserId);
      if (!precheckUser) {
        next(new AppError(404, "NOT_FOUND", "User not found"));
        return;
      }
      if (precheckUser.active !== 1) {
        next(
          new AppError(
            409,
            "USER_INACTIVE",
            "Cannot reset password for an inactive user",
          ),
        );
        return;
      }

      const temporaryPassword = generateTemporaryPassword({
        username: precheckUser.username,
      });
      const passwordHash = await deps.passwordService.hashPassword(
        temporaryPassword,
        { username: precheckUser.username },
      );

      const resetInTx = deps.db.transaction((): ManagedUserDto => {
        const fresh = loadUserRowById(deps.db, targetUserId);
        if (!fresh) {
          throw new AppError(404, "NOT_FOUND", "User not found");
        }
        if (fresh.active !== 1) {
          throw new AppError(
            409,
            "USER_INACTIVE",
            "Cannot reset password for an inactive user",
          );
        }

        const updatedAt = computeMonotonicNowIso(fresh.updated_at, now);
        deps.db
          .prepare(
            `UPDATE users
             SET password_hash = ?, must_change_password = 1, updated_at = ?
             WHERE id = ?`,
          )
          .run(passwordHash, updatedAt, targetUserId);

        const revokedSessionCount = revokeAllUserSessions(
          deps.db,
          targetUserId,
          "password_reset",
          now,
        );

        auditWriter(
          deps.db,
          {
            userId: actorUserId,
            action: "user.password_reset",
            entity: "user",
            entityId: String(targetUserId),
            details: {
              revokedSessionCount,
              mustChangePasswordSet: true,
            },
          },
          { timestamp: updatedAt },
        );

        const updatedRow = loadUserRowById(deps.db, targetUserId);
        if (!updatedRow) {
          throw new Error("Updated user not found");
        }
        const branches =
          updatedRow.role === "manager"
            ? []
            : loadUserBranches(deps.db, targetUserId);
        return toManagedUserDto(updatedRow, branches);
      });

      const user = resetInTx.immediate();
      res.status(200).json({ user, temporaryPassword });
    } catch (err) {
      next(err);
    }
  });

  router.post("/:id/deactivate", (req, res, next) => {
    try {
      if (!req.auth) {
        next(new AppError(401, "UNAUTHENTICATED", "Authentication required"));
        return;
      }
      const actorUserId = req.auth.user.id;
      const targetUserId = parseUserIdParam(req.params.id);

      if (actorUserId === targetUserId) {
        next(new AppError(403, "SELF_ACTION_NOT_ALLOWED", SELF_ACTION_MESSAGE));
        return;
      }

      const parsedBody = emptyActionBodySchema.safeParse(req.body ?? {});
      if (!parsedBody.success) {
        next(parsedBody.error);
        return;
      }

      const deactivateInTx = deps.db.transaction((): ManagedUserDto => {
        const fresh = loadUserRowById(deps.db, targetUserId);
        if (!fresh) {
          throw new AppError(404, "NOT_FOUND", "User not found");
        }
        if (fresh.active === 0) {
          throw new AppError(
            409,
            "ALREADY_INACTIVE",
            "User is already inactive",
          );
        }
        if (fresh.role === "manager" && countActiveManagers(deps.db) <= 1) {
          throw new AppError(
            409,
            "LAST_MANAGER_REQUIRED",
            "Cannot remove the last active manager",
          );
        }

        const updatedAt = computeMonotonicNowIso(fresh.updated_at, now);
        try {
          deps.db
            .prepare(
              `UPDATE users
               SET active = 0, updated_at = ?
               WHERE id = ?`,
            )
            .run(updatedAt, targetUserId);
        } catch (err) {
          if (isLastManagerTriggerError(err)) {
            throw new AppError(
              409,
              "LAST_MANAGER_REQUIRED",
              "Cannot remove the last active manager",
            );
          }
          throw err;
        }

        const revokedSessionCount = revokeAllUserSessions(
          deps.db,
          targetUserId,
          "user_deactivated",
          now,
        );

        auditWriter(
          deps.db,
          {
            userId: actorUserId,
            action: "user.deactivated",
            entity: "user",
            entityId: String(targetUserId),
            details: {
              revokedSessionCount,
            },
          },
          { timestamp: updatedAt },
        );

        const updatedRow = loadUserRowById(deps.db, targetUserId);
        if (!updatedRow) {
          throw new Error("Updated user not found");
        }
        const branches =
          updatedRow.role === "manager"
            ? []
            : loadUserBranches(deps.db, targetUserId);
        return toManagedUserDto(updatedRow, branches);
      });

      const user = deactivateInTx.immediate();
      res.status(200).json({ user });
    } catch (err) {
      next(err);
    }
  });

  router.post("/:id/reactivate", async (req, res, next) => {
    try {
      if (!req.auth) {
        next(new AppError(401, "UNAUTHENTICATED", "Authentication required"));
        return;
      }
      const actorUserId = req.auth.user.id;
      const targetUserId = parseUserIdParam(req.params.id);

      if (actorUserId === targetUserId) {
        next(new AppError(403, "SELF_ACTION_NOT_ALLOWED", SELF_ACTION_MESSAGE));
        return;
      }

      const parsedBody = emptyActionBodySchema.safeParse(req.body ?? {});
      if (!parsedBody.success) {
        next(parsedBody.error);
        return;
      }

      const precheckUser = loadUserRowById(deps.db, targetUserId);
      if (!precheckUser) {
        next(new AppError(404, "NOT_FOUND", "User not found"));
        return;
      }
      if (precheckUser.active === 1) {
        next(
          new AppError(409, "ALREADY_ACTIVE", "User is already active"),
        );
        return;
      }

      const temporaryPassword = generateTemporaryPassword({
        username: precheckUser.username,
      });
      const passwordHash = await deps.passwordService.hashPassword(
        temporaryPassword,
        { username: precheckUser.username },
      );

      const reactivateInTx = deps.db.transaction((): ManagedUserDto => {
        const fresh = loadUserRowById(deps.db, targetUserId);
        if (!fresh) {
          throw new AppError(404, "NOT_FOUND", "User not found");
        }
        if (fresh.active === 1) {
          throw new AppError(
            409,
            "ALREADY_ACTIVE",
            "User is already active",
          );
        }

        const updatedAt = computeMonotonicNowIso(fresh.updated_at, now);
        deps.db
          .prepare(
            `UPDATE users
             SET active = 1,
                 password_hash = ?,
                 must_change_password = 1,
                 updated_at = ?
             WHERE id = ?`,
          )
          .run(passwordHash, updatedAt, targetUserId);

        const revokedSessionCount = revokeAllUserSessions(
          deps.db,
          targetUserId,
          "password_reset",
          now,
        );

        auditWriter(
          deps.db,
          {
            userId: actorUserId,
            action: "user.reactivated",
            entity: "user",
            entityId: String(targetUserId),
            details: {
              revokedSessionCount,
              mustChangePasswordSet: true,
            },
          },
          { timestamp: updatedAt },
        );

        const updatedRow = loadUserRowById(deps.db, targetUserId);
        if (!updatedRow) {
          throw new Error("Updated user not found");
        }
        const branches =
          updatedRow.role === "manager"
            ? []
            : loadUserBranches(deps.db, targetUserId);
        return toManagedUserDto(updatedRow, branches);
      });

      const user = reactivateInTx.immediate();
      res.status(200).json({ user, temporaryPassword });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

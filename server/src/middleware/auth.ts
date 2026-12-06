import type Database from "better-sqlite3";
import type { RequestHandler, Response } from "express";
import { clearSessionCookie, readSessionCookie } from "../auth/cookies.js";
import {
  authenticateSession,
  getAccessibleBranches,
  slideSessionIdleExpiry,
  type AuthBranchDto,
  type AuthenticatedSession,
  type AuthenticatedUser,
  type SessionTimeoutConfig,
  type UserRole,
} from "../auth/sessions.js";
import {
  branchIdNumberSchema,
  branchIdParamSchema,
  recordIdParamSchema,
  recordReferenceParamSchema,
} from "../schemas/domain.js";
import { AppError, createAuthDenialError, type AuthDenialErrorCode } from "./errorHandler.js";

export interface AuthenticatedRequestContext {
  user: AuthenticatedUser;
  session: AuthenticatedSession;
  allowedBranches: readonly AuthBranchDto[];
  allowedBranchIds: ReadonlySet<number>;
  branchId?: number;
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthenticatedRequestContext;
    }
  }
}

export const AUTH_DENIAL_MESSAGES = {
  UNAUTHENTICATED: "Authentication required",
  PASSWORD_CHANGE_REQUIRED: "Password change required",
  FORBIDDEN: "Access denied",
  MANAGER_ONLY: "Only a manager can perform this action",
  DATE_OUT_OF_WINDOW: "Date is outside the allowed history window",
  MANAGER_ONLY_OPTION: "This option is available to managers only",
  STATUS_CHANGE_MANAGER_ONLY: "Only a manager can make this status change",
  NOT_FOUND: "Resource not found",
  BRANCH_NOT_FOUND: "Branch not found",
} as const;

export interface RouteSignature {
  readonly method: string;
  readonly path: string;
}

/**
 * Exact `/api`-relative public route allow-list.
 * Every other route under `/api` defaults to requiring a valid session.
 */
export const PUBLIC_API_ROUTES: readonly RouteSignature[] = [
  { method: "GET", path: "/health" },
  { method: "POST", path: "/auth/login" },
  { method: "POST", path: "/auth/logout" },
];

/**
 * Exact `/api`-relative allow-list permitted while `must_change_password = 1`.
 */
export const PASSWORD_CHANGE_ALLOWED_ROUTES: readonly RouteSignature[] = [
  { method: "GET", path: "/auth/me" },
  { method: "POST", path: "/auth/change-password" },
  { method: "POST", path: "/auth/logout" },
];

export function normalizeApiPath(rawPath: string): string {
  if (rawPath.length <= 1) {
    return rawPath || "/";
  }
  return rawPath.replace(/\/+$/, "") || "/";
}

function matchesRouteSignature(
  routes: readonly RouteSignature[],
  method: string,
  normalizedPath: string,
): boolean {
  const upperMethod = method.toUpperCase();
  return routes.some(
    (route) => route.method === upperMethod && route.path === normalizedPath,
  );
}

export interface AuthMiddlewareDeps {
  db: Database.Database;
  isProduction: boolean;
  sessionConfig: SessionTimeoutConfig;
  now?: () => Date;
}

export interface RequireAuthOptions {
  slideIdle?: boolean;
}

function attachDeferredIdleSlide(
  res: Response,
  deps: AuthMiddlewareDeps,
  session: AuthenticatedSession,
): void {
  const originalWriteHead = res.writeHead;
  let slideChecked = false;

  res.writeHead = function wrappedWriteHead(
    this: Response,
    ...args: Parameters<typeof originalWriteHead>
  ): ReturnType<typeof originalWriteHead> {
    if (!slideChecked) {
      slideChecked = true;
      const statusCode = args[0];
      if (
        typeof statusCode === "number" &&
        statusCode < 400 &&
        typeof res.locals.authDenialCode !== "string" &&
        deps.db.open
      ) {
        slideSessionIdleExpiry(
          deps.db,
          session,
          deps.sessionConfig,
          deps.now,
        );
      }
    }

    return Reflect.apply(originalWriteHead, this, args) as ReturnType<
      typeof originalWriteHead
    >;
  } as Response["writeHead"];
}

/**
 * Global `/api` authentication and `must_change_password` gate.
 * Default-deny: every `/api` request except `PUBLIC_API_ROUTES` requires a valid
 * session loaded fresh from SQLite and must pass the `must_change_password` check
 * before any route matching, 404/405 resolution, or JSON body parsing.
 * Authorization denials never write to `audit_log` or slide session idle expiry.
 */
export function createApiAuthMiddleware(
  deps: AuthMiddlewareDeps,
): RequestHandler {
  return (req, res, next) => {
    const normalizedPath = normalizeApiPath(req.path);
    const upperMethod = req.method.toUpperCase();

    if (matchesRouteSignature(PUBLIC_API_ROUTES, upperMethod, normalizedPath)) {
      next();
      return;
    }

    res.setHeader("Cache-Control", "no-store");

    const cookie = readSessionCookie(req, { isProduction: deps.isProduction });
    if (!cookie.token) {
      if (cookie.present) {
        clearSessionCookie(res, { isProduction: deps.isProduction });
      }
      next(
        createAuthDenialError(
          401,
          "UNAUTHENTICATED",
          AUTH_DENIAL_MESSAGES.UNAUTHENTICATED,
        ),
      );
      return;
    }

    const result = authenticateSession(
      deps.db,
      cookie.token,
      deps.sessionConfig,
      {
        slideIdle: false,
        now: deps.now,
      },
    );

    if (!result.ok) {
      clearSessionCookie(res, { isProduction: deps.isProduction });
      next(
        createAuthDenialError(
          401,
          "UNAUTHENTICATED",
          AUTH_DENIAL_MESSAGES.UNAUTHENTICATED,
        ),
      );
      return;
    }

    const allowedBranches = getAccessibleBranches(deps.db, result.user);
    const allowedBranchIds = new Set(
      allowedBranches.map((branch) => branch.id),
    );

    req.auth = {
      user: result.user,
      session: result.session,
      allowedBranches,
      allowedBranchIds,
    };

    if (
      result.user.mustChangePassword &&
      !matchesRouteSignature(
        PASSWORD_CHANGE_ALLOWED_ROUTES,
        upperMethod,
        normalizedPath,
      )
    ) {
      next(
        createAuthDenialError(
          403,
          "PASSWORD_CHANGE_REQUIRED",
          AUTH_DENIAL_MESSAGES.PASSWORD_CHANGE_REQUIRED,
        ),
      );
      return;
    }

    const isNonSlidingMeRoute =
      upperMethod === "GET" && normalizedPath === "/auth/me";
    if (!isNonSlidingMeRoute) {
      attachDeferredIdleSlide(res, deps, result.session);
    }

    next();
  };
}

export function createRequireAuth(
  deps: AuthMiddlewareDeps,
  options: RequireAuthOptions = {},
): RequestHandler {
  const slideIdle = options.slideIdle ?? true;

  return (req, res, next) => {
    if (req.auth) {
      next();
      return;
    }

    const cookie = readSessionCookie(req, { isProduction: deps.isProduction });
    if (!cookie.token) {
      if (cookie.present) {
        clearSessionCookie(res, { isProduction: deps.isProduction });
      }
      next(
        createAuthDenialError(
          401,
          "UNAUTHENTICATED",
          AUTH_DENIAL_MESSAGES.UNAUTHENTICATED,
        ),
      );
      return;
    }

    const result = authenticateSession(
      deps.db,
      cookie.token,
      deps.sessionConfig,
      {
        slideIdle,
        now: deps.now,
      },
    );

    if (!result.ok) {
      clearSessionCookie(res, { isProduction: deps.isProduction });
      next(
        createAuthDenialError(
          401,
          "UNAUTHENTICATED",
          AUTH_DENIAL_MESSAGES.UNAUTHENTICATED,
        ),
      );
      return;
    }

    const allowedBranches = getAccessibleBranches(deps.db, result.user);
    req.auth = {
      user: result.user,
      session: result.session,
      allowedBranches,
      allowedBranchIds: new Set(allowedBranches.map((branch) => branch.id)),
    };
    next();
  };
}

export interface RoleMiddlewareMetadata {
  readonly allowedRoles: readonly UserRole[];
  readonly denialCode: AuthDenialErrorCode;
}

const roleMiddlewareMetadata = new WeakMap<
  RequestHandler,
  RoleMiddlewareMetadata
>();

export function getRoleMiddlewareMetadata(
  handler: unknown,
): RoleMiddlewareMetadata | undefined {
  if (typeof handler !== "function") {
    return undefined;
  }
  return roleMiddlewareMetadata.get(handler as RequestHandler);
}

function createRoleMiddleware(
  allowedRoles: readonly UserRole[],
  denialCode: "FORBIDDEN" | "MANAGER_ONLY",
): RequestHandler {
  if (allowedRoles.length === 0) {
    throw new Error("requireRole requires at least one allowed role");
  }

  const allowedRoleSet = new Set<UserRole>(allowedRoles);

  const middleware: RequestHandler = (req, _res, next) => {
    if (!req.auth) {
      next(
        createAuthDenialError(
          401,
          "UNAUTHENTICATED",
          AUTH_DENIAL_MESSAGES.UNAUTHENTICATED,
        ),
      );
      return;
    }

    if (req.auth.user.mustChangePassword) {
      next(
        createAuthDenialError(
          403,
          "PASSWORD_CHANGE_REQUIRED",
          AUTH_DENIAL_MESSAGES.PASSWORD_CHANGE_REQUIRED,
        ),
      );
      return;
    }

    if (!allowedRoleSet.has(req.auth.user.role)) {
      next(
        createAuthDenialError(
          403,
          denialCode,
          AUTH_DENIAL_MESSAGES[denialCode],
        ),
      );
      return;
    }

    next();
  };

  roleMiddlewareMetadata.set(middleware, {
    allowedRoles: [...allowedRoles],
    denialCode,
  });

  return middleware;
}

export function requireRole(
  ...allowedRoles: readonly UserRole[]
): RequestHandler {
  return createRoleMiddleware(allowedRoles, "FORBIDDEN");
}

/**
 * Role guard for manager-only branch-scoped endpoints called with a selected
 * branch. Returns `403 MANAGER_ONLY` instead of `403 FORBIDDEN` so the client
 * never misinterprets a role denial as a branch-access revocation.
 */
export function requireManagerOnly(): RequestHandler {
  return createRoleMiddleware(["manager"], "MANAGER_ONLY");
}

const branchAccessMiddlewares = new WeakSet<RequestHandler>();

export function markBranchAccessMiddleware<T extends RequestHandler>(
  handler: T,
): T {
  branchAccessMiddlewares.add(handler);
  return handler;
}

export function isBranchAccessMiddleware(handler: unknown): boolean {
  return (
    typeof handler === "function" &&
    branchAccessMiddlewares.has(handler as RequestHandler)
  );
}

export type BranchIdSource = "params" | "query" | "body";

export interface RequireBranchAccessOptions {
  source: BranchIdSource;
  field: string;
}

function readBranchIdFromSource(
  req: Parameters<RequestHandler>[0],
  options: RequireBranchAccessOptions,
): number | null {
  if (options.source === "params") {
    const rawValue = req.params[options.field];
    const parsed = branchIdParamSchema.safeParse(rawValue);
    return parsed.success ? parsed.data : null;
  }

  if (options.source === "query") {
    const rawValue = req.query[options.field];
    const parsed = branchIdParamSchema.safeParse(rawValue);
    return parsed.success ? parsed.data : null;
  }

  const body: unknown = req.body;
  if (
    typeof body !== "object" ||
    body === null ||
    Array.isArray(body) ||
    !Object.prototype.hasOwnProperty.call(body, options.field)
  ) {
    return null;
  }

  const rawValue = (body as Record<string, unknown>)[options.field];
  const parsed = branchIdNumberSchema.safeParse(rawValue);
  return parsed.success ? parsed.data : null;
}

/**
 * Enforces branch access against fresh DB memberships/role for a single explicit
 * request source (`params`, `query`, or `body`). Never reads `X-Branch-Id`, never
 * falls back across sources, and never falls back to `users.branch_id`.
 * Sets `req.auth.branchId` to the verified branch id for downstream handlers.
 */
export function requireBranchAccess(
  options: RequireBranchAccessOptions,
): RequestHandler {
  if (options.field.trim().length === 0) {
    throw new Error("requireBranchAccess requires a non-empty field name");
  }

  const middleware: RequestHandler = (req, _res, next) => {
    if (!req.auth) {
      next(
        createAuthDenialError(
          401,
          "UNAUTHENTICATED",
          AUTH_DENIAL_MESSAGES.UNAUTHENTICATED,
        ),
      );
      return;
    }

    if (req.auth.user.mustChangePassword) {
      next(
        createAuthDenialError(
          403,
          "PASSWORD_CHANGE_REQUIRED",
          AUTH_DENIAL_MESSAGES.PASSWORD_CHANGE_REQUIRED,
        ),
      );
      return;
    }

    const branchId = readBranchIdFromSource(req, options);
    if (branchId === null) {
      next(
        new AppError(
          400,
          "VALIDATION_ERROR",
          `Invalid or missing branch identifier in ${options.source}.${options.field}`,
        ),
      );
      return;
    }

    if (req.auth.user.role === "receptionist") {
      if (!req.auth.allowedBranchIds.has(branchId)) {
        next(
          createAuthDenialError(
            403,
            "FORBIDDEN",
            AUTH_DENIAL_MESSAGES.FORBIDDEN,
          ),
        );
        return;
      }
    } else if (!req.auth.allowedBranchIds.has(branchId)) {
      next(
        createAuthDenialError(
          404,
          "NOT_FOUND",
          AUTH_DENIAL_MESSAGES.BRANCH_NOT_FOUND,
        ),
      );
      return;
    }

    req.auth.branchId = branchId;
    next();
  };

  return markBranchAccessMiddleware(middleware);
}

const SQL_IDENTIFIER_REGEX = /^[a-z_][a-z0-9_]*$/i;
const SQL_QUALIFIED_IDENTIFIER_REGEX =
  /^[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)?$/i;

export interface BranchSqlScope {
  clause: string;
  params: number[];
}

export function buildAllowedBranchSqlClause(
  auth: AuthenticatedRequestContext,
  branchColumn = "branch_id",
): BranchSqlScope {
  if (!SQL_QUALIFIED_IDENTIFIER_REGEX.test(branchColumn)) {
    throw new Error(`Invalid SQL branch column identifier: ${branchColumn}`);
  }

  if (auth.branchId !== undefined) {
    return {
      clause: `${branchColumn} = ?`,
      params: [auth.branchId],
    };
  }

  if (auth.user.role === "manager") {
    return {
      clause: "1 = 1",
      params: [],
    };
  }

  const branchIds = Array.from(auth.allowedBranchIds);
  if (branchIds.length === 0) {
    return {
      clause: "1 = 0",
      params: [],
    };
  }

  const placeholders = branchIds.map(() => "?").join(", ");
  return {
    clause: `${branchColumn} IN (${placeholders})`,
    params: branchIds,
  };
}

export function assertBodyBranchMatchesRecord(
  body: unknown,
  recordBranchId: number,
  field = "branchId",
): void {
  if (
    typeof body !== "object" ||
    body === null ||
    Array.isArray(body) ||
    !Object.prototype.hasOwnProperty.call(body, field)
  ) {
    return;
  }

  const rawBranch = (body as Record<string, unknown>)[field];
  if (rawBranch === undefined) {
    return;
  }

  const parsed = branchIdNumberSchema.safeParse(rawBranch);
  if (!parsed.success) {
    throw new AppError(
      400,
      "VALIDATION_ERROR",
      `Invalid ${field} in request body`,
    );
  }

  if (parsed.data !== recordBranchId) {
    throw new AppError(
      400,
      "VALIDATION_ERROR",
      `Request ${field} does not match the target record's branch`,
    );
  }
}

export interface LoadAuthorizedRecordOptions {
  table: string;
  columnsSql: string;
  keyColumn: "id" | "reference";
  keyValue: number | string;
  branchColumn?: string;
  body?: unknown;
  bodyBranchField?: string;
}

/**
 * Loads a single record by `id` or `reference` scoped in SQL by the authenticated
 * user's allowed branches. Throws `404 NOT_FOUND` identically for nonexistent
 * records and records belonging to unauthorized branches.
 */
export function loadAuthorizedRecordByKey<T extends { branch_id: number }>(
  db: Database.Database,
  auth: AuthenticatedRequestContext,
  options: LoadAuthorizedRecordOptions,
): T {
  if (!SQL_IDENTIFIER_REGEX.test(options.table)) {
    throw new Error(`Invalid SQL table identifier: ${options.table}`);
  }
  if (options.columnsSql.trim().length === 0) {
    throw new Error("columnsSql must be non-empty");
  }

  const branchColumn = options.branchColumn ?? "branch_id";
  const scope = buildAllowedBranchSqlClause(auth, branchColumn);

  const row = db
    .prepare(
      `SELECT ${options.columnsSql}
       FROM ${options.table}
       WHERE ${options.keyColumn} = ? AND (${scope.clause})`,
    )
    .get(options.keyValue, ...scope.params) as T | undefined;

  if (!row) {
    throw createAuthDenialError(
      404,
      "NOT_FOUND",
      AUTH_DENIAL_MESSAGES.NOT_FOUND,
    );
  }

  if (options.body !== undefined) {
    assertBodyBranchMatchesRecord(
      options.body,
      row.branch_id,
      options.bodyBranchField ?? "branchId",
    );
  }

  auth.branchId = row.branch_id;
  return row;
}

declare global {
  namespace Express {
    interface Locals {
      authorizedRecord?: unknown;
    }
  }
}

export interface RequireRecordBranchAccessOptions {
  db: Database.Database;
  table: string;
  columnsSql: string;
  paramName: string;
  keyColumn: "id" | "reference";
  branchColumn?: string;
  checkBodyBranch?: boolean;
  bodyBranchField?: string;
}

export function getAuthorizedRecord<T>(res: Response): T {
  if (res.locals.authorizedRecord === undefined) {
    throw new Error("Authorized record is not present on res.locals");
  }
  return res.locals.authorizedRecord as T;
}

/**
 * Route middleware wrapper around `loadAuthorizedRecordByKey` for endpoints
 * fetching or mutating a record by `:id` or `:reference`. Marked as a branch
 * access middleware for route-audit enforcement.
 */
export function requireRecordBranchAccess<T extends { branch_id: number }>(
  options: RequireRecordBranchAccessOptions,
): RequestHandler {
  if (options.paramName.trim().length === 0) {
    throw new Error("requireRecordBranchAccess requires a non-empty paramName");
  }

  const middleware: RequestHandler = (req, res, next) => {
    try {
      if (!req.auth) {
        next(
          createAuthDenialError(
            401,
            "UNAUTHENTICATED",
            AUTH_DENIAL_MESSAGES.UNAUTHENTICATED,
          ),
        );
        return;
      }

      if (req.auth.user.mustChangePassword) {
        next(
          createAuthDenialError(
            403,
            "PASSWORD_CHANGE_REQUIRED",
            AUTH_DENIAL_MESSAGES.PASSWORD_CHANGE_REQUIRED,
          ),
        );
        return;
      }

      const rawKey = req.params[options.paramName];
      const parsedKey =
        options.keyColumn === "id"
          ? recordIdParamSchema.safeParse(rawKey)
          : recordReferenceParamSchema.safeParse(rawKey);

      if (!parsedKey.success) {
        next(
          new AppError(
            400,
            "VALIDATION_ERROR",
            `Invalid ${options.paramName} route parameter`,
          ),
        );
        return;
      }

      const record = loadAuthorizedRecordByKey<T>(options.db, req.auth, {
        table: options.table,
        columnsSql: options.columnsSql,
        keyColumn: options.keyColumn,
        keyValue: parsedKey.data,
        branchColumn: options.branchColumn,
        body: options.checkBodyBranch !== false ? req.body : undefined,
        bodyBranchField: options.bodyBranchField,
      });

      res.locals.authorizedRecord = record;
      next();
    } catch (err) {
      next(err);
    }
  };

  return markBranchAccessMiddleware(middleware);
}

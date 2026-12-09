import type { Express, RequestHandler } from "express";
import {
  getRoleMiddlewareMetadata,
  isBranchAccessMiddleware,
  type RouteSignature,
} from "./auth.js";
import type { AuthDenialErrorCode } from "./errorHandler.js";

/**
 * Explicit allow-list of `/api` routes that intentionally do not target a
 * single branch and therefore do not require `requireBranchAccess` or
 * `requireRecordBranchAccess`.
 */
export const NON_BRANCH_API_ROUTES: readonly RouteSignature[] = [
  { method: "GET", path: "/api/health" },
  { method: "POST", path: "/api/auth/login" },
  { method: "POST", path: "/api/auth/logout" },
  { method: "GET", path: "/api/auth/me" },
  { method: "POST", path: "/api/auth/change-password" },
  { method: "GET", path: "/api/branches" },
  { method: "GET", path: "/api/billing/limits" },
  { method: "GET", path: "/api/users" },
  { method: "GET", path: "/api/users/:id" },
  { method: "POST", path: "/api/users" },
  { method: "PATCH", path: "/api/users/:id" },
  { method: "POST", path: "/api/users/:id/reset-password" },
  { method: "POST", path: "/api/users/:id/deactivate" },
  { method: "POST", path: "/api/users/:id/reactivate" },
];

/**
 * Explicit allow-list of manager-only `/api` routes that legitimately read
 * across several branches (accepting an explicit `branchId` or `scope=all`
 * rather than being branch-scoped through `requireBranchAccess`).
 *
 * Every entry must be registered on the Express app and guarded by
 * `requireManagerOnly()` (returning `403 MANAGER_ONLY`). Every future
 * multi-branch manager route (for example, a payout balances report) must be
 * added to this list.
 */
export const MULTI_BRANCH_MANAGER_API_ROUTES: readonly RouteSignature[] = [
  { method: "GET", path: "/api/reports/revenue" },
  { method: "GET", path: "/api/reports/payout-balances" },
  { method: "GET", path: "/api/reports/bills.csv" },
  { method: "GET", path: "/api/reports/payouts.csv" },
];

export interface ManagerOnlyOptionRouteSpec {
  readonly method: string;
  readonly path: string;
  readonly optionLabel: string;
}

/**
 * Explicit list of receptionist-accessible `/api` routes that accept a
 * manager-only query option. Every entry must return `403 MANAGER_ONLY_OPTION`
 * (never `FORBIDDEN`) when a receptionist supplies that option.
 */
export const MANAGER_ONLY_OPTION_ROUTES: readonly ManagerOnlyOptionRouteSpec[] = [
  {
    method: "GET",
    path: "/api/doctors",
    optionLabel: "includeInactive=true",
  },
  {
    method: "GET",
    path: "/api/transactions",
    optionLabel: "includeVoided=true",
  },
  {
    method: "GET",
    path: "/api/transactions",
    optionLabel: "fromDate/toDate",
  },
];

export interface RegisteredRoute {
  method: string;
  path: string;
  handlers: readonly RequestHandler[];
}

interface ExpressRouteLayer {
  method?: string;
  handle?: unknown;
}

interface ExpressRoute {
  path?: string | string[];
  methods?: Record<string, boolean>;
  stack?: ExpressRouteLayer[];
}

interface ExpressLayer {
  name?: string;
  route?: ExpressRoute;
  handle?: unknown;
  regexp?: RegExp & { fast_slash?: boolean };
  path?: string;
}

interface ExpressRouterLike {
  stack?: ExpressLayer[];
}

function isRouterLike(value: unknown): value is ExpressRouterLike {
  return (
    typeof value === "function" &&
    typeof (value as ExpressRouterLike).stack !== "undefined" &&
    Array.isArray((value as ExpressRouterLike).stack)
  );
}

function extractMountPath(layer: ExpressLayer): string {
  if (typeof layer.path === "string") {
    return layer.path;
  }

  const regexp = layer.regexp;
  if (!regexp || regexp.fast_slash) {
    return "";
  }

  let source = regexp.source;
  if (source.startsWith("^")) {
    source = source.slice(1);
  }

  source = source
    .replace(/\\\/\?\(\?=\\\/\|\$\)$/, "")
    .replace(/\(\?:\\\/\(\?=\$\)\)\?$/, "")
    .replace(/\(\?=\\\/\|\$\)$/, "")
    .replace(/\\\/\?$/, "");

  const unescaped = source.replace(/\\\//g, "/");
  if (unescaped === "" || unescaped === "/") {
    return "";
  }
  return unescaped.startsWith("/") ? unescaped : `/${unescaped}`;
}

function joinRoutePaths(prefix: string, segment: string): string {
  const combined = `${prefix}/${segment}`.replace(/\/+/g, "/");
  if (combined.length > 1) {
    return combined.replace(/\/+$/, "") || "/";
  }
  return combined || "/";
}

function collectFromStack(
  stack: readonly ExpressLayer[],
  prefix: string,
  inheritedHandlers: readonly RequestHandler[],
  results: RegisteredRoute[],
): void {
  const routerHandlers = [...inheritedHandlers];

  for (const layer of stack) {
    if (layer.route) {
      const route = layer.route;
      const rawPaths = Array.isArray(route.path)
        ? route.path
        : [route.path ?? "/"];
      const routeLayers = route.stack ?? [];
      const methods = Object.entries(route.methods ?? {})
        .filter(([, enabled]) => enabled)
        .map(([method]) => method.toUpperCase());

      for (const rawPath of rawPaths) {
        const fullPath = joinRoutePaths(prefix, rawPath);
        for (const method of methods) {
          if (method === "_ALL") {
            continue;
          }
          const routeHandlers = routeLayers
            .filter(
              (subLayer) =>
                !subLayer.method || subLayer.method.toUpperCase() === method,
            )
            .map((subLayer) => subLayer.handle)
            .filter((handle): handle is RequestHandler => typeof handle === "function");

          results.push({
            method,
            path: fullPath,
            handlers: [...routerHandlers, ...routeHandlers],
          });
        }
      }
      continue;
    }

    if (layer.name === "router" && isRouterLike(layer.handle)) {
      const mountPath = joinRoutePaths(prefix, extractMountPath(layer));
      collectFromStack(
        layer.handle.stack ?? [],
        mountPath === "/" ? "" : mountPath,
        routerHandlers,
        results,
      );
      continue;
    }

    if (typeof layer.handle === "function") {
      const mountPath = extractMountPath(layer);
      if (mountPath === "" || mountPath === "/api") {
        routerHandlers.push(layer.handle as RequestHandler);
      }
    }
  }
}

/**
 * Collects all routes registered on an Express 4 application.
 */
export function collectRegisteredRoutes(app: Express): RegisteredRoute[] {
  const appWithRouter = app as Express & { _router?: ExpressRouterLike };
  const stack = appWithRouter._router?.stack;
  if (!Array.isArray(stack)) {
    return [];
  }

  const routes: RegisteredRoute[] = [];
  collectFromStack(stack, "", [], routes);
  return routes;
}

export interface RouteAuditOptions {
  readonly nonBranchRoutes?: readonly RouteSignature[];
  readonly multiBranchManagerRoutes?: readonly RouteSignature[];
}

function hasStrictManagerOnlyGuard(
  handlers: readonly RequestHandler[],
): boolean {
  return handlers.some((handler) => {
    const meta = getRoleMiddlewareMetadata(handler);
    return (
      meta !== undefined &&
      meta.allowedRoles.length === 1 &&
      meta.allowedRoles[0] === "manager" &&
      meta.denialCode === "MANAGER_ONLY"
    );
  });
}

function getStrictManagerDenialCode(
  handlers: readonly RequestHandler[],
): AuthDenialErrorCode | null {
  for (const handler of handlers) {
    const meta = getRoleMiddlewareMetadata(handler);
    if (
      meta !== undefined &&
      meta.allowedRoles.length === 1 &&
      meta.allowedRoles[0] === "manager"
    ) {
      return meta.denialCode;
    }
  }
  return null;
}

/**
 * Returns any `/api/*` routes that violate branch-scoping or multi-branch
 * manager-route rules, as well as any `MULTI_BRANCH_MANAGER_API_ROUTES` entries
 * that are not registered on the Express app.
 */
export function findUnprotectedBranchRoutes(
  app: Express,
  options: RouteAuditOptions = {},
): RouteSignature[] {
  const nonBranchRoutes = options.nonBranchRoutes ?? NON_BRANCH_API_ROUTES;
  const multiBranchManagerRoutes =
    options.multiBranchManagerRoutes ?? MULTI_BRANCH_MANAGER_API_ROUTES;
  const routes = collectRegisteredRoutes(app);
  const unprotected: RouteSignature[] = [];

  for (const route of routes) {
    if (!route.path.startsWith("/api/")) {
      continue;
    }

    const isExplicitlyNonBranch = nonBranchRoutes.some(
      (allowed) =>
        allowed.method === route.method && allowed.path === route.path,
    );
    if (isExplicitlyNonBranch) {
      continue;
    }

    const isMultiBranchManagerRoute = multiBranchManagerRoutes.some(
      (allowed) =>
        allowed.method === route.method && allowed.path === route.path,
    );
    if (isMultiBranchManagerRoute) {
      if (!hasStrictManagerOnlyGuard(route.handlers)) {
        unprotected.push({ method: route.method, path: route.path });
      }
      continue;
    }

    const hasBranchGuard = route.handlers.some((handler) =>
      isBranchAccessMiddleware(handler),
    );
    if (!hasBranchGuard) {
      unprotected.push({ method: route.method, path: route.path });
    }
  }

  for (const expected of multiBranchManagerRoutes) {
    const isRegistered = routes.some(
      (route) =>
        route.method === expected.method && route.path === expected.path,
    );
    if (!isRegistered) {
      unprotected.push({ method: expected.method, path: expected.path });
    }
  }

  return unprotected;
}

export interface BranchScopedManagerRoute {
  readonly method: string;
  readonly path: string;
  readonly denialCode: AuthDenialErrorCode;
}

/**
 * Returns every branch-scoped `/api/*` route (not in `NON_BRANCH_API_ROUTES`
 * or `MULTI_BRANCH_MANAGER_API_ROUTES`) whose role middleware restricts access
 * strictly to `["manager"]`.
 */
export function findBranchScopedManagerRoutes(
  app: Express,
): BranchScopedManagerRoute[] {
  const routes = collectRegisteredRoutes(app);
  const managerRoutes: BranchScopedManagerRoute[] = [];

  for (const route of routes) {
    if (!route.path.startsWith("/api/")) {
      continue;
    }

    const isExplicitlyNonBranch = NON_BRANCH_API_ROUTES.some(
      (allowed) =>
        allowed.method === route.method && allowed.path === route.path,
    );
    if (isExplicitlyNonBranch) {
      continue;
    }

    const isMultiBranchManager = MULTI_BRANCH_MANAGER_API_ROUTES.some(
      (allowed) =>
        allowed.method === route.method && allowed.path === route.path,
    );
    if (isMultiBranchManager) {
      continue;
    }

    for (const handler of route.handlers) {
      const meta = getRoleMiddlewareMetadata(handler);
      if (
        meta !== undefined &&
        meta.allowedRoles.length === 1 &&
        meta.allowedRoles[0] === "manager"
      ) {
        managerRoutes.push({
          method: route.method,
          path: route.path,
          denialCode: meta.denialCode,
        });
        break;
      }
    }
  }

  return managerRoutes;
}

export interface MultiBranchManagerRouteAudit {
  readonly method: string;
  readonly path: string;
  readonly registered: boolean;
  readonly denialCode: AuthDenialErrorCode | null;
}

/**
 * Audits every route declared in `MULTI_BRANCH_MANAGER_API_ROUTES` (or a
 * custom list) against the Express app, reporting whether it is registered and
 * its strict manager-only denial code (`MANAGER_ONLY`, `FORBIDDEN`, or `null`).
 */
export function findMultiBranchManagerRoutes(
  app: Express,
  multiBranchManagerRoutes: readonly RouteSignature[] = MULTI_BRANCH_MANAGER_API_ROUTES,
): MultiBranchManagerRouteAudit[] {
  const routes = collectRegisteredRoutes(app);
  return multiBranchManagerRoutes.map((expected) => {
    const matched = routes.find(
      (route) =>
        route.method === expected.method && route.path === expected.path,
    );
    return {
      method: expected.method,
      path: expected.path,
      registered: matched !== undefined,
      denialCode: matched ? getStrictManagerDenialCode(matched.handlers) : null,
    };
  });
}

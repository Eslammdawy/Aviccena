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

/**
 * Returns any `/api/*` routes that are neither in `NON_BRANCH_API_ROUTES` nor
 * guarded by `requireBranchAccess` / `requireRecordBranchAccess`.
 */
export function findUnprotectedBranchRoutes(app: Express): RouteSignature[] {
  const routes = collectRegisteredRoutes(app);
  const unprotected: RouteSignature[] = [];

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

    const hasBranchGuard = route.handlers.some((handler) =>
      isBranchAccessMiddleware(handler),
    );
    if (!hasBranchGuard) {
      unprotected.push({ method: route.method, path: route.path });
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
 * Returns every branch-scoped `/api/*` route (not in `NON_BRANCH_API_ROUTES`)
 * whose role middleware restricts access strictly to `["manager"]`.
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

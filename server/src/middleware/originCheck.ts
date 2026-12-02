import type { RequestHandler } from "express";
import { AppError } from "./errorHandler.js";

const STATE_CHANGING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Enforces an exact `Origin` header check against an explicit allow-list on all
 * state-changing `/api` requests (`POST`, `PUT`, `PATCH`, `DELETE`).
 * Never falls back to `Referer`, never derives origins from `Host`, and emits
 * no `Access-Control-*` headers.
 */
export function createOriginCheckMiddleware(
  allowedOrigins: ReadonlySet<string>,
): RequestHandler {
  return (req, _res, next) => {
    if (!STATE_CHANGING_METHODS.has(req.method.toUpperCase())) {
      next();
      return;
    }

    const rawOrigin = req.headers.origin;
    if (typeof rawOrigin !== "string" || rawOrigin.length === 0 || rawOrigin === "null") {
      next(new AppError(403, "INVALID_ORIGIN", "Request origin is not allowed"));
      return;
    }

    let parsedOrigin: string;
    try {
      const parsed = new URL(rawOrigin);
      if (
        (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
        parsed.origin !== rawOrigin
      ) {
        next(new AppError(403, "INVALID_ORIGIN", "Request origin is not allowed"));
        return;
      }
      parsedOrigin = parsed.origin;
    } catch {
      next(new AppError(403, "INVALID_ORIGIN", "Request origin is not allowed"));
      return;
    }

    if (!allowedOrigins.has(parsedOrigin)) {
      next(new AppError(403, "INVALID_ORIGIN", "Request origin is not allowed"));
      return;
    }

    next();
  };
}

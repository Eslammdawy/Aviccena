import type { ErrorRequestHandler, RequestHandler } from "express";
import { ZodError } from "zod";
import { ScryptBusyError } from "../auth/password.js";
import { formatCairoIsoTimestamp } from "../utils/time.js";
import { stripQueryString } from "./requestLogger.js";

export type AuthDenialErrorCode =
  | "UNAUTHENTICATED"
  | "PASSWORD_CHANGE_REQUIRED"
  | "FORBIDDEN"
  | "MANAGER_ONLY"
  | "DATE_OUT_OF_WINDOW"
  | "MANAGER_ONLY_OPTION"
  | "STATUS_CHANGE_MANAGER_ONLY"
  | "NOT_FOUND";

export interface AppErrorOptions {
  isAuthDenial?: boolean;
  retryAfterSeconds?: number;
}

export class AppError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: unknown;
  readonly isAuthDenial: boolean;
  readonly retryAfterSeconds?: number;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    details?: unknown,
    options: AppErrorOptions = {},
  ) {
    super(message);
    this.name = "AppError";
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
    this.isAuthDenial = options.isAuthDenial === true;
    this.retryAfterSeconds = options.retryAfterSeconds;
  }
}

export function createAuthDenialError(
  statusCode: 401 | 403 | 404,
  code: AuthDenialErrorCode,
  message: string,
): AppError {
  return new AppError(statusCode, code, message, undefined, {
    isAuthDenial: true,
  });
}

export interface ErrorHandlerOptions {
  logError?: (line: string) => void;
}

export const notFoundHandler: RequestHandler = (req, _res, next) => {
  const pathOnly = stripQueryString(req.originalUrl || req.url);
  next(new AppError(404, "NOT_FOUND", `Route not found: ${req.method} ${pathOnly}`));
};

function isMalformedJsonError(err: unknown): err is SyntaxError {
  return (
    err instanceof SyntaxError &&
    "status" in err &&
    (err as { status?: unknown }).status === 400 &&
    "body" in err
  );
}

function isPayloadTooLargeError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) {
    return false;
  }

  const record = err as { type?: unknown; status?: unknown; statusCode?: unknown };
  return (
    record.type === "entity.too.large" ||
    record.status === 413 ||
    record.statusCode === 413
  );
}

function defaultLogError(line: string): void {
  if (process.env.NODE_ENV !== "test") {
    console.error(line);
  }
}

export function createErrorHandler(options: ErrorHandlerOptions = {}): ErrorRequestHandler {
  const logError = options.logError ?? defaultLogError;

  return (err, req, res, next) => {
    if (res.headersSent) {
      next(err);
      return;
    }

    if (err instanceof AppError) {
      if (err.isAuthDenial) {
        res.locals.authDenialCode = err.code;
      }
      if (
        typeof err.retryAfterSeconds === "number" &&
        Number.isSafeInteger(err.retryAfterSeconds) &&
        err.retryAfterSeconds > 0
      ) {
        res.setHeader("Retry-After", String(err.retryAfterSeconds));
      }
      res.status(err.statusCode).json({
        error: {
          code: err.code,
          message: err.message,
          ...(err.details !== undefined ? { details: err.details } : {}),
        },
      });
      return;
    }

    if (err instanceof ScryptBusyError) {
      res.setHeader("Retry-After", "5");
      res.status(503).json({
        error: {
          code: "SERVICE_UNAVAILABLE",
          message: err.message,
        },
      });
      return;
    }

    if (err instanceof ZodError) {
      res.status(400).json({
        error: {
          code: "VALIDATION_ERROR",
          message: "Request validation failed",
          details: err.flatten(),
        },
      });
      return;
    }

    if (isPayloadTooLargeError(err)) {
      res.status(413).json({
        error: {
          code: "PAYLOAD_TOO_LARGE",
          message: "Request payload too large",
        },
      });
      return;
    }

    if (isMalformedJsonError(err)) {
      res.status(400).json({
        error: {
          code: "INVALID_JSON",
          message: "Invalid JSON payload",
        },
      });
      return;
    }

    const pathOnly = stripQueryString(req.originalUrl || req.url);
    const errorDetail =
      err instanceof Error
        ? `${err.name}: ${err.message}${err.stack ? `\n${err.stack}` : ""}`
        : "Non-Error thrown";

    logError(`[${formatCairoIsoTimestamp()}] ERROR ${req.method} ${pathOnly} - ${errorDetail}`);

    res.status(500).json({
      error: {
        code: "INTERNAL_ERROR",
        message: "Internal server error",
      },
    });
  };
}

export const errorHandler: ErrorRequestHandler = createErrorHandler();

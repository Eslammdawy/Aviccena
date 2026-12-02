import type Database from "better-sqlite3";
import type { RequestHandler } from "express";
import { clearSessionCookie, readSessionCookie } from "../auth/cookies.js";
import {
  authenticateSession,
  type AuthenticatedSession,
  type AuthenticatedUser,
  type SessionTimeoutConfig,
} from "../auth/sessions.js";
import { AppError } from "./errorHandler.js";

export interface AuthenticatedRequestContext {
  user: AuthenticatedUser;
  session: AuthenticatedSession;
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthenticatedRequestContext;
    }
  }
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

export function createRequireAuth(
  deps: AuthMiddlewareDeps,
  options: RequireAuthOptions = {},
): RequestHandler {
  const slideIdle = options.slideIdle ?? true;

  return (req, res, next) => {
    const cookie = readSessionCookie(req, { isProduction: deps.isProduction });
    if (!cookie.token) {
      if (cookie.present) {
        clearSessionCookie(res, { isProduction: deps.isProduction });
      }
      next(new AppError(401, "UNAUTHENTICATED", "Authentication required"));
      return;
    }

    const result = authenticateSession(deps.db, cookie.token, deps.sessionConfig, {
      slideIdle,
      now: deps.now,
    });

    if (!result.ok) {
      clearSessionCookie(res, { isProduction: deps.isProduction });
      next(new AppError(401, "UNAUTHENTICATED", "Authentication required"));
      return;
    }

    req.auth = {
      user: result.user,
      session: result.session,
    };
    next();
  };
}

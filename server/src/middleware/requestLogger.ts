import type { RequestHandler } from "express";
import { formatCairoIsoTimestamp } from "../utils/time.js";

declare global {
  namespace Express {
    interface Locals {
      authDenialCode?: string;
    }
  }
}

export interface RequestLoggerOptions {
  enabled?: boolean;
  log?: (line: string) => void;
}

export function stripQueryString(url: string): string {
  const queryIndex = url.indexOf("?");
  return queryIndex === -1 ? url : url.slice(0, queryIndex);
}

export function requestLogger(options: RequestLoggerOptions = {}): RequestHandler {
  const enabled = options.enabled ?? process.env.NODE_ENV !== "test";
  const log = options.log ?? ((line: string) => console.log(line));

  return (req, res, next) => {
    if (!enabled) {
      next();
      return;
    }

    const startNs = process.hrtime.bigint();
    const pathOnly = stripQueryString(req.originalUrl || req.url);
    let logged = false;

    res.on("finish", () => {
      if (logged) {
        return;
      }
      logged = true;
      const durationMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;
      const timestamp = formatCairoIsoTimestamp();
      const denialCode =
        typeof res.locals.authDenialCode === "string"
          ? res.locals.authDenialCode
          : null;
      const denialSuffix =
        denialCode !== null
          ? ` user=${req.auth ? String(req.auth.user.id) : "anonymous"} code=${denialCode}`
          : "";
      log(
        `[${timestamp}] ${req.method} ${pathOnly} ${res.statusCode} ${durationMs.toFixed(1)}ms${denialSuffix}`,
      );
    });

    res.on("close", () => {
      if (logged || res.writableFinished) {
        return;
      }
      logged = true;
      const durationMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;
      const timestamp = formatCairoIsoTimestamp();
      log(`[${timestamp}] ${req.method} ${pathOnly} ABORTED ${durationMs.toFixed(1)}ms`);
    });

    next();
  };
}

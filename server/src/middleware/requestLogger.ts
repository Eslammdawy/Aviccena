import type { RequestHandler } from "express";
import { formatCairoLocalDateTime } from "../utils/time.js";

export interface RequestLoggerOptions {
  enabled?: boolean;
  log?: (line: string) => void;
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
    res.on("finish", () => {
      const durationMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;
      const timestamp = formatCairoLocalDateTime();
      log(`[${timestamp}] ${req.method} ${req.originalUrl} ${res.statusCode} ${durationMs.toFixed(1)}ms`);
    });

    next();
  };
}

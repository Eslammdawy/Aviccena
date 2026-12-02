import type { CookieOptions, Request, Response } from "express";

export const DEV_SESSION_COOKIE_NAME = "avicenna_session";
export const PROD_SESSION_COOKIE_NAME = "__Host-avicenna_session";

export interface SessionCookieOptions {
  isProduction: boolean;
}

export interface SetSessionCookieOptions extends SessionCookieOptions {
  maxAgeMs: number;
}

export interface ReadSessionCookieResult {
  token: string | null;
  present: boolean;
}

export function getSessionCookieName(isProduction: boolean): string {
  return isProduction ? PROD_SESSION_COOKIE_NAME : DEV_SESSION_COOKIE_NAME;
}

/**
 * Returns the canonical cookie attributes shared between setting and clearing
 * the session cookie (`HttpOnly`, `SameSite=Strict`, `Path=/`, no `Domain`,
 * and `Secure` in production for `__Host-` compliance).
 */
export function getSessionCookieBaseOptions(isProduction: boolean): CookieOptions {
  return {
    httpOnly: true,
    sameSite: "strict",
    secure: isProduction,
    path: "/",
  };
}

export function setSessionCookie(
  res: Response,
  token: string,
  options: SetSessionCookieOptions,
): void {
  const cookieName = getSessionCookieName(options.isProduction);
  res.cookie(cookieName, token, {
    ...getSessionCookieBaseOptions(options.isProduction),
    maxAge: options.maxAgeMs,
  });
}

export function clearSessionCookie(
  res: Response,
  options: SessionCookieOptions,
): void {
  const cookieName = getSessionCookieName(options.isProduction);
  res.clearCookie(cookieName, getSessionCookieBaseOptions(options.isProduction));
}

export function readSessionCookie(
  req: Request,
  options: SessionCookieOptions,
): ReadSessionCookieResult {
  const rawHeader = req.headers.cookie;
  if (typeof rawHeader !== "string" || rawHeader.trim() === "") {
    return { token: null, present: false };
  }

  const targetName = getSessionCookieName(options.isProduction);
  const matches: string[] = [];

  for (const part of rawHeader.split(";")) {
    const trimmed = part.trim();
    if (trimmed === "") {
      continue;
    }

    const eqIndex = trimmed.indexOf("=");
    if (eqIndex <= 0) {
      continue;
    }

    const name = trimmed.slice(0, eqIndex).trim();
    if (name !== targetName) {
      continue;
    }

    matches.push(trimmed.slice(eqIndex + 1).trim());
  }

  if (matches.length === 0) {
    return { token: null, present: false };
  }

  // Reject ambiguous duplicate cookies of the same name.
  if (matches.length > 1) {
    return { token: null, present: true };
  }

  const rawValue = matches[0];
  if (rawValue === undefined || rawValue.length === 0) {
    return { token: null, present: true };
  }

  try {
    const decoded = decodeURIComponent(rawValue);
    return {
      token: decoded.length > 0 ? decoded : null,
      present: true,
    };
  } catch {
    return { token: null, present: true };
  }
}

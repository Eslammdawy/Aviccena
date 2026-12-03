import { describe, expect, it } from "vitest";
import {
  parseAllowedOrigins,
  parseReservationPastGraceMinutes,
  parseServerEnv,
  parseTrustProxy,
} from "./env.js";

describe("server env parsing and Origin/TrustProxy validation", () => {
  it("requires non-empty, wildcard-free exact origins in production and defaults safely in development", () => {
    expect(parseAllowedOrigins(undefined, { isProduction: false })).toEqual([
      "http://localhost:5173",
      "http://127.0.0.1:5173",
    ]);

    expect(() =>
      parseAllowedOrigins(undefined, { isProduction: true }),
    ).toThrow(/CORS_ORIGIN must be set/);
    expect(() => parseAllowedOrigins("   ", { isProduction: true })).toThrow(
      /CORS_ORIGIN must be set/,
    );
    expect(() => parseAllowedOrigins("*", { isProduction: true })).toThrow(
      /wildcard/i,
    );
    expect(() =>
      parseAllowedOrigins("https://*.avicenna.example", { isProduction: true }),
    ).toThrow(/wildcard/i);
    expect(() =>
      parseAllowedOrigins("https://pos.avicenna.example/", { isProduction: true }),
    ).toThrow(/trailing slashes/i);
    expect(() =>
      parseAllowedOrigins("ftp://pos.avicenna.example", { isProduction: true }),
    ).toThrow(/http or https/i);

    expect(
      parseAllowedOrigins(
        "https://pos.avicenna.example, https://admin.avicenna.example:8443",
        { isProduction: true },
      ),
    ).toEqual([
      "https://pos.avicenna.example",
      "https://admin.avicenna.example:8443",
    ]);
  });

  it("parses TRUST_PROXY as bounded hop count and rejects 'true' or negative values", () => {
    expect(parseTrustProxy(undefined)).toBe(0);
    expect(parseTrustProxy("")).toBe(0);
    expect(parseTrustProxy("false")).toBe(0);
    expect(parseTrustProxy("0")).toBe(0);
    expect(parseTrustProxy("1")).toBe(1);
    expect(parseTrustProxy("2")).toBe(2);

    expect(() => parseTrustProxy("true")).toThrow(/cannot be 'true'/i);
    expect(() => parseTrustProxy("-1")).toThrow(/integer hop count/i);
    expect(() => parseTrustProxy("99")).toThrow(/between 0 and/i);
  });

  it("validates production server env and session/rate-limit settings", () => {
    expect(() =>
      parseServerEnv({
        NODE_ENV: "production",
      }),
    ).toThrow(/CORS_ORIGIN/);

    expect(() =>
      parseServerEnv({
        NODE_ENV: "production",
        CORS_ORIGIN: "*",
      }),
    ).toThrow(/wildcard/i);

    expect(() =>
      parseServerEnv({
        NODE_ENV: "development",
        SESSION_IDLE_TIMEOUT_MINUTES: "120",
        SESSION_ABSOLUTE_TIMEOUT_HOURS: "1",
      }),
    ).toThrow(/cannot exceed/i);

    const prodEnv = parseServerEnv({
      NODE_ENV: "production",
      CORS_ORIGIN: "https://pos.avicenna.example",
      TRUST_PROXY: "1",
      SESSION_IDLE_TIMEOUT_MINUTES: "45",
      SESSION_ABSOLUTE_TIMEOUT_HOURS: "8",
      AUTH_RATE_LIMIT_WINDOW_MINUTES: "10",
      AUTH_RATE_LIMIT_IP_USER_MAX: "4",
      AUTH_RATE_LIMIT_IP_MAX: "15",
      AUTH_RATE_LIMIT_USER_MAX: "25",
    });

    expect(prodEnv.ALLOWED_ORIGINS).toEqual(["https://pos.avicenna.example"]);
    expect(prodEnv.TRUST_PROXY).toBe(1);
    expect(prodEnv.SESSION_IDLE_TIMEOUT_MINUTES).toBe(45);
    expect(prodEnv.SESSION_ABSOLUTE_TIMEOUT_HOURS).toBe(8);
    expect(prodEnv.AUTH_RATE_LIMIT_WINDOW_MINUTES).toBe(10);
    expect(prodEnv.AUTH_RATE_LIMIT_IP_USER_MAX).toBe(4);
    expect(prodEnv.AUTH_RATE_LIMIT_IP_MAX).toBe(15);
    expect(prodEnv.AUTH_RATE_LIMIT_USER_MAX).toBe(25);
    expect(prodEnv.RESERVATION_PAST_GRACE_MINUTES).toBe(30);
  });

  it("parses RESERVATION_PAST_GRACE_MINUTES as integer 0..240 and rejects invalid values", () => {
    expect(parseReservationPastGraceMinutes(undefined)).toBe(30);
    expect(parseReservationPastGraceMinutes("0")).toBe(0);
    expect(parseReservationPastGraceMinutes(" 45 ")).toBe(45);
    expect(parseReservationPastGraceMinutes("240")).toBe(240);

    for (const invalid of ["", "   ", "-1", "241", "30.5", "abc", "1e2"]) {
      expect(
        () => parseReservationPastGraceMinutes(invalid),
        `invalid=${JSON.stringify(invalid)}`,
      ).toThrow(/RESERVATION_PAST_GRACE_MINUTES/i);
      expect(() =>
        parseServerEnv({
          NODE_ENV: "development",
          RESERVATION_PAST_GRACE_MINUTES: invalid,
        }),
      ).toThrow(/RESERVATION_PAST_GRACE_MINUTES/i);
    }

    const custom = parseServerEnv({
      NODE_ENV: "development",
      RESERVATION_PAST_GRACE_MINUTES: "0",
    });
    expect(custom.RESERVATION_PAST_GRACE_MINUTES).toBe(0);
  });
});

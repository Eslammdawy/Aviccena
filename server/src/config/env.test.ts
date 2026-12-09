import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  parseAllowedOrigins,
  parseExportMaxDurationSeconds,
  parseMaxTransactionAmountEgp,
  parseReceptionistHistoryDays,
  parseReservationPastGraceMinutes,
  parseServerEnv,
  parseTrustProxy,
} from "./env.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "../../..");
const serverRoot = path.resolve(__dirname, "../..");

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
    expect(prodEnv.MAX_TRANSACTION_AMOUNT_EGP).toBe(1_000_000);
    expect(prodEnv.RECEPTIONIST_HISTORY_DAYS).toBe(7);
    expect(prodEnv.EXPORT_MAX_DURATION_SECONDS).toBe(60);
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

  it("parses MAX_TRANSACTION_AMOUNT_EGP as integer 1..1000000000 and rejects invalid values without echoing secrets", () => {
    expect(parseMaxTransactionAmountEgp(undefined)).toBe(1_000_000);
    expect(parseMaxTransactionAmountEgp("1")).toBe(1);
    expect(parseMaxTransactionAmountEgp(" 250000 ")).toBe(250_000);
    expect(parseMaxTransactionAmountEgp("1000000000")).toBe(1_000_000_000);

    for (const invalid of [
      "",
      "   ",
      "0",
      "-1",
      "-500",
      "100.5",
      "1000000001",
      "9007199254740992",
      "secret-token-value",
      "1e5",
    ]) {
      let thrownMessage = "";
      try {
        parseMaxTransactionAmountEgp(invalid);
      } catch (err) {
        thrownMessage = err instanceof Error ? err.message : String(err);
      }
      expect(thrownMessage).toMatch(/MAX_TRANSACTION_AMOUNT_EGP/i);
      if (invalid.trim().length > 0 && invalid !== "1") {
        expect(thrownMessage).not.toContain("secret-token-value");
      }

      expect(() =>
        parseServerEnv({
          NODE_ENV: "development",
          MAX_TRANSACTION_AMOUNT_EGP: invalid,
        }),
      ).toThrow(/MAX_TRANSACTION_AMOUNT_EGP/i);
    }

    const custom = parseServerEnv({
      NODE_ENV: "development",
      MAX_TRANSACTION_AMOUNT_EGP: "50000",
    });
    expect(custom.MAX_TRANSACTION_AMOUNT_EGP).toBe(50_000);
  });

  it("documents MAX_TRANSACTION_AMOUNT_EGP and RECEPTIONIST_HISTORY_DAYS in .env.example and keeps tracked files free of CURRENCY_MINOR_UNITS and piastres", () => {
    const envExamplePath = path.join(repoRoot, ".env.example");
    const envExample = fs.readFileSync(envExamplePath, "utf8");
    expect(envExample).toContain("MAX_TRANSACTION_AMOUNT_EGP=1000000");
    expect(envExample).toContain("RECEPTIONIST_HISTORY_DAYS=7");
    expect(envExample).toContain("EXPORT_MAX_DURATION_SECONDS=60");
    expect(envExample).not.toMatch(/CURRENCY_MINOR_UNITS/i);

    const trackedOutput = execFileSync("git", ["ls-files"], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    const trackedFiles = trackedOutput
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);

    for (const relPath of trackedFiles) {
      if (relPath === "server/src/config/env.test.ts") {
        continue;
      }
      const fullPath = path.join(repoRoot, relPath);
      if (!fs.existsSync(fullPath)) {
        continue;
      }
      const content = fs.readFileSync(fullPath, "utf8");
      expect(content, `${relPath} should not contain CURRENCY_MINOR_UNITS`).not.toMatch(
        /CURRENCY_MINOR_UNITS/i,
      );
      expect(content, `${relPath} should not contain piastres/piasters`).not.toMatch(
        /piast/i,
      );
      expect(content, `${relPath} should not contain smallest currency unit`).not.toMatch(
        /smallest currency unit/i,
      );
    }
  });

  it("parses RECEPTIONIST_HISTORY_DAYS as integer 1..31, defaults to 7, and stops server startup on invalid values", () => {
    expect(parseReceptionistHistoryDays(undefined)).toBe(7);
    expect(parseReceptionistHistoryDays("1")).toBe(1);
    expect(parseReceptionistHistoryDays(" 14 ")).toBe(14);
    expect(parseReceptionistHistoryDays("31")).toBe(31);

    const custom = parseServerEnv({
      NODE_ENV: "development",
      RECEPTIONIST_HISTORY_DAYS: "10",
    });
    expect(custom.RECEPTIONIST_HISTORY_DAYS).toBe(10);

    for (const invalid of [
      "",
      "   ",
      "0",
      "-1",
      "32",
      "7.5",
      "abc",
      "1e1",
      "secret-token-value",
    ]) {
      let thrownMessage = "";
      try {
        parseReceptionistHistoryDays(invalid);
      } catch (err) {
        thrownMessage = err instanceof Error ? err.message : String(err);
      }
      expect(thrownMessage).toBe(
        "RECEPTIONIST_HISTORY_DAYS must be an integer between 1 and 31",
      );
      expect(thrownMessage).not.toContain("secret-token-value");

      expect(() =>
        parseServerEnv({
          NODE_ENV: "development",
          RECEPTIONIST_HISTORY_DAYS: invalid,
        }),
      ).toThrow(/RECEPTIONIST_HISTORY_DAYS must be an integer between 1 and 31/);
    }

    const tsxCli = path.join(repoRoot, "node_modules", "tsx", "dist", "cli.mjs");
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "avicenna-env-startup-"));
    try {
      const dbPath = path.join(tmpDir, "unused.sqlite");
      const res = spawnSync(
        process.execPath,
        [tsxCli, path.join("src", "index.ts")],
        {
          cwd: serverRoot,
          env: {
            ...process.env,
            NODE_ENV: "development",
            DATABASE_PATH: dbPath,
            RECEPTIONIST_HISTORY_DAYS: "0",
          },
          encoding: "utf8",
        },
      );
      expect(res.status).toBe(1);
      expect(res.stderr).toContain("Invalid server environment configuration:");
      expect(res.stderr).toContain(
        "RECEPTIONIST_HISTORY_DAYS must be an integer between 1 and 31",
      );
      expect(fs.existsSync(dbPath)).toBe(false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 15_000);

  it("parses EXPORT_MAX_DURATION_SECONDS as integer 1..600 and defaults to 60", () => {
    expect(parseExportMaxDurationSeconds(undefined)).toBe(60);
    expect(parseExportMaxDurationSeconds("1")).toBe(1);
    expect(parseExportMaxDurationSeconds(" 120 ")).toBe(120);
    expect(parseExportMaxDurationSeconds("600")).toBe(600);

    const custom = parseServerEnv({
      NODE_ENV: "development",
      EXPORT_MAX_DURATION_SECONDS: "45",
    });
    expect(custom.EXPORT_MAX_DURATION_SECONDS).toBe(45);

    for (const invalid of ["", "   ", "0", "-1", "601", "60.5", "abc", "1e2"]) {
      expect(
        () => parseExportMaxDurationSeconds(invalid),
        `invalid=${JSON.stringify(invalid)}`,
      ).toThrow(/EXPORT_MAX_DURATION_SECONDS must be an integer between 1 and 600/);

      expect(() =>
        parseServerEnv({
          NODE_ENV: "development",
          EXPORT_MAX_DURATION_SECONDS: invalid,
        }),
      ).toThrow(/EXPORT_MAX_DURATION_SECONDS must be an integer between 1 and 600/);
    }
  });
});

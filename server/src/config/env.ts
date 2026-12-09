import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { z } from "zod";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
// Resolves to repo root from both src/config and dist/config
const defaultRepoRoot = path.resolve(__dirname, "../../..");

dotenv.config({ path: path.join(defaultRepoRoot, ".env") });

export const DEFAULT_DEV_CORS_ORIGINS =
  "http://localhost:5173,http://127.0.0.1:5173";

export const DEFAULT_SESSION_IDLE_TIMEOUT_MINUTES = 30;
export const DEFAULT_SESSION_ABSOLUTE_TIMEOUT_HOURS = 12;
export const DEFAULT_AUTH_RATE_LIMIT_WINDOW_MINUTES = 15;
export const DEFAULT_AUTH_RATE_LIMIT_IP_USER_MAX = 5;
export const DEFAULT_AUTH_RATE_LIMIT_IP_MAX = 20;
export const DEFAULT_AUTH_RATE_LIMIT_USER_MAX = 30;
export const MAX_TRUST_PROXY_HOPS = 10;
export const DEFAULT_RESERVATION_PAST_GRACE_MINUTES = 30;
export const MAX_RESERVATION_PAST_GRACE_MINUTES = 240;
export const DEFAULT_MAX_TRANSACTION_AMOUNT_EGP = 1_000_000;
export const MAX_CONFIGURABLE_TRANSACTION_AMOUNT_EGP = 1_000_000_000;
export const DEFAULT_RECEPTIONIST_HISTORY_DAYS = 7;
export const MIN_RECEPTIONIST_HISTORY_DAYS = 1;
export const MAX_RECEPTIONIST_HISTORY_DAYS = 31;
export const DEFAULT_EXPORT_MAX_DURATION_SECONDS = 60;
export const MIN_EXPORT_MAX_DURATION_SECONDS = 1;
export const MAX_EXPORT_MAX_DURATION_SECONDS = 600;

export function parseAllowedOrigins(
  raw: string | undefined,
  options: { isProduction: boolean },
): string[] {
  const effectiveRaw =
    raw === undefined && !options.isProduction ? DEFAULT_DEV_CORS_ORIGINS : raw;

  if (effectiveRaw === undefined || effectiveRaw.trim() === "") {
    throw new Error(
      options.isProduction
        ? "CORS_ORIGIN must be set to a non-empty allow-list in production"
        : "CORS_ORIGIN cannot be empty",
    );
  }

  const segments = effectiveRaw.split(",").map((segment) => segment.trim());
  if (segments.some((segment) => segment.length === 0)) {
    throw new Error("CORS_ORIGIN contains an empty origin entry");
  }

  const origins: string[] = [];
  const seen = new Set<string>();

  for (const segment of segments) {
    if (segment.includes("*")) {
      throw new Error(`CORS_ORIGIN cannot contain wildcard entries: "${segment}"`);
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(segment);
    } catch {
      throw new Error(`Invalid origin in CORS_ORIGIN: "${segment}"`);
    }

    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      throw new Error(
        `CORS_ORIGIN entries must use http or https scheme: "${segment}"`,
      );
    }

    if (parsedUrl.username !== "" || parsedUrl.password !== "") {
      throw new Error(
        `CORS_ORIGIN entries must not contain credentials: "${segment}"`,
      );
    }

    if (parsedUrl.origin !== segment) {
      throw new Error(
        `CORS_ORIGIN entries must be exact scheme+host+port origins without paths or trailing slashes: "${segment}"`,
      );
    }

    if (!seen.has(parsedUrl.origin)) {
      seen.add(parsedUrl.origin);
      origins.push(parsedUrl.origin);
    }
  }

  if (origins.length === 0) {
    throw new Error("CORS_ORIGIN must contain at least one valid origin");
  }

  return origins;
}

export function parseTrustProxy(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") {
    return 0;
  }

  const normalized = raw.trim().toLowerCase();
  if (normalized === "false") {
    return 0;
  }
  if (normalized === "true") {
    throw new Error(
      "TRUST_PROXY cannot be 'true'; specify a bounded integer hop count (e.g. 0 or 1)",
    );
  }

  if (!/^\d+$/.test(normalized)) {
    throw new Error(
      `TRUST_PROXY must be 'false' or an integer hop count between 0 and ${MAX_TRUST_PROXY_HOPS}`,
    );
  }

  const hops = Number(normalized);
  if (!Number.isSafeInteger(hops) || hops < 0 || hops > MAX_TRUST_PROXY_HOPS) {
    throw new Error(
      `TRUST_PROXY hop count must be between 0 and ${MAX_TRUST_PROXY_HOPS}`,
    );
  }

  return hops;
}

export function parseReservationPastGraceMinutes(raw: string | undefined): number {
  if (raw === undefined) {
    return DEFAULT_RESERVATION_PAST_GRACE_MINUTES;
  }

  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(
      `RESERVATION_PAST_GRACE_MINUTES must be an integer between 0 and ${MAX_RESERVATION_PAST_GRACE_MINUTES}`,
    );
  }

  const minutes = Number(trimmed);
  if (
    !Number.isSafeInteger(minutes) ||
    minutes < 0 ||
    minutes > MAX_RESERVATION_PAST_GRACE_MINUTES
  ) {
    throw new Error(
      `RESERVATION_PAST_GRACE_MINUTES must be an integer between 0 and ${MAX_RESERVATION_PAST_GRACE_MINUTES}`,
    );
  }

  return minutes;
}

export function parseMaxTransactionAmountEgp(raw: string | undefined): number {
  if (raw === undefined) {
    return DEFAULT_MAX_TRANSACTION_AMOUNT_EGP;
  }

  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(
      `MAX_TRANSACTION_AMOUNT_EGP must be an integer between 1 and ${MAX_CONFIGURABLE_TRANSACTION_AMOUNT_EGP}`,
    );
  }

  const amount = Number(trimmed);
  if (
    !Number.isSafeInteger(amount) ||
    amount < 1 ||
    amount > MAX_CONFIGURABLE_TRANSACTION_AMOUNT_EGP
  ) {
    throw new Error(
      `MAX_TRANSACTION_AMOUNT_EGP must be an integer between 1 and ${MAX_CONFIGURABLE_TRANSACTION_AMOUNT_EGP}`,
    );
  }

  return amount;
}

export function parseReceptionistHistoryDays(raw: string | undefined): number {
  if (raw === undefined) {
    return DEFAULT_RECEPTIONIST_HISTORY_DAYS;
  }

  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(
      `RECEPTIONIST_HISTORY_DAYS must be an integer between ${MIN_RECEPTIONIST_HISTORY_DAYS} and ${MAX_RECEPTIONIST_HISTORY_DAYS}`,
    );
  }

  const days = Number(trimmed);
  if (
    !Number.isSafeInteger(days) ||
    days < MIN_RECEPTIONIST_HISTORY_DAYS ||
    days > MAX_RECEPTIONIST_HISTORY_DAYS
  ) {
    throw new Error(
      `RECEPTIONIST_HISTORY_DAYS must be an integer between ${MIN_RECEPTIONIST_HISTORY_DAYS} and ${MAX_RECEPTIONIST_HISTORY_DAYS}`,
    );
  }

  return days;
}

export function parseExportMaxDurationSeconds(raw: string | undefined): number {
  if (raw === undefined) {
    return DEFAULT_EXPORT_MAX_DURATION_SECONDS;
  }

  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(
      `EXPORT_MAX_DURATION_SECONDS must be an integer between ${MIN_EXPORT_MAX_DURATION_SECONDS} and ${MAX_EXPORT_MAX_DURATION_SECONDS}`,
    );
  }

  const seconds = Number(trimmed);
  if (
    !Number.isSafeInteger(seconds) ||
    seconds < MIN_EXPORT_MAX_DURATION_SECONDS ||
    seconds > MAX_EXPORT_MAX_DURATION_SECONDS
  ) {
    throw new Error(
      `EXPORT_MAX_DURATION_SECONDS must be an integer between ${MIN_EXPORT_MAX_DURATION_SECONDS} and ${MAX_EXPORT_MAX_DURATION_SECONDS}`,
    );
  }

  return seconds;
}

const baseEnvSchema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  HOST: z.string().min(1).default("127.0.0.1"),
  PORT: z.coerce.number().int().positive().default(3001),
  DATABASE_PATH: z.string().min(1).default("./data/avicenna.sqlite"),
  CORS_ORIGIN: z.string().optional(),
  TRUST_PROXY: z.string().optional(),
  SESSION_IDLE_TIMEOUT_MINUTES: z.coerce
    .number()
    .int()
    .positive()
    .max(24 * 60)
    .default(DEFAULT_SESSION_IDLE_TIMEOUT_MINUTES),
  SESSION_ABSOLUTE_TIMEOUT_HOURS: z.coerce
    .number()
    .int()
    .positive()
    .max(24 * 30)
    .default(DEFAULT_SESSION_ABSOLUTE_TIMEOUT_HOURS),
  AUTH_RATE_LIMIT_WINDOW_MINUTES: z.coerce
    .number()
    .int()
    .positive()
    .max(24 * 60)
    .default(DEFAULT_AUTH_RATE_LIMIT_WINDOW_MINUTES),
  AUTH_RATE_LIMIT_IP_USER_MAX: z.coerce
    .number()
    .int()
    .positive()
    .max(1000)
    .default(DEFAULT_AUTH_RATE_LIMIT_IP_USER_MAX),
  AUTH_RATE_LIMIT_IP_MAX: z.coerce
    .number()
    .int()
    .positive()
    .max(5000)
    .default(DEFAULT_AUTH_RATE_LIMIT_IP_MAX),
  AUTH_RATE_LIMIT_USER_MAX: z.coerce
    .number()
    .int()
    .positive()
    .max(5000)
    .default(DEFAULT_AUTH_RATE_LIMIT_USER_MAX),
  RESERVATION_PAST_GRACE_MINUTES: z.string().optional(),
  MAX_TRANSACTION_AMOUNT_EGP: z.string().optional(),
  RECEPTIONIST_HISTORY_DAYS: z.string().optional(),
  EXPORT_MAX_DURATION_SECONDS: z.string().optional(),
});

export interface ServerEnv {
  NODE_ENV: "development" | "test" | "production";
  HOST: string;
  PORT: number;
  DATABASE_PATH: string;
  CORS_ORIGIN: string;
  ALLOWED_ORIGINS: readonly string[];
  TRUST_PROXY: number;
  SESSION_IDLE_TIMEOUT_MINUTES: number;
  SESSION_ABSOLUTE_TIMEOUT_HOURS: number;
  AUTH_RATE_LIMIT_WINDOW_MINUTES: number;
  AUTH_RATE_LIMIT_IP_USER_MAX: number;
  AUTH_RATE_LIMIT_IP_MAX: number;
  AUTH_RATE_LIMIT_USER_MAX: number;
  RESERVATION_PAST_GRACE_MINUTES: number;
  MAX_TRANSACTION_AMOUNT_EGP: number;
  RECEPTIONIST_HISTORY_DAYS: number;
  EXPORT_MAX_DURATION_SECONDS: number;
}

export function parseServerEnv(
  rawEnv: NodeJS.ProcessEnv,
  repoRootDir: string = defaultRepoRoot,
): ServerEnv {
  const parsed = baseEnvSchema.safeParse(rawEnv);

  if (!parsed.success) {
    const details = JSON.stringify(parsed.error.flatten().fieldErrors);
    throw new Error(`Invalid environment variables: ${details}`);
  }

  const isProduction = parsed.data.NODE_ENV === "production";
  const allowedOrigins = parseAllowedOrigins(parsed.data.CORS_ORIGIN, {
    isProduction,
  });
  const trustProxy = parseTrustProxy(parsed.data.TRUST_PROXY);
  const reservationPastGraceMinutes = parseReservationPastGraceMinutes(
    parsed.data.RESERVATION_PAST_GRACE_MINUTES,
  );
  const maxTransactionAmountEgp = parseMaxTransactionAmountEgp(
    parsed.data.MAX_TRANSACTION_AMOUNT_EGP,
  );
  const receptionistHistoryDays = parseReceptionistHistoryDays(
    parsed.data.RECEPTIONIST_HISTORY_DAYS,
  );
  const exportMaxDurationSeconds = parseExportMaxDurationSeconds(
    parsed.data.EXPORT_MAX_DURATION_SECONDS,
  );

  if (
    parsed.data.SESSION_IDLE_TIMEOUT_MINUTES >
    parsed.data.SESSION_ABSOLUTE_TIMEOUT_HOURS * 60
  ) {
    throw new Error(
      "SESSION_IDLE_TIMEOUT_MINUTES cannot exceed SESSION_ABSOLUTE_TIMEOUT_HOURS * 60",
    );
  }

  const resolvedDatabasePath = path.isAbsolute(parsed.data.DATABASE_PATH)
    ? parsed.data.DATABASE_PATH
    : path.resolve(repoRootDir, parsed.data.DATABASE_PATH);

  return {
    NODE_ENV: parsed.data.NODE_ENV,
    HOST: parsed.data.HOST,
    PORT: parsed.data.PORT,
    DATABASE_PATH: resolvedDatabasePath,
    CORS_ORIGIN: allowedOrigins.join(","),
    ALLOWED_ORIGINS: allowedOrigins,
    TRUST_PROXY: trustProxy,
    SESSION_IDLE_TIMEOUT_MINUTES: parsed.data.SESSION_IDLE_TIMEOUT_MINUTES,
    SESSION_ABSOLUTE_TIMEOUT_HOURS: parsed.data.SESSION_ABSOLUTE_TIMEOUT_HOURS,
    AUTH_RATE_LIMIT_WINDOW_MINUTES: parsed.data.AUTH_RATE_LIMIT_WINDOW_MINUTES,
    AUTH_RATE_LIMIT_IP_USER_MAX: parsed.data.AUTH_RATE_LIMIT_IP_USER_MAX,
    AUTH_RATE_LIMIT_IP_MAX: parsed.data.AUTH_RATE_LIMIT_IP_MAX,
    AUTH_RATE_LIMIT_USER_MAX: parsed.data.AUTH_RATE_LIMIT_USER_MAX,
    RESERVATION_PAST_GRACE_MINUTES: reservationPastGraceMinutes,
    MAX_TRANSACTION_AMOUNT_EGP: maxTransactionAmountEgp,
    RECEPTIONIST_HISTORY_DAYS: receptionistHistoryDays,
    EXPORT_MAX_DURATION_SECONDS: exportMaxDurationSeconds,
  };
}

let loadedEnv: ServerEnv;
try {
  loadedEnv = parseServerEnv(process.env, defaultRepoRoot);
} catch (err) {
  console.error(
    "Invalid server environment configuration:",
    err instanceof Error ? err.message : err,
  );
  process.exit(1);
}

export const env: ServerEnv = loadedEnv;

import crypto, { type ScryptOptions } from "node:crypto";
import { MAX_PASSWORD_BYTES, validatePasswordPolicy } from "./passwordPolicy.js";

export const SCRYPT_N = 131072; // 2^17
export const SCRYPT_R = 8;
export const SCRYPT_P = 1;
export const SCRYPT_SALT_BYTES = 16;
export const SCRYPT_KEY_BYTES = 64;
export const SCRYPT_MAXMEM = 256 * 1024 * 1024; // 256 MiB

export const MAX_CONCURRENT_SCRYPT = 2;
export const MAX_QUEUED_SCRYPT = 16;

const MIN_VERIFIABLE_N = 16384;
const MAX_VERIFIABLE_N = SCRYPT_N;
const MIN_VERIFIABLE_R = 1;
const MAX_VERIFIABLE_R = 16;
const MIN_VERIFIABLE_P = 1;
const MAX_VERIFIABLE_P = 4;
const MAX_VERIFIABLE_SINGLE_LANE_MEM = 128 * 1024 * 1024; // 128 MiB
const MAX_VERIFIABLE_TOTAL_MEM = 192 * 1024 * 1024; // 192 MiB
const MIN_VERIFIABLE_SALT_BYTES = 16;
const MAX_VERIFIABLE_SALT_BYTES = 64;
const MIN_VERIFIABLE_KEY_BYTES = 32;
const MAX_VERIFIABLE_KEY_BYTES = 128;

const PARAMS_REGEX = /^n=([1-9]\d*),r=([1-9]\d*),p=([1-9]\d*)$/;
const STRICT_BASE64_REGEX = /^[A-Za-z0-9+/]+={0,2}$/;

export type ScryptFunction = (
  password: crypto.BinaryLike,
  salt: crypto.BinaryLike,
  keylen: number,
  options: ScryptOptions,
  callback: (err: Error | null, derivedKey: Buffer) => void,
) => void;

export interface ParsedScryptHash {
  n: number;
  r: number;
  p: number;
  salt: Buffer;
  key: Buffer;
}

export type ParseScryptHashResult =
  | { ok: true; value: ParsedScryptHash }
  | { ok: false; reason: string };

export interface PasswordServiceOptions {
  maxConcurrent?: number;
  maxQueueSize?: number;
  scryptImpl?: ScryptFunction;
  logWarning?: (message: string) => void;
}

export interface HashPasswordOptions {
  username?: string;
}

export interface PasswordService {
  hashPassword: (password: string, options?: HashPasswordOptions) => Promise<string>;
  verifyPassword: (password: string, storedHash: string) => Promise<boolean>;
  needsRehash: (storedHash: string) => boolean;
}

/**
 * Thrown when scrypt concurrency + queue capacity are saturated.
 */
export class ScryptBusyError extends Error {
  readonly code = "SCRYPT_BUSY";

  constructor(message = "Password hashing service is busy; please retry shortly.") {
    super(message);
    this.name = "ScryptBusyError";
  }
}

/**
 * Strictly decodes standard canonical base64 (RFC 4648 with `=` padding).
 * Rejects whitespace, unpadded strings, invalid characters, and non-canonical trailing bits.
 */
export function decodeStrictBase64(value: string): Buffer | null {
  if (value.length === 0 || value.length % 4 !== 0 || !STRICT_BASE64_REGEX.test(value)) {
    return null;
  }

  const decoded = Buffer.from(value, "base64");
  if (decoded.length === 0 || decoded.toString("base64") !== value) {
    return null;
  }

  return decoded;
}

function isPowerOfTwo(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0 && (value & (value - 1)) === 0;
}

/**
 * Strictly parses and bounds-checks a PHC scrypt hash string:
 * `$scrypt$n=131072,r=8,p=1$<salt-base64>$<hash-base64>`.
 */
export function parseScryptHash(storedHash: string): ParseScryptHashResult {
  if (typeof storedHash !== "string" || storedHash.length === 0 || storedHash.length > 512) {
    return { ok: false, reason: "invalid_format" };
  }

  const parts = storedHash.split("$");
  if (parts.length !== 5 || parts[0] !== "") {
    return { ok: false, reason: "invalid_segments" };
  }

  const algorithm = parts[1];
  const paramsPart = parts[2];
  const saltPart = parts[3];
  const keyPart = parts[4];

  if (algorithm !== "scrypt") {
    return { ok: false, reason: "unsupported_algorithm" };
  }

  if (paramsPart === undefined || saltPart === undefined || keyPart === undefined) {
    return { ok: false, reason: "invalid_segments" };
  }

  const paramsMatch = PARAMS_REGEX.exec(paramsPart);
  if (!paramsMatch?.[1] || !paramsMatch[2] || !paramsMatch[3]) {
    return { ok: false, reason: "invalid_params" };
  }

  const n = Number(paramsMatch[1]);
  const r = Number(paramsMatch[2]);
  const p = Number(paramsMatch[3]);

  if (
    !Number.isSafeInteger(n) ||
    n < MIN_VERIFIABLE_N ||
    n > MAX_VERIFIABLE_N ||
    !isPowerOfTwo(n)
  ) {
    return { ok: false, reason: "n_out_of_bounds" };
  }

  if (!Number.isSafeInteger(r) || r < MIN_VERIFIABLE_R || r > MAX_VERIFIABLE_R) {
    return { ok: false, reason: "r_out_of_bounds" };
  }

  if (!Number.isSafeInteger(p) || p < MIN_VERIFIABLE_P || p > MAX_VERIFIABLE_P) {
    return { ok: false, reason: "p_out_of_bounds" };
  }

  const singleLaneMemory = 128 * n * r;
  const totalMemory = singleLaneMemory * p;
  if (
    !Number.isSafeInteger(singleLaneMemory) ||
    !Number.isSafeInteger(totalMemory) ||
    singleLaneMemory > MAX_VERIFIABLE_SINGLE_LANE_MEM ||
    totalMemory > MAX_VERIFIABLE_TOTAL_MEM
  ) {
    return { ok: false, reason: "memory_out_of_bounds" };
  }

  const salt = decodeStrictBase64(saltPart);
  if (
    salt === null ||
    salt.length < MIN_VERIFIABLE_SALT_BYTES ||
    salt.length > MAX_VERIFIABLE_SALT_BYTES
  ) {
    return { ok: false, reason: "invalid_salt" };
  }

  const key = decodeStrictBase64(keyPart);
  if (
    key === null ||
    key.length < MIN_VERIFIABLE_KEY_BYTES ||
    key.length > MAX_VERIFIABLE_KEY_BYTES
  ) {
    return { ok: false, reason: "invalid_key" };
  }

  return {
    ok: true,
    value: { n, r, p, salt, key },
  };
}

/**
 * Checks whether a stored hash should be rehashed to current parameters.
 * Returns `false` for malformed/unparseable hashes so callers do not attempt
 * transparent rehash on corrupt records.
 */
export function needsRehash(storedHash: string): boolean {
  const parsed = parseScryptHash(storedHash);
  if (!parsed.ok) {
    return false;
  }

  const { n, r, p, salt, key } = parsed.value;
  return (
    n !== SCRYPT_N ||
    r !== SCRYPT_R ||
    p !== SCRYPT_P ||
    salt.length !== SCRYPT_SALT_BYTES ||
    key.length !== SCRYPT_KEY_BYTES
  );
}

export function createPasswordService(
  options: PasswordServiceOptions = {},
): PasswordService {
  const maxConcurrent = options.maxConcurrent ?? MAX_CONCURRENT_SCRYPT;
  const maxQueueSize = options.maxQueueSize ?? MAX_QUEUED_SCRYPT;
  const scryptImpl: ScryptFunction = options.scryptImpl ?? crypto.scrypt;
  const logWarning =
    options.logWarning ?? ((message: string) => console.error(message));

  if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1) {
    throw new Error("maxConcurrent must be an integer >= 1");
  }
  if (!Number.isInteger(maxQueueSize) || maxQueueSize < 0) {
    throw new Error("maxQueueSize must be an integer >= 0");
  }

  let activeCount = 0;
  const queue: Array<() => void> = [];

  function runWithLimiter<T>(work: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const start = (): void => {
        activeCount += 1;
        work()
          .then(resolve, reject)
          .finally(() => {
            activeCount -= 1;
            const next = queue.shift();
            if (next) {
              next();
            }
          });
      };

      if (activeCount < maxConcurrent) {
        start();
        return;
      }

      if (queue.length >= maxQueueSize) {
        reject(new ScryptBusyError());
        return;
      }

      queue.push(start);
    });
  }

  function deriveScryptKey(
    password: string,
    salt: Buffer,
    keylen: number,
    scryptOptions: ScryptOptions,
  ): Promise<Buffer> {
    return runWithLimiter(
      () =>
        new Promise<Buffer>((resolve, reject) => {
          scryptImpl(password, salt, keylen, scryptOptions, (err, derivedKey) => {
            if (err) {
              reject(err);
              return;
            }
            resolve(derivedKey);
          });
        }),
    );
  }

  async function hashPassword(
    password: string,
    hashOptions: HashPasswordOptions = {},
  ): Promise<string> {
    const policy = validatePasswordPolicy(password, {
      username: hashOptions.username,
    });
    if (!policy.valid) {
      throw new Error(policy.error);
    }

    const salt = crypto.randomBytes(SCRYPT_SALT_BYTES);
    const derivedKey = await deriveScryptKey(password, salt, SCRYPT_KEY_BYTES, {
      N: SCRYPT_N,
      r: SCRYPT_R,
      p: SCRYPT_P,
      maxmem: SCRYPT_MAXMEM,
    });

    return `$scrypt$n=${SCRYPT_N},r=${SCRYPT_R},p=${SCRYPT_P}$${salt.toString("base64")}$${derivedKey.toString("base64")}`;
  }

  async function verifyPassword(
    password: string,
    storedHash: string,
  ): Promise<boolean> {
    if (
      typeof password !== "string" ||
      Buffer.byteLength(password, "utf8") > MAX_PASSWORD_BYTES
    ) {
      return false;
    }

    const parsed = parseScryptHash(storedHash);
    if (!parsed.ok) {
      logWarning(
        `[auth] Rejected invalid stored password hash (reason=${parsed.reason})`,
      );
      return false;
    }

    const { n, r, p, salt, key } = parsed.value;
    const derivedKey = await deriveScryptKey(password, salt, key.length, {
      N: n,
      r,
      p,
      maxmem: SCRYPT_MAXMEM,
    });

    if (derivedKey.length !== key.length) {
      return false;
    }

    return crypto.timingSafeEqual(derivedKey, key);
  }

  return {
    hashPassword,
    verifyPassword,
    needsRehash,
  };
}

const defaultPasswordService = createPasswordService();

export const hashPassword = defaultPasswordService.hashPassword;
export const verifyPassword = defaultPasswordService.verifyPassword;

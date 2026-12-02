export type LoginRateLimitBucket = "ip_user" | "ip" | "username";
export type PasswordChangeRateLimitBucket = "ip_user" | "ip" | "user";

export type RateLimitCheckResult<B extends string> =
  | { blocked: false }
  | {
      blocked: true;
      bucket: B;
      retryAfterSeconds: number;
      shouldAuditBlock: boolean;
    };

export interface AuthRateLimiterOptions {
  windowMs?: number;
  maxIpUserAttempts?: number;
  maxIpAttempts?: number;
  maxUserAttempts?: number;
  maxKeysPerBucket?: number;
  pruneIntervalMs?: number;
  now?: () => Date;
}

interface BucketEntry {
  timestamps: number[];
  auditedBlockUntilMs: number | null;
}

const DEFAULT_WINDOW_MS = 15 * 60 * 1000;
const DEFAULT_MAX_IP_USER_ATTEMPTS = 5;
const DEFAULT_MAX_IP_ATTEMPTS = 20;
const DEFAULT_MAX_USER_ATTEMPTS = 30;
const DEFAULT_MAX_KEYS_PER_BUCKET = 10_000;
const DEFAULT_PRUNE_INTERVAL_MS = 5 * 60 * 1000;

function normalizeIp(ip: string | undefined): string {
  const trimmed = ip?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : "unknown";
}

function makeCompositeKey(partA: string, partB: string): string {
  return JSON.stringify([partA, partB]);
}

export class AuthRateLimiter {
  readonly windowMs: number;
  readonly maxIpUserAttempts: number;
  readonly maxIpAttempts: number;
  readonly maxUserAttempts: number;
  readonly maxKeysPerBucket: number;
  private readonly now: () => Date;

  private readonly loginIpUser = new Map<string, BucketEntry>();
  private readonly loginIp = new Map<string, BucketEntry>();
  private readonly loginUsername = new Map<string, BucketEntry>();

  private readonly pwIpUser = new Map<string, BucketEntry>();
  private readonly pwIp = new Map<string, BucketEntry>();
  private readonly pwUser = new Map<string, BucketEntry>();

  private readonly pruneTimer: NodeJS.Timeout | null;

  constructor(options: AuthRateLimiterOptions = {}) {
    this.windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
    this.maxIpUserAttempts =
      options.maxIpUserAttempts ?? DEFAULT_MAX_IP_USER_ATTEMPTS;
    this.maxIpAttempts = options.maxIpAttempts ?? DEFAULT_MAX_IP_ATTEMPTS;
    this.maxUserAttempts = options.maxUserAttempts ?? DEFAULT_MAX_USER_ATTEMPTS;
    this.maxKeysPerBucket =
      options.maxKeysPerBucket ?? DEFAULT_MAX_KEYS_PER_BUCKET;
    this.now = options.now ?? (() => new Date());

    if (!Number.isFinite(this.windowMs) || this.windowMs <= 0) {
      throw new Error("windowMs must be a positive number");
    }
    if (!Number.isInteger(this.maxIpUserAttempts) || this.maxIpUserAttempts < 1) {
      throw new Error("maxIpUserAttempts must be an integer >= 1");
    }
    if (!Number.isInteger(this.maxIpAttempts) || this.maxIpAttempts < 1) {
      throw new Error("maxIpAttempts must be an integer >= 1");
    }
    if (!Number.isInteger(this.maxUserAttempts) || this.maxUserAttempts < 1) {
      throw new Error("maxUserAttempts must be an integer >= 1");
    }
    if (!Number.isInteger(this.maxKeysPerBucket) || this.maxKeysPerBucket < 1) {
      throw new Error("maxKeysPerBucket must be an integer >= 1");
    }

    const pruneIntervalMs =
      options.pruneIntervalMs ?? DEFAULT_PRUNE_INTERVAL_MS;
    if (pruneIntervalMs > 0) {
      this.pruneTimer = setInterval(() => {
        this.prune();
      }, pruneIntervalMs);
      this.pruneTimer.unref();
    } else {
      this.pruneTimer = null;
    }
  }

  checkLogin(
    ip: string | undefined,
    normalizedUsername: string,
  ): RateLimitCheckResult<LoginRateLimitBucket> {
    const nowMs = this.now().getTime();
    const safeIp = normalizeIp(ip);

    const ipUserResult = this.checkBucket(
      this.loginIpUser,
      makeCompositeKey(safeIp, normalizedUsername),
      this.maxIpUserAttempts,
      "ip_user",
      nowMs,
    );
    if (ipUserResult.blocked) {
      return ipUserResult;
    }

    const ipResult = this.checkBucket(
      this.loginIp,
      safeIp,
      this.maxIpAttempts,
      "ip",
      nowMs,
    );
    if (ipResult.blocked) {
      return ipResult;
    }

    return this.checkBucket(
      this.loginUsername,
      normalizedUsername,
      this.maxUserAttempts,
      "username",
      nowMs,
    );
  }

  recordLoginFailure(
    ip: string | undefined,
    normalizedUsername: string,
  ): void {
    const nowMs = this.now().getTime();
    const safeIp = normalizeIp(ip);

    this.recordFailure(
      this.loginIpUser,
      makeCompositeKey(safeIp, normalizedUsername),
      nowMs,
    );
    this.recordFailure(this.loginIp, safeIp, nowMs);
    this.recordFailure(this.loginUsername, normalizedUsername, nowMs);
  }

  clearLoginIpUser(ip: string | undefined, normalizedUsername: string): void {
    const safeIp = normalizeIp(ip);
    this.loginIpUser.delete(makeCompositeKey(safeIp, normalizedUsername));
  }

  checkPasswordChange(
    ip: string | undefined,
    userId: number,
  ): RateLimitCheckResult<PasswordChangeRateLimitBucket> {
    const nowMs = this.now().getTime();
    const safeIp = normalizeIp(ip);
    const userKey = String(userId);

    const ipUserResult = this.checkBucket(
      this.pwIpUser,
      makeCompositeKey(safeIp, userKey),
      this.maxIpUserAttempts,
      "ip_user",
      nowMs,
    );
    if (ipUserResult.blocked) {
      return ipUserResult;
    }

    const ipResult = this.checkBucket(
      this.pwIp,
      safeIp,
      this.maxIpAttempts,
      "ip",
      nowMs,
    );
    if (ipResult.blocked) {
      return ipResult;
    }

    return this.checkBucket(
      this.pwUser,
      userKey,
      this.maxUserAttempts,
      "user",
      nowMs,
    );
  }

  recordPasswordChangeFailure(ip: string | undefined, userId: number): void {
    const nowMs = this.now().getTime();
    const safeIp = normalizeIp(ip);
    const userKey = String(userId);

    this.recordFailure(
      this.pwIpUser,
      makeCompositeKey(safeIp, userKey),
      nowMs,
    );
    this.recordFailure(this.pwIp, safeIp, nowMs);
    this.recordFailure(this.pwUser, userKey, nowMs);
  }

  clearPasswordChangeIpUser(ip: string | undefined, userId: number): void {
    const safeIp = normalizeIp(ip);
    this.pwIpUser.delete(makeCompositeKey(safeIp, String(userId)));
  }

  prune(): void {
    const nowMs = this.now().getTime();
    this.pruneMap(this.loginIpUser, nowMs);
    this.pruneMap(this.loginIp, nowMs);
    this.pruneMap(this.loginUsername, nowMs);
    this.pruneMap(this.pwIpUser, nowMs);
    this.pruneMap(this.pwIp, nowMs);
    this.pruneMap(this.pwUser, nowMs);
  }

  dispose(): void {
    if (this.pruneTimer !== null) {
      clearInterval(this.pruneTimer);
    }
  }

  getBucketSizes(): {
    loginIpUser: number;
    loginIp: number;
    loginUsername: number;
    pwIpUser: number;
    pwIp: number;
    pwUser: number;
  } {
    return {
      loginIpUser: this.loginIpUser.size,
      loginIp: this.loginIp.size,
      loginUsername: this.loginUsername.size,
      pwIpUser: this.pwIpUser.size,
      pwIp: this.pwIp.size,
      pwUser: this.pwUser.size,
    };
  }

  private pruneEntryTimestamps(entry: BucketEntry, nowMs: number): void {
    const cutoff = nowMs - this.windowMs;
    while (entry.timestamps.length > 0 && (entry.timestamps[0] ?? 0) <= cutoff) {
      entry.timestamps.shift();
    }
    if (
      entry.auditedBlockUntilMs !== null &&
      nowMs >= entry.auditedBlockUntilMs
    ) {
      entry.auditedBlockUntilMs = null;
    }
  }

  private checkBucket<B extends string>(
    map: Map<string, BucketEntry>,
    key: string,
    limit: number,
    bucket: B,
    nowMs: number,
  ): RateLimitCheckResult<B> {
    const entry = map.get(key);
    if (!entry) {
      return { blocked: false };
    }

    this.pruneEntryTimestamps(entry, nowMs);
    if (entry.timestamps.length === 0 && entry.auditedBlockUntilMs === null) {
      map.delete(key);
      return { blocked: false };
    }

    // Refresh LRU order
    map.delete(key);
    map.set(key, entry);

    if (entry.timestamps.length < limit) {
      return { blocked: false };
    }

    const oldestMs = entry.timestamps[0] ?? nowMs;
    const windowEndsAtMs = oldestMs + this.windowMs;
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((windowEndsAtMs - nowMs) / 1000),
    );

    const shouldAuditBlock =
      entry.auditedBlockUntilMs === null || nowMs >= entry.auditedBlockUntilMs;
    if (shouldAuditBlock) {
      entry.auditedBlockUntilMs = windowEndsAtMs;
    }

    return {
      blocked: true,
      bucket,
      retryAfterSeconds,
      shouldAuditBlock,
    };
  }

  private recordFailure(
    map: Map<string, BucketEntry>,
    key: string,
    nowMs: number,
  ): void {
    const existing = map.get(key);
    if (existing) {
      this.pruneEntryTimestamps(existing, nowMs);
      existing.timestamps.push(nowMs);
      map.delete(key);
      map.set(key, existing);
      return;
    }

    if (map.size >= this.maxKeysPerBucket) {
      this.pruneMap(map, nowMs);
      while (map.size >= this.maxKeysPerBucket) {
        const oldestKey = map.keys().next().value;
        if (oldestKey === undefined) {
          break;
        }
        map.delete(oldestKey);
      }
    }

    map.set(key, {
      timestamps: [nowMs],
      auditedBlockUntilMs: null,
    });
  }

  private pruneMap(map: Map<string, BucketEntry>, nowMs: number): void {
    for (const [key, entry] of map) {
      this.pruneEntryTimestamps(entry, nowMs);
      if (entry.timestamps.length === 0 && entry.auditedBlockUntilMs === null) {
        map.delete(key);
      }
    }
  }
}

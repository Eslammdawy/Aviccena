import { describe, expect, it } from "vitest";
import { AuthRateLimiter } from "./rateLimiter.js";

describe("AuthRateLimiter", () => {
  it("enforces sliding window across ip_user, ip, and username buckets and resets after window", () => {
    let nowMs = 1_700_000_000_000;
    const limiter = new AuthRateLimiter({
      windowMs: 15 * 60 * 1000,
      maxIpUserAttempts: 3,
      maxIpAttempts: 5,
      maxUserAttempts: 7,
      pruneIntervalMs: 0,
      now: () => new Date(nowMs),
    });

    // 3 failures on same ip + user -> blocks on ip_user
    for (let i = 0; i < 3; i += 1) {
      expect(limiter.checkLogin("10.0.0.1", "alice").blocked).toBe(false);
      limiter.recordLoginFailure("10.0.0.1", "alice");
    }

    const firstBlock = limiter.checkLogin("10.0.0.1", "alice");
    expect(firstBlock).toEqual({
      blocked: true,
      bucket: "ip_user",
      retryAfterSeconds: 900,
      shouldAuditBlock: true,
    });

    // Subsequent block in same window: shouldAuditBlock=false, not counted as extra failure
    nowMs += 10_000;
    const secondBlock = limiter.checkLogin("10.0.0.1", "alice");
    expect(secondBlock).toEqual({
      blocked: true,
      bucket: "ip_user",
      retryAfterSeconds: 890,
      shouldAuditBlock: false,
    });

    // Same IP trying other usernames hits ip ceiling (5 total failures on 10.0.0.1)
    limiter.recordLoginFailure("10.0.0.1", "bob");
    limiter.recordLoginFailure("10.0.0.1", "carl");
    expect(limiter.checkLogin("10.0.0.1", "dave")).toEqual({
      blocked: true,
      bucket: "ip",
      retryAfterSeconds: 890,
      shouldAuditBlock: true,
    });

    // Window expires -> unblocks and new block audits once again
    nowMs += 15 * 60 * 1000;
    expect(limiter.checkLogin("10.0.0.1", "alice").blocked).toBe(false);
    expect(limiter.checkLogin("10.0.0.1", "dave").blocked).toBe(false);

    // Distributed username attack across distinct IPs hits username ceiling (7)
    for (let i = 0; i < 7; i += 1) {
      limiter.recordLoginFailure(`192.168.1.${i + 1}`, "target_user");
    }
    const usernameBlock = limiter.checkLogin("192.168.1.99", "target_user");
    expect(usernameBlock).toEqual({
      blocked: true,
      bucket: "username",
      retryAfterSeconds: 900,
      shouldAuditBlock: true,
    });
  });

  it("clears only ip_user on successful login while preserving ip and username buckets", () => {
    const nowMs = 1_700_000_000_000;
    const limiter = new AuthRateLimiter({
      windowMs: 60_000,
      maxIpUserAttempts: 2,
      maxIpAttempts: 4,
      maxUserAttempts: 6,
      pruneIntervalMs: 0,
      now: () => new Date(nowMs),
    });

    limiter.recordLoginFailure("10.0.0.1", "alice");
    limiter.recordLoginFailure("10.0.0.1", "alice");
    expect(limiter.checkLogin("10.0.0.1", "alice").blocked).toBe(true);

    limiter.clearLoginIpUser("10.0.0.1", "alice");
    expect(limiter.checkLogin("10.0.0.1", "alice").blocked).toBe(false);

    // IP bucket still remembers the 2 earlier failures
    limiter.recordLoginFailure("10.0.0.1", "bob");
    limiter.recordLoginFailure("10.0.0.1", "bob");
    const ipCheck = limiter.checkLogin("10.0.0.1", "charlie");
    expect(ipCheck.blocked).toBe(true);
    if (ipCheck.blocked) {
      expect(ipCheck.bucket).toBe("ip");
    }
  });

  it("evicts oldest keys when maxKeysPerBucket cap is reached", () => {
    const nowMs = 1_700_000_000_000;
    const limiter = new AuthRateLimiter({
      windowMs: 60_000,
      maxIpUserAttempts: 2,
      maxIpAttempts: 2,
      maxUserAttempts: 10,
      maxKeysPerBucket: 2,
      pruneIntervalMs: 0,
      now: () => new Date(nowMs),
    });

    limiter.recordLoginFailure("10.0.0.1", "u1");
    limiter.recordLoginFailure("10.0.0.1", "u1");
    limiter.recordLoginFailure("10.0.0.2", "u2");
    limiter.recordLoginFailure("10.0.0.3", "u3");

    expect(limiter.getBucketSizes().loginIp).toBe(2);
    // 10.0.0.1 was oldest and evicted
    expect(limiter.checkLogin("10.0.0.1", "u1").blocked).toBe(false);
  });

  it("tracks password-change failures separately by userId and IP", () => {
    const nowMs = 1_700_000_000_000;
    const limiter = new AuthRateLimiter({
      windowMs: 60_000,
      maxIpUserAttempts: 2,
      maxIpAttempts: 5,
      maxUserAttempts: 4,
      pruneIntervalMs: 0,
      now: () => new Date(nowMs),
    });

    limiter.recordPasswordChangeFailure("10.0.0.5", 42);
    limiter.recordPasswordChangeFailure("10.0.0.5", 42);
    expect(limiter.checkPasswordChange("10.0.0.5", 42)).toEqual({
      blocked: true,
      bucket: "ip_user",
      retryAfterSeconds: 60,
      shouldAuditBlock: true,
    });

    // Clear ip_user on success
    limiter.clearPasswordChangeIpUser("10.0.0.5", 42);
    expect(limiter.checkPasswordChange("10.0.0.5", 42).blocked).toBe(false);

    // Distributed across IPs hits user ceiling (4)
    limiter.recordPasswordChangeFailure("10.0.0.6", 42);
    limiter.recordPasswordChangeFailure("10.0.0.7", 42);
    expect(limiter.checkPasswordChange("10.0.0.8", 42)).toEqual({
      blocked: true,
      bucket: "user",
      retryAfterSeconds: 60,
      shouldAuditBlock: true,
    });
  });
});
